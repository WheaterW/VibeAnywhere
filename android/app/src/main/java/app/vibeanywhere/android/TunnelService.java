package app.vibeanywhere.android;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Binder;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.SystemClock;
import java.io.IOException;
import java.net.BindException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class TunnelService extends Service {
    static final String CHANNEL = "workspace-ssh";
    private static final int NOTIFICATION = 13;
    private static final long NETWORK_SETTLE_MS = 350;
    private static final long PROBE_RETRY_MS = 450;
    private static final long HEALTH_INTERVAL_MS = 35_000;
    private static final String ACTIVE_PROFILE = "active-ssh-profile";
    private static final String ACTIVE_PROFILES = "active-ssh-profiles";
    static final String STOP = "app.vibeanywhere.android.DISCONNECT";
    static final String ROUTE = "route";
    static final int SNAPSHOT_LIMIT = 512 * 1024;

    interface Observer {
        void changed(String profileId, WorkspaceConnection.Ready ready, String status, boolean running, boolean error);
    }

    final class LocalBinder extends Binder {
        TunnelService service() { return TunnelService.this; }
    }

    /** One SSH tunnel for one saved connection profile. Several run side by side. */
    private final class Session {
        final String profileId;
        final WorkspaceConnection.Route route;
        WorkspaceConnection connection;
        WorkspaceConnection.Ready ready;
        boolean running;
        boolean previouslyConnected;
        boolean error;
        String status;
        int retry;
        ServerSocket listener;
        volatile WorkspaceConnection forwarding;
        boolean checking;
        int missedChecks;
        long lastCheck;
        boolean readyForUse;
        int reconnects;
        long lastHealthy;
        int lifetime;
        String snapshot;
        final Runnable openPending;
        final Runnable verifyPending;
        final Runnable revisitSockets;

        Session(String profileId, WorkspaceConnection.Route route) {
            this.profileId = profileId;
            this.route = route;
            this.openPending = () -> open(this);
            this.verifyPending = () -> verifyTunnel(this);
            this.revisitSockets = () -> {
                if (running && ready != null && network != null) requestCheck(profileId);
            };
        }
    }

    private final Handler main = new Handler(android.os.Looper.getMainLooper());
    private final ExecutorService io = Executors.newCachedThreadPool();
    private final LocalBinder binder = new LocalBinder();
    private final Map<String, Session> sessions = new LinkedHashMap<>();
    private Observer observer;
    private Network network;
    private int networkRevision;
    private int lifecycle;
    private String activeProfileId;
    private final ConnectivityManager.NetworkCallback networkEvents = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network available) {
            if (!available.equals(network)) updateNetwork(available);
        }

        @Override public void onLost(Network lost) {
            if (lost.equals(network)) updateNetwork(null);
        }
    };

    @Override public IBinder onBind(Intent intent) { return binder; }

    @Override public void onCreate() {
        super.onCreate();
        ConnectivityManager manager = getSystemService(ConnectivityManager.class);
        network = manager.getActiveNetwork();
        manager.registerDefaultNetworkCallback(networkEvents, main);
    }

    void observe(Observer next) {
        observer = next;
        if (observer != null) {
            for (Session session : new ArrayList<>(sessions.values())) {
                observer.changed(session.profileId, session.ready, session.status, session.running, session.error);
            }
        }
    }

    boolean hasSessions() { return !sessions.isEmpty(); }

    boolean isRunning(String profileId) { return sessions.containsKey(profileId); }

    String status(String profileId) {
        Session session = sessions.get(profileId);
        return session == null ? null : session.status;
    }

    WorkspaceConnection workspaceConnection(String id, WorkspaceConnection.Ready expected) {
        Session session = sessions.get(id);
        return session != null && session.ready == expected && isReady(expected) ? session.connection : null;
    }

    boolean isReady(WorkspaceConnection.Ready expected) {
        if (expected == null || network == null) return false;
        for (Session session : sessions.values()) {
            if (session.ready == expected && session.running && session.readyForUse) return true;
        }
        return false;
    }

    int lifetime(String profileId) {
        Session session = sessions.get(profileId);
        return session == null ? -1 : session.lifetime;
    }

    String snapshot(String profileId) {
        Session session = sessions.get(profileId);
        return session == null ? null : session.snapshot;
    }

    void saveSnapshot(String profileId, int expected, String value) {
        Session session = sessions.get(profileId);
        if (session != null && session.running && session.lifetime == expected && value != null
                && value.length() <= SNAPSHOT_LIMIT) session.snapshot = value;
    }

    String diagnostics(String profileId) {
        Session session = sessions.get(profileId);
        if (session == null || session.status == null) return Ui.text("尚未连接");
        String age = session.lastHealthy == 0 ? Ui.text("尚未验证") :
                ((SystemClock.elapsedRealtime() - session.lastHealthy) / 1000) + Ui.text(" 秒前");
        return session.status
                + Ui.text("\n网络    ") + (network == null ? Ui.text("等待恢复") : Ui.text("可用"))
                + Ui.text("\n上次验证    ") + age + Ui.text("\n隧道重建    ") + session.reconnects + Ui.text(" 次");
    }

    void languageChanged() {
        for (Session session : sessions.values()) session.status = Ui.connectionStatus(session.status);
        refreshNotification();
    }

    void refreshNotification() {
        if (!sessions.isEmpty()) getSystemService(NotificationManager.class).notify(NOTIFICATION, notification());
    }

    void setActiveProfile(String profileId) {
        if (!Objects.equals(activeProfileId, profileId)) {
            activeProfileId = profileId;
            refreshNotification();
        }
    }

    private SharedPreferences preferences() {
        return getSharedPreferences("workspace-connection", MODE_PRIVATE);
    }

    void foreground(String profileId) {
        Network active = getSystemService(ConnectivityManager.class).getActiveNetwork();
        if (!Objects.equals(active, network)) {
            updateNetwork(active);
            return;
        }
        if (profileId == null) {
            for (Session session : new ArrayList<>(sessions.values())) reconcile(session, network, false);
        } else {
            Session session = sessions.get(profileId);
            if (session != null) reconcile(session, network, false);
        }
    }

    void requestCheck(String profileId) {
        Network active = getSystemService(ConnectivityManager.class).getActiveNetwork();
        if (!Objects.equals(active, network)) updateNetwork(active);
        Session session = sessions.get(profileId);
        if (session != null) reconcile(session, network, true);
    }

    private void updateNetwork(Network next) {
        network = next;
        networkRevision++;
        for (Session session : new ArrayList<>(sessions.values())) {
            session.missedChecks = 0;
            cancelPending(session);
            if (!session.running) continue;
            ConnectionRecovery.Action action = ConnectionRecovery.next(next != null, true,
                    session.connection != null && session.ready == null, session.ready != null, session.checking,
                    SystemClock.elapsedRealtime() - session.lastCheck, false);
            applyAction(session, action, true, false, NETWORK_SETTLE_MS);
        }
    }

    private void reconcile(Session session, Network active, boolean manual) {
        if (!session.running) return;
        if (!Objects.equals(active, network)) {
            updateNetwork(active);
            return;
        }
        ConnectionRecovery.Action action = ConnectionRecovery.next(active != null, false,
                session.connection != null && session.ready == null, session.ready != null, session.checking,
                SystemClock.elapsedRealtime() - session.lastCheck, manual);
        applyAction(session, action, false, manual, 0);
    }

    private void applyAction(Session session, ConnectionRecovery.Action action, boolean changed,
                             boolean manual, long delay) {
        if (action == ConnectionRecovery.Action.WAIT) {
            session.readyForUse = false;
            session.status = Ui.text("等待网络恢复…");
            report(session);
        } else if (action == ConnectionRecovery.Action.REPLACE_PENDING) {
            // Don't wait for a dial on the old interface to time out.
            retryConnection(session, true, delay);
        } else if (action == ConnectionRecovery.Action.OPEN) {
            scheduleOpen(session, delay);
        } else if (session.ready != null) {
            if (changed || manual) {
                session.readyForUse = false;
                session.status = Ui.text("正在检查工作台连接…");
                report(session);
            }
            if (action == ConnectionRecovery.Action.PROBE) scheduleVerification(session, delay);
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            stopAll(Ui.text("SSH 已断开"), false);
        } else if (intent == null) {
            // Restarted by the system: reconnect every profile that was connected.
            SharedPreferences saved = preferences();
            ConnectionProfiles profiles = new ConnectionProfiles(saved);
            for (String id : new ArrayList<>(saved.getStringSet(ACTIVE_PROFILES, Collections.emptySet()))) {
                ConnectionProfiles.Entry profile = profiles.find(id);
                if (profile != null && !sessions.containsKey(profile.id)) startSession(profile, true);
            }
            if (sessions.isEmpty()) stopSelf();
        } else {
            SharedPreferences saved = preferences();
            ConnectionProfiles profiles = new ConnectionProfiles(saved);
            ConnectionProfiles.Entry profile = profiles.find(intent.getStringExtra(ROUTE));
            if (profile == null) {
                if (sessions.isEmpty()) {
                    saved.edit().remove(ACTIVE_PROFILE).remove(ACTIVE_PROFILES).apply();
                    stopSelf();
                    return START_NOT_STICKY;
                }
            } else if (sessions.containsKey(profile.id)) {
                startForeground(NOTIFICATION, notification());
            } else {
                startSession(profile, false);
            }
        }
        return sessions.isEmpty() ? START_NOT_STICKY : START_STICKY;
    }

    private void startSession(ConnectionProfiles.Entry profile, boolean restored) {
        Session session = new Session(profile.id, profile.route);
        session.running = true;
        session.lifetime = ++lifecycle;
        session.previouslyConnected = restored;
        session.status = Ui.text("连接中");
        sessions.put(profile.id, session);
        if (activeProfileId == null) activeProfileId = profile.id;
        SharedPreferences saved = preferences();
        Set<String> active = new LinkedHashSet<>(saved.getStringSet(ACTIVE_PROFILES, Collections.emptySet()));
        active.add(profile.id);
        saved.edit().putStringSet(ACTIVE_PROFILES, active).putString(ACTIVE_PROFILE, profile.id).apply();
        startForeground(NOTIFICATION, notification());
        try {
            startListener(session);
            scheduleOpen(session, 0);
        } catch (IOException failure) {
            stopTunnel(session, Ui.text("无法启动工作台的本机连接"), true);
        }
    }

    private void open(Session session) {
        if (!session.running || session.connection != null || network == null) return;
        session.status = Ui.text(session.previouslyConnected || session.retry > 0 ? "自动重连中" : "连接中");
        if (session.previouslyConnected) session.reconnects++;
        final int openedOn = networkRevision;
        WorkspaceConnection opened = new WorkspaceConnection(session.profileId, session.route, lost -> main.post(() -> {
            if (session.connection == lost && session.running) retryConnection(session, false);
        }));
        session.connection = opened;
        int port = session.listener.getLocalPort();
        report(session);
        io.execute(() -> {
            try {
                WorkspaceConnection.Ready result = opened.start(DeviceKey.load(), port);
                main.post(() -> {
                    if (session.connection != opened || !session.running) return;
                    session.forwarding = opened;
                    session.ready = result;
                    session.previouslyConnected = true;
                    session.status = network == null ? Ui.text("等待网络恢复…") : connectedStatus(session);
                    session.retry = 0;
                    session.lastHealthy = session.lastCheck = SystemClock.elapsedRealtime();
                    session.readyForUse = network != null && networkRevision == openedOn;
                    report(session);
                    scheduleVerification(session, networkRevision == openedOn ? HEALTH_INTERVAL_MS : NETWORK_SETTLE_MS);
                });
            } catch (Exception failure) {
                opened.close();
                main.post(() -> {
                    if (session.connection != opened || !session.running) return;
                    ConnectionFailure issue = ConnectionFailure.from(failure);
                    if (issue.shouldReconnect(session.previouslyConnected, network != null, session.retry))
                        retryConnection(session, false);
                    else stopTunnel(session, issue.message, true);
                });
            }
        });
    }

    private void cancelPending(Session session) {
        main.removeCallbacks(session.openPending);
        main.removeCallbacks(session.verifyPending);
    }

    private String connectedStatus(Session session) { return Ui.text("SSH 已连接 · ") + session.route.label; }

    private void scheduleVerification(Session session, long delay) {
        main.removeCallbacks(session.verifyPending);
        if (network != null && session.running) main.postDelayed(session.verifyPending, delay);
    }

    private void verifyTunnel(Session session) {
        WorkspaceConnection inspected = session.connection;
        WorkspaceConnection.Ready expected = session.ready;
        if (!session.running || network == null || expected == null || inspected == null || session.checking) return;
        session.checking = true;
        int revision = networkRevision;
        io.execute(() -> {
            WorkspaceConnection.Health health = inspected.checkWorkspace(expected);
            main.post(() -> {
                if (!session.running || session.connection != inspected) return;
                session.checking = false;
                if (revision != networkRevision) {
                    scheduleVerification(session, NETWORK_SETTLE_MS);
                    return;
                }
                session.lastCheck = SystemClock.elapsedRealtime();
                if (health.ready != null) {
                    session.missedChecks = 0;
                    String connected = connectedStatus(session);
                    session.lastHealthy = session.lastCheck;
                    session.readyForUse = true;
                    if (session.ready != health.ready) {
                        main.removeCallbacks(session.revisitSockets);
                        main.postDelayed(session.revisitSockets, ConnectionRecovery.revisitDelay(
                                session.ready.expiresAt, System.currentTimeMillis()));
                    }
                    if (session.ready != health.ready || !connected.equals(session.status)) {
                        session.ready = health.ready;
                        session.status = connected;
                        report(session);
                    }
                    scheduleVerification(session, HEALTH_INTERVAL_MS);
                } else if (health.sshResponded) {
                    session.missedChecks = 0;
                    session.readyForUse = false;
                    session.status = Ui.text("SSH 已连接，等待工作台恢复…");
                    report(session);
                    scheduleVerification(session, 10_000);
                } else if (!session.readyForUse || ++session.missedChecks >= 2) retryConnection(session, true);
                else scheduleVerification(session, PROBE_RETRY_MS);
            });
        });
    }

    private void scheduleOpen(Session session, long delay) {
        main.removeCallbacks(session.openPending);
        if (network == null) {
            session.readyForUse = false;
            session.status = Ui.text("等待网络恢复…");
            report(session);
        } else main.postDelayed(session.openPending, delay);
    }

    private void startListener(Session session) throws IOException {
        SharedPreferences saved = preferences();
        String portKey = "loopback-port-" + session.profileId;
        ServerSocket local = openLoopbackListener(saved.getInt(portKey, 0));
        saved.edit().putInt(portKey, local.getLocalPort()).apply();
        session.listener = local;
        io.execute(() -> {
            try {
                while (!local.isClosed()) {
                    Socket client = local.accept();
                    WorkspaceConnection active = session.forwarding;
                    if (active == null) client.close();
                    else active.forward(client);
                }
            } catch (IOException failure) {
                main.post(() -> {
                    if (session.listener == local && session.running) stopTunnel(session, Ui.text("工作台的本机连接已关闭"), true);
                });
            }
        });
    }

    private ServerSocket openLoopbackListener(int preferred) throws IOException {
        try {
            return bindLoopback(preferred);
        } catch (BindException busy) {
            if (preferred == 0) throw busy;
            return bindLoopback(0);
        }
    }

    private ServerSocket bindLoopback(int port) throws IOException {
        ServerSocket local = new ServerSocket();
        try {
            local.setReuseAddress(true);
            local.bind(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), port), 16);
            return local;
        } catch (IOException failure) {
            try { local.close(); } catch (IOException ignored) {}
            throw failure;
        }
    }

    private void stopListener(Session session) {
        session.forwarding = null;
        ServerSocket previous = session.listener;
        session.listener = null;
        if (previous != null) {
            try { previous.close(); } catch (IOException ignored) {}
        }
    }

    private void retryConnection(Session session, boolean immediately) {
        retryConnection(session, immediately, 0);
    }

    private void retryConnection(Session session, boolean immediately, long settle) {
        WorkspaceConnection previous = session.connection;
        session.connection = null;
        session.forwarding = null;
        session.ready = null;
        session.readyForUse = false;
        main.removeCallbacks(session.revisitSockets);
        session.checking = false;
        session.missedChecks = 0;
        cancelPending(session);
        if (previous != null) io.execute(previous::close);
        long delay = immediately || network == null ? settle : ConnectionRecovery.delay(session.retry++);
        if (network != null) {
            session.status = Ui.text("自动重连中") + (delay < 1000 ? "" : " · " + delay / 1000 + " s");
            report(session);
        }
        scheduleOpen(session, delay);
    }

    void stopTunnel(String profileId, String reason, boolean failed) {
        Session session = sessions.get(profileId);
        if (session != null) stopTunnel(session, reason, failed);
    }

    void stopAll(String reason, boolean failed) {
        for (Session session : new ArrayList<>(sessions.values())) stopTunnel(session, reason, failed);
    }

    private void stopTunnel(Session session, String reason, boolean failed) {
        sessions.remove(session.profileId);
        session.running = false;
        session.snapshot = null;
        SharedPreferences saved = preferences();
        Set<String> active = new LinkedHashSet<>(saved.getStringSet(ACTIVE_PROFILES, Collections.emptySet()));
        active.remove(session.profileId);
        saved.edit().putStringSet(ACTIVE_PROFILES, active).apply();
        stopListener(session);
        cancelPending(session);
        WorkspaceConnection previous = session.connection;
        session.connection = null;
        session.ready = null;
        session.readyForUse = false;
        main.removeCallbacks(session.revisitSockets);
        session.checking = false;
        session.status = failed ? Ui.text(session.previouslyConnected || session.retry > 0 ? "重连失败" : "连接失败") + " · " + reason : reason;
        session.error = failed;
        if (previous != null) io.execute(previous::close);
        if (Objects.equals(activeProfileId, session.profileId)) {
            activeProfileId = sessions.isEmpty() ? null : sessions.keySet().iterator().next();
        }
        if (sessions.isEmpty()) {
            saved.edit().remove(ACTIVE_PROFILE).apply();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
        }
        report(session);
    }

    private Notification notification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, Ui.text("SSH 连接"), NotificationManager.IMPORTANCE_LOW));
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent show = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        Intent stop = new Intent(this, TunnelService.class).setAction(STOP);
        String text;
        if (sessions.size() == 1) text = sessions.values().iterator().next().status;
        else if (sessions.isEmpty()) text = Ui.text("未连接");
        else {
            int ready = 0;
            for (Session session : sessions.values()) {
                if (session.ready != null && session.running && session.readyForUse && network != null) ready++;
            }
            text = Ui.text("已连接 ") + ready + " / " + sessions.size() + Ui.text(" 台主机");
        }
        Notification.Builder builder = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_va)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(text)
                .setContentIntent(PendingIntent.getActivity(this, 0, show, flags))
                .addAction(new Notification.Action.Builder(null, sessions.size() > 1 ? Ui.text("断开全部 SSH") : Ui.text("断开 SSH"),
                        PendingIntent.getService(this, 1, stop, flags)).build())
                .setOnlyAlertOnce(true).setOngoing(true);
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return builder.build();
    }

    private void report(Session session) {
        refreshNotification();
        if (observer != null) {
            observer.changed(session.profileId, session.ready, session.status, session.running, session.error);
        }
    }

    @Override public void onDestroy() {
        getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkEvents);
        main.removeCallbacksAndMessages(null);
        for (Session session : new ArrayList<>(sessions.values())) {
            session.running = false;
            stopListener(session);
            if (session.connection != null) io.execute(session.connection::close);
        }
        sessions.clear();
        io.shutdown();
        super.onDestroy();
    }
}

package app.vibeanywhere.android;

import com.jcraft.jsch.ChannelDirectTCPIP;
import com.jcraft.jsch.ChannelExec;
import com.jcraft.jsch.HostKey;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.Proxy;
import com.jcraft.jsch.Session;
import com.jcraft.jsch.SocketFactory;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import org.json.JSONException;
import org.json.JSONObject;

final class WorkspaceConnection implements AutoCloseable {
    static final class Endpoint {
        final String address;
        final String user;
        final int port;
        final String key;
        final String algorithm;

        Endpoint(String address, String user, int port, String key) {
            if (!address.matches("[A-Za-z0-9:][A-Za-z0-9_.:-]{0,252}") || address.equals(":")
                    || !user.matches("[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}") || port < 1 || port > 65535) {
                throw new IllegalArgumentException(Ui.text("请核对 SSH 地址、用户名和端口"));
            }
            String[] fields = key.trim().split("\\s+");
            if (fields.length < 2 || fields[1].length() > 8192
                    || !fields[0].matches("ssh-(ed25519|rsa)|ecdsa-sha2-nistp(256|384|521)")
                    || !fields[1].matches("[A-Za-z0-9+/=]+")) {
                throw new IllegalArgumentException(Ui.text("请输入已核验的 SSH 主机公钥，格式为算法和 Base64 公钥"));
            }
            try {
                HostKey parsed = new HostKey("key", java.util.Base64.getDecoder().decode(fields[1]));
                if (!fields[0].equals(parsed.getType())) throw new IllegalArgumentException(Ui.text("SSH 主机公钥类型不符"));
            } catch (JSchException | RuntimeException invalid) {
                throw new IllegalArgumentException(Ui.text("SSH 主机公钥格式无效"), invalid);
            }
            this.address = address;
            this.user = user;
            this.port = port;
            this.algorithm = fields[0];
            this.key = fields[0] + " " + fields[1];
        }

        JSONObject json() throws JSONException {
            return new JSONObject().put("address", address).put("user", user).put("port", port).put("key", key);
        }

        static Endpoint read(JSONObject value) throws JSONException {
            return new Endpoint(value.getString("address"), value.getString("user"),
                    value.getInt("port"), value.getString("key"));
        }
    }

    static final class Route {
        final String label;
        final Endpoint target;
        final Endpoint jump;
        final String alternate;
        final String sshAlias;
        final boolean separateKey;

        Route(String label, Endpoint target, Endpoint jump, String alternate, String sshAlias) {
            this(label, target, jump, alternate, sshAlias, false);
        }

        Route withSeparateKey(boolean enabled) {
            return new Route(label, target, jump, alternate, sshAlias, enabled);
        }

        private Route(String label, Endpoint target, Endpoint jump, String alternate, String sshAlias,
                      boolean separateKey) {
            this.separateKey = separateKey;
            if (!alternate.isEmpty() && (!alternate.matches("[A-Za-z0-9:][A-Za-z0-9_.:-]{0,252}")
                    || alternate.equals(":"))) throw new IllegalArgumentException(Ui.text("备用 SSH 地址无效"));
            if (!sshAlias.isEmpty() && !sshAlias.matches("[A-Za-z0-9][A-Za-z0-9_.-]{0,127}"))
                throw new IllegalArgumentException(Ui.text("电脑上的 SSH 主机别名无效"));
            this.label = label;
            this.target = target;
            this.jump = jump;
            this.alternate = alternate;
            this.sshAlias = sshAlias;
        }

        JSONObject json() throws JSONException {
            JSONObject data = new JSONObject().put("label", label).put("target", target.json())
                    .put("alternate", alternate).put("sshAlias", sshAlias);
            if (jump != null) data.put("jump", jump.json());
            if (separateKey) data.put("separateKey", true);
            return data;
        }

        static Route read(JSONObject data) throws JSONException {
            return new Route(data.getString("label"), Endpoint.read(data.getJSONObject("target")),
                    data.has("jump") ? Endpoint.read(data.getJSONObject("jump")) : null,
                    data.optString("alternate"), data.optString("sshAlias"), data.optBoolean("separateKey", false));
        }
    }

    static final String WEB_COOKIE = WorkspaceCookie.BASE;
    private static final String WEB_RESPONSE = "VIBE-ANYWHERE-WEB ";

    static String cookieName(String profileId) {
        return WorkspaceCookie.name(profileId);
    }

    private final AtomicBoolean closed = new AtomicBoolean();
    private final Set<Socket> sockets = ConcurrentHashMap.newKeySet();
    private final ExecutorService relays = new ThreadPoolExecutor(0, 16, 30, TimeUnit.SECONDS,
            new SynchronousQueue<>());
    private final ScheduledExecutorService clock = Executors.newSingleThreadScheduledExecutor();
    private final Consumer<WorkspaceConnection> onLost;
    private final Route route;
    private final String initialCookieName;
    private volatile Session jump;
    private volatile Session ssh;
    private volatile ChannelExec authorization;

    WorkspaceConnection(Route route, Consumer<WorkspaceConnection> onLost) {
        this(route, WEB_COOKIE, onLost);
    }

    WorkspaceConnection(String profileId, Route route, Consumer<WorkspaceConnection> onLost) {
        this(route, cookieName(profileId), onLost);
    }

    private WorkspaceConnection(Route route, String cookieName, Consumer<WorkspaceConnection> onLost) {
        this.initialCookieName = cookieName;
        this.route = route;
        this.onLost = onLost;
    }

    static final class Ready {
        final int port;
        final String origin;
        final String cookie;
        final String cookieName;
        final Route route;
        final long expiresAt;
        long tunnelMs = -1;
        Ready(int port, String cookie, String cookieName, Route route) {
            this.port = port;
            this.origin = "http://127.0.0.1:" + port;
            this.cookie = cookie;
            this.cookieName = cookieName;
            this.route = route;
            this.expiresAt = Long.parseLong(cookie.split("\\.")[2]) * 1000L;
        }
    }

    static final class Health {
        final Ready ready;
        final boolean sshResponded;

        Health(Ready ready, boolean sshResponded) {
            this.ready = ready;
            this.sshResponded = sshResponded;
        }
    }

    private static final class WorkspaceUnavailable extends IOException {
        WorkspaceUnavailable(int exitStatus) {
            super(exitStatus == 127
                    ? Ui.text("SSH 已通过，但找不到工作台命令。请检查普通公钥授权是否覆盖了 Vibe 入口，或在「授权」中启用独立目标机密钥。")
                    : Ui.text("SSH 已通过，未收到工作台登录凭据。请检查目标机服务和重复公钥授权。"));
        }
    }

    Ready start(DeviceKey key, int port) throws Exception {
        long started = System.nanoTime();
        authenticate(key);
        Ready ready = openWorkspace(port, initialCookieName);
        ready.tunnelMs = (System.nanoTime() - started) / 1_000_000L;
        clock.scheduleWithFixedDelay(() -> {
            if (!transportConnected()) signalLost();
        }, 5, 5, TimeUnit.SECONDS);
        return ready;
    }

    Health checkWorkspace(Ready ready) {
        if (!transportConnected()) return new Health(null, false);
        if (ready.expiresAt - System.currentTimeMillis() > 120_000) {
            Boolean authenticated = workspaceStatus(ready, ready.cookieName);
            // A timeout is not an expired login. Don't start another status request
            // and a 16-second ticket exchange over the same stalled transport.
            if (authenticated == null) return new Health(null, false);
            if (authenticated) return new Health(ready, true);
        }
        try {
            Ready renewed = openWorkspace(ready.port, initialCookieName);
            return new Health(ready.cookie.equals(renewed.cookie) ? ready : renewed, true);
        } catch (WorkspaceUnavailable unavailable) {
            return new Health(null, transportConnected());
        } catch (IOException | JSchException | RejectedExecutionException failure) {
            return new Health(null, false);
        }
    }

    private boolean transportConnected() {
        Session target = ssh;
        Session intermediary = jump;
        return !closed.get() && target != null && target.isConnected() &&
                (intermediary == null || intermediary.isConnected());
    }

    private Ready openWorkspace(int port, String cookieName) throws IOException, JSchException {
        ChannelExec login = channel("vibe-anywhere-open");
        authorization = login;
        AtomicBoolean timedOut = new AtomicBoolean();
        ScheduledFuture<?> timeout = null;
        String cookie = null;
        try {
            BufferedReader response = new BufferedReader(
                    new InputStreamReader(login.getInputStream(), StandardCharsets.US_ASCII));
            timeout = clock.schedule(() -> {
                timedOut.set(true);
                login.disconnect();
            }, 16, TimeUnit.SECONDS);
            login.connect(10_000);
            for (int i = 0; i < 8; i++) {
                String line = response.readLine();
                if (line == null) break;
                if (line.startsWith(WEB_RESPONSE)) {
                    String signed = line.substring(WEB_RESPONSE.length());
                    if (!signed.matches("d\\.[0-9a-f]{32}\\.[0-9]{1,12}\\.[0-9a-f]{64}"))
                        throw new IOException(Ui.text("无法识别 Vibe Anywhere 登录凭据"));
                    cookie = signed;
                    break;
                }
            }
        } catch (IOException | JSchException failure) {
            if (timedOut.get()) throw new SocketTimeoutException(Ui.text("工作台登录超时"));
            throw failure;
        } finally {
            if (timeout != null) timeout.cancel(false);
            login.disconnect();
            authorization = null;
        }
        if (timedOut.get()) throw new SocketTimeoutException(Ui.text("工作台登录超时"));
        if (cookie == null) throw new WorkspaceUnavailable(login.getExitStatus());
        if (closed.get()) throw new IOException(Ui.text("连接已取消"));
        return new Ready(port, cookie, cookieName, route);
    }

    // True/false when the service answered; null when the probe failed.
    private Boolean workspaceStatus(Ready ready, String cookieName) {
        if (closed.get()) return null;
        HttpURLConnection request = null;
        try {
            request = (HttpURLConnection) new URL(ready.origin + "/api/status")
                    .openConnection(java.net.Proxy.NO_PROXY);
            request.setConnectTimeout(2000);
            request.setReadTimeout(2800);
            request.setInstanceFollowRedirects(false);
            request.setRequestProperty("Cookie", cookieName + "=" + ready.cookie);
            int statusCode = request.getResponseCode();
            if (statusCode == 401) return false;
            if (statusCode != 200) return null;
            try (InputStream body = request.getInputStream()) {
                // Status is a bounded, small JSON reply; reject a non-workspace response.
                java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                byte[] block = new byte[1024];
                for (int count; (count = body.read(block)) != -1;) {
                    if (bytes.size() + count > 8192) return null;
                    bytes.write(block, 0, count);
                }
                JSONObject status = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
                if (!"vibe-anywhere".equals(status.optString("service"))) return null;
                return status.optBoolean("authenticated");
            }
        } catch (IOException | JSONException failure) {
            return null;
        } finally {
            if (request != null) request.disconnect();
        }
    }

    private static JSch client(String alias, Endpoint endpoint, DeviceKey identity) throws JSchException {
        JSch client = new JSch();
        String pin = alias + " " + endpoint.key + "\n";
        client.setKnownHosts(new java.io.ByteArrayInputStream(pin.getBytes(StandardCharsets.US_ASCII)));
        client.addIdentity(identity, null);
        return client;
    }

    private void authenticate(DeviceKey key) throws Exception {
        // Keep the jump identity out of target authentication, including retries and APK downloads.
        JSch client = client("target", route.target, key.forTarget(route));
        if (route.jump != null) openSsh(client("jump", route.jump, key),
                "jump", route.jump, route.jump.address, true, null);
        Proxy proxy = jump == null ? null : new JumpProxy(jump);
        try {
            openSsh(client, "target", route.target, route.target.address, false, proxy);
        } catch (JSchException primary) {
            if (route.alternate.isEmpty() || !ConnectionFailure.from(primary).transport || closed.get()) throw primary;
            openSsh(client, "target", route.target, route.alternate, false,
                    jump == null ? null : new JumpProxy(jump));
        }
        if (closed.get()) throw new IOException(Ui.text("连接已取消"));
    }

    interface UpdateReader<T> { T read(InputStream input) throws Exception; }

    <T> T fetchUpdate(DeviceKey key, String command, UpdateReader<T> reader) throws Exception {
        authenticate(key);
        ChannelExec update = channel(command);
        authorization = update;
        ScheduledFuture<?> timeout = clock.schedule(this::close, 75, TimeUnit.SECONDS);
        try {
            InputStream input = update.getInputStream();
            update.connect(10_000);
            T result = reader.read(input);
            while (!closed.get() && !update.isClosed()) Thread.sleep(30);
            if (closed.get() || update.getExitStatus() != 0)
                throw new IOException(Ui.text("更新读取中断，请重新检查"));
            return result;
        } finally {
            timeout.cancel(false);
            update.disconnect();
            authorization = null;
        }
    }

    private void openSsh(JSch client, String alias, Endpoint endpoint, String address,
                         boolean intermediary, Proxy proxy) throws JSchException {
        if (closed.get()) throw new JSchException(Ui.text("连接已取消"));
        Session session = client.getSession(endpoint.user, address, endpoint.port);
        if (intermediary) jump = session;
        else ssh = session;
        if (proxy != null) session.setProxy(proxy);
        session.setHostKeyAlias(alias);
        session.setConfig("StrictHostKeyChecking", "yes");
        session.setConfig("server_host_key", endpoint.algorithm.equals("ssh-rsa")
                ? "rsa-sha2-512,rsa-sha2-256" : endpoint.algorithm);
        session.setConfig("PreferredAuthentications", "publickey");
        session.setConfig("PubkeyAcceptedAlgorithms", DeviceKey.ALGORITHM);
        session.setDaemonThread(true);
        session.setServerAliveInterval(20_000);
        session.setServerAliveCountMax(4);
        try {
            session.connect(12_000);
        } catch (JSchException error) {
            session.disconnect();
            throw new JSchException((intermediary ? Ui.text("跳板") : Ui.text("目标主机")) + " · " + error.getMessage(), error);
        }
        if (closed.get()) {
            session.disconnect();
            throw new JSchException(Ui.text("连接已取消"));
        }
    }

    private static final class JumpProxy implements Proxy {
        private final Session jump;
        private ChannelDirectTCPIP channel;
        private InputStream input;
        private OutputStream output;

        JumpProxy(Session jump) { this.jump = jump; }

        @Override public void connect(SocketFactory factory, String host, int port, int timeout) throws Exception {
            channel = (ChannelDirectTCPIP) jump.openChannel("direct-tcpip");
            channel.setHost(host);
            channel.setPort(port);
            channel.setOrgIPAddress("127.0.0.1");
            channel.setOrgPort(0);
            input = channel.getInputStream();
            output = channel.getOutputStream();
            channel.connect(timeout);
        }

        @Override public InputStream getInputStream() { return input; }
        @Override public OutputStream getOutputStream() { return output; }
        @Override public Socket getSocket() { return null; }
        @Override public void close() {
            if (channel != null) channel.disconnect();
        }
    }

    private ChannelExec channel(String command) throws JSchException {
        ChannelExec channel = (ChannelExec) ssh.openChannel("exec");
        channel.setCommand(command);
        return channel;
    }

    JSONObject workspaceInfo() throws Exception {
        try {
            return workspaceCommand("info", null, null, null);
        } catch (JSONException unsupported) {
            // Older forced commands close without JSON. The placeholder does not select a release.
            return workspaceCommand("info", "0.0.0", null, null).put("legacy", true);
        }
    }

    JSONObject workspaceCommand(String action, String version, String token, byte[] upload) throws Exception {
        ChannelExec request = channel("vibe-anywhere-workspace-" + action + (version == null ? "" : ":" + version)
                + (token == null ? "" : ":" + token));
        ScheduledFuture<?> timeout = clock.schedule(request::disconnect, token == null ? 15 : 300, TimeUnit.SECONDS);
        try {
            InputStream reply = request.getInputStream();
            OutputStream out = request.getOutputStream();
            request.connect(10_000);
            if (upload != null) {
                out.write(upload);
                out.flush();
            }
            return new JSONObject(ReleaseFeed.read(reply, 8192));
        } finally {
            timeout.cancel(false);
            request.disconnect();
        }
    }

    void forward(Socket socket) {
        sockets.add(socket);
        if (closed.get()) {
            discard(socket);
            return;
        }
        try {
            relays.execute(() -> relay(socket));
        } catch (RejectedExecutionException busy) {
            discard(socket);
        }
    }

    private void relay(Socket socket) {
        ChannelExec stream = null;
        try (Socket client = socket) {
            if (closed.get()) return;
            client.setTcpNoDelay(true);
            stream = channel("vibe-anywhere-http");
            stream.setInputStream(client.getInputStream(), true);
            stream.setOutputStream(client.getOutputStream(), true);
            stream.connect(8_000);
            while (!closed.get() && !stream.isClosed()) Thread.sleep(100);
        } catch (IOException | JSchException ignored) {
            // Closing this socket lets WebView retry transiently interrupted requests.
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } finally {
            if (stream != null) stream.disconnect();
            sockets.remove(socket);
        }
    }

    private void discard(Socket socket) {
        sockets.remove(socket);
        try { socket.close(); } catch (IOException ignored) {}
    }

    private void signalLost() {
        if (!closed.get()) {
            close();
            onLost.accept(this);
        }
    }

    @Override public void close() {
        if (!closed.compareAndSet(false, true)) return;
        clock.shutdownNow();
        for (Socket socket : sockets) discard(socket);
        relays.shutdownNow();
        ChannelExec running = authorization;
        if (running != null) running.disconnect();
        Session session = ssh;
        if (session != null) session.disconnect();
        Session intermediary = jump;
        if (intermediary != null) intermediary.disconnect();
    }
}

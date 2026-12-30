package app.vibeanywhere.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.content.pm.PackageInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Bundle;
import android.os.IBinder;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.InputType;
import android.text.InputFilter;
import android.text.TextUtils;
import android.text.format.Formatter;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.JavascriptInterface;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.net.URLConnection;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int INK = 0xff18243b;
    private static final int MUTED = 0xff536481;
    private static final int BLUE = 0xff3159cc;
    private static final int CANVAS = 0xfff3f6fc;
    private static final int BORDER = 0xffdce5f2;
    private static final int ERROR = 0xffa72e3a;
    private static final int WHITE = Color.WHITE;

    private final ExecutorService background = Executors.newCachedThreadPool();
    private static final int INSTALL_PERMISSION = 20;
    private static final int SAVE_WORKSPACE_FILE = 21;
    private static final int CHOOSE_UPLOAD_FILES = 22;
    private static final int SCAN_CONNECTION = 23;
    private static final int CONNECTION_NOTIFICATION = 24;
    private LinearLayout root;
    private LinearLayout screen;
    private LinearLayout downloadRows;
    private LinearLayout settings;
    private TextView status;
    private Button connectionAction;
    private TextView keyText;
    private TextView updateStatus;
    private Button checkButton, downloadButton;
    private String updateMessage = "";
    private AndroidUpdate availableUpdate;
    private boolean updating;
    private boolean readyToInstall;
    private boolean autoChecked;
    private ReleaseFeed releases;
    private boolean bundledWorkspace;
    private AndroidUpdate pendingOffer;
    private LinearLayout updateRow;
    private volatile boolean cancelUpdate;
    private long versionCode;
    private String version;
    private final Map<String, Button> connectionButtons = new LinkedHashMap<>();
    private final Map<String, String> profileErrors = new LinkedHashMap<>();
    private final Map<String, TextView> profileStatusViews = new LinkedHashMap<>();
    private final Map<String, Runnable> profileActions = new LinkedHashMap<>();
    private final Map<String, Runnable> hostRows = new LinkedHashMap<>();
    private DeviceKey deviceKey;
    private MacPairing pendingPairing;
    private TunnelService tunnel;
    private boolean bound;
    private boolean resumed;
    private boolean attemptedAutoConnect;
    private static final String AUTO_CONNECT = "auto-connect";
    private static final String SNAPSHOT = "window.workspaceSnapshot?.()";
    private static final String SNAPSHOT_SCRIPT =
            "(typeof window.workspaceSnapshot === 'function' ? window.workspaceSnapshot("
                    + TunnelService.SNAPSHOT_LIMIT + ") : " + SNAPSHOT + ")";
    private static final String REFRESH_SNAPSHOT =
            "(typeof window.workspaceRefreshSnapshot === 'function' ? window.workspaceRefreshSnapshot("
                    + TunnelService.SNAPSHOT_LIMIT
                    + ") : (typeof MarkdownEditor !== 'undefined' && MarkdownEditor.dirty() ? 'unsaved' : "
                    + SNAPSHOT + "))";
    private static final String PINNED_PROFILES = "pinned-profiles";

    /** One connected host: its workbench page, top bar and session tabs. */
    private final class WorkspacePage {
        final String profileId;
        final LinearLayout view;
        WebView web;
        LinearLayout top, hostPill;
        ImageView hostChevron;
        View divider;
        boolean dark;
        int workspacePaper;
        int workspaceCanvas = CANVAS;
        TextView hostName;
        View hostDot;
        String status = "";
        WorkspaceConnection.Ready ready;
        String origin;
        String cookieName;
        boolean checkedService, checkingService, changingService;
        int serviceCheckId;
        boolean loadFailed;
        int pageRetries;
        int pageReloads;
        boolean pageLoaded;
        boolean restoringPage;
        String hostKey;
        String hostLabel;
        JSONArray tabs = new JSONArray();
        boolean pinned;
        android.app.Dialog report;

        WorkspacePage(String profileId, LinearLayout view) {
            this.profileId = profileId;
            this.view = view;
            this.cookieName = WorkspaceConnection.cookieName(profileId);
        }
    }

    private FrameLayout workspaceHost;
    private final Map<String, WorkspacePage> pages = new LinkedHashMap<>();
    private WorkspacePage activePage;
    // Home can have live WebViews. Only a host chosen by the user may leave it.
    private boolean browsingHosts;
    private String openingHost;
    private String pendingFileOpenHost;
    private String pendingFileOpenPayload;
    private Uri pendingFileDownload;
    private ValueCallback<Uri[]> pendingUploadFiles;
    private ConnectionProfiles profiles;
    private String setupMessage;
    private boolean setupError;
    private final ServiceConnection serviceConnection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder binder) {
            if (!bound) return;
            tunnel = ((TunnelService.LocalBinder) binder).service();
            WorkspacePage active = activePage;
            boolean wasReady = active != null && active.web != null && active.ready != null &&
                    tunnel.isReady(active.ready) && TextUtils.equals(active.status, tunnel.status(active.profileId));
            if (resumed) tunnel.foreground(null);
            tunnel.observe(MainActivity.this::tunnelChanged);
            if (activePage == null) updateKey();
            if (wasReady && pages.get(active.profileId) == active && tunnel.isReady(active.ready)) {
                resumeWorkspace(active, active.web, false);
            }
            maybeAutoConnect();
        }
        @Override public void onServiceDisconnected(ComponentName name) { tunnel = null; }
    };

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        browsingHosts = state != null && state.getBoolean("browsingHosts");
        profiles = new ConnectionProfiles(getSharedPreferences("workspace-connection", MODE_PRIVATE));
        try {
            PackageInfo installed = getPackageManager().getPackageInfo(getPackageName(), 0);
            versionCode = installed.getLongVersionCode();
            version = installed.versionName;
        } catch (android.content.pm.PackageManager.NameNotFoundException impossible) {
            throw new IllegalStateException(impossible);
        }
        try (InputStream input = getAssets().open("update.json")) {
            releases = new ReleaseFeed(input);
            bundledWorkspace = java.util.Arrays.asList(getAssets().list("")).contains("workspace.json");
        } catch (Exception invalid) {
            updateMessage = Ui.text("更新信息无效");
        }
        getWindow().setStatusBarColor(CANVAS);
        getWindow().setNavigationBarColor(CANVAS);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);

        root = column();
        root.setBackgroundColor(CANVAS);
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets keyboard = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, keyboard.bottom));
                return insets;
            });
        } else {
            root.setFitsSystemWindows(true);
        }
        screen = column();
        root.addView(screen, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        workspaceHost = new FrameLayout(this);
        workspaceHost.setVisibility(View.GONE);
        root.addView(workspaceHost, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        downloadRows = column();
        root.addView(downloadRows);
        setContentView(root);
        showSetup(null, false);
        background.execute(() -> {
            try {
                DeviceKey generated = DeviceKey.load();
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    deviceKey = generated;
                    updateKey();
                    maybeAutoConnect();
                    checkForUpdates(false);
                });
            } catch (Exception failure) {
                runOnUiThread(() -> setStatus(Ui.text("无法生成 Android SSH 密钥：") + detail(failure), true));
            }
        });
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        state.putBoolean("browsingHosts", browsingHosts);
        super.onSaveInstanceState(state);
    }

    @Override protected void onStart() {
        super.onStart();
        bound = bindService(new Intent(this, TunnelService.class), serviceConnection, Context.BIND_AUTO_CREATE);
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        maybeAutoConnect();
        if (tunnel != null) {
            tunnel.foreground(null);
            if (activePage != null && tunnel.isReady(activePage.ready)) {
                if (activePage.web != null) resumeWorkspace(activePage, activePage.web, false);
                requestConnectionNotification();
            }
        }
        checkForUpdates(false);
        showUpdateOffer();
    }

    @Override protected void onPause() {
        resumed = false;
        super.onPause();
    }

    @Override protected void onStop() {
        for (WorkspacePage page : new ArrayList<>(pages.values())) rememberLocation(page);
        for (WorkspacePage page : new ArrayList<>(pages.values())) capturePage(page, false);
        if (tunnel != null) tunnel.observe(null);
        tunnel = null;
        if (bound) unbindService(serviceConnection);
        bound = false;
        super.onStop();
    }

    private void requestConnectionNotification() {
        if (!resumed || Build.VERSION.SDK_INT < 33 ||
                checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                        android.content.pm.PackageManager.PERMISSION_GRANTED ||
                getPreferences(MODE_PRIVATE).getBoolean("ssh-notification-asked", false)) return;
        getPreferences(MODE_PRIVATE).edit().putBoolean("ssh-notification-asked", true).apply();
        requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, CONNECTION_NOTIFICATION);
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == CONNECTION_NOTIFICATION && tunnel != null) tunnel.refreshNotification();
    }

    private void maybeAutoConnect() {
        if (!resumed || attemptedAutoConnect || deviceKey == null || tunnel == null) return;
        attemptedAutoConnect = true;
        if (!deviceKey.previouslyGenerated ||
                !getPreferences(MODE_PRIVATE).getBoolean(AUTO_CONNECT, true)) return;
        Set<String> wanted = new LinkedHashSet<>();
        ConnectionProfiles.Entry saved = profiles.last();
        if (saved != null && saved.shown) wanted.add(saved.id);
        // Profiles that keep pinned session tabs reconnect with the app.
        wanted.addAll(getSharedPreferences("workspace-connection", MODE_PRIVATE)
                .getStringSet(PINNED_PROFILES, Collections.emptySet()));
        for (String id : wanted) {
            ConnectionProfiles.Entry profile = profiles.find(id);
            if (profile != null && !tunnel.isRunning(id)) startConnection(profile);
        }
    }

    private void showSetup(String message, boolean error) {
        workspaceBars(false, CANVAS);
        dismissSettings();
        screen.setVisibility(View.VISIBLE);
        workspaceHost.setVisibility(View.GONE);
        screen.removeAllViews();
        connectionButtons.clear();
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        screen.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        LinearLayout body = column();
        body.setPadding(dp(20), dp(28), dp(20), dp(20));
        scroll.addView(body);

        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.ic_launcher);
        icon.setBackground(rounded(0xff10151d, 11, 0));
        icon.setClipToOutline(true);
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        body.addView(icon, new LinearLayout.LayoutParams(dp(50), dp(50)));
        LinearLayout title = new LinearLayout(this);
        title.setGravity(Gravity.CENTER_VERTICAL);
        title.addView(heading(getString(R.string.app_name), 27), new LinearLayout.LayoutParams(0, -2, 1));
        title.addView(toolbarAction("设置", R.drawable.ic_settings, this::showSettings),
                new LinearLayout.LayoutParams(dp(44), dp(44)));
        add(body, title, 12);

        LinearLayout server = card();
        add(body, server, 24);
        add(server, heading(Ui.text("连接"), 19), 0);
        status = text("", 14, MUTED);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(server, status, 8);
        connectionAction = action(Ui.text("取消连接"), false, () -> {
            ConnectionProfiles.Entry last = profiles.last();
            if (last == null || !last.shown) return;
            if (tunnel != null && tunnel.isRunning(last.id) && !pages.containsKey(last.id))
                tunnel.stopTunnel(last.id, Ui.text("已取消连接"), false);
            else connect(last);
        });
        add(server, connectionAction, 8);
        for (ConnectionProfiles.Entry profile : profiles.entries) {
            if (!profile.shown) continue;
            Button entry = action(profile.name, connectionButtons.isEmpty(), () -> connect(profile));
            connectionButtons.put(profile.id, entry);
            add(server, entry, 8);
        }
        if (connectionButtons.isEmpty()) {
            add(server, text(Ui.text("在 Mac 的 Vibe Anywhere 里选择 SSH 主机，点击「手机扫码」。"), 14, MUTED), 8);
            add(server, action(Ui.text("扫码添加连接"), true, this::scanConnection), 12);
            add(server, action(Ui.text("其他添加方式"), false, this::showSettings), 8);
        }
        setStatus(message, error);

        updateKey();
    }

    private void updateKey() {
        if (keyText != null) keyText.setText(deviceKey == null ? Ui.text("正在准备设备公钥…")
                : deviceKey.fingerprint() + "\n\n" + deviceKey.authorizedKey());
        for (String id : connectionButtons.keySet()) updateHostButton(id);
        updateConnectionAction();
        renderUpdate();
    }

    private void updateHostButton(String id) {
        Button button = connectionButtons.get(id);
        ConnectionProfiles.Entry profile = profiles.find(id);
        if (button == null || profile == null) return;
        boolean running = tunnel != null && tunnel.isRunning(id);
        WorkspacePage page = pages.get(id);
        boolean ready = running && page != null && tunnel.isReady(page.ready);
        String label = ready ? Ui.text("已连接") : running ? tunnel.status(id) : Ui.text("已断开");
        button.setText(profile.name + " · " + label);
        button.setEnabled(deviceKey != null && (!running || page != null));
    }

    private void updateConnectionAction() {
        if (connectionAction == null) return;
        ConnectionProfiles.Entry last = profiles.last();
        boolean available = last != null && last.shown && !pages.containsKey(last.id);
        boolean connecting = available && tunnel != null && tunnel.isRunning(last.id);
        boolean retry = available && setupError && deviceKey != null;
        connectionAction.setVisibility(connecting || retry ? View.VISIBLE : View.GONE);
        if (connecting) connectionAction.setText(Ui.text("取消连接"));
        else if (retry) connectionAction.setText(Ui.text("重试 · ") + last.name);
    }

    private static String[] languageNames() {
        return new String[]{Ui.text("跟随系统"), "简体中文", "English"};
    }

    private int languageIndex() {
        return java.util.Arrays.asList(Ui.CHOICES).indexOf(Ui.choice);
    }

    private void showLanguages() {
        new AlertDialog.Builder(this).setTitle(Ui.text("界面语言"))
                .setSingleChoiceItems(languageNames(), languageIndex(), (dialog, index) -> {
                    dialog.dismiss();
                    chooseLanguage(Ui.CHOICES[index]);
                }).setNegativeButton(Ui.text("取消"), null).show();
    }

    private void sendLanguage(WorkspacePage page) {
        if (page.web != null) runScript(page.web, "window.workspaceSetLanguage?.", Ui.choice);
    }

    private void chooseLanguage(String choice) {
        if (Ui.choice.equals(choice) || !java.util.Arrays.asList(Ui.CHOICES).contains(choice)) return;
        getSharedPreferences("workspace-display", MODE_PRIVATE).edit().putString("language", choice).apply();
        Ui.configure(choice, Ui.system);
        setupMessage = Ui.connectionStatus(setupMessage);
        if (tunnel != null) tunnel.languageChanged();
        for (WorkspacePage page : pages.values()) {
            page.status = Ui.connectionStatus(page.status);
            page.hostPill.setTooltipText(Ui.text("切换 SSH 主机"));
            updateHostPill(page);
            LinearLayout top = (LinearLayout) page.view.getChildAt(0);
            for (int i = 0; i < top.getChildCount(); i++) {
                View button = top.getChildAt(i);
                if (!(button instanceof ImageButton) || !(button.getTag() instanceof String)) continue;
                String label = Ui.text((String) button.getTag());
                button.setContentDescription(label);
                button.setTooltipText(label);
            }
            sendLanguage(page);
        }
        if (settings != null) showSettings();
    }

    private void showSettings() {
        workspaceBars(false, CANVAS);
        if (settings == null) {
            screen.setVisibility(View.GONE);
            workspaceHost.setVisibility(View.GONE);
            settings = column();
            root.addView(settings, Math.max(0, root.indexOfChild(downloadRows)), new LinearLayout.LayoutParams(-1, 0, 1));
        }
        settings.removeAllViews();
        profileStatusViews.clear();
        profileActions.clear();
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setBackgroundColor(WHITE);
        header.setPadding(dp(16), dp(5), dp(12), dp(5));
        header.addView(heading(Ui.text("设置"), 22), new LinearLayout.LayoutParams(0, -2, 1));
        header.addView(action(Ui.text("返回"), false, this::closeSettings));
        settings.addView(header);

        ScrollView scroll = new ScrollView(this);
        LinearLayout body = column();
        body.setPadding(dp(16), dp(12), dp(16), dp(20));
        scroll.addView(body);
        settings.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));

        Button language = action(Ui.text("界面语言") + " · " + languageNames()[languageIndex()],
                false, this::showLanguages);
        add(body, language, 0);
        LinearLayout startup = card();
        add(body, startup, 14);
        add(startup, heading(Ui.text("连接与恢复"), 18), 0);
        Switch automaticLogin = new Switch(this);
        automaticLogin.setText(Ui.text("启动时连接上次使用的主机"));
        automaticLogin.setTextColor(INK);
        automaticLogin.setMinHeight(dp(44));
        automaticLogin.setChecked(getPreferences(MODE_PRIVATE).getBoolean(AUTO_CONNECT, true));
        automaticLogin.setOnCheckedChangeListener((button, enabled) ->
                getPreferences(MODE_PRIVATE).edit().putBoolean(AUTO_CONNECT, enabled).apply());
        add(startup, automaticLogin, 6);
        add(startup, action(Ui.text("连接详情"), false, () -> showConnectionInfo(activePage)), 6);
        add(startup, action(Ui.text("SSH 连接通知"), false, () -> startActivity(
                new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()))), 8);

        LinearLayout release = card();
        add(body, release, 14);
        add(release, heading(Ui.text("版本与更新"), 18), 0);
        add(release, text(Ui.text("当前版本 ") + version + Ui.text(" · 构建 ") + versionCode, 15, INK), 8);
        ConnectionProfiles.Entry source = profiles.updateSource();
        add(release, text(Ui.text("更新源 · ") + (source == null ? "GitHub Releases" : source.name), 14, MUTED), 3);
        add(release, action(Ui.text("选择更新源"), false, this::selectUpdateSource), 8);
        Switch automatic = new Switch(this);
        automatic.setText(Ui.text("自动检查更新"));
        automatic.setTextColor(INK);
        automatic.setMinHeight(dp(44));
        automatic.setChecked(getPreferences(MODE_PRIVATE).getBoolean("auto-update", true));
        automatic.setOnCheckedChangeListener((button, enabled) -> {
            getPreferences(MODE_PRIVATE).edit().putBoolean("auto-update", enabled).apply();
            if (enabled) { autoChecked = false; checkForUpdates(false); }
        });
        add(release, automatic, 8);
        checkButton = action(Ui.text("检查更新"), false, () -> checkForUpdates(true));
        add(release, checkButton, 8);
        downloadButton = action(Ui.text("下载并安装"), true, this::downloadUpdate);
        add(release, downloadButton, 8);
        updateStatus = text("", 14, MUTED);
        updateStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(release, updateStatus, 8);
        if (source == null && releases != null) add(release, action(Ui.text("手动下载"), false, this::releasePage), 8);

        LinearLayout connections = card();
        add(body, connections, 14);
        add(connections, heading(Ui.text("连接列表"), 18), 0);
        TextView count = text("", 14, MUTED);
        add(connections, count, 4);
        showConnectionCount(count);
        add(connections, action(Ui.text("扫码添加连接"), true, this::scanConnection), 10);
        LinearLayout alternatives = new LinearLayout(this);
        alternatives.addView(action(Ui.text("粘贴配置"), false, this::pasteConnection), new LinearLayout.LayoutParams(0, -2, 1));
        Button create = action(Ui.text("手动添加"), false, () -> editConnection(null));
        create.setEnabled(profiles.entries.size() < ConnectionProfiles.LIMIT);
        LinearLayout.LayoutParams manualSize = new LinearLayout.LayoutParams(0, -2, 1);
        manualSize.leftMargin = dp(8);
        alternatives.addView(create, manualSize);
        add(connections, alternatives, 8);
        for (ConnectionProfiles.Entry profile : profiles.entries) {
            add(body, connectionCard(profile, count), 10);
        }
        LinearLayout keys = card();
        add(body, keys, 14);
        add(keys, heading(Ui.text("SSH 授权"), 18), 0);
        add(keys, action(Ui.text("复制手机 SSH 公钥"), false, this::copyPhoneKey), 10);
        add(keys, text(Ui.text("供跳板机独立授权入口使用，只含算法和公钥。"), 13, MUTED), 6);
        LinearLayout enrollment = column();
        enrollment.setVisibility(View.GONE);
        add(keys, action(Ui.text("设备公钥与授权"), false, () -> enrollment.setVisibility(
                enrollment.isShown() ? View.GONE : View.VISIBLE)), 8);
        add(keys, enrollment, 0);
        keyText = text("", 12, MUTED);
        keyText.setTypeface(Typeface.MONOSPACE);
        keyText.setTextIsSelectable(true);
        add(enrollment, keyText, 10);
        add(enrollment, text(Ui.text("添加连接后，点该连接旁的「授权」生成适用的命令。"), 13, MUTED), 8);

        add(body, action(Ui.text("关于 Vibe Anywhere"), false, this::showAbout), 14);
        updateKey();
    }

    private static final String AUTHOR = "https://github.com/WheaterW";
    private static final String PROJECT = AUTHOR + "/VibeAnywhere";

    private TextView credit() {
        TextView label = text("© 2026 WheaterW & contributors", 13, MUTED);
        label.setMinHeight(dp(48));
        label.setGravity(Gravity.CENTER);
        label.setOnClickListener(v -> openPage(AUTHOR));
        return label;
    }

    private void showAbout() {
        LinearLayout body = column();
        body.setPadding(dp(20), dp(8), dp(20), 0);
        add(body, text(getString(R.string.app_name) + " · " + version, 16, INK), 0);
        add(body, action("GitHub", false, () -> openPage(PROJECT)), 6);
        add(body, action("Apache-2.0", false, () -> openPage(PROJECT + "/blob/master/LICENSE")), 6);
        add(body, credit(), 4);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(body);
        new AlertDialog.Builder(this).setTitle(Ui.text("关于 Vibe Anywhere")).setView(scroll)
                .setNeutralButton(Ui.text("检查更新"), (dialog, which) -> checkForUpdates(true))
                .setPositiveButton(Ui.text("关闭"), null).show();
    }

    private LinearLayout connectionCard(ConnectionProfiles.Entry profile, TextView count) {
        LinearLayout panel = card();
        LinearLayout head = new LinearLayout(this);
        head.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout labels = column();
        labels.addView(heading(profile.name, 16));
        String description = profile.description();
        if (!profile.path.isEmpty()) description += " · " + profile.path;
        if (!description.equals(profile.name)) {
            TextView detail = text(description, 13, MUTED);
            detail.setSingleLine(true);
            detail.setEllipsize(TextUtils.TruncateAt.END);
            labels.addView(detail);
        }
        head.addView(labels, new LinearLayout.LayoutParams(0, -2, 1));
        Button open = compactAction(Ui.text("连接"), true, () -> connect(profile));
        Button stop = compactAction(Ui.text("断开"), false, () -> {
            if (tunnel != null) tunnel.stopTunnel(profile.id, Ui.text("SSH 已断开"), false);
        });
        head.addView(open);
        LinearLayout.LayoutParams disconnectSize = new LinearLayout.LayoutParams(-2, -2);
        disconnectSize.leftMargin = dp(4);
        head.addView(stop, disconnectSize);
        profileActions.put(profile.id, () -> {
            boolean running = tunnel != null && tunnel.isRunning(profile.id);
            boolean pending = running && !pages.containsKey(profile.id);
            open.setEnabled(!pending);
            open.setText(pending ? Ui.text("连接中") : running ? Ui.text("打开") : profileErrors.containsKey(profile.id) ? Ui.text("重试") : Ui.text("连接"));
            stop.setVisibility(running ? View.VISIBLE : View.GONE);
        });
        profileActions.get(profile.id).run();
        add(panel, head, 0);
        TextView notice = text("", 13, ERROR);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(panel, notice, 6);
        profileStatusViews.put(profile.id, notice);
        String errorText = profileErrors.get(profile.id);
        if (errorText != null && !errorText.isEmpty()) notice.setText(errorText);
        else notice.setVisibility(View.GONE);
        LinearLayout controls = new LinearLayout(this);
        controls.setGravity(Gravity.CENTER_VERTICAL);
        Switch visible = new Switch(this);
        visible.setText(Ui.text("在首页显示"));
        visible.setTextColor(INK);
        visible.setTextSize(14);
        visible.setContentDescription(Ui.text("在首页显示 ") + profile.name);
        visible.setChecked(profile.shown);
        visible.setOnCheckedChangeListener((button, shown) -> {
            profile.shown = shown;
            profiles.write();
            showConnectionCount(count);
        });
        controls.addView(visible, new LinearLayout.LayoutParams(0, -2, 1));
        controls.addView(compactAction(Ui.text("编辑"), false, () -> editConnection(profile)));
        LinearLayout.LayoutParams authorizeSize = new LinearLayout.LayoutParams(-2, -2);
        authorizeSize.leftMargin = dp(6);
        controls.addView(compactAction(Ui.text("授权"), false, () -> showEnrollment(profile)), authorizeSize);
        add(panel, controls, 4);
        return panel;
    }

    private void updateProfileStatus(String profileId) {
        Runnable update = profileActions.get(profileId);
        if (update != null) update.run();
        Runnable row = hostRows.get(profileId);
        if (row != null) row.run();
        TextView view = profileStatusViews.get(profileId);
        if (view == null) return;
        String message = profileErrors.get(profileId);
        boolean visible = message != null && !message.isEmpty();
        view.setText(visible ? message : "");
        view.setVisibility(visible ? View.VISIBLE : View.GONE);
    }

    private Button compactAction(String label, boolean primary, Runnable callback) {
        Button button = action(label, primary, callback);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setPadding(dp(10), dp(7), dp(10), dp(7));
        return button;
    }

    private void showConnectionInfo(WorkspacePage page) {
        WebView browser = page == null ? null : page.web;
        if (browser == null) {
            presentConnectionInfo(page, null);
            return;
        }
        boolean[] answered = {false};
        Runnable fallback = () -> {
            if (answered[0] || isDestroyed()) return;
            answered[0] = true;
            presentConnectionInfo(page, null);
        };
        browser.evaluateJavascript(
                "typeof window.workspaceRecoveryStats === 'function' ? window.workspaceRecoveryStats() : null",
                value -> {
                    if (answered[0] || isDestroyed()) return;
                    answered[0] = true;
                    JSONObject stats = null;
                    try {
                        if (value != null && value.startsWith("{")) stats = new JSONObject(value);
                    } catch (org.json.JSONException ignored) {}
                    presentConnectionInfo(page, stats);
                });
        browser.postDelayed(fallback, 600);
    }

    private void presentConnectionInfo(WorkspacePage page, JSONObject stats) {
        android.app.NotificationManager manager = getSystemService(android.app.NotificationManager.class);
        android.app.NotificationChannel channel = manager.getNotificationChannel(TunnelService.CHANNEL);
        boolean visible = manager.areNotificationsEnabled() &&
                (channel == null || channel.getImportance() != android.app.NotificationManager.IMPORTANCE_NONE);
        String profileId = page == null ? null : page.profileId;
        String details = (tunnel == null || profileId == null ? Ui.text("尚未连接") : tunnel.diagnostics(profileId))
                + Ui.text("\n页面重载    ") + (page == null ? 0 : page.pageReloads) + Ui.text(" 次")
                + Ui.text("\n终端恢复    ") + recoverySummary(stats)
                + wakeTiming(stats, "wakeStatusMs", Ui.text("\n回前台 · 授权检查    "))
                + wakeTiming(stats, "wakeHistoryMs", Ui.text("\n回前台 · 消息同步    "))
                + wakeTiming(stats, "wakeTerminalMs", Ui.text("\n回前台 · 终端响应    "))
                + Ui.text("\n连接通知    ") + (visible ? Ui.text("已允许") : Ui.text("已关闭，可在设置中开启"))
                + Ui.text("\n客户端    ") + version + " (" + versionCode + ")";
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle(Ui.text("连接详情"))
                .setMessage(details).setNegativeButton(Ui.text("关闭"), null);
        if (tunnel != null && profileId != null && tunnel.isRunning(profileId)) {
            dialog.setPositiveButton(Ui.text("检查并恢复"), (d, which) -> {
                if (settings != null) closeSettings();
                if (tunnel != null) tunnel.requestCheck(profileId);
            });
        }
        dialog.show();
    }

    private static String wakeTiming(JSONObject stats, String key, String label) {
        int elapsed = stats == null ? -1 : stats.optInt(key, -1);
        return elapsed < 0 ? "" : label + elapsed + " ms";
    }

    private static String recoverySummary(JSONObject stats) {
        if (stats == null) return Ui.text("暂无记录");
        int count = stats.optInt("count", 0);
        if (count <= 0) return Ui.text("暂无记录");
        return Ui.text("最近 ") + stats.optInt("lastMs", 0) + Ui.text(" 毫秒，最多 ") + stats.optInt("maxMs", 0)
                + Ui.text(" 毫秒，共 ") + count + Ui.text(" 次");
    }

    private void dismissSettings() {
        if (settings == null) return;
        root.removeView(settings);
        settings = null;
        keyText = updateStatus = null;
        checkButton = downloadButton = null;
        profileStatusViews.clear();
        profileActions.clear();
    }

    private void closeSettings() {
        dismissSettings();
        if (activePage == null) showSetup(setupMessage, setupError);
        else showPage(activePage);
    }

    private void showConnectionCount(TextView label) {
        int count = 0;
        for (ConnectionProfiles.Entry item : profiles.entries) if (item.shown) count++;
        label.setText(Ui.text("首页显示 ") + count + Ui.text(" 条连接"));
    }

    private EditText field(LinearLayout fields, String hint, String value) {
        EditText editor = new EditText(this);
        editor.setHint(hint);
        editor.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        editor.setSingleLine(true);
        editor.setText(value);
        add(fields, editor, 6);
        return editor;
    }

    private final class EndpointFields {
        final EditText address;
        final EditText user;
        final EditText port;
        final EditText key;

        EndpointFields(LinearLayout fields, WorkspaceConnection.Endpoint endpoint) {
            address = field(fields, Ui.text("SSH 主机地址"), endpoint == null ? "" : endpoint.address);
            user = field(fields, Ui.text("SSH 用户名"), endpoint == null ? "" : endpoint.user);
            port = field(fields, Ui.text("SSH 端口"), endpoint == null ? "22" : Integer.toString(endpoint.port));
            port.setInputType(InputType.TYPE_CLASS_NUMBER);
            key = field(fields, Ui.text("已核验的主机公钥（类型 + Base64）"), endpoint == null ? "" : endpoint.key);
        }

        WorkspaceConnection.Endpoint value() {
            try {
                return new WorkspaceConnection.Endpoint(input(address), input(user), Integer.parseInt(input(port)), input(key));
            } catch (NumberFormatException invalid) {
                throw new IllegalArgumentException(Ui.text("请输入有效的 SSH 端口"));
            }
        }
    }

    private static String input(EditText input) { return input.getText().toString().trim(); }

    private void scanConnection() {
        try {
            startActivityForResult(new Intent(this, QrScanActivity.class), SCAN_CONNECTION);
        } catch (android.content.ActivityNotFoundException | SecurityException failure) {
            importError(Ui.text("暂时无法打开相机。可以在 Mac 端复制配置，再粘贴到手机。"));
        }
    }

    private void pasteConnection() {
        LinearLayout body = column();
        body.setPadding(dp(22), dp(8), dp(22), 0);
        add(body, text(Ui.text("在 Mac 的「手机扫码」窗口点击「复制配置」，将完整内容粘贴到这里。"), 14, MUTED), 6);
        EditText code = field(body, "VIBE-SSH-1:…", "");
        code.setSingleLine(false);
        code.setMaxLines(5);
        code.setFilters(new InputFilter[]{ new InputFilter.LengthFilter(ConnectionImport.MAX_LENGTH + 1) });
        code.setTypeface(Typeface.MONOSPACE);
        code.setTextSize(14);
        code.setSaveEnabled(false);
        new AlertDialog.Builder(this).setTitle(Ui.text("粘贴连接配置")).setView(body)
                .setNegativeButton(Ui.text("取消"), null)
                .setPositiveButton(Ui.text("预览"), (dialog, which) -> previewConnection(code.getText().toString())).show();
    }

    private void importError(String message) {
        new AlertDialog.Builder(this).setTitle(Ui.text("未导入连接")).setMessage(message)
                .setNegativeButton(Ui.text("关闭"), null)
                .setPositiveButton(Ui.text("粘贴配置"), (dialog, which) -> pasteConnection()).show();
    }

    private void showEndpoint(LinearLayout body, String title, WorkspaceConnection.Endpoint endpoint) {
        String host = endpoint.address.contains(":") ? "[" + endpoint.address + "]" : endpoint.address;
        add(body, heading(title, 15), 16);
        add(body, text(endpoint.user + "@" + host + ":" + endpoint.port, 16, INK), 4);
        TextView fingerprint = text(ConnectionImport.fingerprint(endpoint), 13, MUTED);
        fingerprint.setTypeface(Typeface.MONOSPACE);
        fingerprint.setTextIsSelectable(true);
        add(body, fingerprint, 4);
    }

    private void previewConnection(String payload) {
        final WorkspaceConnection.Route route;
        final ConnectionProfiles.Entry existing;
        final MacPairing pairing;
        try {
            String text = payload == null ? "" : payload.trim();
            pairing = text.startsWith(MacPairing.PREFIX) ? new MacPairing(text) : null;
            route = ConnectionImport.parse(pairing == null ? text : pairing.profile);
            existing = ConnectionProfiles.matchImport(profiles.entries, route);
        } catch (IllegalArgumentException failure) {
            importError(failure.getMessage());
            return;
        }
        ScrollView scroll = new ScrollView(this);
        LinearLayout body = column();
        body.setPadding(dp(22), dp(8), dp(22), dp(8));
        scroll.addView(body);
        add(body, heading(route.sshAlias, 17), 4);
        showEndpoint(body, Ui.text("目标 SSH 主机"), route.target);
        if (route.jump != null) showEndpoint(body, Ui.text("SSH 跳板"), route.jump);
        add(body, text(existing == null ? Ui.text("请与自己 Mac 上的地址和指纹核对。保存后可为此手机授权。")
                : Ui.text("此线路已保存为「") + existing.name + Ui.text("」，将保留原有设置。"), 14, MUTED), 16);
        AlertDialog.Builder preview = new AlertDialog.Builder(this).setTitle(existing == null ? Ui.text("确认添加连接") : Ui.text("连接已存在"))
                .setView(scroll).setNegativeButton(Ui.text("取消"), null);
        if (pairing == null) {
            preview.setPositiveButton(existing == null ? Ui.text("确认保存") : existing.shown ? Ui.text("查看授权") : Ui.text("在首页显示"),
                    (dialog, which) -> showEnrollment(saveImport(existing, route)));
        } else {
            add(body, text(Ui.text("授权请求会将本机 SSH 公钥发给同一局域网的 Mac（") + pairing.address
                    + Ui.text("），请在 Mac 核对后确认。")
                    + (route.jump == null ? Ui.text("授权成功后将尝试连接。") : Ui.text("跳板机需单独授权。")), 14, INK), 12);
            preview.setNeutralButton(Ui.text("仅保存"), (dialog, which) -> saveImport(existing, route));
            preview.setPositiveButton(existing == null ? Ui.text("保存并请求授权") : Ui.text("请求授权"),
                    (dialog, which) -> requestEnrollment(saveImport(existing, route), pairing));
        }
        preview.show();
    }

    private ConnectionProfiles.Entry saveImport(ConnectionProfiles.Entry entry, WorkspaceConnection.Route route) {
        if (entry == null) entry = profiles.save(null, route.label, route, "");
        else if (!entry.shown) {
            entry.shown = true;
            profiles.write();
        }
        if (settings != null) showSettings();
        else if (activePage == null) showSetup(null, false);
        return entry;
    }

    private void requestEnrollment(ConnectionProfiles.Entry entry, MacPairing pairing) {
        if (deviceKey == null) { showEnrollment(entry); return; }
        if (pendingPairing != null) pendingPairing.cancel();
        pendingPairing = pairing;
        AlertDialog waiting = new AlertDialog.Builder(this).setTitle(Ui.text("等待 Mac 确认"))
                .setMessage(Ui.text("正在向 Mac 发送手机公钥…"))
                .setNegativeButton(Ui.text("停止等待"), null).create();
        waiting.setCanceledOnTouchOutside(false);
        waiting.setOnDismissListener(dialog -> {
            if (pendingPairing == pairing) {
                pendingPairing = null;
                pairing.cancel();
            }
        });
        waiting.show();
        background.execute(() -> {
            int status;
            try {
                DeviceKey targetKey = deviceKey.forTarget(entry.route);
                status = pairing.send(targetKey, code -> runOnUiThread(() -> {
                    if (pendingPairing == pairing && waiting.isShowing()) {
                        waiting.setMessage(Ui.text("核对码    ") + code + Ui.text("\n\n请确认自己的 Mac 显示相同的核对码，再点击「授权目标机」。")
                                + Ui.text("\n\n手机公钥指纹\n") + targetKey.fingerprint());
                    }
                }));
            } catch (Exception failure) { status = -1; }
            final int result = status;
            runOnUiThread(() -> {
                if (isDestroyed() || pendingPairing != pairing || !waiting.isShowing()) return;
                pendingPairing = null;
                waiting.dismiss();
                if (result == 1 && entry.route.jump == null) {
                    if (pages.isEmpty() && canStartPairedConnection(entry)) {
                        if (settings != null) closeSettings();
                        connect(entry);
                    } else {
                        Toast.makeText(this, Ui.text("目标机已授权，可从连接列表打开。"), Toast.LENGTH_LONG).show();
                    }
                    return;
                }
                String message = result == 1 ? Ui.text("Mac 已确认目标机授权。")
                        : result == 0 ? Ui.text("Mac 已取消授权，连接配置已保留。")
                        : result == 2 ? Ui.text("目标机授权未完成，请在 Mac 上查看原因。")
                        : Ui.text("未收到 Mac 确认，配置已保留。请检查两端的局域网连接，重新扫码或手动授权。");
                showEnrollment(entry, message, result == 1);
            });
        });
    }

    private boolean canStartPairedConnection(ConnectionProfiles.Entry entry) {
        return bound && tunnel != null && !tunnel.isRunning(entry.id) && !isFinishing();
    }

    private void editConnection(ConnectionProfiles.Entry original) {
        WorkspaceConnection.Route saved = original == null ? null : original.route;
        ScrollView content = new ScrollView(this);
        LinearLayout fields = column();
        fields.setPadding(dp(20), dp(8), dp(20), dp(8));
        content.addView(fields);
        EditText name = field(fields, Ui.text("连接名称"), original == null ? "" : original.name);
        add(fields, heading(Ui.text("目标 SSH 主机"), 15), 10);
        EndpointFields endpoint = new EndpointFields(fields, saved == null ? null : saved.target);
        EditText alternate = field(fields, Ui.text("备用地址（可选）"), saved == null ? "" : saved.alternate);
        EditText alias = field(fields, Ui.text("电脑上的 SSH 别名（用于生成授权命令）"), saved == null ? "" : saved.sshAlias);
        Switch proxy = new Switch(this);
        proxy.setText(Ui.text("使用 SSH 跳板"));
        proxy.setChecked(saved != null && saved.jump != null);
        add(fields, proxy, 10);
        LinearLayout jumpFields = column();
        EndpointFields jump = new EndpointFields(jumpFields, saved == null ? null : saved.jump);
        add(fields, jumpFields, 0);
        jumpFields.setVisibility(proxy.isChecked() ? View.VISIBLE : View.GONE);
        proxy.setOnCheckedChangeListener((button, checked) -> jumpFields.setVisibility(checked ? View.VISIBLE : View.GONE));
        EditText path = field(fields, Ui.text("项目绝对路径（可选）"), original == null ? "" : original.path);
        TextView error = text("", 13, ERROR);
        add(fields, error, 8);
        AlertDialog.Builder dialog = new AlertDialog.Builder(this)
                .setTitle(original == null ? Ui.text("添加连接") : Ui.text("编辑连接"))
                .setView(content).setNegativeButton(Ui.text("取消"), null).setPositiveButton(Ui.text("保存"), null);
        if (original != null) dialog.setNeutralButton(Ui.text("删除"), (ignored, button) -> {
            profiles.entries.remove(original);
            profiles.write();
            showSettings();
        });
        AlertDialog editor = dialog.create();
        editor.show();
        editor.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(button -> {
            try {
                String label = input(name), cwd = input(path);
                if (label.length() > 44) throw new IllegalArgumentException(Ui.text("名称最多 44 个字符"));
                if (!cwd.isEmpty() && (!cwd.startsWith("/") || cwd.length() > 4096))
                    throw new IllegalArgumentException(Ui.text("请输入以 / 开头的项目绝对路径"));
                WorkspaceConnection.Endpoint server = endpoint.value();
                if (label.isEmpty()) label = server.address;
                WorkspaceConnection.Route route = new WorkspaceConnection.Route(label, server,
                        proxy.isChecked() ? jump.value() : null, input(alternate), input(alias));
                if (saved != null && saved.separateKey) route = route.withSeparateKey(true);
                profiles.save(original, label, route, cwd);
                editor.dismiss();
                showSettings();
            } catch (IllegalArgumentException invalid) {
                error.setText(invalid.getMessage());
            }
        });
    }

    private void selectUpdateSource() {
        if (updating) {
            Toast.makeText(this, Ui.text("请等当前更新操作结束"), Toast.LENGTH_SHORT).show();
            return;
        }
        List<ConnectionProfiles.Entry> options = new ArrayList<>(profiles.entries);
        String[] names = new String[options.size() + 1];
        names[0] = "GitHub Releases";
        for (int i = 0; i < options.size(); i++) names[i + 1] = options.get(i).name;
        new AlertDialog.Builder(this).setTitle(Ui.text("选择更新源")).setItems(names, (dialog, choice) -> {
            profiles.selectUpdateSource(choice == 0 ? null : options.get(choice - 1));
            readyToInstall = false;
            availableUpdate = null;
            pendingOffer = null;
            clearUpdateRow();
            updateMessage = "";
            showSettings();
        }).setNegativeButton(Ui.text("取消"), null).show();
    }

    private void releasePage() {
        if (releases != null) openPage(releases.page);
    }

    private void openPage(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (android.content.ActivityNotFoundException missing) {
            Toast.makeText(this, url, Toast.LENGTH_LONG).show();
        }
    }

    private void checkForUpdates(boolean manual) {
        ConnectionProfiles.Entry source = profiles.updateSource();
        if (updating || (source == null ? releases == null : deviceKey == null)) return;
        // onResume and asynchronous key initialization may both arrive on startup.
        if (!manual && (!resumed || autoChecked || !getPreferences(MODE_PRIVATE).getBoolean("auto-update", true))) return;
        autoChecked = true;
        updating = true;
        pendingOffer = null;
        updateMessage = Ui.text("正在从 ") + (source == null ? "GitHub Releases" : source.name) + Ui.text(" 检查更新…");
        renderUpdate();
        background.execute(() -> {
            try {
                AndroidUpdate found = source == null ? AndroidUpdate.github(releases, version, versionCode)
                        : AndroidUpdate.check(this, deviceKey, versionCode, source.route);
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    if (source != profiles.updateSource()) { finishUpdate(""); return; }
                    if (found == null || availableUpdate == null || !found.digest.equals(availableUpdate.digest)) {
                        readyToInstall = false;
                        clearUpdateRow();
                    }
                    availableUpdate = found;
                    finishUpdate(found == null ? Ui.text("已是最新版本") : Ui.text("可升级到 ") + found.name);
                    if (found != null && !readyToInstall) { pendingOffer = found; showUpdateOffer(); }
                });
            } catch (Exception failure) {
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    String message;
                    if (failure instanceof ReleaseFeed.Empty) message = Ui.text("暂无可用的发行版");
                    else if (failure instanceof ReleaseFeed.Incomplete) message = Ui.text("发行附件不完整");
                    else if (source != null) message = Ui.text("检查更新失败 · ") + ConnectionFailure.from(failure).message;
                    else message = Ui.text("检查更新失败，请重试或在设置中手动下载。");
                    finishUpdate(message);
                    if (!manual && resumed && !(failure instanceof ReleaseFeed.Empty))
                        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
                });
            }
        });
    }

    private void showUpdateOffer() {
        AndroidUpdate update = pendingOffer;
        if (update == null || !resumed || isFinishing() || isDestroyed()) return;
        pendingOffer = null;
        new AlertDialog.Builder(this).setTitle(Ui.text("发现新版本"))
                .setMessage(getString(R.string.app_name) + "\n" + version + " → " + update.name + " · "
                        + Formatter.formatShortFileSize(this, update.size))
                .setNegativeButton(Ui.text("稍后提醒"), null)
                .setPositiveButton(Ui.text("下载更新"), (dialog, which) -> {
                    if (update == availableUpdate) downloadUpdate();
                }).show();
    }

    private void clearUpdateRow() {
        if (updateRow != null) downloadRows.removeView(updateRow);
        updateRow = null;
    }

    private void downloadUpdate() {
        AndroidUpdate update = availableUpdate;
        if (update == null || (update.source != null && deviceKey == null) || updating) return;
        if (update.source != null && (profiles.updateSource() == null || profiles.updateSource().route != update.source)) {
            availableUpdate = null;
            readyToInstall = false;
            clearUpdateRow();
            checkForUpdates(true);
            return;
        }
        if (readyToInstall && AndroidUpdate.apk(this).isFile()) { offerInstall(); return; }
        updating = true;
        cancelUpdate = false;
        readyToInstall = false;
        updateMessage = Ui.text("正在下载 ") + update.name + "…";
        renderUpdate();
        clearUpdateRow();
        DownloadRow row = new DownloadRow(getString(R.string.app_name) + " " + update.name);
        updateRow = row.row;
        LinearLayout actions = new LinearLayout(this);
        Button hide = compactAction(Ui.text("收起"), false, () -> {});
        Button stop = compactAction(Ui.text("取消"), false, () -> cancelUpdate = true);
        hide.setOnClickListener(view -> {
            boolean collapsed = row.bar.getVisibility() == View.GONE;
            row.bar.setVisibility(collapsed ? View.VISIBLE : View.GONE);
            row.row.getChildAt(0).setVisibility(collapsed ? View.VISIBLE : View.GONE);
            row.row.getChildAt(1).setVisibility(collapsed ? View.VISIBLE : View.GONE);
            stop.setVisibility(collapsed ? View.VISIBLE : View.GONE);
            hide.setText(collapsed ? Ui.text("收起") : Ui.text("展开"));
        });
        actions.addView(hide);
        actions.addView(stop);
        add(row.row, actions, 2);
        background.execute(() -> {
            try {
                update.download(this, deviceKey, releases, count -> {
                    if (cancelUpdate || Thread.currentThread().isInterrupted()) throw new java.io.InterruptedIOException();
                    runOnUiThread(() -> {
                        if (updateRow == row.row && !cancelUpdate) {
                            String percent = " " + (count * 100 / update.size) + "%";
                            row.update(Ui.text("下载更新") + percent, count, update.size, true);
                            if (row.bar.getVisibility() == View.GONE) hide.setText(Ui.text("展开") + percent);
                        }
                    });
                });
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    row.status.removeCallbacks(row.waiting);
                    clearUpdateRow();
                    if (cancelUpdate || update != availableUpdate) { finishUpdate(""); return; }
                    readyToInstall = true;
                    finishUpdate(Ui.text("已验证安装包"));
                    updateRow = column();
                    add(updateRow, action(Ui.text("安装已下载的更新") + " · " + update.name, true, this::downloadUpdate), 0);
                    add(updateRow, compactAction(Ui.text("稍后提醒"), false, this::clearUpdateRow), 0);
                    downloadRows.addView(updateRow);
                });
            } catch (Exception failure) {
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    row.status.removeCallbacks(row.waiting);
                    clearUpdateRow();
                    finishUpdate(cancelUpdate ? "" : Ui.text("下载失败 · ") + detail(failure));
                    if (!cancelUpdate && update.source == null) {
                        updateRow = column();
                        add(updateRow, text(Ui.text("更新下载或验证失败"), 14, ERROR), 0);
                        add(updateRow, compactAction(Ui.text("手动下载"), false, this::releasePage), 0);
                        add(updateRow, compactAction(Ui.text("关闭"), false, this::clearUpdateRow), 0);
                        downloadRows.addView(updateRow);
                    }
                });
            }
        });
    }

    private void finishUpdate(String message) {
        updating = false;
        updateMessage = message;
        renderUpdate();
    }

    private void renderUpdate() {
        if (updateStatus == null) return;
        updateStatus.setText(updateMessage);
        updateStatus.setVisibility(updateMessage.isEmpty() ? View.GONE : View.VISIBLE);
        checkButton.setEnabled((profiles.updateSource() == null ? releases != null : deviceKey != null) && !updating);
        downloadButton.setVisibility(availableUpdate == null ? View.GONE : View.VISIBLE);
        downloadButton.setEnabled(!updating);
        downloadButton.setText(readyToInstall ? Ui.text("安装已下载的更新") : Ui.text("下载更新"));
    }

    private void offerInstall() {
        if (!AndroidUpdate.apk(this).isFile()) {
            readyToInstall = false;
            finishUpdate(Ui.text("安装包已清理，请重新下载"));
            return;
        }
        try {
            if (!getPackageManager().canRequestPackageInstalls()) {
                startActivityForResult(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())), INSTALL_PERMISSION);
                return;
            }
            Uri apk = UpdateFileProvider.uri(this);
            Intent install = new Intent(Intent.ACTION_INSTALL_PACKAGE).setData(apk)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            install.setClipData(ClipData.newRawUri("APK", apk));
            startActivity(install);
        } catch (android.content.ActivityNotFoundException missing) {
            finishUpdate(Ui.text("系统安装器不可用"));
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == SCAN_CONNECTION) {
            if (result == RESULT_OK && data != null) previewConnection(data.getStringExtra("qr"));
            else if (data != null && data.hasExtra("error")) importError(data.getStringExtra("error"));
            return;
        }
        if (request == CHOOSE_UPLOAD_FILES) {
            ValueCallback<Uri[]> callback = pendingUploadFiles;
            pendingUploadFiles = null;
            if (callback != null) {
                ClipData files = result == RESULT_OK && data != null ? data.getClipData() : null;
                if (files == null) callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
                else {
                    Uri[] selected = new Uri[files.getItemCount()];
                    for (int index = 0; index < selected.length; index++) selected[index] = files.getItemAt(index).getUri();
                    callback.onReceiveValue(selected);
                }
            }
            return;
        }
        if (request == SAVE_WORKSPACE_FILE) {
            Uri source = pendingFileDownload;
            pendingFileDownload = null;
            if (result == RESULT_OK && data != null && data.getData() != null) {
                Uri destination = data.getData();
                String cookie = source != null ? cookieFor(source) : null;
                DownloadRow row = new DownloadRow(source == null ? Ui.text("文件") : downloadName(source));
                background.execute(() -> saveWorkspaceFile(source, cookie, destination, row));
            }
            return;
        }
        if (request != INSTALL_PERMISSION || !readyToInstall) return;
        if (getPackageManager().canRequestPackageInstalls()) offerInstall();
        else finishUpdate(Ui.text("请允许 Vibe Anywhere 安装更新，再重试"));
    }

    private void copyPhoneKey() {
        if (deviceKey == null) Toast.makeText(this, Ui.text("手机密钥尚未就绪，请稍后重试"), Toast.LENGTH_SHORT).show();
        else copy(Ui.text("已复制手机 SSH 公钥"), deviceKey.authorizedKey());
    }

    private void showEnrollment(ConnectionProfiles.Entry profile) {
        showEnrollment(profile, "", false);
    }

    private void showEnrollment(ConnectionProfiles.Entry profile, String message, boolean authorized) {
        WorkspaceConnection.Route route = profile.route;
        ScrollView scroll = new ScrollView(this);
        LinearLayout body = column();
        body.setPadding(dp(22), dp(8), dp(22), dp(8));
        scroll.addView(body);
        if (!message.isEmpty()) add(body, text(message, 15, authorized ? BLUE : MUTED), 6);
        if (route.jump != null) {
            add(body, heading(Ui.text("跳板机 · ") + route.jump.address, 16), 14);
            add(body, text(Ui.text("请在跳板机自己的授权入口登记手机公钥。Mac 只处理目标机授权。"), 14, MUTED), 6);
            add(body, action(Ui.text("复制手机 SSH 公钥"), true, this::copyPhoneKey), 10);
        }
        add(body, text(route.separateKey ? Ui.text("目标机使用独立密钥") : Ui.text("目标机使用手机默认密钥"), 14, MUTED), 14);
        LinearLayout keyActions = column();
        add(body, keyActions, 6);
        if (!authorized) {
            add(body, heading(Ui.text("目标机 · ") + route.target.address, 16), 14);
            add(body, text(Ui.text("可重新扫描 Mac 上的配对码，或手动授权。")
                    + (route.sshAlias.isEmpty() ? Ui.text("登录目标账号后执行复制的命令。")
                    : Ui.text("在配置了「") + route.sshAlias + Ui.text("」的电脑上执行复制的命令。")), 14, MUTED), 6);
            add(body, action(Ui.text("复制目标授权命令"), false, () -> copyEnrollment(route)), 10);
        }
        if (route.jump != null) {
            LinearLayout advanced = column();
            advanced.setVisibility(View.GONE);
            add(body, action(Ui.text("高级 · 自管跳板机"), false, () ->
                    advanced.setVisibility(advanced.isShown() ? View.GONE : View.VISIBLE)), 12);
            add(body, advanced, 0);
            add(advanced, text(Ui.text("仅在管理员要求 authorized_keys 格式时使用。专用账号需允许本地 TCP 转发并禁用套接字转发。"), 13, MUTED), 6);
            add(advanced, action(Ui.text("复制受限跳板授权行"), false, () -> copyJumpRule(route)), 8);
        }
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle(profile.name + Ui.text(" · SSH 授权"))
                .setView(scroll).setNegativeButton(Ui.text("关闭"), null);
        if (authorized && pages.isEmpty() && canStartPairedConnection(profile)) {
            dialog.setPositiveButton(route.jump == null ? Ui.text("连接") : Ui.text("跳板已授权，连接"), (ignored, which) -> {
                if (settings != null) closeSettings();
                connect(profile);
            });
        }
        AlertDialog enrollment = dialog.show();
        add(keyActions, action(route.separateKey ? Ui.text("切回默认目标机密钥") : Ui.text("启用独立目标机密钥"), false, () -> {
            enrollment.dismiss();
            chooseTargetKey(profile);
        }), 0);
    }

    private void withTargetKey(WorkspaceConnection.Route route, java.util.function.Consumer<DeviceKey> action) {
        if (deviceKey == null) return;
        background.execute(() -> {
            try {
                DeviceKey key = deviceKey.forTarget(route);
                runOnUiThread(() -> {
                    if (!isDestroyed() && !isFinishing()) action.accept(key);
                });
            } catch (Exception failure) {
                runOnUiThread(() -> Toast.makeText(this, Ui.text("无法读取目标机密钥，请检查系统密钥库"), Toast.LENGTH_LONG).show());
            }
        });
    }

    private void chooseTargetKey(ConnectionProfiles.Entry profile) {
        WorkspaceConnection.Route route = profile.route.withSeparateKey(!profile.route.separateKey);
        withTargetKey(route, key -> {
            ScrollView scroll = new ScrollView(this);
            LinearLayout body = column();
            body.setPadding(dp(22), dp(10), dp(22), dp(8));
            scroll.addView(body);
            add(body, text(Ui.text("在 ") + profile.name + Ui.text(" 完成 Vibe 授权后再切换。只重连这条线路，跳板密钥保持不变。"), 15, INK), 0);
            add(body, text(key.fingerprint(), 13, MUTED), 12);
            TextView publicKey = text(key.authorizedKey(), 12, MUTED);
            publicKey.setTextIsSelectable(true);
            add(body, publicKey, 8);
            add(body, action(Ui.text("复制目标授权命令"), false, () -> copyEnrollment(route, key)), 12);
            new AlertDialog.Builder(this).setTitle(route.separateKey ? Ui.text("独立目标机密钥") : Ui.text("默认目标机密钥"))
                    .setView(scroll).setNegativeButton(Ui.text("取消"), null)
                    .setPositiveButton(Ui.text("已授权，切换并连接"), (dialog, which) -> {
                        if (profiles.find(profile.id) != profile || tunnel == null) return;
                        ConnectionProfiles.Entry updated = profiles.save(profile, profile.name, route, profile.path);
                        if (availableUpdate != null && availableUpdate.source == profile.route) availableUpdate = null;
                        tunnel.stopTunnel(profile.id, Ui.text("正在切换目标机密钥"), false);
                        if (settings != null) showSettings();
                        connect(updated);
                    }).show();
        });
    }

    private void copyEnrollment(WorkspaceConnection.Route route) {
        withTargetKey(route, key -> copyEnrollment(route, key));
    }

    private void copyEnrollment(WorkspaceConnection.Route route, DeviceKey key) {
        String authorize = "~/.vibe-anywhere/current/.venv/bin/python ~/.vibe-anywhere/current/device.py add";
        String command = "printf '%s\\n' '" + key.authorizedKey() + "' | ";
        if (!route.sshAlias.isEmpty()) command += "ssh -T -- " + route.sshAlias + " '" + authorize + "'";
        else command += authorize;
        copy(route.sshAlias.isEmpty() ? Ui.text("已复制，请在目标主机运行") : Ui.text("已复制目标授权命令"), command);
    }

    private void copyJumpRule(WorkspaceConnection.Route route) {
        if (deviceKey == null) return;
        String rule = "restrict,port-forwarding," + jumpPermission(route.target.address, route.target.port);
        if (!route.alternate.isEmpty() && !route.alternate.equals(route.target.address))
            rule += "," + jumpPermission(route.alternate, route.target.port);
        copy(Ui.text("已复制跳板授权行"),
                rule + ",command=\"/bin/false\" " + deviceKey.authorizedKey() + " vibe-anywhere-jump");
    }

    private static String jumpPermission(String host, int port) {
        String address = host.contains(":") ? "[" + host + "]" : host;
        return "permitopen=\"" + address + ":" + port + "\"";
    }

    private void copy(String label, String value) {
        ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        clipboard.setPrimaryClip(ClipData.newPlainText(label, value));
        Toast.makeText(this, label, Toast.LENGTH_SHORT).show();
    }

    private void connect(ConnectionProfiles.Entry profile) {
        if (tunnel != null && tunnel.isRunning(profile.id) && pages.containsKey(profile.id)) {
            showPage(pages.get(profile.id));
            return;
        }
        profiles.select(profile);
        openingHost = profile.id;
        if (activePage != null || settings != null)
            Toast.makeText(this, Ui.text("正在连接 ") + profile.name + "…", Toast.LENGTH_SHORT).show();
        startConnection(profile);
    }

    private void startConnection(ConnectionProfiles.Entry profile) {
        if (deviceKey == null || (tunnel != null && tunnel.isRunning(profile.id))) return;
        profileErrors.remove(profile.id);
        updateProfileStatus(profile.id);
        Button entry = connectionButtons.get(profile.id);
        if (entry != null) entry.setEnabled(false);
        setStatus(Ui.text("正在连接 ") + profile.name + "…", false);
        try {
            startForegroundService(new Intent(this, TunnelService.class).putExtra(TunnelService.ROUTE, profile.id));
        } catch (IllegalStateException | SecurityException failure) {
            if (profile.id.equals(openingHost)) openingHost = null;
            setStatus(Ui.text("系统未允许启动 SSH 连接，请回到前台后重试。"), true);
            updateKey();
        }
    }

    private void tunnelChanged(String profileId, WorkspaceConnection.Ready ready, String message,
                               boolean running, boolean error) {
        try {
            handleTunnelChange(profileId, ready, message, running, error);
        } finally {
            if (!running && profileId.equals(openingHost)) openingHost = null;
            updateHostButton(profileId);
            updateConnectionAction();
            updateProfileStatus(profileId);
        }
    }

    private void handleTunnelChange(String profileId, WorkspaceConnection.Ready ready, String message,
                                    boolean running, boolean error) {
        WorkspacePage page = pages.get(profileId);
        if (ready != null && tunnel != null && !tunnel.isReady(ready)) {
            if (page != null) setPageStatus(page, message);
            else if (pages.isEmpty()) setStatus(message, error);
            return;
        }
        if (ready != null) {
            profileErrors.remove(profileId);
            if (page == null) {
                page = createWorkspace(profileId, ready);
            } else if (page.ready != ready) {
                if (ready.origin.equals(page.origin)) {
                    page.ready = ready;
                    page.cookieName = ready.cookieName;
                    applyWorkspaceCookie(page, page.web, true);
                } else {
                    removePage(page, false);
                    page = createWorkspace(profileId, ready);
                }
            } else if (resumed && page.web != null && tunnel != null && tunnel.isReady(ready) &&
                    !TextUtils.equals(message, page.status)) {
                resumeWorkspace(page, page.web, page.loadFailed);
            }
            setPageStatus(page, message);
            requestConnectionNotification();
            return;
        }
        if (error && message != null && !message.isEmpty()) {
            profileErrors.put(profileId, message);
            ConnectionProfiles.Entry wanted = profiles.last();
            if (!running && resumed && activePage != null && wanted != null && wanted.id.equals(profileId))
                Toast.makeText(this, wanted.name + " · " + message, Toast.LENGTH_LONG).show();
        } else if (!running && message != null) {
            profileErrors.remove(profileId);
        }
        if (page != null && running) {
            rememberLocation(page);
            setPageStatus(page, message);
        } else if (page != null) {
            removePage(page, false);
            if (pages.isEmpty() && settings == null) showSetup(message, error);
        } else if (pages.isEmpty() || profileId.equals(openingHost)) {
            setStatus(message, error);
        }
    }

    private void showPage(WorkspacePage page) {
        if (page == null) return;
        ConnectionProfiles.Entry selected = profiles.find(page.profileId);
        if (selected != null) profiles.select(selected);
        displayPage(page);
    }

    private void displayPage(WorkspacePage page) {
        dismissSettings();
        activePage = page;
        applyWorkspaceTheme(page, getSharedPreferences("workspace-display", MODE_PRIVATE).getString("settings", ""));
        workspaceBars(page.dark, page.workspaceCanvas);
        browsingHosts = false;
        openingHost = null;
        screen.setVisibility(View.GONE);
        workspaceHost.setVisibility(View.VISIBLE);
        for (WorkspacePage item : pages.values()) {
            item.view.setVisibility(item == page ? View.VISIBLE : View.GONE);
        }
        if (tunnel != null) tunnel.setActiveProfile(page.profileId);
        if (page.pageLoaded) inspectService(page, true);
    }

    private final class TabsBridge {
        private final WorkspacePage page;

        TabsBridge(WorkspacePage page) { this.page = page; }

        @JavascriptInterface public void browserHTML(String markup) {
            if (markup == null || markup.length() > 32 * 1024 * 1024) return;
            runOnUiThread(() -> {
                if (!canOpenReport(page)) return;
                new AlertDialog.Builder(MainActivity.this)
                    .setTitle(Ui.text("用默认浏览器打开 HTML？"))
                    .setMessage(Ui.text("将打开临时副本，页面脚本可以访问网络。请只打开可信文件。"))
                    .setNegativeButton(Ui.text("取消"), null)
                    .setPositiveButton(Ui.text("打开"), (dialog, which) -> {
                        if (canOpenReport(page)) openReport(page, markup);
                    }).show();
            });
        }

        @JavascriptInterface public void interactiveHTML(String markup) {
            runOnUiThread(() -> previewHtml(page, markup));
        }

        @JavascriptInterface public void tabs(String message) {
            runOnUiThread(() -> {
                if (pages.get(page.profileId) == page) tabsMessage(page, message);
            });
        }

        // The WebView inherits the light host Activity even when Android is in night mode.
        @JavascriptInterface public boolean systemDark() { return systemNightMode(); }

        @JavascriptInterface public void displaySettings(String message) {
            runOnUiThread(() -> {
                if (pages.get(page.profileId) != page || message == null || message.length() > 64 * 1024) return;
                JSONObject payload;
                try { payload = new JSONObject(message); }
                catch (org.json.JSONException invalid) { return; }
                String action = payload.optString("action");
                if ("language".equals(action)) {
                    chooseLanguage(payload.optString("choice"));
                } else if ("set".equals(action)) {
                    getSharedPreferences("workspace-display", MODE_PRIVATE).edit()
                            .putString("settings", message).apply();
                    broadcastDisplaySettings(message);
                } else if ("request".equals(action)) {
                    sendLanguage(page);
                    String saved = getSharedPreferences("workspace-display", MODE_PRIVATE)
                            .getString("settings", "");
                    if (!saved.isEmpty()) applyDisplaySettings(page, saved);
                }
            });
        }

        @JavascriptInterface public void openFile(String message) {
            runOnUiThread(() -> {
                if (pages.get(page.profileId) != page || message == null || message.length() > 64 * 1024) return;
                JSONObject payload;
                try { payload = new JSONObject(message); }
                catch (org.json.JSONException invalid) { return; }
                String host = payload.optString("host");
                ConnectionProfiles.Entry profile = profiles.find(host);
                if (profile == null || payload.optString("path").isEmpty()) {
                    Toast.makeText(MainActivity.this, Ui.text("找不到要打开文件的主机"), Toast.LENGTH_SHORT).show();
                    return;
                }
                pendingFileOpenHost = host;
                pendingFileOpenPayload = message;
                if (pages.containsKey(host)) showPage(pages.get(host));
                else connect(profile);
                deliverPendingFileOpen();
            });
        }
    }

    private void applyDisplaySettings(WorkspacePage page, String payload) {
        if (page.web == null) return;
        page.web.evaluateJavascript("window.workspaceApplyDisplaySettings?.(" + JSONObject.quote(payload) + ")", null);
    }

    private boolean systemNightMode() {
        return (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
    }

    private void workspaceBars(boolean dark, int canvas) {
        root.setBackgroundColor(canvas);
        getWindow().setStatusBarColor(canvas);
        getWindow().setNavigationBarColor(canvas);
        int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        View decor = getWindow().getDecorView();
        int old = decor.getSystemUiVisibility();
        decor.setSystemUiVisibility(dark ? old & ~flags : old | flags);
    }

    private void applyWorkspaceTheme(WorkspacePage page, String payload) {
        JSONObject theme;
        try { theme = new JSONObject(payload).optJSONObject("theme"); }
        catch (org.json.JSONException invalid) { return; }
        String mode = theme == null ? "light" : theme.optString("mode");
        boolean dark = "dark".equals(mode) || ("system".equals(mode) && systemNightMode());
        int paper = 0xff272727, canvas = 0xff292929;
        if (!dark) {
            String shade = theme == null ? "" : theme.optString("lightShade");
            switch (shade) {
                case "white": paper = WHITE; canvas = 0xffeff2f6; break;
                case "gray": paper = 0xffeff1f3; canvas = 0xffdfe3e7; break;
                case "ivory": paper = 0xfffffaf0; canvas = 0xffeee9df; break;
                default: paper = 0xfffafbfc; canvas = 0xffebeff3;
            }
        }
        if (page.dark == dark && page.workspacePaper == paper) return;
        page.dark = dark;
        page.workspacePaper = paper;
        page.workspaceCanvas = canvas;
        int muted = dark ? 0xffb0b0b0 : MUTED;
        page.top.setBackgroundColor(paper);
        page.divider.setBackgroundColor(dark ? 0xff404040 : BORDER);
        page.hostName.setTextColor(dark ? 0xffdedede : INK);
        page.hostChevron.setImageTintList(ColorStateList.valueOf(muted));
        page.hostPill.setBackground(new android.graphics.drawable.RippleDrawable(
                ColorStateList.valueOf(0x248899aa), rounded(dark ? 0xff353535 : canvas, 10, 0), null));
        for (int i = 0; i < page.top.getChildCount(); i++) {
            View child = page.top.getChildAt(i);
            if (child instanceof ImageButton) ((ImageButton) child).setImageTintList(ColorStateList.valueOf(muted));
        }
        page.web.setBackgroundColor(canvas);
        if (activePage == page && settings == null) workspaceBars(dark, canvas);
    }

    private void broadcastDisplaySettings(String payload) {
        for (WorkspacePage page : pages.values()) {
            applyWorkspaceTheme(page, payload);
            applyDisplaySettings(page, payload);
        }
    }

    private void deliverPendingFileOpen() {
        if (pendingFileOpenHost == null || pendingFileOpenPayload == null) return;
        WorkspacePage page = pages.get(pendingFileOpenHost);
        if (page == null || page.web == null || !page.pageLoaded) return;
        String payload = pendingFileOpenPayload;
        pendingFileOpenHost = null;
        pendingFileOpenPayload = null;
        page.web.evaluateJavascript("window.workspaceOpenFileFromNative?.(JSON.parse("
                + JSONObject.quote(payload) + "))", null);
    }

    // Reports run in a disposable WebView without the workspace bridge or a network origin.
    private boolean canOpenReport(WorkspacePage page) {
        return !isFinishing() && !isDestroyed() && page == activePage && page.web != null
                && page.origin != null && page.web.getUrl() != null && sameOrigin(Uri.parse(page.web.getUrl()), page.origin);
    }

    private void openReport(WorkspacePage page, String markup) {
        background.execute(() -> {
            byte[] html = markup.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            try (BrowserReport report = new BrowserReport()) {
                runOnUiThread(() -> {
                    if (!canOpenReport(page)) { report.close(); return; }
                    new android.os.Handler(getMainLooper()).postDelayed(report::close, 30000);
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(report.url())).addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (RuntimeException error) {
                        report.close();
                        Toast.makeText(this, Ui.text("无法打开浏览器"), Toast.LENGTH_LONG).show();
                    }
                });
                report.serve(html);
            } catch (java.io.IOException error) {
                runOnUiThread(() -> {
                    if (canOpenReport(page) && hasWindowFocus())
                        Toast.makeText(this, Ui.text("无法打开浏览器"), Toast.LENGTH_LONG).show();
                });
            }
        });
    }

    private void previewHtml(WorkspacePage page, String markup) {
        if (isFinishing() || isDestroyed() || activePage != page || page.web == null
                || page.report != null || markup == null || markup.length() > 32 * 1024 * 1024) return;
        android.app.Dialog dialog = new android.app.Dialog(this, android.R.style.Theme_Material_Light_NoActionBar);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.addView(toolbarAction("关闭动态预览", R.drawable.ic_back, dialog::dismiss),
                new LinearLayout.LayoutParams(dp(48), dp(48)));
        top.addView(text(Ui.text("HTML 动态预览 · 离线"), 16, INK));
        layout.addView(top);
        WebView report = new WebView(this);
        WebSettings settings = report.getSettings();
        settings.setBlockNetworkLoads(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setJavaScriptEnabled(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        report.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }

            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                dialog.dismiss();
                return true;
            }
        });
        layout.addView(report, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        dialog.setContentView(layout);
        page.report = dialog;
        dialog.setOnDismissListener(ignored -> {
            page.report = null;
            layout.removeView(report);
            report.destroy();
        });
        dialog.show();
        report.loadDataWithBaseURL(null, markup, "text/html", "UTF-8", null);
    }

    private void tabsMessage(WorkspacePage page, String text) {
        JSONObject payload;
        try {
            payload = new JSONObject(text);
        } catch (org.json.JSONException invalid) {
            return;
        }
        String action = payload.optString("action");
        if ("sync".equals(action)) {
            String host = payload.optString("host");
            if (!page.profileId.equals(host)) return;
            page.hostKey = host;
            String label = payload.optString("hostLabel");
            if (!label.isEmpty()) {
                page.hostLabel = label;
                updateHostPill(page);
            }
            JSONArray tabs = payload.optJSONArray("tabs");
            page.tabs = tabs == null ? new JSONArray() : tabs;
            boolean pinned = payload.optBoolean("pinned", false);
            if (pinned != page.pinned) {
                page.pinned = pinned;
                SharedPreferences prefs = getSharedPreferences("workspace-connection", MODE_PRIVATE);
                Set<String> profiles = new LinkedHashSet<>(prefs.getStringSet(PINNED_PROFILES, Collections.emptySet()));
                if (pinned) profiles.add(page.profileId);
                else profiles.remove(page.profileId);
                prefs.edit().putStringSet(PINNED_PROFILES, profiles).apply();
            }
            broadcastTabs();
            return;
        }
        String host = payload.optString("host");
        String key = payload.optString("key");
        WorkspacePage target = null;
        for (WorkspacePage item : pages.values()) {
            if (host.equals(item.hostKey)) target = item;
        }
        if (target == null || target.web == null || key.isEmpty()) return;
        if ("activate".equals(action)) {
            showPage(target);
            runScript(target.web, "window.workspaceActivateTab?.", key);
        } else if ("close".equals(action)) {
            runScript(target.web, "window.workspaceCloseTab?.", key);
        } else if ("pin".equals(action)) {
            runScript(target.web, "window.workspaceTogglePin?.", key);
        }
    }

    private static void runScript(WebView browser, String function, String key) {
        browser.evaluateJavascript(function + "(" + JSONObject.quote(key) + ")", null);
    }

    private void setPageStatus(WorkspacePage page, String message) {
        if (page == null) return;
        page.status = message == null ? "" : message;
        updateHostPill(page);
    }

    private static String pageHostName(WorkspacePage page) {
        return page == null || page.hostLabel == null || page.hostLabel.isEmpty() ? Ui.text("SSH 主机") : page.hostLabel;
    }

    private void updateHostPill(WorkspacePage page) {
        if (page == null || page.hostName == null || page.hostDot == null || page.hostPill == null) return;
        String name = pageHostName(page);
        String status = page.status == null ? "" : page.status;
        String summary = name;
        if (!status.isEmpty() && !status.startsWith(Ui.text("SSH 已连接 · "))) {
            String shortStatus = status.length() > 14 ? status.substring(0, 14) + "…" : status;
            summary = name + " · " + shortStatus;
        }
        page.hostName.setText(summary);
        int color = 0xff8996aa;
        if (status.startsWith(Ui.text("SSH 已连接 · "))) color = 0xff25825d;
        else if (Ui.isFailure(status)) color = ERROR;
        else if (!status.isEmpty()) color = 0xffc48727;
        GradientDrawable dot = new GradientDrawable();
        dot.setShape(GradientDrawable.OVAL);
        dot.setColor(color);
        page.hostDot.setBackground(dot);
        page.hostPill.setContentDescription(summary + (Ui.english ? ", " : "，") + (status.isEmpty() ? Ui.text("连接状态未知") : status)
                + Ui.text("，点击切换主机或查看连接"));
    }

    private void workspaceBack(WorkspacePage page) {
        if (page != activePage) return;
        if (page.web == null) {
            returnToHosts(page);
            return;
        }
        page.web.evaluateJavascript("window.workspaceBack ? window.workspaceBack() : false", handled -> {
            if (!"true".equals(handled)) returnToHosts(page);
        });
    }

    private void returnToHosts(WorkspacePage page) {
        // The asynchronous WebView response may arrive after switching hosts or opening settings.
        if (isDestroyed() || isFinishing() || settings != null || page != activePage) return;
        browsingHosts = true;
        openingHost = null;
        activePage = null;
        page.view.setVisibility(View.GONE);
        showSetup(null, false);
    }

    private void invokeWorkspaceAction(WorkspacePage page, String function) {
        if (page == null || page.web == null) return;
        page.web.evaluateJavascript("if (typeof window." + function + " === 'function') window." + function + "();", null);
    }

    private void showHostMenu(WorkspacePage page) {
        if (page == null) return;
        ScrollView scroll = new ScrollView(this);
        LinearLayout list = column();
        list.setPadding(dp(16), dp(6), dp(16), dp(6));
        scroll.addView(list);
        AlertDialog picker = new AlertDialog.Builder(this).setTitle(Ui.text("切换 SSH 主机"))
                .setView(scroll).setNegativeButton(Ui.text("关闭"), null)
                .setNeutralButton(Ui.text("管理连接"), (dialog, which) -> showSettings()).create();
        for (ConnectionProfiles.Entry profile : profiles.entries) {
            LinearLayout row = new LinearLayout(this);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setMinimumHeight(dp(64));
            row.setPadding(dp(12), dp(10), dp(12), dp(10));
            LinearLayout labels = column();
            TextView name = heading(profile.name, 16);
            TextView detail = text("", 13, MUTED);
            labels.addView(name);
            labels.addView(detail);
            row.addView(labels, new LinearLayout.LayoutParams(0, -2, 1));
            TextView action = text("", 14, BLUE);
            action.setPadding(dp(10), 0, 0, 0);
            row.addView(action);
            Runnable refresh = () -> {
                WorkspacePage open = pages.get(profile.id);
                boolean selected = open != null && open == activePage;
                boolean running = tunnel != null && tunnel.isRunning(profile.id);
                boolean ready = open != null && tunnel != null && tunnel.isReady(open.ready);
                String error = profileErrors.get(profile.id);
                detail.setText(ready ? Ui.text("已连接") : running ? tunnel.status(profile.id) :
                        error != null ? error : Ui.text("已断开") + " · " + profile.description());
                detail.setTextColor(ready ? 0xff197350 : running ? 0xff946000 : error != null ? ERROR : MUTED);
                action.setText(selected ? Ui.text("✓ 当前") : open != null ? Ui.text("切换") :
                        running ? Ui.text("连接中") : error != null ? Ui.text("重试") : Ui.text("连接"));
                row.setBackground(new android.graphics.drawable.RippleDrawable(
                        ColorStateList.valueOf(0x163159cc), rounded(selected ? 0xffedf3ff : WHITE, 12,
                        selected ? BLUE : BORDER), null));
            };
            hostRows.put(profile.id, refresh);
            refresh.run();
            row.setOnClickListener(v -> {
                picker.dismiss();
                connect(profile);
            });
            add(list, row, 8);
        }
        picker.setOnDismissListener(dialog -> hostRows.clear());
        picker.show();
    }

    private WorkspaceConnection serviceConnection(WorkspacePage page) {
        return tunnel == null || pages.get(page.profileId) != page || isFinishing() || isDestroyed()
                ? null : tunnel.workspaceConnection(page.profileId, page.ready);
    }

    private void inspectService(WorkspacePage page, boolean automatic) {
        if (page.changingService || page.checkingService || (automatic && page.checkedService)) return;
        WorkspaceConnection ssh = serviceConnection(page);
        if (ssh == null) {
            if (!automatic) Toast.makeText(this, Ui.text("正在重新连接 SSH…"), Toast.LENGTH_SHORT).show();
            return;
        }
        page.checkedService = page.checkingService = true;
        if (!automatic) Toast.makeText(this, Ui.text("正在查询工作台版本…"), Toast.LENGTH_SHORT).show();
        background.execute(() -> {
            try {
                JSONObject info = ssh.workspaceInfo();
                String current = info.getString("current"), previous = info.getString("previous");
                String token = info.getString("token");
                boolean needsDesktop = info.optBoolean("legacy") && current.startsWith("0.2.") && version.contains("-rc.");
                boolean newer = !needsDesktop && ReleaseFeed.canUpgrade(current, version);
                runOnUiThread(() -> {
                    page.checkingService = false;
                    if (activePage != page || serviceConnection(page) != ssh || page.changingService
                            || !resumed || (automatic && !newer)) return;
                    String warning = Ui.text("工作台会重启，所有已连接的设备都会短暂断开。请先保存修改。");
                    String source = releases == null ? Ui.text("更新信息无效") : Ui.text(bundledWorkspace
                            ? "将通过 SSH 安装 App 内置的签名工作台包。" : "将从 GitHub 下载同版本的签名工作台包。");
                    AlertDialog.Builder dialog = new AlertDialog.Builder(this)
                            .setTitle(Ui.text("远程工作台") + " · " + pageHostName(page))
                            .setMessage(Ui.text("远端工作台版本") + "   " + current + "\n" + Ui.text("本机 App 版本")
                                    + "   " + version + "\n\n" + Ui.text("仅更改 Linux 远端工作台，本机 App 版本保持不变。")
                                    + (newer ? "\n" + source : "")
                                    + "\n" + (needsDesktop ? Ui.text("此工作台不支持从手机安装 RC。请先用同版 Mac 或 Windows 客户端升级一次。")
                                            : newer ? warning : Ui.text("无需升级工作台。")))
                            .setNegativeButton(Ui.text("关闭"), null);
                    if (newer && releases != null) dialog.setPositiveButton(Ui.text("更新并重连"),
                            (d, i) -> changeService(page, ssh, token, version, false));
                    if (!previous.isEmpty()) dialog.setNeutralButton(Ui.text("回退工作台"), (d, i) ->
                            new AlertDialog.Builder(this).setTitle(Ui.text("回退工作台") + " · " + previous)
                                    .setMessage(warning + "\n" + Ui.text("回退到旧版后，可能需要电脑才能再次升级。"))
                                    .setNegativeButton(Ui.text("取消"), null)
                                    .setPositiveButton(Ui.text("回退工作台"),
                                            (di, ix) -> changeService(page, ssh, token, previous, true)).show());
                    dialog.show();
                });
            } catch (Exception error) {
                String detail = Ui.text("无法查询工作台版本。请检查 SSH 连接。若远端为 0.2.x，请先用同版电脑端升级到 RC。");
                runOnUiThread(() -> {
                    page.checkingService = false;
                    if (automatic || !resumed || activePage != page || serviceConnection(page) != ssh) return;
                    new AlertDialog.Builder(this).setTitle(Ui.text("远程工作台") + " · " + pageHostName(page))
                            .setMessage(Ui.text("本机 App 版本") + "   " + version + "\n" + detail)
                            .setPositiveButton(Ui.text("关闭"), null).show();
                });
            }
        });
    }

    private void changeService(WorkspacePage page, WorkspaceConnection ssh, String token, String target, boolean rollback) {
        if (serviceConnection(page) != ssh || page.changingService || page.web == null) return;
        page.changingService = true;
        WebView browser = page.web;
        // A normal checkpoint may discard a large editor buffer. Require a refresh-safe one before any change.
        int check = ++page.serviceCheckId;
        Runnable timedOut = () -> {
            if (check != page.serviceCheckId) return;
            page.serviceCheckId++;
            page.changingService = false;
            if (!isDestroyed()) Toast.makeText(this, Ui.text("草稿未能完整保存。请先保存编辑内容，再更新或回退远端工作台。"), Toast.LENGTH_LONG).show();
        };
        browser.postDelayed(timedOut, 5000);
        browser.evaluateJavascript(REFRESH_SNAPSHOT, value -> {
            browser.removeCallbacks(timedOut);
            if (check != page.serviceCheckId) return;
            if (!page.changingService || page.web != browser || serviceConnection(page) != ssh || activePage != page || !resumed) {
                page.changingService = false;
                return;
            }
            if (!saveCheckpoint(page, value)) { timedOut.run(); return; }
            applyServiceChange(page, ssh, token, target, rollback);
        });
    }

    private boolean saveCheckpoint(WorkspacePage page, String value) {
        if (value == null || value.length() > TunnelService.SNAPSHOT_LIMIT || !value.startsWith("{")) return false;
        try {
            if (new JSONObject(value).optString("host").isEmpty()) return false;
            tunnel.saveSnapshot(page.profileId, tunnel.lifetime(page.profileId), value);
            return value.equals(tunnel.snapshot(page.profileId));
        } catch (org.json.JSONException ignored) { return false; }
    }

    private void applyServiceChange(WorkspacePage page, WorkspaceConnection ssh, String token, String target, boolean rollback) {
        AlertDialog progress = new AlertDialog.Builder(this).setTitle(Ui.text("远程工作台") + " · " + pageHostName(page))
                .setMessage(Ui.text(rollback ? "回退工作台" : bundledWorkspace ? "正在验证内置工作台包…" : "正在下载并验证工作台…"))
                .setCancelable(false).show();
        background.execute(() -> {
            String failure = null;
            boolean sent = false;
            try {
                byte[] data = rollback ? null : releases.workspace(target, bundledWorkspace ? getAssets()::open : null);
                if (!rollback) runOnUiThread(() -> progress.setMessage(Ui.text("正在通过 SSH 安装工作台…")));
                sent = true;
                boolean accepted;
                try {
                    accepted = ssh.workspaceCommand(rollback ? "rollback" : "upgrade", target, token, data).getBoolean("ok");
                } catch (Exception lostReply) {
                    // Never replay a mutation. Its reply may be lost during the restart.
                    accepted = false;
                }
                String installed = ssh.workspaceInfo().getString("current");
                if (!target.equals(installed)) {
                    failure = Ui.text("远端工作台版本") + "   " + installed + "\n" +
                            Ui.text(accepted ? "远端版本未切换到目标版本，请重新核对。"
                                    : rollback ? "回退失败。请重新查询可回退版本。"
                                    : "远端安装失败。请重新查询版本，并检查服务器的 OpenSSL 3 和磁盘空间。");
                }
            } catch (Exception error) {
                if (sent) {
                    failure = Ui.text("无法确认安装后的版本。请重新连接并核对远端工作台版本。");
                } else if (error instanceof ReleaseFeed.NotFound) {
                    failure = Ui.text("GitHub 上未找到此版本的工作台包。请等发布后再试，或用同版电脑端升级。");
                } else if (bundledWorkspace || !(error instanceof IOException) || error instanceof ReleaseFeed.Invalid) {
                    failure = Ui.text("工作台包读取或校验失败。请使用可信的完整安装包。");
                } else {
                    failure = Ui.text("无法从 GitHub 下载工作台包。请检查网络后重试，或用电脑端升级。");
                }
            }
            String problem = failure;
            boolean requested = sent;
            runOnUiThread(() -> {
                page.changingService = false;
                if (isDestroyed()) return;
                progress.dismiss();
                if (pages.get(page.profileId) != page || tunnel == null) return;
                if (problem == null) {
                    capturePage(page, true);
                    Toast.makeText(this, pageHostName(page) + " · " + Ui.text("远端工作台版本") + " " + target, Toast.LENGTH_LONG).show();
                } else if (resumed) {
                    new AlertDialog.Builder(this).setTitle(Ui.text("远程工作台") + " · " + pageHostName(page))
                            .setMessage(Ui.text("目标版本") + "   " + target + "\n\n" + problem
                                    + (requested ? "" : "\n" + Ui.text("尚未向远端发送安装请求。")))
                            .setPositiveButton(Ui.text("关闭"), null).show();
                }
                if (requested) tunnel.requestCheck(page.profileId);
            });
        });
    }

    private void showMoreMenu(WorkspacePage page) {
        if (page == null) return;
        new AlertDialog.Builder(this)
                .setTitle(Ui.text("更多"))
                .setItems(new String[]{Ui.text("显示与输入设置"), Ui.text("连接详情"), Ui.text("远程工作台"), Ui.text("连接与更新设置"), Ui.text("断开当前 SSH")}, (dialog, which) -> {
                    if (which == 0) invokeWorkspaceAction(page, "workspaceOpenDisplaySettings");
                    else if (which == 1) showConnectionInfo(page);
                    else if (which == 2) inspectService(page, false);
                    else if (which == 3) showSettings();
                    else confirmDisconnect(page);
                })
                .setNegativeButton(Ui.text("关闭"), null)
                .show();
    }

    private void confirmDisconnect(WorkspacePage page) {
        if (page == null) return;
        new AlertDialog.Builder(this)
                .setTitle(Ui.text("断开 SSH"))
                .setMessage(Ui.text("断开 ") + pageHostName(page) + Ui.text("？当前工作台页面会关闭。"))
                .setPositiveButton(Ui.text("断开"), (dialog, which) -> {
                    rememberLocation(page);
                    if (tunnel != null) tunnel.stopTunnel(page.profileId, Ui.text("SSH 已断开"), false);
                })
                .setNegativeButton(Ui.text("取消"), null)
                .show();
    }

    // Share the open session tabs of every connected host with the other hosts.
    private void broadcastTabs() {
        JSONArray all = new JSONArray();
        for (WorkspacePage page : pages.values()) {
            String host = page.hostKey == null ? page.profileId : page.hostKey;
            for (int index = 0; index < page.tabs.length(); index++) {
                JSONObject tab = page.tabs.optJSONObject(index);
                if (tab == null) continue;
                try {
                    JSONObject entry = new JSONObject(tab.toString());
                    entry.put("host", host);
                    entry.put("hostLabel", page.hostLabel);
                    all.put(entry);
                } catch (org.json.JSONException ignored) {}
            }
        }
        for (WorkspacePage page : pages.values()) {
            if (page.web == null) continue;
            String host = page.hostKey == null ? page.profileId : page.hostKey;
            JSONArray foreign = new JSONArray();
            for (int index = 0; index < all.length(); index++) {
                JSONObject entry = all.optJSONObject(index);
                if (entry != null && !host.equals(entry.optString("host"))) foreign.put(entry);
            }
            page.web.evaluateJavascript("window.workspaceForeignTabs?.("
                    + foreign.toString().replace(" ", "\\u2028").replace(" ", "\\u2029") + ")", null);
        }
    }

    @SuppressWarnings("SetJavaScriptEnabled")
    private WorkspacePage createWorkspace(String profileId, WorkspaceConnection.Ready ready) {
        ConnectionProfiles.Entry profile = profiles.find(profileId);
        String origin = ready.origin;
        LinearLayout view = column();
        LinearLayout top = new LinearLayout(this);
        top.setGravity(Gravity.CENTER_VERTICAL);
        top.setBackgroundColor(WHITE);
        top.setPadding(dp(4), dp(2), dp(4), dp(2));
        view.addView(top);
        WorkspacePage page = new WorkspacePage(profileId, view);
        page.ready = ready;
        page.origin = origin;
        page.cookieName = ready.cookieName;
        page.hostKey = profileId;
        page.hostLabel = profile == null ? ready.route.label : profile.name;
        page.status = Ui.text("SSH 已连接 · ") + ready.route.label;

        top.addView(toolbarAction("返回", R.drawable.ic_back, () -> workspaceBack(page)),
                new LinearLayout.LayoutParams(dp(44), dp(44)));

        LinearLayout hostPill = new LinearLayout(this);
        hostPill.setOrientation(LinearLayout.HORIZONTAL);
        hostPill.setGravity(Gravity.CENTER_VERTICAL);
        hostPill.setMinimumHeight(dp(40));
        hostPill.setPadding(dp(8), 0, dp(6), 0);
        hostPill.setBackground(new android.graphics.drawable.RippleDrawable(
                ColorStateList.valueOf(0x163159cc), rounded(0xfff3f6fa, 10, 0), null));
        View hostDot = new View(this);
        LinearLayout.LayoutParams dotSize = new LinearLayout.LayoutParams(dp(7), dp(7));
        dotSize.rightMargin = dp(6);
        hostPill.addView(hostDot, dotSize);
        TextView hostName = text(pageHostName(page), 14, INK);
        hostName.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        hostName.setAutoSizeTextTypeUniformWithConfiguration(12, 14, 1, android.util.TypedValue.COMPLEX_UNIT_SP);
        hostName.setSingleLine(true);
        hostName.setEllipsize(TextUtils.TruncateAt.END);
        hostName.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        hostName.setGravity(Gravity.CENTER_VERTICAL);
        hostPill.addView(hostName, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1));
        hostPill.setTooltipText(Ui.text("切换 SSH 主机"));
        android.widget.ImageView hostChevron = new android.widget.ImageView(this);
        hostChevron.setImageResource(R.drawable.ic_back);
        hostChevron.setRotation(-90);
        hostChevron.setImageTintList(ColorStateList.valueOf(MUTED));
        hostChevron.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        hostPill.addView(hostChevron, new LinearLayout.LayoutParams(dp(18), dp(18)));
        LinearLayout.LayoutParams pillSize = new LinearLayout.LayoutParams(0, dp(40), 1);
        pillSize.leftMargin = dp(2);
        pillSize.rightMargin = dp(4);
        top.addView(hostPill, pillSize);
        page.top = top;
        page.hostChevron = hostChevron;
        page.hostPill = hostPill;
        page.hostName = hostName;
        page.hostDot = hostDot;
        hostPill.setOnClickListener(v -> showHostMenu(page));
        updateHostPill(page);

        top.addView(toolbarAction("浏览文件", R.drawable.ic_folder, () -> invokeWorkspaceAction(page, "workspaceToggleFiles")),
                new LinearLayout.LayoutParams(dp(44), dp(44)));
        top.addView(toolbarAction("刷新", R.drawable.ic_refresh, () -> {
            if (tunnel == null || page.web == null) return;
            page.pageRetries = 0;
            if (tunnel.isReady(page.ready)) capturePage(page, true);
            else tunnel.requestCheck(profileId);
        }), new LinearLayout.LayoutParams(dp(44), dp(44)));
        top.addView(toolbarAction("更多", R.drawable.ic_more, () -> showMoreMenu(page)),
                new LinearLayout.LayoutParams(dp(44), dp(44)));
        View divider = new View(this);
        page.divider = divider;
        divider.setBackgroundColor(BORDER);
        view.addView(divider, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));

        WebView browser = new WebView(this);
        page.web = browser;
        browser.setBackgroundColor(CANVAS);
        WebSettings settings = browser.getSettings();
        // Keep pinches inside the image/PDF viewers. The HTML report has its own WebView.
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptThirdPartyCookies(browser, false);
        browser.addJavascriptInterface(new TabsBridge(page), "workspaceNative");
        browser.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                                       FileChooserParams chooser) {
                if (view != page.web || pendingUploadFiles != null) {
                    callback.onReceiveValue(null);
                    return true;
                }
                try {
                    pendingUploadFiles = callback;
                    startActivityForResult(chooser.createIntent(), CHOOSE_UPLOAD_FILES);
                } catch (android.content.ActivityNotFoundException failure) {
                    pendingUploadFiles = null;
                    callback.onReceiveValue(null);
                    Toast.makeText(MainActivity.this, Ui.text("系统文件选择器不可用"), Toast.LENGTH_SHORT).show();
                }
                return true;
            }
        });
        browser.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                if (!request.isForMainFrame() && "about:srcdoc".equals(target.toString())) return false;
                if (page.origin != null && sameOrigin(target, page.origin)) {
                    if (!"/api/file-download".equals(target.getPath())) return false;
                    if (page.web == view && request.isForMainFrame() && request.hasGesture() && !request.isRedirect())
                        offerWorkspaceDownload(target);
                    return true;
                }
                String scheme = target.getScheme();
                if (page.web == view && request.isForMainFrame() && request.hasGesture() && !request.isRedirect()
                        && target.getHost() != null
                        && ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, target).addCategory(Intent.CATEGORY_BROWSABLE));
                    } catch (android.content.ActivityNotFoundException failure) {
                        Toast.makeText(MainActivity.this, Ui.text("找不到可以打开网页的浏览器"), Toast.LENGTH_SHORT).show();
                    }
                }
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                if (!request.isForMainFrame() && "about:srcdoc".equals(target.toString())) return null;
                if (page.origin != null && sameOrigin(target, page.origin)) return null;
                if (!request.isForMainFrame() && "https".equalsIgnoreCase(target.getScheme())
                        && request.getRequestHeaders().entrySet().stream().anyMatch(header ->
                            "accept".equalsIgnoreCase(header.getKey()) && header.getValue().startsWith("image/"))) {
                    return null;
                }
                return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", null,
                        new ByteArrayInputStream(new byte[0]));
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (!request.isForMainFrame() || view != page.web) return;
                page.loadFailed = true;
                setPageStatus(page, Ui.text("工作台加载失败，可点刷新"));
                if (page.pageRetries++ < 2) view.postDelayed(() -> {
                    if (page.web == view && page.loadFailed && tunnel != null) tunnel.requestCheck(page.profileId);
                }, 1500L * page.pageRetries);
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (view != page.web || page.loadFailed || url == null || page.origin == null
                        || !sameOrigin(Uri.parse(url), page.origin)) return;
                page.pageRetries = 0;
                if (page == activePage) inspectService(page, true);
                if (page.pageLoaded) page.pageReloads++;
                else page.pageLoaded = true;
                broadcastTabs();
                deliverPendingFileOpen();
                if (!page.restoringPage || tunnel == null) return;
                String snapshot = tunnel.snapshot(page.profileId);
                page.restoringPage = false;
                if (snapshot != null) {
                    view.evaluateJavascript("void window.workspaceRestore?.(JSON.parse("
                            + JSONObject.quote(snapshot) + ")).catch(console.error)", null);
                }
            }

            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                if (view == page.web) {
                    removePage(page, true);
                    if (pages.isEmpty() && settings == null && !browsingHosts) showSetup(Ui.text("正在恢复工作台…"), false);
                    if (tunnel != null) tunnel.observe(MainActivity.this::tunnelChanged);
                }
                return true;
            }
        });
        page.view.addView(browser, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        pages.put(profileId, page);
        workspaceHost.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        view.setVisibility(View.GONE);
        // Pinned hosts restore concurrently. Only the requested host can replace an open page.
        if (ConnectionProfiles.shouldDisplay(profileId, activePage != null, profiles.last(),
                browsingHosts, openingHost)) displayPage(page);
        CookieManager.getInstance().setCookie(origin,
                page.cookieName + "=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict", cleared -> {
                    if (pages.get(profileId) == page && page.ready == ready && page.web == browser)
                        applyWorkspaceCookie(page, browser, false);
                });
        broadcastTabs();
        return page;
    }

    // Snapshots live only inside the running service. Never persist drafts or
    // terminal tokens, and never feed a previous connection's state to a new one.
    private void capturePage(WorkspacePage page, boolean refresh) {
        WebView browser = page == null ? null : page.web;
        TunnelService service = tunnel;
        if (browser == null || service == null || page.ready == null) return;
        int lifetime = service.lifetime(page.profileId);
        if (lifetime < 0) return;
        String script = refresh ? REFRESH_SNAPSHOT : SNAPSHOT_SCRIPT;
        browser.evaluateJavascript(script, value -> {
            if (lifetime != service.lifetime(page.profileId)) return;
            if ("\"unsaved\"".equals(value)) {
                Toast.makeText(this, Ui.text("请先保存编辑内容，再刷新工作台。"), Toast.LENGTH_SHORT).show();
                return;
            }
            if (value != null && value.length() > TunnelService.SNAPSHOT_LIMIT) {
                if (refresh) Toast.makeText(this, Ui.text("草稿过大，请先保存后再刷新"), Toast.LENGTH_SHORT).show();
                return;
            }
            if (value != null && value.startsWith("{")) {
                try {
                    JSONObject state = new JSONObject(value);
                    if (!state.optString("host").isEmpty()) service.saveSnapshot(page.profileId, lifetime, value);
                } catch (org.json.JSONException ignored) {}
            }
            if (refresh && page.web == browser && tunnel == service && service.isReady(page.ready)) {
                loadWorkspace(page);
            }
        });
    }

    private void applyWorkspaceCookie(WorkspacePage page, WebView browser, boolean reconnect) {
        WorkspaceConnection.Ready ready = page.ready;
        if (ready == null || browser == null) return;
        CookieManager cookies = CookieManager.getInstance();
        // The shared name keeps older services working; the per-profile name is
        // what keeps concurrent 127.0.0.1 tunnels from overwriting each other.
        cookies.setCookie(ready.origin,
                WorkspaceConnection.WEB_COOKIE + "=" + ready.cookie + "; Path=/; HttpOnly; SameSite=Strict",
                legacyApplied -> cookies.setCookie(ready.origin,
                        ready.cookieName + "=" + ready.cookie + "; Path=/; HttpOnly; SameSite=Strict",
                        success -> {
                            if (pages.get(page.profileId) != page || page.ready != ready || page.web != browser) return;
                            if (!success) {
                                setPageStatus(page, Ui.text("工作台登录失败，请刷新"));
                                return;
                            }
                            if (reconnect) resumeWorkspace(page, browser, true);
                            else loadWorkspace(page);
                        }));
    }

    private void resumeWorkspace(WorkspacePage page, WebView browser, boolean reloadIfMissing) {
        if (page.loadFailed) {
            if (page.pageRetries <= 2) loadWorkspace(page);
            else setPageStatus(page, Ui.text("页面加载失败，请点击刷新"));
            return;
        }
        browser.evaluateJavascript("(function(){if(!window.workspaceReconnected)return false;"
                + "window.workspaceReconnected().catch(console.error);return true;})()", handled -> {
                    if (reloadIfMissing && pages.get(page.profileId) == page && page.ready != null
                            && page.web == browser && !"true".equals(handled)) {
                        loadWorkspace(page);
                    }
                });
    }

    private void loadWorkspace(WorkspacePage page) {
        WorkspaceConnection.Ready ready = page.ready;
        if (ready == null || page.web == null) return;
        Uri.Builder url = Uri.parse(ready.origin + "/").buildUpon()
                .appendQueryParameter("tunnelMs", Long.toString(ready.tunnelMs))
                .appendQueryParameter("android", "1").appendQueryParameter("nativeBrand", "1")
                .appendQueryParameter("uiLang", Ui.choice)
                .appendQueryParameter("systemLang", Ui.system)
                .appendQueryParameter("fileDownload", "1")
                .appendQueryParameter("label", page.hostLabel)
                .appendQueryParameter("hostKey", page.profileId);
        ConnectionProfiles.Entry profile = profiles.find(page.profileId);
        if (profile != null) {
            android.content.SharedPreferences location = getSharedPreferences("workspace-location-" + profile.id, MODE_PRIVATE);
            String path = profile.path.isEmpty() ? location.getString("path", "") : profile.path;
            if (!path.isEmpty()) url.appendQueryParameter("path", path);
        }
        String displaySettings = getSharedPreferences("workspace-display", MODE_PRIVATE)
                .getString("settings", "");
        if (!displaySettings.isEmpty()) url.appendQueryParameter("displaySettings", displaySettings);
        try {
            JSONArray hostChoices = new JSONArray();
            for (ConnectionProfiles.Entry entry : profiles.entries) {
                hostChoices.put(new JSONObject().put("key", entry.id).put("label", entry.name));
            }
            url.appendQueryParameter("hostChoices", hostChoices.toString());
        } catch (org.json.JSONException ignored) {}
        page.loadFailed = false;
        page.restoringPage = true;
        page.web.loadUrl(url.build().toString());
    }

    private static boolean sameOrigin(Uri url, String expected) {
        return "http".equals(url.getScheme()) && expected.equals("http://" + url.getEncodedAuthority());
    }

    private void offerWorkspaceDownload(Uri source) {
        if (pendingFileDownload != null) return;
        String path = source.getQueryParameter("path");
        if (path == null || !path.startsWith("/") || path.endsWith("/")) return;
        String name = downloadName(source);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            String cookie = CookieManager.getInstance().getCookie(source.toString());
            DownloadRow row = new DownloadRow(name);
            background.execute(() -> saveWorkspaceFile(source, cookie, null, row));
            return;
        }
        String type = URLConnection.guessContentTypeFromName(name);
        Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(type == null ? "application/octet-stream" : type)
                .putExtra(Intent.EXTRA_TITLE, name);
        try {
            pendingFileDownload = source;
            startActivityForResult(save, SAVE_WORKSPACE_FILE);
        } catch (android.content.ActivityNotFoundException missing) {
            pendingFileDownload = null;
            Toast.makeText(this, Ui.text("系统文件保存界面不可用"), Toast.LENGTH_SHORT).show();
        }
    }

    private static String downloadName(Uri source) {
        String path = source.getQueryParameter("path");
        return path == null ? Ui.text("文件") : path.substring(path.lastIndexOf('/') + 1);
    }

    private final class DownloadRow {
        final LinearLayout row = column();
        final TextView status = text("", 13, MUTED);
        final TextView sizes = text("", 13, MUTED);
        final ProgressBar bar = new ProgressBar(MainActivity.this, null, android.R.attr.progressBarStyleHorizontal);
        final Runnable waiting = () -> status.setText(Ui.text("等待传输数据…"));

        DownloadRow(String name) {
            row.setBackgroundColor(WHITE);
            row.setPadding(dp(12), dp(6), dp(12), dp(6));
            TextView title = heading(name, 13);
            title.setSingleLine(true);
            title.setEllipsize(TextUtils.TruncateAt.MIDDLE);
            add(row, title, 0);
            LinearLayout details = new LinearLayout(MainActivity.this);
            details.addView(status, new LinearLayout.LayoutParams(0, -2, 1));
            details.addView(sizes, new LinearLayout.LayoutParams(-2, -2));
            add(row, details, 3);
            status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            bar.setMax(1000);
            bar.setContentDescription(Ui.text("文件下载进度"));
            bar.setProgressTintList(ColorStateList.valueOf(BLUE));
            bar.setIndeterminateTintList(ColorStateList.valueOf(BLUE));
            add(row, bar, 2);
            downloadRows.addView(row);
            update(Ui.text("正在连接…"), 0, -1, false);
        }

        void update(String message, long received, long total, boolean receiving) {
            if (!TextUtils.equals(status.getText(), message)) status.setText(message);
            if (received >= 0) {
                String count = Formatter.formatShortFileSize(MainActivity.this, received);
                String size = total < 0 ? Ui.text("未知大小") : Formatter.formatShortFileSize(MainActivity.this, total);
                sizes.setText(count + " / " + size);
                if (bar.isIndeterminate() != (total < 0)) bar.setIndeterminate(total < 0);
                if (total >= 0) bar.setProgress(total == 0 ? 1000 : (int) (1000.0 * received / total));
            }
            status.removeCallbacks(waiting);
            if (receiving) status.postDelayed(waiting, 6000);
        }

        void finish(String message, boolean success) {
            update(message, -1, -1, false);
            if (!success) {
                status.setTextColor(ERROR);
                bar.setVisibility(View.GONE);
            }
            row.postDelayed(() -> downloadRows.removeView(row), success ? 5000 : 9000);
        }
    }

    private void saveWorkspaceFile(Uri source, String cookie, Uri destination, DownloadRow row) {
        File temporary = null;
        Uri target = destination;
        boolean saved = false;
        String message;
        try {
            if (cookie == null || cookie.isEmpty()) throw new IOException("Connection changed");
            temporary = File.createTempFile("workspace-download-", ".part", getCacheDir());
            WorkspaceFileDownload.receive(new URL(source.toString()), cookie, temporary,
                    (phase, received, total) -> {
                        String status;
                        switch (phase) {
                            case RECONNECTING: status = Ui.text("正在重连…"); break;
                            case RESUMING: status = Ui.text("正在续传…"); break;
                            case RESTARTING: status = Ui.text("正在重新下载…"); break;
                            default: status = Ui.text("正在下载…");
                        }
                        runOnUiThread(() -> row.update(status, received, total,
                                phase != WorkspaceFileDownload.Phase.RECONNECTING));
                    });
            runOnUiThread(() -> row.update(Ui.text("正在保存…"), -1, -1, false));
            if (target == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues info = new ContentValues();
                String name = downloadName(source);
                String type = URLConnection.guessContentTypeFromName(name);
                info.put(MediaStore.Downloads.DISPLAY_NAME, name);
                info.put(MediaStore.Downloads.MIME_TYPE, type == null ? "application/octet-stream" : type);
                info.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                info.put(MediaStore.Downloads.IS_PENDING, 1);
                target = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, info);
            }
            if (target == null) throw new IOException("Cannot create download");
            try (InputStream input = new FileInputStream(temporary);
                 OutputStream output = getContentResolver().openOutputStream(target, "w")) {
                if (output == null) throw new IOException("Cannot open destination");
                byte[] buffer = new byte[64 * 1024];
                for (int count; (count = input.read(buffer)) != -1; ) {
                    output.write(buffer, 0, count);
                }
            }
            if (destination == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues info = new ContentValues();
                info.put(MediaStore.Downloads.IS_PENDING, 0);
                if (getContentResolver().update(target, info, null, null) != 1)
                    throw new IOException("Cannot publish download");
            }
            saved = true;
            message = destination == null ? Ui.text("已保存到「下载」") : Ui.text("文件已保存");
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            message = Ui.text("文件下载已中断");
        } catch (IOException | SecurityException failure) {
            message = Ui.text("文件下载失败，请重试");
        } finally {
            if (temporary != null) temporary.delete();
            if (!saved && target != null) {
                try {
                    if (destination == null) getContentResolver().delete(target, null, null);
                    else DocumentsContract.deleteDocument(getContentResolver(), target);
                } catch (IOException | RuntimeException ignored) {}
            }
        }
        String result = message;
        boolean success = saved;
        runOnUiThread(() -> row.finish(result, success));
    }

    private void removePage(WorkspacePage page, boolean rendererGone) {
        boolean wasActive = activePage == page;
        destroyPage(page, rendererGone);
        pages.remove(page.profileId);
        workspaceHost.removeView(page.view);
        if (wasActive) {
            activePage = null;
            if (!pages.isEmpty()) displayPage(pages.values().iterator().next());
        }
        broadcastTabs();
    }

    private void destroyPage(WorkspacePage page, boolean rendererGone) {
        if (page.report != null) page.report.dismiss();
        page.ready = null;
        page.pageRetries = 0;
        page.pageReloads = 0;
        page.pageLoaded = false;
        page.loadFailed = false;
        page.restoringPage = false;
        pendingFileDownload = null;
        if (pendingUploadFiles != null) {
            pendingUploadFiles.onReceiveValue(null);
            pendingUploadFiles = null;
        }
        WebView browser = page.web;
        if (browser != null) {
            if (!rendererGone) browser.stopLoading();
            if (page.origin != null) CookieManager.getInstance().setCookie(page.origin,
                    page.cookieName + "=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict");
            page.view.removeView(browser);
            browser.destroy();
            page.web = null;
            page.origin = null;
        }
    }

    private void rememberLocation(WorkspacePage page) {
        if (page == null || page.web == null) return;
        String profileId = page.profileId;
        page.web.evaluateJavascript("window.workspaceLocation ? window.workspaceLocation() : null", result -> {
            if (result == null || "null".equals(result)) return;
            try {
                JSONObject selection = new JSONObject(result);
                getSharedPreferences("workspace-location-" + profileId, MODE_PRIVATE).edit()
                        .putString("path", selection.optString("path")).apply();
            } catch (org.json.JSONException ignored) {}
        });
    }

    private String cookieFor(Uri source) {
        for (WorkspacePage page : pages.values()) {
            if (page.origin != null && sameOrigin(source, page.origin) && page.ready != null) {
                return WorkspaceConnection.WEB_COOKIE + "=" + page.ready.cookie + "; "
                        + page.ready.cookieName + "=" + page.ready.cookie;
            }
        }
        return null;
    }

    @Override protected void onDestroy() {
        if (pendingPairing != null) pendingPairing.cancel();
        pendingPairing = null;
        super.onDestroy();
        for (WorkspacePage page : new ArrayList<>(pages.values())) destroyPage(page, false);
        pages.clear();
        workspaceHost.removeAllViews();
        activePage = null;
        cancelUpdate = true;
        background.shutdown();
    }

    @Override public void onBackPressed() {
        if (settings != null) closeSettings();
        else if (activePage != null) workspaceBack(activePage);
        else if (tunnel != null && tunnel.hasSessions()) moveTaskToBack(true);
        else super.onBackPressed();
    }

    private void setStatus(String message, boolean error) {
        setupMessage = message;
        setupError = error;
        updateConnectionAction();
        if (status == null) return;
        status.setText(message);
        boolean pending = message != null && (message.startsWith(Ui.text("连接中")) || message.startsWith(Ui.text("自动重连中")));
        status.setTextColor(error ? ERROR : pending ? 0xff946000 : MUTED);
        status.setVisibility(message == null ? View.GONE : View.VISIBLE);
    }

    private static String detail(Exception error) {
        return error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
    }

    private int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    private LinearLayout card() {
        LinearLayout layout = column();
        layout.setPadding(dp(16), dp(15), dp(16), dp(15));
        layout.setBackground(rounded(WHITE, 14, BORDER));
        return layout;
    }

    private GradientDrawable rounded(int color, int radius, int border) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        if (border != 0) shape.setStroke(dp(1), border);
        return shape;
    }

    private TextView text(String label, int size, int color) {
        TextView view = new TextView(this);
        view.setText(label);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private TextView heading(String label, int size) {
        TextView view = text(label, size, INK);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setAccessibilityHeading(true);
        return view;
    }

    private Button action(String label, boolean primary, Runnable callback) {
        Button button = new Button(this, null, android.R.attr.borderlessButtonStyle);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(15);
        button.setTextColor(new ColorStateList(new int[][] {{-android.R.attr.state_enabled}, {}},
                new int[] {MUTED, primary ? WHITE : BLUE}));
        button.setBackground(new android.graphics.drawable.RippleDrawable(
                ColorStateList.valueOf(primary ? 0x38ffffff : 0x163159cc),
                rounded(primary ? BLUE : WHITE, 9, primary ? 0 : BORDER), null));
        button.setMinHeight(dp(44));
        button.setPadding(dp(12), dp(7), dp(12), dp(7));
        button.setOnClickListener(v -> callback.run());
        return button;
    }

    private ImageButton toolbarAction(String key, int icon, Runnable callback) {
        String label = Ui.text(key);
        ImageButton button = new ImageButton(this);
        button.setTag(key);
        button.setImageResource(icon);
        button.setScaleType(android.widget.ImageView.ScaleType.CENTER);
        button.setImageTintList(ColorStateList.valueOf(MUTED));
        button.setBackground(new android.graphics.drawable.RippleDrawable(
                ColorStateList.valueOf(0xffeaf0ff), null, rounded(WHITE, 8, 0)));
        button.setContentDescription(label);
        button.setTooltipText(label);
        button.setOnClickListener(v -> callback.run());
        return button;
    }

    private void add(LinearLayout parent, View view, int margin) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(margin);
        parent.addView(view, params);
    }
}

package app.vibeanywhere.android;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.system.Os;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Locale;
import org.json.JSONObject;

final class AndroidUpdate {
    private static final long MAX_BYTES = 64L * 1024 * 1024;
    final long code;
    final String name;
    final String digest;
    final long size;
    final WorkspaceConnection.Route source;

    private AndroidUpdate(long code, String name, String digest, long size, WorkspaceConnection.Route source) {
        this.code = code;
        this.name = name;
        this.digest = digest;
        this.size = size;
        this.source = source;
    }

    static AndroidUpdate github(ReleaseFeed feed, String current, long installedVersion) throws Exception {
        JSONObject apk = feed.check(current, installedVersion);
        if (apk == null) return null;
        return new AndroidUpdate(apk.getLong("build"), apk.getString("version"),
                apk.getString("sha256"), apk.getLong("size"), null);
    }

    static AndroidUpdate check(Context context, DeviceKey key, long installedVersion, WorkspaceConnection.Route source) throws Exception {
        try (WorkspaceConnection connection = connectionFor(source)) {
            JSONObject data = connection.fetchUpdate(key, "vibe-anywhere-update-info", input -> {
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                byte[] buffer = new byte[1024];
                for (int read; (read = input.read(buffer)) != -1;) {
                    if (body.size() + read > 8192) throw new IOException(Ui.text("更新信息过长"));
                    body.write(buffer, 0, read);
                }
                return new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8));
            });
            if (data.length() == 0) throw new ReleaseFeed.Empty();
            long code = data.getLong("versionCode");
            String name = data.getString("versionName");
            String digest = data.getString("sha256");
            long size = data.getLong("size");
            if (!context.getPackageName().equals(data.getString("packageName"))
                    || code < 1 || code > 2100000000 || !name.matches("[0-9]+(\\.[0-9]+){1,3}(-[a-z0-9.]+)?")
                    || !digest.matches("[0-9a-f]{64}") || size < 1 || size > MAX_BYTES) {
                throw new IOException(Ui.text("更新信息无效"));
            }
            return code > installedVersion ? new AndroidUpdate(code, name, digest, size, source) : null;
        }
    }

    interface Progress { void update(long count) throws IOException; }

    void download(Context context, DeviceKey key, ReleaseFeed feed, Progress progress) throws Exception {
        File target = apk(context);
        File parent = target.getParentFile();
        if (!parent.isDirectory() && !parent.mkdir()) throw new IOException(Ui.text("无法准备更新目录"));
        File temporary = File.createTempFile("workspace-", ".apk", parent);
        try {
            ReleaseFeed.Reader<Void> reader = input -> {
                MessageDigest sha = MessageDigest.getInstance("SHA-256");
                long bytes = 0;
                int percent = -1;
                byte[] buffer = new byte[65536];
                try (FileOutputStream out = new FileOutputStream(temporary)) {
                    for (int read; (read = input.read(buffer)) != -1;) {
                        bytes += read;
                        if (bytes > size) throw new IOException(Ui.text("下载包大小不符"));
                        sha.update(buffer, 0, read);
                        out.write(buffer, 0, read);
                        int next = (int)(bytes * 100 / size);
                        if (percent != next) { percent = next; progress.update(bytes); }
                    }
                }
                StringBuilder value = new StringBuilder(64);
                for (byte b : sha.digest()) value.append(String.format(Locale.ROOT, "%02x", b & 0xff));
                if (bytes != size || !digest.contentEquals(value)) throw new IOException(Ui.text("下载包校验失败"));
                return null;
            };
            if (source == null) {
                ReleaseFeed.fetch(feed.asset(name, ReleaseFeed.filename(name)), size, reader);
            } else {
                try (WorkspaceConnection connection = connectionFor(source)) {
                    connection.fetchUpdate(key, "vibe-anywhere-update-apk:" + code + "-" + digest + ".apk", reader::read);
                }
            }
            verifyPackage(context, temporary);
            Os.rename(temporary.getPath(), target.getPath());
        } finally {
            temporary.delete();
        }
    }

    private void verifyPackage(Context context, File file) throws Exception {
        PackageManager pm = context.getPackageManager();
        int flags = PackageManager.GET_SIGNING_CERTIFICATES;
        PackageInfo current = pm.getPackageInfo(context.getPackageName(), flags);
        PackageInfo candidate = pm.getPackageArchiveInfo(file.getPath(), flags);
        if (candidate == null || !current.packageName.equals(candidate.packageName)
                || candidate.getLongVersionCode() != code || code <= current.getLongVersionCode()
                || !name.equals(candidate.versionName) || candidate.signingInfo == null || current.signingInfo == null
                || !Arrays.equals(candidate.signingInfo.getApkContentsSigners(), current.signingInfo.getApkContentsSigners())) {
            throw new IOException(Ui.text("APK 的签名或版本与 Vibe Anywhere 不匹配"));
        }
    }

    private static WorkspaceConnection connectionFor(WorkspaceConnection.Route source) {
        return new WorkspaceConnection(source, unused -> {});
    }

    static File apk(Context context) { return new File(context.getCacheDir(), "updates/latest.apk"); }
}

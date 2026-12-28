package app.vibeanywhere.android;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Locale;
import javax.net.ssl.HttpsURLConnection;
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;
import org.json.JSONArray;
import org.json.JSONObject;

/** GitHub lists candidate tags. Signed metadata authorizes the exact build and digest. */
final class ReleaseFeed {
    static final int INDEX_LIMIT = 2 * 1024 * 1024;
    static final int META_LIMIT = 16384;
    final String repository;
    final String page;
    final String index;
    private final byte[] publicKey;

    ReleaseFeed(InputStream config) throws Exception {
        JSONObject data = new JSONObject(read(config, META_LIMIT));
        repository = data.getString("repository");
        publicKey = Base64.getDecoder().decode(data.getString("publicKey"));
        if (publicKey.length != 32 || !repository.matches("[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")) throw invalid();
        page = "https://github.com/" + repository + "/releases";
        index = "https://api.github.com/repos/" + repository + "/releases?per_page=30";
    }

    static final class Empty extends IOException {}
    static final class Incomplete extends IOException {}
    static final class NotFound extends IOException {}
    static final class Invalid extends IOException {
        Invalid() { super(Ui.text("更新信息无效")); }
    }
    private static Invalid invalid() { return new Invalid(); }

    private static int[] version(String name) {
        if (!name.matches("[0-9]{1,4}\\.[0-9]{1,4}\\.[0-9]{1,4}(-(?:beta|rc)\\.[1-9][0-9]{0,8})?")) return null;
        String[] parts = name.replace("-beta.", ".").replace("-rc.", ".").split("\\.");
        return new int[]{Integer.parseInt(parts[0]), Integer.parseInt(parts[1]), Integer.parseInt(parts[2]),
                name.contains("-beta.") ? 0 : name.contains("-rc.") ? 1 : 2,
                parts.length == 4 ? Integer.parseInt(parts[3]) : 0};
    }

    private static boolean newer(int[] a, int[] b) {
        for (int i = 0; i < a.length; i++) if (a[i] != b[i]) return a[i] > b[i];
        return false;
    }

    static boolean canUpgrade(String installed, String target) {
        int[] current = version(installed), next = version(target);
        return current != null && next != null && newer(next, current);
    }

    static String candidate(String json, String installed) throws Exception {
        JSONArray releases = new JSONArray(json);
        int[] current = version(installed);
        if (current == null) throw invalid();
        JSONObject best = null;
        int[] highest = null;
        for (int i = 0; i < releases.length(); i++) {
            JSONObject row = releases.getJSONObject(i);
            String tag = row.getString("tag_name");
            if (row.getBoolean("draft") || !tag.startsWith("v")) continue;
            if (!installed.contains("-") && (row.getBoolean("prerelease") || tag.contains("-"))) continue;
            int[] value = version(tag.substring(1));
            if (value != null && (highest == null || newer(value, highest))) {
                best = row;
                highest = value;
            }
        }
        if (best == null) throw new Empty();
        if (!newer(highest, current)) return null;
        String name = best.getString("tag_name").substring(1);
        boolean metadata = false, apk = false;
        JSONArray assets = best.getJSONArray("assets");
        for (int i = 0; i < assets.length(); i++) {
            String asset = assets.getJSONObject(i).getString("name");
            metadata |= "update.json".equals(asset);
            apk |= filename(name).equals(asset);
        }
        if (!metadata || !apk) throw new Incomplete();
        return name;
    }

    private JSONObject manifest(String envelope, String name) throws Exception {
        JSONObject signed = new JSONObject(envelope);
        byte[] payload = Base64.getDecoder().decode(signed.getString("payload"));
        byte[] signature = Base64.getDecoder().decode(signed.getString("signature"));
        Ed25519Signer verifier = new Ed25519Signer();
        verifier.init(false, new Ed25519PublicKeyParameters(publicKey, 0));
        verifier.update(payload, 0, payload.length);
        if (signature.length != 64 || !verifier.verifySignature(signature)) throw invalid();
        JSONObject data = new JSONObject(new String(payload, StandardCharsets.UTF_8));
        if (data.getInt("schema") != 1 || !repository.equals(data.getString("repository"))
                || !name.equals(data.getString("version"))) throw invalid();
        return data;
    }

    interface WorkspaceAssets { InputStream open(String name) throws IOException; }

    byte[] workspace(String version, WorkspaceAssets bundled) throws Exception {
        String header;
        if (bundled != null) {
            try (InputStream input = bundled.open("workspace.json")) {
                header = read(input, META_LIMIT).trim();
            }
        } else {
            header = fetch(asset(version, "update.json"), META_LIMIT, in -> read(in, META_LIMIT)).trim();
        }
        JSONObject remote = manifest(header, version).getJSONObject("remote");
        long size = remote.getLong("size");
        if (size < 1 || size > 32 * 1024 * 1024) throw invalid();
        byte[] line = (new JSONObject(header).toString() + "\n").getBytes(StandardCharsets.UTF_8);
        if (line.length > META_LIMIT) throw invalid();
        Reader<byte[]> verified = input -> {
            byte[] bytes = java.util.Arrays.copyOf(line, line.length + (int)size);
            int offset = line.length;
            while (offset < bytes.length) {
                int n = input.read(bytes, offset, bytes.length - offset);
                if (n < 0) throw invalid();
                offset += n;
            }
            java.security.MessageDigest sha = java.security.MessageDigest.getInstance("SHA-256");
            sha.update(bytes, line.length, (int) size);
            String hash = String.format(Locale.ROOT, "%064x", new java.math.BigInteger(1, sha.digest()));
            if (input.read() != -1 || !hash.equals(remote.getString("sha256"))) throw invalid();
            return bytes;
        };
        // Never fall back to a different package if verification fails.
        if (bundled != null) {
            try (InputStream input = bundled.open("workspace.zip")) { return verified.read(input); }
        }
        return fetch(asset(version, "vibe-anywhere-" + version + "-remote.zip"), size, verified);
    }

    JSONObject verify(String envelope, String name, long installedCode) throws Exception {
        JSONObject apk = manifest(envelope, name).getJSONObject("android");
        if (apk.getLong("build") <= installedCode
                || apk.getLong("build") > 2100000000 || !apk.getString("sha256").matches("[a-f0-9]{64}")
                || apk.getLong("size") < 1 || apk.getLong("size") > 64L * 1024 * 1024) throw invalid();
        return apk;
    }

    static String filename(String version) { return "vibe-anywhere-" + version + "-android.apk"; }
    String asset(String version, String file) { return page + "/download/v" + version + "/" + file; }

    static boolean trusted(URL url) {
        String host = url.getHost().toLowerCase(Locale.ROOT);
        return "https".equals(url.getProtocol()) && url.getUserInfo() == null
                && (url.getPort() == -1 || url.getPort() == 443)
                && (host.equals("github.com") || host.equals("api.github.com")
                || host.equals("release-assets.githubusercontent.com") || host.equals("objects.githubusercontent.com")
                || host.equals("github-releases.githubusercontent.com"));
    }

    interface Reader<T> { T read(InputStream input) throws Exception; }

    static <T> T fetch(String address, long limit, Reader<T> reader) throws Exception {
        URL url = new URL(address);
        for (int redirects = 0; redirects <= 4; redirects++) {
            if (!trusted(url)) throw invalid();
            HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("User-Agent", "Vibe-Anywhere-Updater");
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(limit > INDEX_LIMIT ? 25000 : 8000);
            try {
                int status = connection.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    url = new URL(url, connection.getHeaderField("Location"));
                    continue;
                }
                if (status == 404) throw new NotFound();
                if (status != 200) throw new IOException("GitHub HTTP " + status);
                if (connection.getContentLengthLong() > limit) throw invalid();
                try (InputStream input = connection.getInputStream()) { return reader.read(input); }
            } finally { connection.disconnect(); }
        }
        throw invalid();
    }

    static String read(InputStream input, int limit) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int n; (n = input.read(buffer)) != -1;) {
            if (bytes.size() + n > limit) throw invalid();
            bytes.write(buffer, 0, n);
        }
        return new String(bytes.toByteArray(), StandardCharsets.UTF_8);
    }

    JSONObject check(String current, long code) throws Exception {
        String json = fetch(index, INDEX_LIMIT, input -> read(input, INDEX_LIMIT));
        String name = candidate(json, current);
        if (name == null) return null;
        String signed = fetch(asset(name, "update.json"), META_LIMIT, input -> read(input, META_LIMIT));
        return verify(signed, name, code).put("version", name);
    }
}

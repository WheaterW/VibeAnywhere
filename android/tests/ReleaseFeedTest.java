package app.vibeanywhere.android;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Arrays;
import java.util.zip.ZipFile;
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters;
import org.bouncycastle.crypto.signers.Ed25519Signer;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ReleaseFeedTest {
    private static void check(boolean value) {
        if (!value) throw new AssertionError();
    }
    private static JSONObject row(String name, boolean draft) throws Exception {
        return new JSONObject().put("tag_name", "v" + name).put("draft", draft)
                .put("prerelease", name.contains("-"))
                .put("assets", new JSONArray().put(new JSONObject().put("name", "update.json"))
                .put(new JSONObject().put("name", ReleaseFeed.filename(name))));
    }
    private static String base(byte[] b) { return Base64.getEncoder().encodeToString(b); }
    private static String read(Path file) throws Exception {
        return new String(Files.readAllBytes(file), StandardCharsets.UTF_8);
    }
    public static void main(String[] args) throws Exception {
        String index = new JSONArray().put(row("1.0.0-beta.9", false)).put(row("1.1.0", true))
                .put(row("1.0.0-beta.10", false)).put(row("0.9.0", false)).toString();
        check("1.0.0-beta.10".equals(ReleaseFeed.candidate(index, "1.0.0-beta.8")));
        check(ReleaseFeed.candidate(index, "0.9.0") == null);
        check(ReleaseFeed.candidate(index, "1.0.0-beta.10") == null);
        check(ReleaseFeed.canUpgrade("0.3.0-rc.1", "0.3.0-rc.2"));
        check(ReleaseFeed.canUpgrade("0.3.0-beta.999", "0.3.0-rc.1"));
        check(!ReleaseFeed.canUpgrade("0.3.0", "0.3.0-rc.2"));
        check(!ReleaseFeed.canUpgrade("0.3.0-rc.2", "0.3.0-rc.2"));
        check(!ReleaseFeed.canUpgrade("unknown", "0.3.0-rc.2"));
        JSONArray rc = new JSONArray().put(row("0.3.0-rc.10", false)).put(row("0.3.0-beta.999", false))
                .put(row("0.4.0-rc.0", false)).put(row("0.4.0-rc.01", false)).put(row("0.2.0", false));
        check("0.3.0-rc.10".equals(ReleaseFeed.candidate(rc.toString(), "0.3.0-rc.2")));
        check(ReleaseFeed.candidate(rc.toString(), "0.2.0") == null);
        check("0.3.0".equals(ReleaseFeed.candidate(rc.put(row("0.3.0", false)).toString(), "0.3.0-rc.10")));
        try { ReleaseFeed.candidate("[]", "1.0.0"); throw new AssertionError(); }
        catch (ReleaseFeed.Empty expected) {}
        try { ReleaseFeed.candidate(index.replace("update.json", "bad"), "1.0.0-beta.1"); throw new AssertionError(); }
        catch (ReleaseFeed.Incomplete expected) {}
        check(!ReleaseFeed.trusted(new URL("http://github.com/x")));
        check(!ReleaseFeed.trusted(new URL("https://github.com.example.org/x")));
        check(ReleaseFeed.trusted(new URL("https://release-assets.githubusercontent.com/x")));
        Ed25519PrivateKeyParameters key = new Ed25519PrivateKeyParameters(new SecureRandom());
        byte[] config = new JSONObject().put("repository", "demo/client")
                .put("publicKey", base(key.generatePublicKey().getEncoded())).toString().getBytes(StandardCharsets.UTF_8);
        ReleaseFeed feed = new ReleaseFeed(new ByteArrayInputStream(config));
        byte[] payload = new JSONObject().put("schema", 1).put("version", "1.0.0").put("repository", "demo/client")
                .put("android", new JSONObject().put("size", 12).put("build", 2).put("sha256", String.format("%064d", 1)))
                .toString().getBytes(StandardCharsets.UTF_8);
        Ed25519Signer signer = new Ed25519Signer();
        signer.init(true, key);
        signer.update(payload, 0, payload.length);
        JSONObject signed = new JSONObject().put("payload", base(payload)).put("signature", base(signer.generateSignature()));
        check(feed.verify(signed.toString(), "1.0.0", 1).getInt("build") == 2);
        try { feed.verify(signed.toString(), "1.0.0", 2); throw new AssertionError(); }
        catch (IOException expected) {}
        try { feed.verify(signed.toString(), "1.0.1", 1); throw new AssertionError(); }
        catch (IOException expected) {}
        byte[] bundle = {3, 4, 5};
        byte[] body = new JSONObject(new String(payload, StandardCharsets.UTF_8)).put("remote",
                new JSONObject().put("size", bundle.length).put("sha256", String.format("%064x",
                        new java.math.BigInteger(1, MessageDigest.getInstance("SHA-256").digest(bundle)))))
                .toString().getBytes(StandardCharsets.UTF_8);
        signer.init(true, key);
        signer.update(body, 0, body.length);
        byte[] header = new JSONObject().put("payload", base(body)).put("signature", base(signer.generateSignature()))
                .toString().getBytes(StandardCharsets.UTF_8);
        ReleaseFeed.WorkspaceAssets assets = name -> new ByteArrayInputStream(name.equals("workspace.json") ? header : bundle);
        byte[] upload = feed.workspace("1.0.0", assets);
        check(upload[upload.length-4] == 10 && Arrays.equals(Arrays.copyOfRange(upload, upload.length-3, upload.length), bundle));
        try { feed.workspace("1.0.1", assets); throw new AssertionError(); }
        catch (ReleaseFeed.Invalid expected) {}
        for (byte[] bad : new byte[][]{{3,4}, {3,4,6}, {3,4,5,6}}) {
            try {
                feed.workspace("1.0.0", name -> new ByteArrayInputStream(name.endsWith(".json") ? header : bad));
                throw new AssertionError();
            } catch (ReleaseFeed.Invalid expected) {}
        }
        payload[0] ^= 1;
        try { feed.verify(signed.put("payload", base(payload)).toString(), "1.0.0", 1); throw new AssertionError(); }
        catch (IOException expected) {}
        String path = System.getenv("VIBE_TEST_RELEASE_DIR");
        if (path != null) {
            ReleaseFeed real = new ReleaseFeed(new ByteArrayInputStream(Files.readAllBytes(Paths.get("../packaging/update.json"))));
            String version = new JSONObject(read(Paths.get("../packaging/package.json"))).getString("version");
            JSONObject data = real.verify(read(Paths.get(path, "update.json")), version, 0);
            byte[] apk = Files.readAllBytes(Paths.get(path, ReleaseFeed.filename(version)));
            StringBuilder hash = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-256").digest(apk)) hash.append(String.format("%02x", b & 255));
            check(data.getLong("size") == apk.length && data.getString("sha256").contentEquals(hash));
            try (ZipFile installed = new ZipFile(Paths.get(path, ReleaseFeed.filename(version)).toFile())) {
                if (installed.getEntry("assets/workspace.json") != null) {
                    byte[] wire = real.workspace(version, name -> installed.getInputStream(installed.getEntry("assets/" + name)));
                    int start = 0;
                    while (start < wire.length && wire[start] != 10) start++;
                    check(start < ReleaseFeed.META_LIMIT && wire[start+1] == 'P' && wire[start+2] == 'K');
                    System.out.println("Bundled signed Linux workspace verified, including SSH framing.");
                }
            }
        }
        System.out.println("GitHub release ordering, trust, manifest and package verification passed.");
    }
}

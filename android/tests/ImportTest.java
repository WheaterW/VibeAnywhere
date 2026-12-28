package app.vibeanywhere.android;

import java.awt.image.BufferedImage;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import javax.imageio.ImageIO;
import org.json.JSONObject;

public class ImportTest {
    static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }

    static String key(int tag) {
        ByteBuffer blob = ByteBuffer.allocate(51);
        blob.putInt(11).put("ssh-ed25519".getBytes(StandardCharsets.US_ASCII)).putInt(32).putInt(tag);
        return "ssh-ed25519 " + Base64.getEncoder().encodeToString(blob.array());
    }

    static JSONObject host(String address, int port, int tag) throws Exception {
        return new JSONObject().put("address", address).put("port",port).put("user","alice").put("key",key(tag));
    }

    static void reject(Runnable test) {
        try { test.run(); } catch (IllegalArgumentException rejected) { return; }
        throw new AssertionError("Accepted an invalid profile");
    }

    public static void main(String[] args) throws Exception {
        String prefix = ConnectionImport.PREFIX;
        JSONObject config = new JSONObject().put("label","lab").put("sshAlias","lab")
                .put("target",host("compute.internal",11001,1));
        String direct = prefix + config;
        check(ConnectionImport.parse(direct).jump == null);
        String via = prefix + config.put("jump",host("gateway.example",2200,2));
        String secret = Base64.getEncoder().encodeToString(new byte[32]);
        String ticket = "VIBE-SSH-2:192.168.1.101:54001:" + secret + ":" + via;
        MacPairing pairing = new MacPairing(ticket);
        check(pairing.profile.equals(via) && pairing.address.equals("192.168.1.101"));
        check(ConnectionImport.parse(pairing.profile).jump.port == 2200);
        check(!ConnectionImport.parse(pairing.profile).json().toString().contains(secret));
        for (String bad : Arrays.asList("127.0.0.1", "0.0.0.0", "10.0.0.256", "172.32.1.2",
                "192.168.1", "169.254.1.1", "example.org", "8.8.8.8", "10.0.0.1/extra")) {
            reject(() -> new MacPairing(ticket.replace(pairing.address,bad)));
        }
        reject(() -> new MacPairing(ticket.replace("54001","22")));
        reject(() -> new MacPairing(ticket.replace(secret,"abcd")));
        pairing.cancel();
        WorkspaceConnection.Route route = ConnectionImport.parse(via);
        check(route.target.port == 11001 && route.jump.port == 2200 && route.jump.key.equals(key(2)));
        check(route.alternate.isEmpty() && route.sshAlias.equals("lab"));
        check(ConnectionImport.fingerprint(route.jump).length() == 50);
        ConnectionProfiles.Entry saved = new ConnectionProfiles.Entry("saved","custom",route,"/project",false);
        check(ConnectionProfiles.matchImport(Collections.singletonList(saved), ConnectionImport.parse(via)) == saved);
        check(ConnectionProfiles.shouldDisplay("other", false, saved, false, null));
        check(ConnectionProfiles.shouldDisplay("saved", true, saved, false, null));
        check(!ConnectionProfiles.shouldDisplay("other", true, saved, false, null));
        check(!ConnectionProfiles.shouldDisplay("other", true, null, false, null));
        // Returning home must survive service rebinds and late pinned-host restores.
        check(!ConnectionProfiles.shouldDisplay("saved", false, saved, true, null));
        check(!ConnectionProfiles.shouldDisplay("other", false, saved, true, null));
        check(!ConnectionProfiles.shouldDisplay("saved", false, saved, true, "other"));
        check(ConnectionProfiles.shouldDisplay("other", false, saved, true, "other"));
        check(!WorkspaceConnection.Route.read(route.json()).separateKey);
        WorkspaceConnection.Route separate = WorkspaceConnection.Route.read(route.withSeparateKey(true).json());
        check(separate.separateKey && !separate.withSeparateKey(false).separateKey);
        check(DeviceKey.targetAlias(separate.target).equals(DeviceKey.targetAlias(route.target)));
        check(!DeviceKey.targetAlias(separate.target).equals(DeviceKey.targetAlias(route.jump)));
        check(!DeviceKey.targetAlias(separate.target).equals(DeviceKey.targetAlias(
                new WorkspaceConnection.Endpoint(route.target.address, "bob", 22, route.target.key))));
        check(!saved.shown && saved.path.equals("/project"));
        for (String invalid : Arrays.asList(null, "example", via + " trailing", prefix + "{}", prefix + "false",
                via.replace("11001", "70000"), via.replace("11001", "1.5"), via.replace("11001", "\"22\""),
                via.replace("alice","a;whoami"), via.replace("lab","-bad"), via.replace("VIBE-SSH-1","VIBE-SSH-2"),
                via.replace("compute.internal","example/path"), via.replace("ssh-ed25519","ssh-rsa"),
                via.replace("ssh-ed25519 ","ssh-ed25519 AAAA"), via.replace("gateway.example",""),
                prefix + config.put("command","unexpected"), prefix + new String(new char[9000]).replace('\0','['))) {
            reject(() -> ConnectionImport.parse(invalid));
        }
        reject(() -> ConnectionProfiles.matchImport(Collections.singletonList(saved), ConnectionImport.parse(direct)));
        config.remove("command");
        config.put("jump",host("gateway.example",2200,3));
        reject(() -> ConnectionProfiles.matchImport(Collections.singletonList(saved), ConnectionImport.parse(prefix + config)));
        config.put("target",host("second.internal",22,4)).put("jump",host("other.example",22,5))
                .put("label","other").put("sshAlias","other");
        WorkspaceConnection.Route second = ConnectionImport.parse(prefix + config);
        check(ConnectionProfiles.matchImport(Collections.singletonList(saved), second) == null);
        reject(() -> ConnectionProfiles.matchImport(Collections.nCopies(ConnectionProfiles.LIMIT, saved), second));
        System.out.println("Connection import, validation, duplicates, conflicts and profile limit passed");
        for (String stem : args) verifyMacCode(stem);
    }

    // Optional end-to-end check using the actual Mac export, outside the test fixtures.
    static void verifyMacCode(String stem) throws Exception {
        BufferedImage image = ImageIO.read(new File(stem + ".png"));
        String expected = new String(Files.readAllBytes(Paths.get(stem + ".txt")), StandardCharsets.UTF_8);
        int side = image.getWidth();
        QrDecoder reader = new QrDecoder();
        for (int rotation = 0; rotation < 4; rotation++) {
            int width = side + 180, stride = width + 12;
            byte[] frame = new byte[side * stride];
            Arrays.fill(frame,(byte)255);
            for (int y = 0; y < side; y++) {
                for (int x = 0; x < side; x++) {
                    int u = x, v = y;
                    for (int i=0; i<rotation; i++) { int old = u; u = v; v = side - old - 1; }
                    frame[y * stride + x + 90] = (byte)image.getRGB(u,v);
                }
            }
            String result = reader.decode(ByteBuffer.wrap(frame),width,side,stride);
            check(expected.equals(result));
            WorkspaceConnection.Route value = ConnectionImport.parse(result.startsWith(MacPairing.PREFIX)
                    ? new MacPairing(result).profile : result);
            check(value.sshAlias.equals(new File(stem).getName()));
            if (rotation == 0) System.out.println("Mac QR roundtrip " + value.target.port + " via " +
                    (value.jump == null ? "direct" : value.jump.port) + " · " + ConnectionImport.fingerprint(value.target));
        }
    }
}

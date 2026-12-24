package app.vibeanywhere.android;

import com.jcraft.jsch.HostKeyRepository;
import com.jcraft.jsch.JSch;
import com.jcraft.jsch.JSchException;
import com.jcraft.jsch.SignatureEdDSA;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.ConnectException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Arrays;
import java.util.Base64;

public final class ConnectionTest {
    private static void check(boolean result, String description) {
        if (!result) throw new AssertionError(description);
    }

    private static byte[] sshEd25519(byte[] data) {
        byte[] name = "ssh-ed25519".getBytes(StandardCharsets.US_ASCII);
        return ByteBuffer.allocate(8 + name.length + data.length)
                .putInt(name.length).put(name).putInt(data.length).put(data).array();
    }

    private static void checkHostKeys() throws Exception {
        KeyPair pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        byte[] encoded = pair.getPublic().getEncoded();
        byte[] raw = Arrays.copyOfRange(encoded, encoded.length - 32, encoded.length);
        byte[] key = sshEd25519(raw);
        String pin = "target ssh-ed25519 " + Base64.getEncoder().encodeToString(key) + "\n";
        JSch client = new JSch();
        client.setKnownHosts(new ByteArrayInputStream(pin.getBytes(StandardCharsets.US_ASCII)));
        HostKeyRepository pins = client.getHostKeyRepository();
        check(pins.check("target", key) == HostKeyRepository.OK, "pinned host");
        check(pins.check("jump", key) == HostKeyRepository.NOT_INCLUDED, "separate jump key");
        key[key.length - 1] ^= 1;
        check(pins.check("target", key) == HostKeyRepository.CHANGED, "changed host key");

        byte[] data = "Vibe Anywhere SSH test".getBytes(StandardCharsets.UTF_8);
        Signature signer = Signature.getInstance("Ed25519");
        signer.initSign(pair.getPrivate());
        signer.update(data);
        byte[] signature = sshEd25519(signer.sign());
        SignatureEdDSA verifier = (SignatureEdDSA) Class.forName(JSch.getConfig("ssh-ed25519"))
                .getDeclaredConstructor().newInstance();
        verifier.init();
        verifier.setPubKey(raw);
        verifier.update(data);
        check(verifier.verify(signature), "Ed25519 signature");
        data[0] ^= 1;
        verifier.update(data);
        check(!verifier.verify(signature), "tampered signature");
        for (String algorithm : new String[] {"ecdsa-sha2-nistp256", "rsa-sha2-256", "rsa-sha2-512"}) {
            ((com.jcraft.jsch.Signature) Class.forName(JSch.getConfig(algorithm))
                    .getDeclaredConstructor().newInstance()).init();
        }
    }

    private static void checkFailures() {
        for (Exception cause : new Exception[] {new UnknownHostException(), new ConnectException(),
                new SocketTimeoutException()}) {
            JSchException nested = new JSchException("target", new JSchException("connect", cause));
            ConnectionFailure issue = ConnectionFailure.from(nested);
            check(issue.transport && issue.shouldReconnect(false, true, 0), "retry a transient first connection failure");
            check(!issue.shouldReconnect(false, true, 3), "stop after three initial retries");
            check(issue.shouldReconnect(false, false, 3), "wait offline without consuming the initial retry budget");
            check(issue.shouldReconnect(true, true, 10), "recover after disconnect");
        }
        for (String message : new String[] {"Auth fail", "Auth cancel", "reject HostKey", "host key changed"}) {
            ConnectionFailure issue = ConnectionFailure.from(new JSchException("跳板 · " + message));
            check(!issue.transport && !issue.shouldReconnect(true, true, 0), "never bypass identity checks");
            check(issue.message.contains("跳板机"), "identify affected host");
        }
        check(!ConnectionFailure.from(new IOException("missing service")).shouldReconnect(false, true, 0),
                "no automatic loop on unconfigured host");
    }

    public static void main(String[] args) throws Exception {
        checkHostKeys();
        checkFailures();
        Ui.configure("system", "en");
        check(Ui.connectionStatus("SSH 已连接 · 已连接").equals("SSH connected · 已连接"), "preserve host names");
        ConnectionFailure jump = ConnectionFailure.from(new JSchException("Jump host · Auth fail"));
        check(!jump.transport && !jump.shouldReconnect(true, true, 0)
                && jump.message.startsWith("Jump host"), "English jump host identity failure");
        Ui.configure("zh-CN", "en");
        check(Ui.connectionStatus("SSH connected · demo").equals("SSH 已连接 · demo"), "explicit language");
        Ui.configure("en", "zh");
        check(Ui.text("界面语言").equals("Language"), "English preference");
        Ui.configure("system", "zh");
        check(ConnectionRecovery.next(false, true, false, true, false, 500, false)
                == ConnectionRecovery.Action.WAIT, "offline preserves the tunnel");
        check(ConnectionRecovery.next(true, true, false, true, false, 500, false)
                == ConnectionRecovery.Action.PROBE, "quick foreground after network loss always verifies");
        check(ConnectionRecovery.next(true, true, true, false, false, 500, false)
                == ConnectionRecovery.Action.REPLACE_PENDING, "cancel pending dial on stale network");
        check(ConnectionRecovery.next(true, false, true, false, false, 500, false)
                == ConnectionRecovery.Action.NONE, "avoid duplicate dial");
        check(ConnectionRecovery.next(true, false, false, true, false, 500, false)
                == ConnectionRecovery.Action.NONE, "avoid a check on rapid foreground");
        check(ConnectionRecovery.next(true, true, false, true, true, 15000, false)
                == ConnectionRecovery.Action.NONE, "in-flight probe owns rescheduling");
        check(ConnectionRecovery.next(true, false, false, true, false, 500, true)
                == ConnectionRecovery.Action.PROBE, "manual check overrides cooldown");
        check(ConnectionRecovery.next(true, false, false, false, false, 500, true)
                == ConnectionRecovery.Action.OPEN, "restore a missing tunnel");
        check(ConnectionRecovery.delay(0) == 1000 && ConnectionRecovery.delay(100) == 30000, "bounded retry");
        check(ConnectionRecovery.revisitDelay(120000, 0) == 125000
                && ConnectionRecovery.revisitDelay(100, 200) == 5000, "revisit expired sockets");
        System.out.println("Android SSH host key, first connection and reconnect checks passed");
    }
}

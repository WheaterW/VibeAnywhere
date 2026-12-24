package app.vibeanywhere.android;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.Locale;
import java.util.function.Consumer;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** A single in-memory invitation. Only the embedded, ordinary SSH route is saved. */
final class MacPairing {
    static final String PREFIX = "VIBE-SSH-2:";
    final String profile;
    final String address;
    private final int port;
    private final SecretKeySpec key;
    private final byte[] binding;
    private final Socket socket = new Socket(java.net.Proxy.NO_PROXY);

    MacPairing(String payload) {
        try {
            if (payload.length() > ConnectionImport.MAX_LENGTH || !payload.startsWith(PREFIX))
                throw new IllegalArgumentException();
            String[] parts = payload.substring(PREFIX.length()).split(":", 4);
            if (parts.length != 4 || !parts[3].startsWith(ConnectionImport.PREFIX)) throw new IllegalArgumentException();
            address = parts[0];
            localAddress(address);
            port = Integer.parseInt(parts[1]);
            if (port < 1024 || port > 65535) throw new IllegalArgumentException();
            byte[] secret = Base64.getDecoder().decode(parts[2]);
            if (secret.length != 32) throw new IllegalArgumentException();
            key = new SecretKeySpec(secret, "AES");
            profile = parts[3];
            binding = digest(payload.getBytes(StandardCharsets.UTF_8));
        } catch (IllegalArgumentException invalid) {
            throw new IllegalArgumentException(Ui.text("配对码无效，请在 Mac 上重新点「手机扫码」。"));
        }
    }

    // Never follow DNS, URLs or proxy settings supplied by a scanner.
    private static byte[] localAddress(String value) {
        String[] fields = value.split("\\.", -1);
        if (fields.length != 4) throw new IllegalArgumentException();
        byte[] ip = new byte[4];
        for (int i = 0; i < 4; i++) {
            if (!fields[i].matches("0|[1-9][0-9]{0,2}")) throw new IllegalArgumentException();
            int octet = Integer.parseInt(fields[i]);
            if (octet > 255) throw new IllegalArgumentException();
            ip[i] = (byte)octet;
        }
        int a = ip[0] & 255, b = ip[1] & 255;
        if (a != 10 && !(a == 172 && b >= 16 && b <= 31) && !(a == 192 && b == 168))
            throw new IllegalArgumentException();
        return ip;
    }

    private static byte[] digest(byte[] bytes) {
        try { return MessageDigest.getInstance("SHA-256").digest(bytes); }
        catch (GeneralSecurityException impossible) { throw new AssertionError(impossible); }
    }

    byte[] seal(DeviceKey device) throws GeneralSecurityException {
        byte[] blob = device.getPublicKeyBlob();
        byte[] signature = device.sign(binding);
        byte[] nonce = new byte[12];
        new SecureRandom().nextBytes(nonce);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce));
        cipher.updateAAD(binding);
        byte[] data = cipher.doFinal(ByteBuffer.allocate(blob.length + signature.length)
                .put(blob).put(signature).array());
        return ByteBuffer.allocate(nonce.length + data.length).put(nonce).put(data).array();
    }

    static String comparisonCode(byte[] request) {
        return String.format(Locale.ROOT, "%08X", ByteBuffer.wrap(digest(request)).getInt());
    }

    int response(byte[] request, byte[] answer) throws GeneralSecurityException {
        if (answer.length != 29) throw new GeneralSecurityException();
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, answer, 0, 12));
        cipher.updateAAD(digest(request));
        return cipher.doFinal(answer, 12, answer.length - 12)[0];
    }

    int send(DeviceKey device, Consumer<String> onCode) throws IOException, GeneralSecurityException {
        try (Socket connection = socket) {
            byte[] packet = seal(device);
            connection.connect(new InetSocketAddress(InetAddress.getByAddress(localAddress(address)), port), 5500);
            connection.setSoTimeout(150000);
            DataOutputStream out = new DataOutputStream(connection.getOutputStream());
            out.writeShort(packet.length);
            out.write(packet);
            out.flush();
            onCode.accept(comparisonCode(packet));
            byte[] answer = new byte[29];
            new DataInputStream(connection.getInputStream()).readFully(answer);
            return response(packet, answer);
        }
    }

    void cancel() {
        try { socket.close(); } catch (IOException ignored) {}
    }
}

package app.vibeanywhere.android;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import com.jcraft.jsch.Identity;
import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;

final class DeviceKey implements Identity {
    private static final String ALIAS = "vibe-anywhere-device-ssh-v1";
    static final String ALGORITHM = "ecdsa-sha2-nistp256";
    private final String alias;
    private final PrivateKey privateKey;
    private final byte[] publicBlob;
    final boolean previouslyGenerated;

    private DeviceKey(String alias, PrivateKey privateKey, ECPublicKey publicKey, boolean previouslyGenerated) {
        this.alias = alias;
        this.privateKey = privateKey;
        this.publicBlob = encodePublicKey(publicKey);
        this.previouslyGenerated = previouslyGenerated;
    }

    static DeviceKey load() throws Exception { return load(ALIAS); }

    static String targetAlias(WorkspaceConnection.Endpoint target) throws Exception {
        byte[] digest = java.security.MessageDigest.getInstance("SHA-256")
                .digest(bytes(target.user + " " + target.key));
        return "vibe-anywhere-target-v1-" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest);
    }

    DeviceKey forTarget(WorkspaceConnection.Route route) throws Exception {
        return route.separateKey ? load(targetAlias(route.target)) : this;
    }

    private static synchronized DeviceKey load(String alias) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        boolean previouslyGenerated = store.containsAlias(alias);
        if (!previouslyGenerated) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance(
                    KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build());
            generator.generateKeyPair();
        }
        return new DeviceKey(alias, (PrivateKey) store.getKey(alias, null),
                (ECPublicKey) store.getCertificate(alias).getPublicKey(), previouslyGenerated);
    }

    String authorizedKey() {
        return ALGORITHM + " " + Base64.getEncoder().encodeToString(publicBlob);
    }

    String fingerprint() {
        try {
            byte[] hash = java.security.MessageDigest.getInstance("SHA-256").digest(publicBlob);
            return "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(hash);
        } catch (java.security.NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }

    private static byte[] encodePublicKey(ECPublicKey key) {
        byte[] point = new byte[65];
        point[0] = 4;
        copyCoordinate(key.getW().getAffineX(), point, 1);
        copyCoordinate(key.getW().getAffineY(), point, 33);
        return sshStrings(bytes(ALGORITHM), bytes("nistp256"), point);
    }

    private static void copyCoordinate(BigInteger value, byte[] point, int offset) {
        byte[] raw = value.toByteArray();
        int length = Math.min(raw.length, 32);
        System.arraycopy(raw, raw.length - length, point, offset + 32 - length, length);
    }

    private static byte[] bytes(String value) {
        return value.getBytes(StandardCharsets.US_ASCII);
    }

    private static byte[] sshStrings(byte[]... values) {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            for (byte[] value : values) {
                out.writeInt(value.length);
                out.write(value);
            }
            return bytes.toByteArray();
        } catch (IOException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static byte[] readInteger(ByteBuffer der) {
        if (der.get() != 2) throw new IllegalArgumentException("Invalid ECDSA integer");
        int length = Byte.toUnsignedInt(der.get());
        if (length < 1 || length > 33 || length > der.remaining()) {
            throw new IllegalArgumentException("Invalid ECDSA integer length");
        }
        byte[] value = new byte[length];
        der.get(value);
        return value;
    }

    byte[] sign(byte[] data) throws java.security.GeneralSecurityException {
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(privateKey);
        signer.update(data);
        return signer.sign();
    }

    @Override public byte[] getSignature(byte[] data) {
        try {
            ByteBuffer der = ByteBuffer.wrap(sign(data));
            if (der.get() != 0x30 || Byte.toUnsignedInt(der.get()) != der.remaining()) {
                throw new IllegalArgumentException("Invalid ECDSA signature");
            }
            byte[] r = readInteger(der);
            byte[] s = readInteger(der);
            if (der.hasRemaining()) throw new IllegalArgumentException("Extra ECDSA data");
            return sshStrings(bytes(ALGORITHM), sshStrings(r, s));
        } catch (Exception error) {
            throw new IllegalStateException(Ui.text("Android Keystore 无法完成 SSH 签名"), error);
        }
    }

    @Override public byte[] getPublicKeyBlob() { return publicBlob.clone(); }
    @Override public boolean setPassphrase(byte[] passphrase) { return true; }
    @Override public String getAlgName() { return ALGORITHM; }
    @Override public String getName() { return alias; }
    @Override public boolean isEncrypted() { return false; }
    @Override public void clear() {}
}

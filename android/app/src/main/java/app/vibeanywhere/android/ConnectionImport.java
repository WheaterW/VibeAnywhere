package app.vibeanywhere.android;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

/** Offline connection settings only. Never accept an executable command or a device credential. */
final class ConnectionImport {
    static final String PREFIX = "VIBE-SSH-1:";
    static final int MAX_LENGTH = 8192;

    static WorkspaceConnection.Route parse(String text) {
        if (text == null || text.length() > MAX_LENGTH || !text.trim().startsWith(PREFIX))
            throw new IllegalArgumentException(Ui.text("请使用 Mac 版 Vibe Anywhere「手机扫码」生成的连接配置。"));
        String body = text.trim().substring(PREFIX.length());
        // Bound the nesting before calling Android's recursive JSON parser. V1 has
        // only a root object, a target and an optional jump host, and no arrays.
        int objects = 0;
        for (int i = 0; i < body.length(); i++) {
            char c = body.charAt(i);
            if (c == '[' || (c == '{' && ++objects > 3)) throw invalid();
        }
        try {
            JSONTokener tokens = new JSONTokener(body);
            JSONObject config = (JSONObject) tokens.nextValue();
            if (tokens.nextClean() != 0 || config.length() != (config.has("jump") ? 4 : 3)) throw invalid();
            String name = string(config, "label");
            String alias = string(config, "sshAlias");
            if (alias.isEmpty() || !name.equals(alias.substring(0, Math.min(44, alias.length())))) throw invalid();
            return new WorkspaceConnection.Route(name, endpoint(config.getJSONObject("target")),
                    config.has("jump") ? endpoint(config.getJSONObject("jump")) : null, "", alias);
        } catch (JSONException | ClassCastException invalidJson) {
            throw invalid();
        }
    }

    private static String string(JSONObject object, String field) throws JSONException {
        Object value = object.get(field);
        if (!(value instanceof String)) throw invalid();
        return (String) value;
    }

    private static WorkspaceConnection.Endpoint endpoint(JSONObject data) throws JSONException {
        if (data.length() != 4 || !(data.get("port") instanceof Integer)) throw invalid();
        String key = string(data, "key");
        WorkspaceConnection.Endpoint endpoint = new WorkspaceConnection.Endpoint(string(data, "address"),
                string(data, "user"), data.getInt("port"), key);
        if (!key.equals(endpoint.key)) throw invalid();
        // Require exactly one complete SSH public key, including the algorithm
        // inside the binary blob, before showing a fingerprint for confirmation.
        ByteBuffer bytes = ByteBuffer.wrap(keyBlob(endpoint));
        if (!fieldText(bytes).equals(endpoint.algorithm)) throw invalid();
        if (endpoint.algorithm.equals("ssh-ed25519")) {
            if (field(bytes).length != 32) throw invalid();
        } else if (endpoint.algorithm.equals("ssh-rsa")) {
            field(bytes); // public exponent
            field(bytes); // modulus
        } else {
            String curve = fieldText(bytes);
            if (!endpoint.algorithm.equals("ecdsa-sha2-" + curve)) throw invalid();
            byte[] point = field(bytes);
            int size = curve.equals("nistp256") ? 65 : curve.equals("nistp384") ? 97 : 133;
            if (point.length != size || point[0] != 4) throw invalid();
        }
        if (bytes.hasRemaining()) throw invalid();
        return endpoint;
    }

    private static byte[] keyBlob(WorkspaceConnection.Endpoint endpoint) {
        return Base64.getDecoder().decode(endpoint.key.substring(endpoint.algorithm.length() + 1));
    }

    private static byte[] field(ByteBuffer bytes) {
        if (bytes.remaining() < 4) throw invalid();
        int size = bytes.getInt();
        if (size < 1 || size > bytes.remaining()) throw invalid();
        byte[] value = new byte[size];
        bytes.get(value);
        return value;
    }

    private static String fieldText(ByteBuffer bytes) {
        return new String(field(bytes), StandardCharsets.US_ASCII);
    }

    static String fingerprint(WorkspaceConnection.Endpoint endpoint) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(keyBlob(endpoint));
            return "SHA256:" + Base64.getEncoder().withoutPadding().encodeToString(digest);
        } catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }

    private static IllegalArgumentException invalid() {
        return new IllegalArgumentException(Ui.text("连接配置不完整或格式有误，请在 Mac 上重新生成。"));
    }
}

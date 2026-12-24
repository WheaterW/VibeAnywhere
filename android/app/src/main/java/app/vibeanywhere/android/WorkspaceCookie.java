package app.vibeanywhere.android;

import java.nio.charset.StandardCharsets;

final class WorkspaceCookie {
    static final String BASE = "vibe_anywhere_auth";

    // Cookies are scoped to 127.0.0.1 rather than the loopback port, so each
    // saved profile uses its own cookie name to keep concurrent hosts apart.
    static String name(String profileId) {
        try {
            byte[] hash = java.security.MessageDigest.getInstance("SHA-256")
                    .digest(profileId.getBytes(StandardCharsets.UTF_8));
            StringBuilder name = new StringBuilder(BASE).append('_');
            for (int i = 0; i < 6; i++) {
                name.append(String.format(java.util.Locale.ROOT, "%02x", hash[i] & 0xff));
            }
            return name.toString();
        } catch (java.security.NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }

    private WorkspaceCookie() {}
}

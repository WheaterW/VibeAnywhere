package app.vibeanywhere.android;

public final class CookieTest {
    private static void check(boolean result, String description) {
        if (!result) throw new AssertionError(description);
    }

    public static void main(String[] args) {
        String first = WorkspaceCookie.name("0a0c4f6a-1111-4111-8111-111111111111");
        String second = WorkspaceCookie.name("9d8b7c6e-2222-4222-8222-222222222222");
        check(first.matches("vibe_anywhere_auth_[0-9a-f]{12}"), "prefixed cookie name");
        check(!first.equals(WorkspaceCookie.BASE), "separate from the legacy cookie");
        check(first.equals(WorkspaceCookie.name("0a0c4f6a-1111-4111-8111-111111111111")), "stable name");
        check(!first.equals(second), "profiles do not share a cookie");
        System.out.println("Android per-profile workspace cookie checks passed");
    }
}

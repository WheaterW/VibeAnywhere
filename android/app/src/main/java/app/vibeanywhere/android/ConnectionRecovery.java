package app.vibeanywhere.android;

/** Decisions shared by default-network callbacks and foreground reconciliation. */
final class ConnectionRecovery {
    enum Action { WAIT, OPEN, REPLACE_PENDING, PROBE, NONE }

    static Action next(boolean online, boolean changed, boolean opening, boolean ready,
                       boolean checking, long sinceLastCheck, boolean manual) {
        if (!online) return Action.WAIT;
        if (opening) return changed ? Action.REPLACE_PENDING : Action.NONE;
        if (!ready) return Action.OPEN;
        // An in-flight check for an older network schedules a fresh check on completion.
        if (checking) return Action.NONE;
        return changed || manual || sinceLastCheck >= 10_000 ? Action.PROBE : Action.NONE;
    }

    static long delay(int retry) {
        return Math.min(30_000L, 1000L << Math.min(retry, 5));
    }

    static long revisitDelay(long formerExpiry, long now) {
        // The server checks existing WebSockets every two seconds.
        return Math.max(0L, formerExpiry - now) + 5_000L;
    }
}

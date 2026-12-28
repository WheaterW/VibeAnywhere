package app.vibeanywhere.android;

import android.content.SharedPreferences;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class ConnectionProfiles {
    static final int LIMIT = 12;
    static final class Entry {
        final String id;
        final String name;
        final WorkspaceConnection.Route route;
        final String path;
        boolean shown;

        Entry(String id, String name, WorkspaceConnection.Route route, String path, boolean shown) {
            this.id = id;
            this.name = name;
            this.route = route;
            this.path = path;
            this.shown = shown;
        }

        String description() {
            String access = route.jump == null ? route.target.address : route.jump.address + " → " + route.target.address;
            return access;
        }
    }

    final List<Entry> entries = new ArrayList<>();
    private final SharedPreferences prefs;

    ConnectionProfiles(SharedPreferences prefs) {
        this.prefs = prefs;
        try {
            JSONArray values = new JSONArray(prefs.getString("profiles", "[]"));
            for (int i = 0; i < values.length(); i++) {
                JSONObject value = values.getJSONObject(i);
                entries.add(new Entry(value.getString("id"), value.getString("name"),
                        WorkspaceConnection.Route.read(value.getJSONObject("route")),
                        value.optString("path"), value.optBoolean("shown", true)));
            }
        } catch (JSONException | IllegalArgumentException ignored) {}
    }

    Entry find(String id) {
        for (Entry profile : entries) if (profile.id.equals(id)) return profile;
        return null;
    }

    static boolean shouldDisplay(String id, boolean hasPage, Entry selected,
                                 boolean browsingHosts, String openingHost) {
        if (openingHost != null) return id.equals(openingHost);
        if (browsingHosts) return false;
        return !hasPage || (selected != null && id.equals(selected.id));
    }

    Entry last() { return find(prefs.getString("profile", "")); }
    Entry updateSource() { return find(prefs.getString("update-profile", "")); }

    void select(Entry profile) { prefs.edit().putString("profile", profile.id).apply(); }

    void selectUpdateSource(Entry profile) {
        prefs.edit().putString("update-profile", profile == null ? "" : profile.id).apply();
    }

    void write() {
        JSONArray data = new JSONArray();
        try {
            for (Entry profile : entries) {
                data.put(new JSONObject().put("id", profile.id).put("name", profile.name)
                        .put("route", profile.route.json())
                        .put("path", profile.path).put("shown", profile.shown));
            }
        } catch (JSONException impossible) { throw new AssertionError(impossible); }
        prefs.edit().putString("profiles", data.toString()).apply();
    }

    /** Return the existing route on a repeat scan. Never replace a user's trust settings. */
    static Entry matchImport(List<Entry> entries, WorkspaceConnection.Route incoming) {
        Entry match = null;
        for (Entry item : entries) {
            WorkspaceConnection.Route route = item.route;
            boolean targetMatches = matches(route.target, incoming.target);
            boolean jumpMatches = matches(route.jump, incoming.jump);
            if (targetMatches && jumpMatches) {
                match = item;
            } else if (item.name.equals(incoming.label) || route.sshAlias.equalsIgnoreCase(incoming.sshAlias)) {
                throw new IllegalArgumentException(Ui.text("已有同名连接，线路不同。请在设置中核对原连接。"));
            }
        }
        if (match == null && entries.size() >= LIMIT)
            throw new IllegalArgumentException(Ui.text("最多可保存 ") + LIMIT + Ui.text(" 条连接，请先在设置中清理不再使用的连接。"));
        return match;
    }

    private static boolean matches(WorkspaceConnection.Endpoint saved, WorkspaceConnection.Endpoint incoming) {
        if (saved == null || incoming == null) return saved == incoming;
        if (saved.port != incoming.port || !saved.address.equalsIgnoreCase(incoming.address)) return false;
        if (!saved.key.equals(incoming.key))
            throw new IllegalArgumentException(saved.address + Ui.text(" 的主机公钥和已保存的不同。请核验指纹后再手动更新。"));
        return saved.user.equals(incoming.user);
    }

    Entry save(Entry original, String name, WorkspaceConnection.Route route, String path) {
        Entry item = new Entry(original == null ? UUID.randomUUID().toString() : original.id,
                name, route, path, original == null || original.shown);
        if (original == null) entries.add(item);
        else entries.set(entries.indexOf(original), item);
        write();
        return item;
    }
}

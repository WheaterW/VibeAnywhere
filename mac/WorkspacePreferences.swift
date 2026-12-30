import Foundation

/// These are the size choices accepted by the workspace, including 0 for full width.
/// Keep a preset separate from the live layout, host preferences and agent settings.
struct WorkspaceDisplay: Equatable {
    static let zoomSteps = Array(stride(from: 60, through: 200, by: 10))
    // Dragged widths need not be one of the menu shortcuts.
    static let widthRanges = ["chat-width": 300...16384, "sidebar-width": 248...4096]
    static let fields: [(key: String, choices: [Int])] = [
        ("base", Array(12...24)), ("chat", Array(12...26)),
        ("chat-width", [720, 960, 1200, 1440, 1680, 1920, 0]),
        ("composer", Array(12...26)), ("terminal", Array(10...24)),
        ("sessions", Array(12...24)), ("sidebar-width", [248, 280, 320, 376, 420, 480, 560, 640, 720]),
        ("files", Array(12...24)),
        ("preview", Array(12...26)), ("table-column", [72, 88, 112, 144, 180, 220, 280]),
        ("pdf", [75, 90, 100, 110, 125, 150, 175, 200])
    ]
    let sizes: [String: Int]
    let zoom: Int

    init(sizes: [String: Int] = [:], zoom: Int = 100) {
        var valid = [String: Int]()
        for (key, choices) in Self.fields {
            if let value = sizes[key], choices.contains(value) || Self.widthRanges[key]?.contains(value) == true {
                valid[key] = value
            }
        }
        self.sizes = valid
        self.zoom = Self.zoomSteps.contains(zoom) ? zoom : 100
    }

    enum ZoomAction {
        case increase, decrease, reset

        static func shortcut(_ key: String, shift: Bool) -> Self? {
            switch key {
            case "+", "=": return .increase
            case "-" where !shift: return .decrease
            case "0" where !shift: return .reset
            default: return nil
            }
        }

        func apply(to current: Int, defaultZoom: Int) -> Int {
            switch self {
            case .increase: return WorkspaceDisplay.zoomSteps.first { $0 > current } ?? current
            case .decrease: return WorkspaceDisplay.zoomSteps.last { $0 < current } ?? current
            case .reset: return defaultZoom
            }
        }
    }
}


/// Keep the existing per-alias locations when upgrading the standalone client.
struct WorkspacePreferences {
    private let defaults: UserDefaults
    private let restoreKey = "restoreSSHWorkspaceAtLaunch"
    private let hostKey = "sshSelectedAlias"
    private let locationsKey = "workspaceLocationsByAlias"
    private let pinnedHostsKey = "sshPinnedTabAliases"
    private let displaySettingsKey = "workspaceDisplaySettings"
    private let displayDefaultsKey = "workspaceDisplayDefaults.v1"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        defaults.register(defaults: [restoreKey: true])
    }

    var restoreAtLaunch: Bool {
        get { defaults.bool(forKey: restoreKey) }
        nonmutating set { defaults.set(newValue, forKey: restoreKey) }
    }

    var startupHost: String? { restoreAtLaunch ? lastHost : nil }

    var lastHost: String? {
        guard let alias = defaults.string(forKey: hostKey), SSHHost.valid(alias) else { return nil }
        return alias
    }

    func rememberHost(_ alias: String) {
        guard SSHHost.valid(alias) else { return }
        defaults.set(alias, forKey: hostKey)
    }

    // A hint for an already verified service. Never persist a session cookie or proof.
    func endpointPort(for alias: String, version: String) -> Int? {
        guard SSHHost.valid(alias), !version.isEmpty,
              let entry = defaults.dictionary(forKey: "verifiedEndpoint." + alias),
              entry["version"] as? String == version, let port = entry["port"] as? Int,
              (1024...65535).contains(port) else { return nil }
        return port
    }

    func rememberEndpoint(_ port: Int, for alias: String, version: String) {
        guard SSHHost.valid(alias), (1024...65535).contains(port), !version.isEmpty else { return }
        defaults.set(["port": port, "version": version], forKey: "verifiedEndpoint." + alias)
    }

    func forgetEndpoint(for alias: String) {
        defaults.removeObject(forKey: "verifiedEndpoint." + alias)
    }

    var pinnedHosts: [String] {
        (defaults.stringArray(forKey: pinnedHostsKey) ?? []).filter(SSHHost.valid)
    }

    // Remember which hosts have pinned session tabs so they reconnect at launch.
    func rememberPinned(_ pinned: Bool, for alias: String) {
        guard SSHHost.valid(alias) else { return }
        var hosts = pinnedHosts.filter { $0 != alias }
        if pinned { hosts.append(alias) }
        defaults.set(hosts, forKey: pinnedHostsKey)
    }

    var displaySettingsJSON: String? {
        get { defaults.string(forKey: displaySettingsKey) }
        nonmutating set {
            if let newValue { defaults.set(newValue, forKey: displaySettingsKey) }
            else { defaults.removeObject(forKey: displaySettingsKey) }
        }
    }

    private var displayPayload: [String: Any] {
        guard let text = displaySettingsJSON,
              let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else { return [:] }
        return object
    }

    var themeMode: String? { (displayPayload["theme"] as? [String: String])?["mode"] }

    func currentDisplay(zoom: Int) -> WorkspaceDisplay {
        let sizes = displayPayload["sizes"] as? [String: Any] ?? [:]
        return WorkspaceDisplay(sizes: sizes.compactMapValues { $0 as? Int }, zoom: zoom)
    }

    // Without an explicit preset, preserve the earlier behavior of remembering the last sizes.
    var displayDefaults: WorkspaceDisplay? {
        get {
            guard let saved = defaults.dictionary(forKey: displayDefaultsKey),
                  let sizes = saved["sizes"] as? [String: Int], let zoom = saved["zoom"] as? Int else { return nil }
            // Until the first full preset, unpinned fields still remember their last value.
            if let pinned = saved["pinned"] as? [String] {
                var live = currentDisplay(zoom: zoom).sizes
                for field in pinned { live[field] = sizes[field] }
                return WorkspaceDisplay(sizes: live, zoom: zoom)
            }
            return WorkspaceDisplay(sizes: sizes, zoom: zoom)
        }
        nonmutating set {
            guard let newValue else { defaults.removeObject(forKey: displayDefaultsKey); return }
            defaults.set(["sizes": newValue.sizes, "zoom": newValue.zoom], forKey: displayDefaultsKey)
        }
    }

    func saveSize(_ key: String, value: Int?) {
        guard WorkspaceDisplay.fields.contains(where: { $0.key == key }) else { return }
        if let value, WorkspaceDisplay(sizes: [key: value]).sizes[key] == nil { return }
        let stored = defaults.dictionary(forKey: displayDefaultsKey)
        var sizes = stored?["sizes"] as? [String: Int] ?? [:]
        sizes[key] = value
        var payload: [String: Any] = ["sizes": sizes, "zoom": displayDefaults?.zoom ?? 100]
        if stored == nil || stored?["pinned"] != nil {
            var pinned = Set(stored?["pinned"] as? [String] ?? [])
            pinned.insert(key)
            payload["pinned"] = Array(pinned)
        }
        defaults.set(payload, forKey: displayDefaultsKey)
    }

    @discardableResult
    func applyDisplay(_ display: WorkspaceDisplay, previewOnly: Bool = false, only: String? = nil, theme: [String: String]? = nil) -> String? {
        var payload = displayPayload
        var sizes = payload["sizes"] as? [String: Any] ?? [:]
        for (key, _) in WorkspaceDisplay.fields where !previewOnly || key == "preview" || key == "pdf" {
            if only == nil || only == key { sizes[key] = display.sizes[key] }
        }
        payload["sizes"] = sizes
        if let theme { payload["theme"] = theme }
        payload["action"] = "set"
        payload.removeValue(forKey: "seedLayout")
        guard let data = try? JSONSerialization.data(withJSONObject: payload) else { return nil }
        let text = String(decoding: data, as: UTF8.self)
        displaySettingsJSON = text
        return text
    }

    private func validPath(_ path: String) -> Bool {
        path.hasPrefix("/") && path.utf8.count <= 4096 && !path.utf8.contains(0)
    }

    func path(for alias: String) -> String? {
        guard SSHHost.valid(alias) else { return nil }
        // An explicit “全部目录” wins over the active tab's working directory.
        let path = defaults.dictionary(forKey: locationsKey)?[alias] as? String
            ?? defaults.dictionary(forKey: "workspaceTab." + alias)?["cwd"] as? String
        guard let path, validPath(path) else { return nil }
        return path
    }

    func includesDescendants(for alias: String) -> Bool {
        defaults.object(forKey: "workspaceDescendants." + alias) as? Bool ?? true
    }

    func rememberPath(_ path: String, for alias: String, descendants: Bool = true) {
        guard SSHHost.valid(alias), path.isEmpty || validPath(path) else { return }
        var locations = defaults.dictionary(forKey: locationsKey) ?? [:]
        locations[alias] = path
        defaults.set(locations, forKey: locationsKey)
        defaults.set(descendants, forKey: "workspaceDescendants." + alias)
    }

    func rememberActiveTab(_ tab: [String: Any], for alias: String) {
        guard SSHHost.valid(alias), let kind = tab["kind"] as? String,
              ["codex", "claude", "agy", "shell"].contains(kind) else { return }
        var value: [String: String] = [:]
        if let cwd = tab["cwd"] as? String, validPath(cwd) { value["cwd"] = cwd }
        if let id = tab["id"] as? String ?? tab["token"] as? String,
           !id.isEmpty, id.utf8.count <= 128 {
            value["tab"] = kind + ":" + id
        }
        let key = "workspaceTab." + alias
        if !value.isEmpty, defaults.dictionary(forKey: key) as? [String: String] != value {
            defaults.set(value, forKey: key)
        }
    }

    func lastTab(for alias: String) -> String? {
        defaults.dictionary(forKey: "workspaceTab." + alias)?["tab"] as? String
    }
}

/// Startup probes complete in arbitrary order. Present one decision, then install
/// in the original host order. Only a matching attempt may release the next job.
struct StartupUpgrades<Offer> {
    private let order: [String]
    private var checking: Set<String>
    private var offers: [String: Offer] = [:]
    private var running: String?
    private var approved = false

    init(hosts: [String]) {
        var seen = Set<String>()
        order = hosts.filter { seen.insert($0).inserted }
        checking = seen
    }

    var ready: Bool { checking.isEmpty && !approved && !offers.isEmpty }
    var waiting: [(String, Offer)] {
        order.compactMap { host in offers[host].map { (host, $0) } }
    }

    mutating func checked(_ host: String, offer: Offer? = nil) {
        guard checking.remove(host) != nil else { return }
        offers[host] = offer
    }

    mutating func remove(_ host: String) {
        checking.remove(host)
        offers.removeValue(forKey: host)
        if running == host { running = nil }
    }

    mutating func approve() {
        if ready { approved = true }
    }

    mutating func next() -> (String, Offer)? {
        guard approved, running == nil, let (host, offer) = waiting.first else { return nil }
        running = host
        offers.removeValue(forKey: host)
        return (host, offer)
    }
}

import Foundation

/// Keep the existing per-alias locations when upgrading the standalone client.
struct WorkspacePreferences {
    private let defaults: UserDefaults
    private let restoreKey = "restoreSSHWorkspaceAtLaunch"
    private let hostKey = "sshSelectedAlias"
    private let locationsKey = "workspaceLocationsByAlias"
    private let pinnedHostsKey = "sshPinnedTabAliases"
    private let displaySettingsKey = "workspaceDisplaySettings"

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

    func path(for alias: String) -> String? {
        guard let path = defaults.dictionary(forKey: locationsKey)?[alias] as? String,
              path.hasPrefix("/") else { return nil }
        return path
    }

    func rememberPath(_ path: String, for alias: String) {
        guard SSHHost.valid(alias), path.isEmpty || path.hasPrefix("/") else { return }
        var locations = defaults.dictionary(forKey: locationsKey) ?? [:]
        // An empty selection means “全部目录”, including after the next launch.
        locations[alias] = path.isEmpty ? nil : path
        defaults.set(locations, forKey: locationsKey)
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

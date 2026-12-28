import AnywhereCore
import SwiftUI
import Network
import WebKit

/// One owner per window. Pages keep their own tunnel, cookie store, tabs and download.
@MainActor @Observable final class Desk {
    private(set) var pages: [UUID: Workspace] = [:]
    var selected: UUID?
    var current: Workspace? { selected.flatMap { pages[$0] } }
    var report: Report?
    var browserReport: Report?
    @ObservationIgnored private var handoff: BrowserReport?

    func openInBrowser(_ report: Report) {
        handoff?.stop()
        do {
            let copy = try BrowserReport(report)
            handoff = copy
            copy.start { [weak self, weak copy] failed in
                guard let self, self.handoff === copy else { return }
                self.handoff = nil
                if failed { self.notice = l("Could not open the browser.") }
            }
        } catch { notice = l("Could not open the browser.") }
    }
    var sharedFile: SharedFile?
    var notice: String?
    var profileList: [Profile] = []
    private(set) var online = true
    private var active = true
    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private var started = false
    @ObservationIgnored private var lastPath: String?

    func begin(_ servers: ServerList) {
        guard !started else { return }
        started = true
        profileList = servers.entries
        monitor.pathUpdateHandler = { [weak self] path in
            let available = path.status != .unsatisfied
            let route = path.availableInterfaces.filter { path.usesInterfaceType($0.type) }.map(\.name).sorted().joined()
            Task { @MainActor in self?.setNetwork(available, route) }
        }
        monitor.start(queue: DispatchQueue(label: "app.vibeanywhere.network"))
        let saved = UserDefaults.standard
        if saved.bool(forKey: "autoConnect"), let last = saved.string(forKey: "lastHost"),
           let profile = profileList.first(where: { $0.id.uuidString == last }) {
            select(profile)
        }
        for host in servers.entries where servers.restorePins(host) && pages[host.id] == nil {
            connect(host)
            if selected == nil { selected = host.id }
        }
    }

    deinit { monitor.cancel() }

    private func setNetwork(_ available: Bool, _ route: String) {
        let changed = available != online || (lastPath != nil && lastPath != route)
        online = available
        lastPath = route
        if changed { foreground(active) }
    }

    func foreground(_ enabled: Bool) {
        active = enabled
        for page in pages.values { page.foreground(active && online) }
    }

    private func connect(_ profile: Profile) {
        let page = Workspace(profile, desk: self)
        pages[profile.id] = page
        page.foreground(active && online)
    }

    func select(_ profile: Profile) {
        if let current, current.profile != profile { current.checkpoint() }
        if pages[profile.id] == nil { connect(profile) }
        else if pages[profile.id]?.issue != nil { pages[profile.id]?.restart() }
        selected = profile.id
        UserDefaults.standard.set(profile.id.uuidString, forKey: "lastHost")
    }

    func close(_ profile: Profile, forget: Bool = false) {
        pages.removeValue(forKey: profile.id)?.disconnect()
        if selected == profile.id { selected = nil }
        if UserDefaults.standard.string(forKey: "lastHost") == profile.id.uuidString {
            UserDefaults.standard.removeObject(forKey: "lastHost")
        }
        UserDefaults.standard.removeObject(forKey: "pins." + profile.id.uuidString)
        if forget { Checkpoints.remove(profile.id) }
    }

    func update(_ entries: [Profile]) {
        for old in profileList where !entries.contains(old) {
            if let new = entries.first(where: { $0.id == old.id && $0.target == old.target && $0.jump == old.jump }) {
                pages[old.id]?.rename(new)
            } else { close(old, forget: true) }
        }
        profileList = entries
        for page in pages.values { page.updateChoices() }
        broadcastTabs()
    }

    // Share display metadata only. Host identity comes from the owning connection.
    func broadcastTabs() {
        let connected = profileList.compactMap { pages[$0.id] }.filter { $0.ready }
        for destination in connected {
            var foreign: [[String: Any]] = []
            for source in connected where source !== destination {
                for tab in source.tabs {
                    foreign.append(["host": source.profile.id.uuidString, "hostLabel": source.profile.label,
                                    "key": tab.key, "title": tab.title, "kind": tab.kind ?? "",
                                    "connection": tab.connection, "pinned": tab.pinned, "pinnedAt": tab.pinnedAt ?? 0])
                }
            }
            destination.command("window.workspaceForeignTabs?.(value)", value: foreign)
        }
    }

    func routeTab(_ action: String, host: UUID, key: String, from source: Workspace) {
        guard source === current, source.ready, let target = pages[host], target !== source,
              target.ready, target.tabs.contains(where: { $0.key == key }) else { return }
        switch action {
        case "activate":
            select(target.profile)
            target.command("window.workspaceActivateTab?.(value)", value: key)
        case "close": target.command("window.workspaceCloseTab?.(value)", value: key)
        case "pin": target.command("window.workspaceTogglePin?.(value)", value: key)
        default: break
        }
    }

    func cycle(_ step: Int) {
        let open = profileList.filter { pages[$0.id] != nil }
        guard !open.isEmpty else { return }
        let index = open.firstIndex { $0.id == selected } ?? 0
        select(open[(index + step + open.count) % open.count])
    }

    func applyLanguage() {
        for page in pages.values {
            page.command("window.workspaceSetLanguage?.(value)", value: ClientSettings.language)
        }
    }

    func settings(_ payload: [String: Any], from source: Workspace) {
        switch payload["action"] as? String {
        case "request":
            if let saved = ClientSettings.display {
                source.command("window.workspaceApplyDisplaySettings?.(value)", value: saved)
            }
            source.command("window.workspaceSetLanguage?.(value)", value: ClientSettings.language)
        case "language":
            guard let choice = payload["choice"] as? String, ["en", "zh-CN", "system"].contains(choice) else { return }
            UserDefaults.standard.set(choice, forKey: "language")
            applyLanguage()
        case "set":
            let settings = payload.filter { ["sizes", "sizeDefaults", "draftLines", "hiddenAgents", "fileHost", "theme"].contains($0.key) }
            guard let data = try? JSONSerialization.data(withJSONObject: settings) else { return }
            UserDefaults.standard.set(String(decoding: data, as: UTF8.self), forKey: "display")
            for page in pages.values where page !== source {
                page.command("window.workspaceApplyDisplaySettings?.(value)", value: settings)
            }
        default: break
        }
    }

    var choices: [[String: String]] { profileList.map { ["key": $0.id.uuidString, "label": $0.label] } }

    func openFile(_ payload: [String: Any], from source: Workspace) {
        guard current === source, let id = payload["host"] as? String,
              let target = profileList.first(where: { $0.id.uuidString == id }),
              let path = payload["path"] as? String, !path.isEmpty else { return }
        select(target)
        current?.pendingFile = payload.filter { ["path", "line", "page", "fragment", "cwd"].contains($0.key) }
        current?.deliverFile()
    }
}

enum ClientSettings {
    static var language: String { UserDefaults.standard.string(forKey: "language") ?? "system" }
    static var display: String? { UserDefaults.standard.string(forKey: "display") }
}

enum Checkpoints {
    private static var directory: URL { URL.applicationSupportDirectory.appending(path: "Workspaces", directoryHint: .isDirectory) }
    static func file(_ id: UUID) -> URL { directory.appending(path: id.uuidString + ".json") }
    static func remove(_ id: UUID) { try? FileManager.default.removeItem(at: file(id)) }
    static func load(_ id: UUID) -> String? {
        guard let data = try? Data(contentsOf: file(id)), data.count <= 8 * 1024 * 1024 else { return nil }
        return String(data: data, encoding: .utf8)
    }
    static func save(_ text: String, id: UUID) throws {
        var folder = directory
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var options = URLResourceValues()
        options.isExcludedFromBackup = true
        try folder.setResourceValues(options)
        try Data(text.utf8).write(to: file(id), options: [.atomic, .completeFileProtection])
    }
}

struct LiveTab: Decodable, Identifiable {
    let key: String
    let title: String
    let active: Bool
    let pinned: Bool
    let connection: String
    let kind: String?
    let pinnedAt: Double?
    var id: String { key }
}

struct Report: Identifiable {
    let id = UUID()
    let markup: String
}

struct IsolatedReport: UIViewRepresentable {
    let report: Report
    final class Gate: NSObject, WKNavigationDelegate {
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.request.url?.absoluteString == "about:blank" &&
                            action.targetFrame?.isMainFrame == true && action.navigationType == .other ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Gate { Gate() }
    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        // Enforce the offline policy even when the server supplies no CSP.
        let policy = """
        <!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src data:; form-action 'none'; base-uri 'none'">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        """
        view.loadHTMLString(policy + report.markup, baseURL: nil)
        return view
    }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

// iOS browsers cannot open a file from the app sandbox. Hand off only the
// selected document on a fresh loopback port, with no workspace routing.
@MainActor private final class BrowserReport {
    private let listener: NWListener
    private let path = "/" + UUID().uuidString + "/report.html"
    private let html: Data
    private var connections: [NWConnection] = []
    private var task = UIBackgroundTaskIdentifier.invalid
    private var finish: ((Bool) -> Void)?
    private var sent = false

    init(_ report: Report) throws {
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: params)
        html = Data(report.markup.utf8)
    }

    func start(_ completion: @escaping (Bool) -> Void) {
        finish = completion
        task = UIApplication.shared.beginBackgroundTask { [weak self] in self?.stop(true) }
        listener.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {
                guard let self, self.finish != nil else { return }
                switch state {
                case .ready:
                    guard let port = self.listener.port,
                          let url = URL(string: "http://127.0.0.1:\(port.rawValue)\(self.path)") else {
                        self.stop(true); return
                    }
                    UIApplication.shared.open(url) { [weak self] opened in if !opened { self?.stop(true) } }
                case .failed: self.stop(true)
                default: break
                }
            }
        }
        listener.newConnectionHandler = { [weak self] socket in
            MainActor.assumeIsolated {
                guard let self, self.finish != nil, !self.sent, self.connections.count < 8 else {
                    socket.cancel(); return
                }
                self.connections.append(socket)
                socket.start(queue: .main)
                self.receive(socket, Data())
            }
        }
        listener.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now()+25) { [weak self] in self?.stop(true) }
    }

    private func receive(_ socket: NWConnection, _ previous: Data) {
        socket.receive(minimumIncompleteLength: 1, maximumLength: 16384 - previous.count) { [weak self] part, _, end, error in
            MainActor.assumeIsolated {
                guard let self, self.finish != nil, !self.sent, let part, error == nil else { socket.cancel(); return }
                let data = previous + part
                let request = String(decoding: data, as: UTF8.self)
                guard request.contains("\r\n\r\n") else {
                    if !end && data.count < 16384 { self.receive(socket, data) } else { socket.cancel() }
                    return
                }
                let lines = request.components(separatedBy: "\r\n")
                guard let port = self.listener.port, lines.first == "GET \(self.path) HTTP/1.1",
                      lines.prefix(while: { !$0.isEmpty }).contains(where: { $0.lowercased() == "host: 127.0.0.1:\(port.rawValue)" })
                else { socket.cancel(); return }
                self.sent = true
                self.listener.cancel()
                let header = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n"
                    + "Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
                    + "Content-Security-Policy: sandbox allow-scripts allow-downloads allow-forms; frame-ancestors 'none'\r\n"
                    + "Connection: close\r\nContent-Length: \(self.html.count)\r\n\r\n"
                socket.send(content: Data(header.utf8), completion: .idempotent)
                socket.send(content: self.html, completion: .contentProcessed { [weak self] error in
                    MainActor.assumeIsolated { self?.stop(error != nil) }
                })
            }
        }
    }

    func stop(_ failed: Bool = false) {
        listener.cancel()
        connections.forEach { $0.cancel() }
        connections.removeAll()
        if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid }
        finish?(failed)
        finish = nil
    }
}

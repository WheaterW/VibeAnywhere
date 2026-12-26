import SwiftUI
import AnywhereCore
import WebKit

struct Browser: UIViewRepresentable {
    let page: WKWebView
    func makeUIView(context: Context) -> WKWebView { page }
    func updateUIView(_ view: WKWebView, context: Context) {}
}

private final class PageHandler: NSObject, WKScriptMessageHandler {
    weak var owner: Workspace?
    @MainActor func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receive(message)
    }
}

@MainActor @Observable final class Workspace: NSObject, WKNavigationDelegate {
    private(set) var profile: Profile
    private(set) var page: WKWebView?
    private(set) var issue: ClientIssue?
    private(set) var ready = false
    private(set) var recovering = false
    private(set) var retry = 0
    private(set) var reconnects = 0
    private(set) var latency: Int?
    private(set) var connectedAt: Date?
    private(set) var checkedAt: Date?
    private(set) var connectionTime: Int?
    private(set) var recoveryCount = 0
    private(set) var recoveryTime = 0
    private(set) var tabs: [LiveTab] = []
    private(set) var download: DownloadCursor?
    private(set) var paused = false
    private(set) var completed: SharedFile?
    var pendingFile: [String: Any]?

    @ObservationIgnored private weak var desk: Desk?
    @ObservationIgnored private var tunnel: WorkspaceTunnel?
    @ObservationIgnored private var pageTunnel: WorkspaceTunnel?
    @ObservationIgnored private var generation = UUID()
    @ObservationIgnored private var active = false
    @ObservationIgnored private var closed = false
    @ObservationIgnored private var tunnelMs = 0
    @ObservationIgnored private var began = Date()
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var probe: Task<Void, Never>?
    @ObservationIgnored private var watchdog: Task<Void, Never>?
    @ObservationIgnored private var snapshot: String?
    @ObservationIgnored private var warned = false
    @ObservationIgnored private var transfer: Task<Void, Never>?
    @ObservationIgnored private var destination: SharedFile?
    @ObservationIgnored private var transferID = UUID()

    init(_ profile: Profile, desk: Desk) {
        self.profile = profile
        self.desk = desk
        if let text = Checkpoints.load(profile.id),
           let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
           object["tabs"] is [Any] { snapshot = text }
    }

    func rename(_ profile: Profile) {
        self.profile = profile
        command("document.title = value", value: profile.label)
    }

    func disconnect() {
        closed = true
        invalidate()
        cancelDownload()
        snapshot = nil
        tabs = []
    }

    func foreground(_ value: Bool) {
        active = value
        probe?.cancel()
        guard !closed else { return }
        if !value {
            checkpoint()
            stopTransfer()
            return
        }
        if ready {
            monitor(immediate: true)
        } else if RecoveryPolicy.canResume(issue) && work == nil && (page == nil || recovering) {
            start(keepPage: recovering)
        }
    }

    func restart() { start() }

    func command(_ script: String, value: Any = "") {
        page?.callAsyncJavaScript("return " + script, arguments: ["value": value], in: nil, in: .page,
                                  completionHandler: nil)
    }

    func deliverFile() {
        guard ready, let pendingFile else { return }
        command("window.workspaceOpenFileFromNative?.(value)", value: pendingFile)
        self.pendingFile = nil
    }

    func updateChoices() {
        guard let desk else { return }
        command("typeof hostChoices !== 'undefined' && (hostChoices.splice(0,hostChoices.length,...value), renderFileHostChoices(),true)",
                value: desk.choices)
    }

    func checkpoint() {
        guard let page, ready else { return }
        let token = generation
        Task { await remember(page, token: token) }
    }

    private func remember(_ page: WKWebView, token: UUID) async {
        guard let text = try? await page.evaluateJavaScript("window.anywhereCheckpoint?.()") as? String,
              generation == token else { return }
        store(text)
    }

    private func store(_ text: String) {
        guard snapshot != text, !closed, text.utf8.count <= 32 * 1024 * 1024,
              text.first == "{" else { return }
        snapshot = text
        do {
            guard text.utf8.count <= 8 * 1024 * 1024 else { throw ClientIssue.unavailable }
            try Checkpoints.save(text, id: profile.id)
            warned = false
        } catch {
            Checkpoints.remove(profile.id)
            if !warned { desk?.notice = l("This draft is only in memory. Keep the app open until you save it.") }
            warned = true
        }
    }

    private func invalidate(keepPage: Bool = false) {
        generation = UUID()
        work?.cancel()
        work = nil
        probe?.cancel()
        probe = nil
        watchdog?.cancel()
        watchdog = nil
        stopTransfer()
        recovering = keepPage && page != nil && pageTunnel != nil && (ready || recovering)
        ready = false
        if recovering {
            pageTunnel?.suspendTransport()
        } else {
            page?.navigationDelegate = nil
            page?.stopLoading()
            page = nil
            tabs = []
            desk?.broadcastTabs()
            pageTunnel?.close()
        }
        if tunnel !== pageTunnel { tunnel?.close() }
        if !recovering { pageTunnel = nil }
        tunnel = nil
    }

    private func start(attempt: Int = 0, delay: Int = 0, keepPage: Bool = false) {
        guard !closed else { return }
        let previous = ready && !keepPage ? page : nil
        invalidate(keepPage: keepPage)
        let token = generation
        issue = nil
        retry = attempt
        work = Task {
            if let previous { await remember(previous, token: token) }
            guard generation == token else { return }
            defer { if generation == token { work = nil } }
            do {
                if delay > 0 { try await Task.sleep(for: .seconds(delay)) }
                guard active else { return }
                began = Date()
                let started = ProcessInfo.processInfo.systemUptime
                let connection = try await WorkspaceTunnel.open(profile, identity: DeviceKey.workspace.load(),
                    jumpIdentity: profile.jump == nil ? nil : DeviceKey.jump.load())
                guard generation == token else { connection.close(); return }
                tunnelMs = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
                tunnel = connection
                connection.whenClosed { [weak owner = self] in
                    Task { @MainActor in owner?.failed(.connection, token: token) }
                }
                try await display(connection, token: token)
            } catch {
                failed(error as? ClientIssue ?? .connection, token: token)
            }
        }
    }

    private func failed(_ reason: ClientIssue, token: UUID) {
        guard token == generation, !closed else { return }
        if let delay = RecoveryPolicy.retryDelay(for: reason, attempt: retry) {
            start(attempt: retry + 1, delay: active && !(ready && retry == 0) ? delay : 0, keepPage: true)
        } else {
            invalidate()
            issue = reason
        }
    }

    func checkNow() { monitor(immediate: true) }

    private func monitor(immediate: Bool, refreshing: Bool = true) {
        probe?.cancel()
        guard active, let tunnel else { return }
        let token = generation
        probe = Task { [weak self] in
            var wait = immediate ? 0 : 35
            var missed = false
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: .seconds(wait))
                    let start = Date()
                    try await tunnel.check(timeout: immediate && refreshing && (wait == 0 || missed) ? 2.5 : 6)
                    guard let self, self.generation == token, !Task.isCancelled else { return }
                    self.checkedAt = Date()
                    self.latency = max(0, Int(-start.timeIntervalSinceNow * 1000))
                    if (wait == 0 && refreshing) || missed {
                        self.command("window.workspaceReconnected?.()")
                        self.resumeDownload()
                    }
                    if let stats = try? await self.page?.evaluateJavaScript("window.workspaceRecoveryStats?.()") as? [String: Int] {
                        self.recoveryCount = stats["count"] ?? 0
                        self.recoveryTime = stats["lastMs"] ?? 0
                    }
                    missed = false
                    wait = 35
                } catch {
                    guard !Task.isCancelled else { return }
                    let reason = error as? ClientIssue ?? .connection
                    if missed || reason == .expired {
                        self?.failed(reason, token: token)
                        return
                    }
                    missed = true
                    wait = immediate && refreshing ? 0 : 2
                }
            }
        }
    }

    private func display(_ connection: WorkspaceTunnel, token: UUID) async throws {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let handler = PageHandler()
        handler.owner = self
        for name in ["workspaceCheckpoint", "workspaceTabs", "workspaceDisplaySettings", "workspaceOpenFile",
                     "interactiveHTML", "workspaceDropFailed"] {
            config.userContentController.add(handler, name: name)
        }
        guard let cookie = HTTPCookie(properties: [
            .name: WorkspaceLogin.name, .value: connection.login.cookie, .domain: "127.0.0.1",
            .path: "/", .expires: connection.login.expiration, .init("HttpOnly"): "TRUE"
        ]) else { throw ClientIssue.incompatible }
        if recovering, let page, let pageTunnel {
            await page.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
            guard generation == token else { return }
            if pageTunnel.route(to: connection) {
                watchdog = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(9)) } catch { return }
                    self?.reloadPage(token)
                }
                let result = try? await page.callAsyncJavaScript("return await window.workspaceReconnected?.(true)",
                    arguments: [:], in: nil, contentWorld: .page)
                guard generation == token else { return }
                if result as? Bool == true { connected(); return }
                watchdog?.cancel()
            }
            page.navigationDelegate = nil
            page.stopLoading()
            self.page = nil
            self.pageTunnel = nil
            pageTunnel.close()
            recovering = false
        }
        await config.websiteDataStore.httpCookieStore.setCookie(cookie)
        guard generation == token else { return }
        let browser = WKWebView(frame: .zero, configuration: config)
        browser.navigationDelegate = self
        browser.scrollView.contentInsetAdjustmentBehavior = .never
        browser.scrollView.bounces = false
        browser.scrollView.pinchGestureRecognizer?.isEnabled = false
        browser.scrollView.keyboardDismissMode = .interactive
        browser.allowsBackForwardNavigationGestures = false
        var url = URLComponents(url: connection.origin, resolvingAgainstBaseURL: false)!
        url.queryItems = [
            .init(name: "tunnelMs", value: String(tunnelMs)),
            .init(name: "ios", value: "1"), .init(name: "nativeBrand", value: "1"),
            .init(name: "fileDownload", value: "1"), .init(name: "label", value: profile.label),
            .init(name: "hostKey", value: profile.id.uuidString),
            .init(name: "uiLang", value: ClientSettings.language),
            .init(name: "systemLang", value: Bundle.main.preferredLocalizations.first)
        ]
        pageTunnel = connection
        page = browser
        browser.load(URLRequest(url: url.url!, timeoutInterval: 30))
        watchdog = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(55)) } catch { return }
            self?.failed(.timeout, token: token)
        }
    }

    private func local(_ url: URL) -> Bool {
        guard let origin = pageTunnel?.origin else { return false }
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port &&
            url.user == nil && url.password == nil
    }

    fileprivate func receive(_ message: WKScriptMessage) {
        guard let page, message.webView === page, message.frameInfo.isMainFrame,
              let origin = pageTunnel?.origin, message.frameInfo.securityOrigin.protocol == origin.scheme,
              message.frameInfo.securityOrigin.host == origin.host, message.frameInfo.securityOrigin.port == origin.port,
              let body = message.body as? String else { return }
        switch message.name {
        case "workspaceCheckpoint":
            store(body)
        case "interactiveHTML":
            guard desk?.current === self, body.utf8.count <= 32 * 1024 * 1024 else { return }
            desk?.report = Report(markup: body)
        case "workspaceDropFailed":
            desk?.notice = l("Wait for the destination folder to load, then drop the files there.")
        case "workspaceTabs":
            struct Summary: Decodable {
                let action: String
                let host: UUID?
                let key: String?
                let tabs: [LiveTab]?
                let pinned: Bool?
            }
            guard body.utf8.count <= 1024 * 1024,
                  let summary = try? JSONDecoder().decode(Summary.self, from: Data(body.utf8)) else { return }
            if summary.action == "sync", let reported = summary.tabs {
                tabs = reported
                UserDefaults.standard.set(summary.pinned ?? tabs.contains(where: \.pinned), forKey: "pins." + profile.id.uuidString)
                if ready { desk?.broadcastTabs() }
            } else if let host = summary.host, let key = summary.key {
                desk?.routeTab(summary.action, host: host, key: key, from: self)
            }
        case "workspaceDisplaySettings", "workspaceOpenFile":
            guard body.utf8.count <= 65536,
                  let payload = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any] else { return }
            if message.name == "workspaceOpenFile" { desk?.openFile(payload, from: self) }
            else { desk?.settings(payload, from: self) }
        default: break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard webView === page, let url = action.request.url else { return .cancel }
        if action.targetFrame?.isMainFrame == false && ["about:blank", "about:srcdoc"].contains(url.absoluteString) {
            return .allow
        }
        if local(url) {
            if url.path == "/api/file-download" && action.sourceFrame.isMainFrame {
                beginDownload(url)
                return .cancel
            }
            return (url.path == "/" || url.path.isEmpty) && action.targetFrame?.isMainFrame == true ? .allow : .cancel
        }
        if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
           ["http", "https"].contains(url.scheme), url.host != "127.0.0.1" {
            _ = await UIApplication.shared.open(url)
        }
        return .cancel
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === page else { return }
        let token = generation
        work = Task {
            defer { if generation == token { work = nil } }
            do {
                guard let source = Bundle.main.url(forResource: "WorkspaceBridge", withExtension: "js") else {
                    failed(.incompatible, token: token)
                    return
                }
                let script = try String(contentsOf: source, encoding: .utf8) + "\nreturn await installAnywhere(JSON.parse(saved));"
                let result = try await webView.callAsyncJavaScript(script, arguments: ["saved": snapshot ?? "{}"],
                                                                   in: nil, contentWorld: .page)
                guard generation == token else { return }
                guard result as? Bool == true else { failed(.unavailable, token: token); return }
                connected()
            } catch { failed(.connection, token: token) }
        }
    }

    private func connected() {
        recovering = false
        watchdog?.cancel()
        if connectedAt != nil { reconnects += 1 }
        connectedAt = Date()
        connectionTime = max(0, Int(-began.timeIntervalSinceNow * 1000))
        ready = true
        desk?.broadcastTabs()
        retry = 0
        updateChoices()
        deliverFile()
        resumeDownload()
        monitor(immediate: true, refreshing: false)
    }

    private func reloadPage(_ token: UUID) {
        guard generation == token else { return }
        ready = false
        recovering = false
        failed(.connection, token: token)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === page { reloadPage(generation) }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === page { failed(.connection, token: generation) }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if webView === page { failed(.connection, token: generation) }
    }
}

final class SharedFile: Identifiable {
    let url: URL
    init(name: String) throws {
        let manager = FileManager.default
        let directory = manager.temporaryDirectory.appending(path: "Anywhere-" + UUID().uuidString, directoryHint: .isDirectory)
        try manager.createDirectory(at: directory, withIntermediateDirectories: false)
        url = directory.appendingPathComponent(name)
        guard manager.createFile(atPath: url.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete]) else {
            try? manager.removeItem(at: directory)
            throw ClientIssue.unavailable
        }
    }
    deinit { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}

extension Workspace {
    private func beginDownload(_ url: URL) {
        guard download == nil && completed == nil else {
            desk?.notice = l("Finish sharing the previous file first.")
            return
        }
        do {
            let cursor = try DownloadCursor(url: url)
            destination = try SharedFile(name: cursor.name)
            download = cursor
            paused = false
            resumeDownload()
        } catch { desk?.notice = l("Download failed. Check the connection and available storage.") }
    }

    private func stopTransfer() {
        transferID = UUID()
        transfer?.cancel()
    }

    func cancelDownload() {
        stopTransfer()
        destination = nil
        download = nil
        completed = nil
        paused = false
    }

    func toggleDownload() {
        paused.toggle()
        if paused { stopTransfer() }
        else { resumeDownload() }
    }

    func share() {
        guard let completed, desk?.sharedFile == nil else { return }
        desk?.sharedFile = completed
        self.completed = nil
    }

    private func resumeDownload() {
        guard active, ready, !paused, let tunnel, let destination, let cursor = download,
              transfer == nil || transfer?.isCancelled == true else { return }
        let previous = transfer
        let token = UUID()
        transferID = token
        transfer = Task { [weak self] in
            await previous?.value
            var current = cursor
            var retries = 0
            defer { if self?.transferID == token { self?.transfer = nil } }
            while !Task.isCancelled && self?.transferID == token {
                do {
                    current = try await current.next(over: tunnel, to: destination.url)
                    guard let self, self.transferID == token else { return }
                    self.download = current
                    retries = 0
                    if current.finished {
                        self.completed = destination
                        self.destination = nil
                        self.download = nil
                        if self.desk?.current === self { self.share() }
                        return
                    }
                } catch {
                    guard !Task.isCancelled, self?.transferID == token else { return }
                    if error as? ClientIssue == .expired { self?.restart(); return }
                    if error is URLError && retries < 3 {
                        retries += 1
                        try? await Task.sleep(for: .seconds(retries))
                        continue
                    }
                    self?.paused = true
                    self?.desk?.notice = l("Download paused. Check storage and the connection. If the file changed, cancel and download again.")
                    return
                }
            }
        }
    }
}

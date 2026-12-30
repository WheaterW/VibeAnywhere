import AppKit
import Network
import WebKit

@MainActor
private enum ProjectCredits {
    static let author = "https://github.com/WheaterW"
    static let repository = author + "/VibeAnywhere"

    static func line(_ text: String, links: [(String, String)]) -> NSTextField {
        let label = NSTextField(labelWithString: "")
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        let title = NSMutableAttributedString(string: text, attributes: [
            .font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize),
            .foregroundColor: NSColor.secondaryLabelColor, .paragraphStyle: style
        ])
        for (name, address) in links {
            let range = (text as NSString).range(of: name)
            if range.location != NSNotFound, let url = URL(string: address) {
                title.addAttribute(.link, value: url, range: range)
            }
        }
        label.allowsEditingTextAttributes = true
        label.isSelectable = true
        label.attributedStringValue = title
        return label
    }

    static func footer() -> NSTextField {
        line("© 2026 WheaterW & contributors", links: [("WheaterW", author)])
    }
}

@MainActor
private final class DownloadMeter {
    let row: NSStackView
    let title: NSTextField
    private let status = NSTextField(labelWithString: L("正在连接…"))
    private let sizes = NSTextField(labelWithString: "")
    private let bar = NSProgressIndicator()
    private let formatter = ByteCountFormatter()
    private var timer: Timer?
    private var received: Int64 = 0
    private var total: Int64 = -1
    private var lastByteAt = ProcessInfo.processInfo.systemUptime
    private var message = L("正在下载…")
    private var awaitingResponse = true

    init(name: String) {
        title = NSTextField(labelWithString: name)
        title.lineBreakMode = .byTruncatingMiddle
        title.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        title.toolTip = name
        status.textColor = .secondaryLabelColor
        sizes.textColor = .secondaryLabelColor
        sizes.font = .monospacedDigitSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
        bar.style = .bar
        bar.controlSize = .small
        bar.maxValue = 1
        bar.setAccessibilityLabel(L("文件下载进度"))
        formatter.countStyle = .file
        formatter.allowsNonnumericFormatting = false
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        row = NSStackView(views: [title, spacer, status, bar, sizes])
        row.orientation = .horizontal
        row.alignment = .centerY
        row.edgeInsets = NSEdgeInsets(top: 7, left: 14, bottom: 7, right: 12)
        row.spacing = 10
        bar.widthAnchor.constraint(equalToConstant: 124).isActive = true
        bar.startAnimation(nil)
        render()
    }

    func watch(_ progress: Progress, resuming: Bool) {
        timer?.invalidate()
        let tick = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.sample(progress, resuming: resuming) }
        }
        timer = tick
        RunLoop.main.add(tick, forMode: .common)
    }

    func receiving(total bytes: Int64, offset: Int64, message: String) {
        total = bytes
        received = offset
        self.message = message
        awaitingResponse = false
        lastByteAt = ProcessInfo.processInfo.systemUptime
        status.stringValue = message
        render()
    }

    func reconnecting() {
        stop()
        awaitingResponse = true
        status.stringValue = L("正在重连…")
    }

    func completed(_ message: String, size: Int64?) {
        stop()
        if let size {
            total = size
            received = size
            render()
        } else {
            bar.isHidden = true
            status.textColor = .systemRed
        }
        status.stringValue = message
    }

    private func sample(_ progress: Progress, resuming: Bool) {
        let announced = progress.totalUnitCount
        let completed = progress.completedUnitCount
        let now = ProcessInfo.processInfo.systemUptime
        if awaitingResponse {
            guard resuming, announced > 0, completed > 0 else { return }
            receiving(total: max(total, announced), offset: received, message: L("正在续传…"))
        }
        if announced > 0 {
            total = max(total, announced)
            // WebKit may report the remaining range or the full file length.
            let actual = min(total, max(0, completed) + (resuming ? total - announced : 0))
            if actual > received {
                received = actual
                lastByteAt = now
                render()
            }
        }
        status.stringValue = now - lastByteAt >= 6 ? L("等待传输数据…") : message
    }

    private func render() {
        sizes.stringValue = formatter.string(fromByteCount: received) + " / " +
            (total < 0 ? L("未知大小") : formatter.string(fromByteCount: total))
        if bar.isIndeterminate != (total < 0) {
            bar.isIndeterminate = total < 0
            if total < 0 { bar.startAnimation(nil) } else { bar.stopAnimation(nil) }
        }
        if total >= 0 { bar.doubleValue = total == 0 ? 1 : Double(received) / Double(total) }
    }

    private func stop() {
        timer?.invalidate()
        timer = nil
    }
}

private struct UpgradeOffer {
    let attempt: UUID
    let bundle: RemoteBundle
    let installed: String
    let port: Int
}

// AppKit can route Edit > Select All straight to WebKit without a DOM keydown.
@MainActor
final class WorkspaceWebView: WKWebView {
    override func selectAll(_ sender: Any?) {
        evaluateJavaScript("window.workspaceSelectPreview?.()") { [weak self] handled, _ in
            guard let self, handled as? Bool != true else { return }
            self.selectPage(sender)
        }
    }

    private func selectPage(_ sender: Any?) { super.selectAll(sender) }
}

@MainActor
final class WorkspaceWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
    private struct DownloadTransfer {
        let request: URLRequest
        let meter: DownloadMeter
        let openHTML: Bool
        var attempt = 0
        var staging: URL?
        var destination: URL?
        var expectedSize: Int64?
        var active: WKDownload?

        func cleanup() {
            if let staging { try? FileManager.default.removeItem(at: staging) }
        }
    }

    private var restoringOnLaunch = false
    private var startupHost: String?
    private var hostButton: NSButton!
    private var phoneButton: NSButton!
    private var phoneRequest: Task<Void, Never>?
    private var phoneEnrollment: PhoneEnrollment?
    private var workspaceProbe: SSHCommand?
    private var command: SSHCommand?
    private var installation: Task<Void, Never>?
    private var activeHost: String?
    private var remotePort: Int?
    private var connectionID = UUID()
    private weak var app: WorkbenchApp?
    let window: NSWindow
    private var root: NSView!
    private let connectionAccessory = NSTitlebarAccessoryViewController()
    private var sidebarState = "hidden"
    var selected: Bool { window.delegate === self }
    private func updateTitle() {
        if selected { window.title = assignedHost.map { "Vibe Anywhere · " + $0 } ?? "Vibe Anywhere" }
    }
    private(set) var assignedHost: String?
    private(set) var hostConnected = false
    private var content: NSView!
    private var status: NSTextField!
    private var connectButton: NSButton!
    private var refreshButton: NSButton!
    private let sidebarAccessory = NSTitlebarAccessoryViewController()
    private let sidebarButton = NSButton()
    private let connectionStrip = NSView()
    private let connectionDot = NSImageView()
    private let downloadList = NSStackView()
    private var connectionBarButton: NSButton!
    private var connectionBarCollapsed = UserDefaults.standard.bool(forKey: "connectionBarCollapsed")
    private var focusLayout = false
    private var placeholder: NSStackView!
    private var placeholderInfo: NSTextField!
    private var placeholderChoose: NSButton!
    private let placeholderReconnect = NSButton()
    private weak var loadedTunnel: SSHTunnel?
    private var tunnel: SSHTunnel?
    private var web: WKWebView?
    private var previewWindow: NSWindow?
    private let interactivePreview = InteractivePreview()
    private var previewWeb: WKWebView?
    private var origin: URL?
    private var downloads: [ObjectIdentifier: DownloadTransfer] = [:]
    private var snapshot: [String: Any]?
    private var reconnect: DispatchWorkItem?
    private var connectionFailure: String?
    private var checkingDisconnect = false
    private var recovery = Recovery()
    private var check: Task<Void, Never>?
    private var lastVerified: Date?
    private var lastTunnelMs: Int?
    private var tunnelRebuilds = 0
    private var pageReloads = 0
    private var pageLoaded = false
    var pendingFileOpen: [String: Any]?
    private var infoRequest: UUID?
    private var pageRecoveryNeeded = false
    private var pageRetries = 0
    private var snapshotRevision = 0
    private var backgroundSnapshot: [String: Any]?
    private var expiryCheck: DispatchWorkItem?
    private let network = NWPathMonitor()
    private var networkRoute: String?
    private(set) var tabReport: [[String: Any]] = []
    private(set) var tabHostLabel = ""
    private(set) var hasPinnedTabs = false

    var hostAlias: String? { activeHost ?? assignedHost }

    // All hosts share one frame. Each host keeps its own page, tunnel and controls.
    init(app: WorkbenchApp, window: NSWindow) {
        self.app = app
        self.window = window
        super.init()
        root = buildWindow()
        root.frame = window.contentView!.bounds
        root.layoutSubtreeIfNeeded()
        addConnectionBarControl()
        network.pathUpdateHandler = { [weak self] path in
            let route = path.status == .satisfied
                ? path.availableInterfaces.filter { path.usesInterfaceType($0.type) }
                    .map { $0.name }.sorted().joined(separator: ",")
                : "offline"
            DispatchQueue.main.async { self?.pathChanged(route) }
        }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(didWake(_:)),
            name: NSWorkspace.didWakeNotification, object: nil)
        network.start(queue: DispatchQueue(label: "vibe-anywhere.network"))
        updateConnectionStatus(L("尚未选择 SSH 主机"))
    }

    func show() {
        if !selected {
            if let previous = window.delegate as? WorkspaceWindow {
                previous.saveBackgroundPage()
                window.makeFirstResponder(nil)
                for (index, item) in window.titlebarAccessoryViewControllers.enumerated().reversed()
                    where item === previous.sidebarAccessory || item === previous.connectionAccessory {
                    window.removeTitlebarAccessoryViewController(at: index)
                }
            }
            window.delegate = self
            window.contentView = root
            updateTitle()
            applyWindowTheme()
            connectionBarCollapsed = UserDefaults.standard.bool(forKey: "connectionBarCollapsed")
            updateConnectionBar()
            window.addTitlebarAccessoryViewController(connectionAccessory)
            updateSidebar(sidebarState)
            if let web { window.makeFirstResponder(web) }
            if window.isKeyWindow { becameActive() }
        }
        if !window.isKeyWindow { window.makeKeyAndOrderFront(nil) }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === window, selected, let app else { return true }
        return !app.closeHostIfMultiple(self)
    }

    func openHost(_ host: String, restoring: Bool = false) {
        guard assignedHost == nil || assignedHost == host else { return }
        assignedHost = host
        updateTitle()
        if activeHost == nil { beginConnection(host, restoring: restoring) }
    }

    func windowDidBecomeKey(_ notification: Notification) { becameActive() }

    private func becameActive() {
        if refreshButton.isEnabled, let activeHost {
            app?.preferences.rememberHost(activeHost)
        }
        seedSharedLayoutIfNeeded()
    }

    func windowDidResignKey(_ notification: Notification) { saveBackgroundPage() }

    private func saveBackgroundPage() {
        guard let browser = web, reconnect == nil, !browser.isLoading else { return }
        capture(browser, background: true)
    }

    func toggleFocus() {
        web?.evaluateJavaScript("window.workspaceToggleFocus?.()", completionHandler: nil)
    }

    func window(_ sender: NSWindow, willUseFullScreenPresentationOptions options: NSApplication.PresentationOptions) -> NSApplication.PresentationOptions {
        guard sender === window, focusLayout else { return options }
        return options.subtracting([.hideDock, .hideMenuBar]).union([.fullScreen, .autoHideDock, .autoHideMenuBar, .autoHideToolbar])
    }

    func windowDidEnterFullScreen(_ notification: Notification) {
        guard notification.object as? NSWindow === window else { return }
        app?.didEnterFocusWindow(window, focused: focusLayout)
    }

    func windowDidFailToEnterFullScreen(_ sender: NSWindow) {
        if sender === window { app?.clearFocusWindow(window) }
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        guard notification.object as? NSWindow === window, app?.clearFocusWindow(window) == true else { return }
        web?.evaluateJavaScript("window.workspaceExitFocus?.()", completionHandler: nil)
    }

    func windowWillClose(_ notification: Notification) {
        if let closing = notification.object as? NSWindow, closing === previewWindow {
            previewWeb?.uiDelegate = nil
            previewWeb?.navigationDelegate = nil
            previewWeb = nil
            previewWindow = nil
            return
        }
        shutdown()
        app?.closed(self)
    }

    func shutdown() {
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        network.cancel()
        interactivePreview.cleanUp()
        disconnect()
    }

    private func appMark(size: CGFloat) -> NSImageView {
        let view = NSImageView()
        view.image = NSApp.applicationIconImage
        view.imageScaling = .scaleProportionallyUpOrDown
        view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            view.widthAnchor.constraint(equalToConstant: size),
            view.heightAnchor.constraint(equalToConstant: size)
        ])
        return view
    }

    private func buildWindow() -> NSView {
        let root = NSView()
        status = NSTextField(labelWithString: L("未连接"))
        status.textColor = .secondaryLabelColor
        status.usesSingleLineMode = true
        status.lineBreakMode = .byTruncatingTail
        status.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        status.setAccessibilityIdentifier("connection-status")
        connectButton = NSButton(title: "", target: self, action: #selector(toggleConnection))
        refreshButton = NSButton(title: "", target: self, action: #selector(reloadPage))
        refreshButton.isEnabled = false
        hostButton = NSButton(title: "", target: self, action: #selector(chooseHost))
        phoneButton = NSButton(title: "", target: self, action: #selector(showPhoneCode))
        content = NSView()
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        content.translatesAutoresizingMaskIntoConstraints = false
        downloadList.orientation = .vertical
        downloadList.alignment = .leading
        downloadList.spacing = 0
        downloadList.translatesAutoresizingMaskIntoConstraints = false
        [downloadList, content].forEach { root.addSubview($0) }
        NSLayoutConstraint.activate([
            downloadList.topAnchor.constraint(equalTo: root.topAnchor),
            downloadList.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            downloadList.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            content.topAnchor.constraint(equalTo: downloadList.bottomAnchor),
            content.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            content.bottomAnchor.constraint(equalTo: root.bottomAnchor)
        ])

        let logo = appMark(size: 80)
        let heading = NSTextField(labelWithString: "Vibe Anywhere")
        heading.font = .systemFont(ofSize: 23, weight: .semibold)
        let info = NSTextField(labelWithString: "")
        info.textColor = .secondaryLabelColor
        let choose = NSButton(title: "", target: self, action: #selector(chooseHost))
        choose.bezelStyle = .rounded
        placeholderInfo = info
        placeholderChoose = choose
        info.lineBreakMode = .byTruncatingMiddle
        info.alignment = .center
        placeholderReconnect.bezelStyle = .rounded
        placeholderReconnect.bezelColor = .controlAccentColor
        placeholderReconnect.target = self
        placeholderReconnect.action = #selector(reconnectHost)
        let actions = NSStackView(views: [choose, placeholderReconnect])
        actions.spacing = 10
        placeholder = NSStackView(views: [logo, heading, info, actions])
        placeholder.orientation = .vertical
        placeholder.alignment = .centerX
        placeholder.spacing = 12
        placeholder.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(placeholder)
        NSLayoutConstraint.activate([
            placeholder.widthAnchor.constraint(lessThanOrEqualTo: content.widthAnchor, constant: -48),
            placeholder.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            placeholder.centerYAnchor.constraint(equalTo: content.centerYAnchor)
        ])
        return root
    }

    private func updatePlaceholder() {
        let disconnected = assignedHost != nil && activeHost == nil
        placeholderInfo.textColor = connectionFailure == nil ? .secondaryLabelColor : .systemRed
        placeholderReconnect.isHidden = !disconnected
        placeholderReconnect.title = L("重新连接")
        placeholderChoose.title = disconnected ? L("选择其他主机…") : L("选择 SSH 主机…")
        placeholderChoose.isHidden = activeHost != nil
        if let host = assignedHost {
            placeholderInfo.stringValue = connectionFailure.map { L($0) + " · " + host } ??
                (disconnected ? L("已断开 · %@", host) : L("正在连接 · %@", host))
            placeholderInfo.toolTip = host
        } else {
            placeholderInfo.stringValue = L("选择 SSH 主机，打开远端会话与文件。")
            placeholderInfo.toolTip = nil
        }
    }

    @objc private func reconnectHost() {
        guard activeHost == nil, let host = assignedHost else { return }
        app?.open(host, from: self)
    }

    private func updateSidebar(_ state: String) {
        sidebarState = state
        guard selected else { return }
        let index = window.titlebarAccessoryViewControllers.firstIndex { $0 === sidebarAccessory }
        guard state == "expanded" || state == "collapsed" else {
            if let index { window.removeTitlebarAccessoryViewController(at: index) }
            return
        }
        let label = state == "expanded" ? L("收起项目栏") : L("展开项目栏")
        sidebarButton.toolTip = label
        sidebarButton.setAccessibilityLabel(label)
        if index == nil { window.addTitlebarAccessoryViewController(sidebarAccessory) }
    }

    @objc private func toggleSidebar() {
        web?.evaluateJavaScript("window.workspaceToggleSidebar?.()", completionHandler: nil)
    }

    private var connectionControls: [NSButton] {
        [phoneButton, hostButton, refreshButton, connectButton, connectionBarButton]
    }

    private func addConnectionBarControl() {
        sidebarAccessory.layoutAttribute = .left
        let strip = NSView(frame: NSRect(x: 0, y: 0, width: 38, height: 26))
        sidebarButton.frame = NSRect(x: 4, y: 1, width: 30, height: 24)
        sidebarButton.autoresizingMask = [.minYMargin, .maxYMargin]
        sidebarButton.bezelStyle = .accessoryBarAction
        sidebarButton.showsBorderOnlyWhileMouseInside = true
        sidebarButton.imagePosition = .imageOnly
        sidebarButton.image = NSImage(systemSymbolName: "sidebar.left", accessibilityDescription: nil)
        sidebarButton.symbolConfiguration = .init(pointSize: 15, weight: .regular)
        sidebarButton.contentTintColor = .secondaryLabelColor
        sidebarButton.target = self
        sidebarButton.action = #selector(toggleSidebar)
        strip.addSubview(sidebarButton)
        sidebarAccessory.view = strip

        let accessory = connectionAccessory
        accessory.layoutAttribute = .right
        connectionBarButton = NSButton(title: "", target: self, action: #selector(toggleConnectionBar))
        connectionDot.image = NSImage(systemSymbolName: "circle.fill", accessibilityDescription: nil)
        connectionDot.symbolConfiguration = .init(pointSize: 7, weight: .medium)
        connectionDot.frame = NSRect(x: 0, y: 7, width: 12, height: 12)
        status.font = .systemFont(ofSize: 12, weight: .medium)
        connectionStrip.addSubview(connectionDot)
        connectionStrip.addSubview(status)
        for button in connectionControls {
            button.wantsLayer = true
            button.bezelStyle = .accessoryBarAction
            button.controlSize = .mini
            button.font = .systemFont(ofSize: 12, weight: .medium)
            button.isBordered = true
            button.showsBorderOnlyWhileMouseInside = true
            connectionStrip.addSubview(button)
        }
        accessory.view = connectionStrip
        updateConnectionBar()
    }

    private func updateConnectionBar() {
        if !placeholder.isHidden { updatePlaceholder() }
        let available = refreshButton.isEnabled
        let hidden = available && (connectionBarCollapsed || focusLayout)
        let connected = available && tunnel?.isLive == true && !recovery.offline && recovery.misses == 0 && reconnect == nil
        let detail = status.toolTip ?? status.stringValue
        let color: NSColor = connectionFailure != nil ? .systemRed :
            connected ? .systemGreen : activeHost == nil ? .secondaryLabelColor : .systemOrange
        connectionDot.contentTintColor = color
        if hostConnected != connected {
            hostConnected = connected
            app?.broadcastTabs()
        }
        if let failure = connectionFailure { status.stringValue = L(failure) }
        else if connected && detail.hasPrefix(L("SSH 已连接")) { status.stringValue = L("SSH 已连接") }
        else if !connected && activeHost != nil {
            status.stringValue = web == nil ? L("连接中") : L("自动重连中")
        } else { status.stringValue = detail.replacingOccurrences(of: "\n", with: " · ") }
        func action(_ button: NSButton, _ symbol: String, _ title: String, help: String? = nil, hide: Bool) {
            button.isHidden = hide
            button.title = title
            button.imagePosition = title.isEmpty ? .imageOnly : .imageLeading
            button.toolTip = help ?? title
            button.setAccessibilityLabel(help ?? title)
            button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            button.symbolConfiguration = .init(pointSize: 13, weight: .medium)
            let width = title.isEmpty ? 28 : ceil(button.fittingSize.width)
            button.setFrameSize(NSSize(width: width, height: 24))
        }
        action(phoneButton, "qrcode", phoneButton.isEnabled ? L("手机扫码") : L("正在读取…"),
               help: L("用手机或平板扫码添加当前 SSH 连接"), hide: hidden)
        action(hostButton, "server.rack", L("主机"), help: L("选择 SSH 主机"), hide: hidden)
        action(refreshButton, "arrow.clockwise", L("刷新"), help: L("刷新页面"), hide: hidden || !available)
        if activeHost == nil {
            action(connectButton, "bolt", assignedHost == nil ? L("连接") : L("重新连接"), hide: hidden)
        } else if !available {
            action(connectButton, "xmark", L("取消"), help: L("取消连接"), hide: hidden)
        } else {
            action(connectButton, "power", L("断开"), hide: hidden)
        }
        action(connectionBarButton, hidden ? "chevron.left.circle.fill" : "chevron.right.circle", "",
               help: hidden ? L("展开连接栏") : L("收起连接栏"), hide: !available || focusLayout)
        connectionBarButton.contentTintColor = hidden ? .controlAccentColor : .secondaryLabelColor

        // Leave space for the window controls and sidebar even at the minimum window width.
        let visible = connectionControls.filter { !$0.isHidden }
        let buttonsWidth = visible.reduce(CGFloat.zero) { $0 + $1.frame.width + 2 }
        let textWidth = ceil(status.attributedStringValue.size().width) + 8
        let width = min(textWidth, 160, max(80, window.minSize.width - 140 - buttonsWidth))
        // NSTextField draws from the top of its frame. Center the single line at its natural height.
        let stripHeight: CGFloat = 26
        let statusHeight = ceil(status.fittingSize.height)
        let statusY = ceil((stripHeight - statusHeight) / 2)
        status.frame = NSRect(x: 14, y: statusY, width: width, height: statusHeight)
        var x = width + 20
        for button in visible {
            button.setFrameOrigin(NSPoint(x: x, y: (stripHeight - button.frame.height) / 2))
            x += button.frame.width + 2
        }
        connectionStrip.setFrameSize(NSSize(width: x + 6, height: stripHeight))
    }

    @objc private func toggleConnectionBar() {
        connectionBarCollapsed.toggle()
        UserDefaults.standard.set(connectionBarCollapsed, forKey: "connectionBarCollapsed")
        updateConnectionBar()
        if !connectionBarCollapsed && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let slide = CABasicAnimation(keyPath: "transform.translation.x")
            slide.fromValue = 12
            slide.toValue = 0
            slide.duration = 0.16
            slide.timingFunction = CAMediaTimingFunction(name: .easeOut)
            let actions: [NSButton] = [phoneButton, hostButton, refreshButton, connectButton]
            for button in actions { button.layer?.add(slide, forKey: "reveal") }
        }
    }

    @objc func chooseHost() {
        guard pageLoaded, let web, !focusLayout else { chooseHostNatively(); return }
        web.evaluateJavaScript("window.workspaceToggleHosts?.()") { [weak self, weak web] result, _ in
            guard let self, self.selected, web === self.web, result as? Bool != true else { return }
            self.chooseHostNatively()
        }
    }

    // Older servers, focus mode and disconnected pages have no visible host rail.
    private func chooseHostNatively() {
        guard selected, let app, window.attachedSheet == nil else { return }
        let others = app.openHosts.filter { $0 != assignedHost }
        guard !others.isEmpty else { presentHostPicker(forPhone: false); return }
        let menu = NSMenu()
        for alias in others {
            let item = menu.addItem(withTitle: alias, action: #selector(selectHost(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = alias
        }
        menu.addItem(.separator())
        menu.addItem(withTitle: L("连接其他主机…"), action: #selector(selectHost(_:)), keyEquivalent: "").target = self
        menu.popUp(positioning: nil, at: NSPoint(x: 16, y: root.bounds.maxY - 8), in: root)
    }

    @objc private func selectHost(_ item: NSMenuItem) {
        if let alias = item.representedObject as? String { app?.window(for: alias)?.show() }
        else { presentHostPicker(forPhone: false) }
    }

    @objc func showPhoneCode() {
        guard window.attachedSheet == nil, phoneEnrollment == nil, phoneRequest == nil else { return }
        if let host = assignedHost {
            preparePhoneCode(host)
        } else {
            presentHostPicker(forPhone: true)
        }
    }

    private func presentHostPicker(forPhone: Bool) {
        guard window.attachedSheet == nil, phoneEnrollment == nil, phoneRequest == nil, let app else { return }
        let dialog = NSAlert()
        dialog.messageText = forPhone ? L("选择要添加到手机的主机") : L("选择 SSH 主机")
        dialog.informativeText = forPhone ? L("选择 Mac 已核验过的主机，无需先连接。") : L("从 SSH 配置选择主机，也可以手动输入别名。")
        dialog.addButton(withTitle: forPhone ? L("生成二维码") : L("打开"))
        if !forPhone { dialog.addButton(withTitle: L("手机扫码")) }
        dialog.addButton(withTitle: L("取消")).keyEquivalent = "\u{1B}"
        let field = NSComboBox(frame: NSRect(x: 0, y: 0, width: 320, height: 26))
        field.placeholderString = L("SSH Host 别名")
        let recent = SSHConfigAliases.suggestions(recent: app.recentHosts, configured: [])
        field.addItems(withObjectValues: recent)
        field.stringValue = assignedHost == nil ? app.preferences.lastHost ?? "" : ""
        field.completes = true
        field.setAccessibilityLabel(L("SSH 主机别名"))
        let discoveryStatus = NSTextField(labelWithString: L("正在读取 SSH 配置…"))
        discoveryStatus.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        discoveryStatus.textColor = .secondaryLabelColor
        let accessory = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 52))
        field.frame.origin.y = 24
        discoveryStatus.frame = NSRect(x: 2, y: 0, width: 318, height: 18)
        accessory.addSubview(field)
        accessory.addSubview(discoveryStatus)
        dialog.accessoryView = accessory
        dialog.window.initialFirstResponder = field
        let discovery = Task.detached(priority: .userInitiated) {
            SSHConfigAliases(home: FileManager.default.homeDirectoryForCurrentUser,
                             systemConfig: URL(fileURLWithPath: "/etc/ssh/ssh_config"),
                             environment: ProcessInfo.processInfo.environment).read(override: SSHHost.configurationOverride)
        }
        Task { [weak field, weak discoveryStatus] in
            let configured = await discovery.value
            if let field {
                let suggestions = SSHConfigAliases.suggestions(recent: recent, configured: configured)
                field.addItems(withObjectValues: Array(suggestions.dropFirst(recent.count)))
            }
            discoveryStatus?.stringValue = configured.isEmpty
                ? L("未找到可列出的 SSH 别名，可手动输入。")
                : L("已从 SSH 配置发现 %@ 个主机别名。", configured.count)
        }
        dialog.beginSheetModal(for: window) { [weak self, weak app] response in
            guard let self, let app, response == .alertFirstButtonReturn ||
                    (!forPhone && response == .alertSecondButtonReturn) else { return }
            let export = forPhone || response == .alertSecondButtonReturn
            let host = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
            guard SSHHost.valid(host) else {
                self.showHostError(forPhone: export)
                return
            }
            if export { self.preparePhoneCode(host) }
            else { app.open(host, from: self) }
        }
    }

    private func showHostError(forPhone: Bool) {
        let warning = NSAlert()
        warning.messageText = L("SSH 别名格式无效")
        warning.informativeText = L("别名应以字母或数字开头，可包含半角字母、数字、点、连字符或下划线。")
        warning.addButton(withTitle: L("重新输入"))
        warning.beginSheetModal(for: window) { [weak self] _ in
            DispatchQueue.main.async { self?.presentHostPicker(forPhone: forPhone) }
        }
    }

    private func preparePhoneCode(_ alias: String) {
        phoneButton.isEnabled = false
        updateConnectionBar()
        let work = Task.detached(priority: .userInitiated) {
            let profile = try PhoneConfiguration.load(alias: alias)
            return (profile, try profile.payload())
        }
        phoneRequest = Task { [weak self] in
            let result = await work.result
            guard !Task.isCancelled, let self else { return }
            self.finishPhoneRequest()
            guard self.selected, self.window.isVisible, self.window.attachedSheet == nil else { return }
            switch result {
            case .success(let (profile, text)):
                let enrollment = PhoneEnrollment(window: self.window, profile: profile, text: text)
                self.phoneEnrollment = enrollment
                enrollment.finished = { [weak self] in self?.phoneEnrollment = nil }
                let path = self.network.currentPath
                let names = path.availableInterfaces.filter { path.usesInterfaceType($0.type) }.map(\.name)
                enrollment.start(preferred: names)
            case .failure(let error):
                let alert = NSAlert()
                alert.messageText = L("无法生成 %@ 的连接配置", alias)
                alert.informativeText = error.localizedDescription
                alert.addButton(withTitle: L("确定"))
                alert.beginSheetModal(for: self.window, completionHandler: nil)
            }
        }
    }

    private func finishPhoneRequest() {
        phoneRequest = nil
        phoneButton.isEnabled = true
        updateConnectionBar()
    }

    private func updateConnectionStatus(_ message: String) {
        status.stringValue = message.replacingOccurrences(of: "\n", with: " · ")
        status.toolTip = message
        updateConnectionBar()
    }

    private func beginConnection(_ host: String, restoring: Bool) {
        disconnect()
        restoringOnLaunch = restoring
        startupHost = restoring ? host : nil
        activeHost = host
        do {
            let bundle = try RemoteBundle()
            if let port = app?.preferences.endpointPort(for: host, version: bundle.version) {
                remotePort = port
                connect(cachedBundle: bundle)
            } else {
                probeRemote(host: host, bundle: bundle)
            }
        } catch {
            connectionFailed(error.localizedDescription)
        }
    }

    private func probeRemote(host: String, bundle: RemoteBundle) {
        let attemptID = connectionID
        updateConnectionStatus(L("正在检查 SSH 主机 · %@", host))
        do {
            let input = try FileHandle(forReadingFrom: bundle.bootstrap)
            let attempt = SSHCommand(host: host, command: RemotePython.probe, input: input)
            command = attempt
            attempt.onFailure = { [weak self] error in
                guard let self, self.connectionID == attemptID else { return }
                self.connectionFailed(error)
            }
            attempt.onResponse = { [weak self] data in
                guard let self, self.connectionID == attemptID else { return }
                self.command = nil
                guard let report = try? JSONDecoder().decode(RemoteStatus.self, from: data) else {
                    self.connectionFailed(L("无法读取远端检查结果"))
                    return
                }
                self.useRemoteStatus(report, bundle: bundle, host: host, attemptID: attemptID)
            }
            try attempt.start(timeout: 24)
        } catch {
            connectionFailed(error.localizedDescription)
        }
    }

    private func useRemoteStatus(_ report: RemoteStatus, bundle: RemoteBundle, host: String, attemptID: UUID) {
        let installedVersion = report.version.flatMap(RemoteVersion.init)
        let healthy = report.installed && report.healthy && report.protocolVersion == 1
        if healthy, let port = report.port, report.canInstall != false,
           let installedVersion, installedVersion < bundle.release {
            if startupHost == host {
                updateConnectionStatus(L("等待统一确认更新 · %@", host))
                app?.checked(host, offer: UpgradeOffer(attempt: attemptID, bundle: bundle,
                                                       installed: report.version ?? "", port: port))
            } else {
                confirmUpgrade(bundle, installed: report.version ?? "", port: port, host: host, attemptID: attemptID)
            }
            return
        }
        finishStartup()
        if healthy, let port = report.port {
            remotePort = port
            connect()
        } else if report.canInstall == false {
            let pythonOnly = !report.issues.isEmpty && report.issues.allSatisfy {
                $0.hasPrefix("远端需要 CPython") || $0.hasPrefix("远端 Python 缺少 ")
            }
            if report.canProvidePython == true, pythonOnly {
                confirmPythonInstallation(bundle, report: report, host: host, attemptID: attemptID)
            } else {
                explainMissingRequirements(report.issues, host: host)
            }
        } else if report.installed && (installedVersion.map { bundle.release < $0 } ?? true) {
            connectionFailed(L("已有远端组件未通过检查。请使用与远端版本匹配的客户端检查或修复。"))
        } else {
            confirmInstallation(bundle, report: report, host: host, attemptID: attemptID)
        }
    }

    fileprivate func startUpgrade(_ offer: UpgradeOffer, host: String, response: NSApplication.ModalResponse) {
        guard connectionID == offer.attempt, startupHost == host else {
            app?.finishedUpgrade(host)
            return
        }
        switch response {
        case .alertFirstButtonReturn:
            install(offer.bundle, host: host, attemptID: connectionID)
        case .alertSecondButtonReturn:
            finishStartup()
            remotePort = offer.port
            connect()
        default:
            disconnect(L("已取消连接 · %@", host))
        }
    }

    private func finishStartup() {
        guard let host = startupHost else { return }
        startupHost = nil
        app?.finishedUpgrade(host)
    }

    private func confirmUpgrade(_ bundle: RemoteBundle, installed: String, port: Int, host: String, attemptID: UUID) {
        let dialog = NSAlert()
        dialog.messageText = L("独立工作台有可用更新")
        dialog.informativeText = L("%@ 当前使用 %@。更新到 %@ 会短暂重启远端工作台服务。", host, installed, bundle.version)
        dialog.addButton(withTitle: L("更新并连接"))
        dialog.addButton(withTitle: L("继续使用现有版本"))
        dialog.addButton(withTitle: L("取消"))
        updateConnectionStatus(L("等待确认更新 · %@", host))
        dialog.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.connectionID == attemptID else { return }
            switch response {
            case .alertFirstButtonReturn:
                self.install(bundle, host: host, attemptID: attemptID)
            case .alertSecondButtonReturn:
                self.remotePort = port
                self.connect()
            default:
                self.disconnect(L("已取消连接 · %@", host))
            }
        }
    }

    // A host without a supported interpreter can download the pinned standalone build first.
    private func confirmPythonInstallation(_ bundle: RemoteBundle, report: RemoteStatus, host: String, attemptID: UUID) {
        let dialog = NSAlert()
        dialog.messageText = L("为远端主机准备 Python 3.12")
        dialog.informativeText = L("目标主机 %@ 没有可用的 CPython 3.10–3.14（%@）。\n继续连接会先下载 Astral python-build-standalone 的 CPython 3.12 独立包（约 31 MB），校验 SHA-256 后解压到该账号的 ~/.vibe-anywhere/python/，再安装 Vibe Anywhere 远端组件。不需要 sudo，目标主机需要能访问 GitHub。", host, report.issues.prefix(4).map(AppLanguage.diagnostic).joined(separator: AppLanguage.english ? ", " : "；"))
        dialog.addButton(withTitle: L("下载并安装"))
        dialog.addButton(withTitle: L("取消"))
        updateConnectionStatus(L("等待确认 · %@", host))
        dialog.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.connectionID == attemptID else { return }
            if response == .alertFirstButtonReturn {
                self.install(bundle, host: host, attemptID: attemptID)
            } else {
                self.disconnect(L("已取消安装 · %@", host))
            }
        }
    }

    private func explainMissingRequirements(_ issues: [String], host: String) {
        let details = ([L("SSH 主机 %@", host)] + issues.prefix(8).map(AppLanguage.diagnostic)).joined(separator: "\n")
        if restoringOnLaunch {
            connectionFailed(L("远端主机缺少运行条件\n") + details)
            return
        }
        disconnect(L("远端主机缺少运行条件"))
        let dialog = NSAlert()
        dialog.messageText = L("远端主机缺少运行条件")
        dialog.informativeText = details
        dialog.addButton(withTitle: L("好"))
        dialog.beginSheetModal(for: window)
    }

    private func confirmInstallation(_ bundle: RemoteBundle, report: RemoteStatus, host: String, attemptID: UUID) {
        let dialog = NSAlert()
        dialog.messageText = report.installed ? L("更新或修复远端组件") : L("安装远端组件")
        let details = report.issues.prefix(6).map(AppLanguage.diagnostic).joined(separator: "\n")
        dialog.informativeText = L("目标 SSH 主机为 %@。组件安装在该账号的 ~/.vibe-anywhere/，并启动用户级系统服务。\n%@", host, details).trimmingCharacters(in: .whitespacesAndNewlines)
        dialog.addButton(withTitle: L("安装并连接"))
        dialog.addButton(withTitle: L("取消"))
        updateConnectionStatus(L("等待确认 · %@", host))
        dialog.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.connectionID == attemptID else { return }
            if response == .alertFirstButtonReturn {
                self.install(bundle, host: host, attemptID: attemptID)
            } else {
                self.disconnect(L("已取消安装 · %@", host))
            }
        }
    }

    private func install(_ bundle: RemoteBundle, host: String, attemptID: UUID) {
        updateConnectionStatus(L("正在安装远端组件 · %@", host))
        installation = Task { [weak self] in
            let prepare = Task.detached(priority: .userInitiated) { try bundle.installInput() }
            do {
                let (input, temporary) = try await withTaskCancellationHandler {
                    try await prepare.value
                } onCancel: { prepare.cancel() }
                // Closing the directory entry leaves the already-open input stream available to SSH.
                try? FileManager.default.removeItem(at: temporary)
                guard let self, self.connectionID == attemptID, !Task.isCancelled else {
                    try? input.close()
                    return
                }
                let attempt = SSHCommand(host: host, command: bundle.installCommand, input: input)
                self.command = attempt
                attempt.onFailure = { [weak self] error in
                    guard let self, self.connectionID == attemptID else { return }
                    self.connectionFailed(error)
                }
                attempt.onResponse = { [weak self] data in
                    guard let self, self.connectionID == attemptID else { return }
                    self.command = nil
                    guard let report = try? JSONDecoder().decode(RemoteStatus.self, from: data),
                          report.installed, report.healthy, report.protocolVersion == 1, let port = report.port else {
                        self.connectionFailed(L("安装结束，远端服务未就绪"))
                        return
                    }
                    guard report.version == bundle.version else {
                        self.connectionFailed(L("远端版本未切换到 %@", bundle.version))
                        return
                    }
                    self.finishStartup()
                    self.remotePort = port
                    self.connect()
                }
                try attempt.start(timeout: 600)
            } catch {
                guard let self, self.connectionID == attemptID, !Task.isCancelled else { return }
                self.connectionFailed(error.localizedDescription)
            }
        }
    }

    private func retryPreflight(host: String, bundle: RemoteBundle) {
        app?.preferences.forgetEndpoint(for: host)
        tunnel?.stop()
        tunnel = nil
        remotePort = nil
        probeRemote(host: host, bundle: bundle)
    }

    private func connect(cachedBundle: RemoteBundle? = nil) {
        reconnect = nil
        guard let host = activeHost, let port = remotePort else { return }
        if web != nil { tunnelRebuilds += 1 }
        updateConnectionStatus(L("正在建立 SSH 隧道 · %@", host))
        do {
            let started = ProcessInfo.processInfo.systemUptime
            let attempt = try SSHTunnel(host: host, port: port)
            tunnel = attempt
            attempt.onReady = { [weak self, weak attempt] cookie in
                guard let self, let attempt, self.tunnel === attempt else { return }
                if self.loadedTunnel === attempt, let browser = self.web {
                    self.installRenewedCookie(cookie, in: browser, on: attempt)
                } else {
                    if let cachedBundle, attempt.serviceVersion != cachedBundle.version {
                        self.retryPreflight(host: host, bundle: cachedBundle)
                        return
                    }
                    if let version = attempt.serviceVersion {
                        self.app?.preferences.rememberEndpoint(port, for: host, version: version)
                    }
                    if cachedBundle != nil { self.finishStartup() }
                    self.lastTunnelMs = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
                    self.loadedTunnel = attempt
                    self.openWorkspace(attempt.origin, cookie: cookie)
                }
            }
            attempt.onRenewalFailure = { [weak self, weak attempt] in
                guard let self, let attempt, self.tunnel === attempt else { return }
                self.updateConnectionStatus(L("登录续期未完成，稍后重试"))
                self.scheduleCheck(after: 30, resume: true)
            }
            attempt.onFailure = { [weak self, weak attempt] error in
                guard let self, let attempt, self.tunnel === attempt else { return }
                if let cachedBundle, attempt.needsPreflight, self.loadedTunnel !== attempt {
                    self.retryPreflight(host: host, bundle: cachedBundle)
                    return
                }
                self.handleTunnelFailure(error)
            }
            try attempt.start()
        } catch {
            handleTunnelFailure(error.localizedDescription)
        }
    }

    private func handleTunnelFailure(_ error: String) {
        if web != nil && !restoringOnLaunch { scheduleReconnect(error) }
        else { connectionFailed(error) }
    }

    private func connectionFailed(_ message: String) {
        let retry = web != nil || restoringOnLaunch
        disconnect(message)
        connectionFailure = retry ? "重连失败" : "连接失败"
        updateConnectionBar()
    }

    private func pathChanged(_ route: String) {
        networkRoute = route
        guard web != nil else { return }
        let action = recovery.path(available: route != "offline", hasTunnel: tunnel?.isLive == true,
                                   opening: tunnel != nil && tunnel?.isLive != true)
        switch action {
        case .waitForNetwork:
            check?.cancel()
            reconnect?.cancel()
            reconnect = nil
            updateConnectionStatus(L("等待网络恢复…"))
        case .check:
            scheduleCheck(after: 0.75, resume: true)
        case .reconnect:
            scheduleReconnect(L("网络已恢复，正在连接…"), immediate: true)
        case .none: break
        }
    }

    @objc private func didWake(_ notification: Notification) { wokeUp() }

    private func wokeUp() {
        guard web != nil, !recovery.offline else { return }
        if tunnel?.isLive == true { scheduleCheck(after: 0.75, resume: true) }
        else if tunnel == nil { scheduleReconnect(L("正在恢复 SSH…"), immediate: true) }
    }

    private func scheduleCheck(after delay: TimeInterval, resume: Bool) {
        check?.cancel()
        guard let attempt = tunnel, !recovery.offline else { return }
        check = Task { [weak self, weak attempt] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard let attempt else { return }
            let healthy: Bool
            do { try await attempt.probe(); healthy = true } catch { healthy = false }
            guard !Task.isCancelled, let self, self.tunnel === attempt else { return }
            switch self.recovery.result(healthy) {
            case .none:
                self.lastVerified = Date()
                if attempt.renewAt <= Date() {
                    attempt.renew()
                    return
                }
                self.updateConnectionStatus(L("SSH 已连接 · ") + (self.activeHost ?? ""))
                if resume { self.resumePage() }
                self.scheduleCheck(after: 60, resume: false)
            case .check:
                self.updateConnectionStatus(L("正在复查工作台连接…"))
                self.scheduleCheck(after: 2, resume: true)
            case .reconnect:
                self.scheduleReconnect(L("工作台连续两次未响应，正在重新连接…"), immediate: true)
            case .waitForNetwork: break
            }
        }
    }

    private func installRenewedCookie(_ cookie: HTTPCookie, in browser: WKWebView, on attempt: SSHTunnel) {
        Task { [weak self, attempt] in
            await browser.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
            guard let self, self.web === browser, self.tunnel === attempt, attempt.isLive else { return }
            self.updateConnectionStatus(L("SSH 已连接 · ") + (self.activeHost ?? ""))
            self.resumePage()
            self.scheduleCheck(after: 60, resume: false)
            // Old WebSockets retain the cookie from their handshake. Revisit
            // sockets just after their former lease expires (server checks every 2s).
            self.expiryCheck?.cancel()
            let work = DispatchWorkItem { [weak self, weak attempt] in
                guard let self, let attempt, self.tunnel === attempt else { return }
                self.scheduleCheck(after: 0, resume: true)
            }
            self.expiryCheck = work
            DispatchQueue.main.asyncAfter(deadline: .now() + attempt.revisitDelay, execute: work)
        }
    }

    private func resumePage() {
        guard let browser = web, !browser.isLoading, tunnel?.isLive == true else { return }
        if pageRecoveryNeeded {
            pageRecoveryNeeded = false
            browser.reload()
        } else {
            browser.evaluateJavaScript("void window.workspaceReconnected?.().catch(console.error)")
        }
    }

    private func capture(_ browser: WKWebView, background: Bool = false, refresh: Bool = false,
                         then completion: (() -> Void)? = nil) {
        snapshotRevision += 1
        let revision = snapshotRevision
        let finish = { [weak self, weak browser] (value: Any?) in
            guard let self, let browser, self.web === browser, revision == self.snapshotRevision else { return }
            self.snapshotRevision += 1
            if refresh, value as? String == "unsaved" {
                let alert = NSAlert()
                alert.messageText = L("请先保存 Markdown 修改，再刷新")
                alert.beginSheetModal(for: self.window)
                return
            }
            if let value = value as? [String: Any], !(value["host"] as? String ?? "").isEmpty {
                if background { self.backgroundSnapshot = value }
                else { self.snapshot = value }
            }
            completion?()
        }
        // Serialize explicitly to strip transient JS-only values from session objects.
        let snapshotScript = "JSON.parse(JSON.stringify(window.workspaceSnapshot?.() ?? null))"
        let script: String
        if refresh {
            // Newer pages carry unsaved Markdown edits through the reload; older ones still block.
            script = "typeof window.workspaceRefreshSnapshot === 'function' ? window.workspaceRefreshSnapshot() : " +
                "(typeof MarkdownEditor !== 'undefined' && MarkdownEditor.dirty() ? 'unsaved' : " + snapshotScript + ")"
        } else {
            script = snapshotScript
        }
        browser.evaluateJavaScript(script) { value, _ in finish(value) }
        // A frozen renderer cannot block SSH recovery.
        if !refresh { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { finish(nil) } }
    }

    private func scheduleReconnect(_ message: String, immediate: Bool = false) {
        guard let browser = web else { return }
        if reconnect != nil && !immediate { return }
        check?.cancel()
        expiryCheck?.cancel()
        reconnect?.cancel()
        reconnect = nil
        previewWindow?.close()
        tunnel?.stop()
        tunnel = nil
        if recovery.offline {
            updateConnectionStatus(L("等待网络恢复…"))
            return
        }
        let delay = recovery.delay(immediate: immediate)
        updateConnectionStatus(delay > 0 ? L("将在 %@ 秒后重试 · ", Int(delay)) + message : message)
        let work = DispatchWorkItem { [weak self] in self?.connect() }
        reconnect = work
        capture(browser) { [weak self] in
            guard let self, self.reconnect === work else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
        }
    }

    private func openWorkspace(_ url: URL, cookie: HTTPCookie) {
        origin = url
        let browser: WKWebView
        if let existing = web {
            browser = existing
        } else {
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.preferences.javaScriptCanOpenWindowsAutomatically = true
            config.userContentController.add(self, name: "workspaceSidebar")
            config.userContentController.add(self, name: "workspaceFocus")
            config.userContentController.add(self, name: "workspaceLocation")
            config.userContentController.add(self, name: "workspaceTabs")
            config.userContentController.add(self, name: "workspaceDisplaySettings")
            config.userContentController.add(self, name: "workspaceOpenFile")
            config.userContentController.add(self, name: "interactiveHTML")
            config.userContentController.add(self, name: "browserHTML")
            config.userContentController.add(self, name: "browserHTMLFile")
            browser = WorkspaceWebView(frame: .zero, configuration: config)
            browser.translatesAutoresizingMaskIntoConstraints = false
            browser.navigationDelegate = self
            browser.uiDelegate = self
            browser.setAccessibilityIdentifier("workspace")
            web = browser
            content.addSubview(browser)
            NSLayoutConstraint.activate([
                browser.topAnchor.constraint(equalTo: content.topAnchor),
                browser.leadingAnchor.constraint(equalTo: content.leadingAnchor),
                browser.trailingAnchor.constraint(equalTo: content.trailingAnchor),
                browser.bottomAnchor.constraint(equalTo: content.bottomAnchor)
            ])
            placeholder.isHidden = true
        }
        browser.pageZoom = app?.pageZoom ?? 1
        var page = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        var query = [URLQueryItem(name: "mac", value: "1"), URLQueryItem(name: "nativeBrand", value: "1"),
                     URLQueryItem(name: "fileDownload", value: "1"), URLQueryItem(name: "filePopout", value: "1")]
        if let host = activeHost {
            query.append(URLQueryItem(name: "label", value: host))
            query.append(URLQueryItem(name: "hostKey", value: host))
            if let prefs = app?.preferences {
                if let path = prefs.path(for: host) {
                    query.append(URLQueryItem(name: "path", value: path))
                }
                query.append(URLQueryItem(name: "descendants", value: prefs.includesDescendants(for: host) ? "1" : "0"))
                if let tab = prefs.lastTab(for: host) {
                    query.append(URLQueryItem(name: "lastTab", value: tab))
                }
            }
        }
        if let settings = app?.preferences.displaySettingsJSON {
            query.append(URLQueryItem(name: "displaySettings", value: settings))
        }
        if let hosts = app?.hostChoicesJSON {
            query.append(URLQueryItem(name: "hostChoices", value: hosts))
        }
        if let lastTunnelMs {
            query.append(URLQueryItem(name: "tunnelMs", value: String(lastTunnelMs)))
            self.lastTunnelMs = nil
        }
        query.append(URLQueryItem(name: "uiLang", value: AppLanguage.choice))
        query.append(URLQueryItem(name: "systemLang", value: AppLanguage.system))
        page.queryItems = query
        page.percentEncodedQuery = page.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let pageURL = page.url else {
            connectionFailed(L("无法打开工作台地址"))
            return
        }
        Task { [weak self, weak browser] in
            guard let self, let browser, self.web === browser,
                  self.origin == url, self.tunnel?.isLive == true else { return }
            await browser.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
            guard self.web === browser, self.origin == url, self.tunnel?.isLive == true else { return }
            browser.load(URLRequest(url: pageURL))
        }
    }

    private func disconnect(_ message: String = L("已断开")) {
        connectionFailure = nil
        checkingDisconnect = false
        finishStartup()
        interactivePreview.close()
        previewWindow?.close()
        // Keep the failed host available for an explicit retry in the switcher.
        restoringOnLaunch = false
        phoneEnrollment?.cancel()
        phoneRequest?.cancel()
        finishPhoneRequest()
        connectionID = UUID()
        workspaceProbe?.stop()
        workspaceProbe = nil
        installation?.cancel()
        installation = nil
        command?.stop()
        command = nil
        activeHost = nil
        remotePort = nil
        reconnect?.cancel()
        reconnect = nil
        check?.cancel()
        check = nil
        expiryCheck?.cancel()
        expiryCheck = nil
        recovery = Recovery()
        lastVerified = nil
        tunnelRebuilds = 0
        pageReloads = 0
        pageLoaded = false
        infoRequest = nil
        pageRecoveryNeeded = false
        pageRetries = 0
        snapshotRevision += 1
        backgroundSnapshot = nil
        snapshot = nil
        tunnel?.stop()
        tunnel = nil
        origin = nil
        let stoppedDownloads = Array(downloads.values)
        downloads.removeAll()
        for transfer in stoppedDownloads {
            transfer.active?.cancel()
            transfer.cleanup()
            transfer.meter.row.removeFromSuperview()
        }
        updateSidebar("hidden")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "workspaceSidebar")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "workspaceFocus")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "workspaceLocation")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "workspaceTabs")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "workspaceDisplaySettings")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "workspaceOpenFile")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "interactiveHTML")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "browserHTML")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "browserHTMLFile")
        tabReport = []
        tabHostLabel = ""
        hasPinnedTabs = false
        web?.stopLoading()
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web?.removeFromSuperview()
        web = nil
        placeholder.isHidden = false
        refreshButton.isEnabled = false
        updateConnectionStatus(message)
        focusLayout = false
        updateConnectionBar()
        app?.broadcastTabs()
    }

    // MARK: Session tabs shared across hosts

    private func jsString(_ value: String) -> String {
        guard let data = try? JSONEncoder().encode(value), let text = String(data: data, encoding: .utf8) else {
            return "\"\""
        }
        return text
    }

    func setForeignTabs(_ tabs: [[String: Any]], hosts: [[String: Any]]) {
        guard let browser = web,
              let data = try? JSONSerialization.data(withJSONObject: [tabs, hosts]),
              let json = String(data: data, encoding: .utf8) else { return }
        browser.evaluateJavaScript("window.workspaceForeignTabs?.(...\(json))", completionHandler: nil)
    }

    func updateLanguage() {
        updateConnectionStatus(AppLanguage.connectionStatus(status.toolTip ?? status.stringValue, host: activeHost))
        sendLanguage()
    }

    private func sendLanguage() {
        let script = "window.workspaceSetLanguage?.(\(jsString(AppLanguage.choice)))"
        web?.evaluateJavaScript(script, completionHandler: nil)
        previewWeb?.evaluateJavaScript(script, completionHandler: nil)
    }

    private func applyWindowTheme() {
        let appearance: NSAppearance?
        switch app?.preferences.themeMode {
        case "dark": appearance = NSAppearance(named: .darkAqua)
        case "light": appearance = NSAppearance(named: .aqua)
        default: appearance = nil
        }
        if window.appearance !== appearance { window.appearance = appearance }
        previewWindow?.appearance = appearance
    }

    func applyDisplaySettings(_ text: String, to target: WKWebView? = nil) {
        applyWindowTheme()
        let encoded = jsString(text)
        if target == nil || target === web {
            web?.evaluateJavaScript("window.workspaceApplyDisplaySettings?.(\(encoded))", completionHandler: nil)
        }
        // Applying the main layout in a detached preview would also open its file sidebar.
        if let previewWeb, target == nil || target === previewWeb {
            let script = "(({sizes,theme}) => window.workspaceApplyDisplaySettings?.({sizes,theme}))(JSON.parse(\(encoded)))"
            previewWeb.evaluateJavaScript(script, completionHandler: nil)
        }
    }

    func previewTarget(in owner: NSWindow) -> WKWebView? {
        [web, previewWeb].compactMap { $0 }.first { $0.window === owner && !$0.isHiddenOrHasHiddenAncestor }
    }

    func containsPage(in owner: NSWindow) -> Bool {
        web?.window === owner || previewWeb?.window === owner || interactivePreview.owns(owner)
    }

    func applyZoom(_ factor: CGFloat) {
        web?.pageZoom = factor
        previewWeb?.pageZoom = factor
        interactivePreview.pageZoom = factor
    }

    private var hasStoredSharedLayout: Bool {
        guard let text = app?.preferences.displaySettingsJSON,
              let data = text.data(using: .utf8),
              let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return payload["layout"] is [String: Any]
    }

    private func seedSharedLayoutIfNeeded() {
        guard !hasStoredSharedLayout else { return }
        web?.evaluateJavaScript("window.workspaceSeedSharedLayout?.()", completionHandler: nil)
    }

    func deliverFileOpen(_ payload: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        web?.evaluateJavaScript("window.workspaceOpenFileFromNative?.(\(json))", completionHandler: nil)
    }

    func flushPendingFileOpen() {
        guard pageLoaded, web != nil, tunnel?.isLive == true, let payload = pendingFileOpen else { return }
        pendingFileOpen = nil
        deliverFileOpen(payload)
    }

    func activateTab(_ key: String) {
        web?.evaluateJavaScript("window.workspaceActivateTab?.(\(jsString(key)))", completionHandler: nil)
    }

    func closeTab(_ key: String) {
        web?.evaluateJavaScript("window.workspaceCloseTab?.(\(jsString(key)))", completionHandler: nil)
    }

    func togglePinTab(_ key: String) {
        web?.evaluateJavaScript("window.workspaceTogglePin?.(\(jsString(key)))", completionHandler: nil)
    }

    @objc private func toggleConnection() {
        if let host = activeHost {
            guard let browser = web, pageLoaded else { disconnect(); return }
            guard !checkingDisconnect else { return }
            checkingDisconnect = true
            let attempt = connectionID
            let script = """
            (() => {
              if (window.workspaceHasUnsavedInput) return window.workspaceHasUnsavedInput();
              const s = window.workspaceSnapshot?.();
              return s ? !!(s.editor || s.draft || s.tabs?.some(t => t.draft || t.receipt || t.unconfirmed)) : null;
            })()
            """
            var finished = false
            let finish: (Bool?) -> Void = { [weak self, weak browser] dirty in
                guard !finished, let self, self.connectionID == attempt else { return }
                finished = true
                self.checkingDisconnect = false
                guard self.web === browser else { return }
                if dirty == false { self.disconnect(); return }
                let alert = NSAlert()
                alert.messageText = dirty == true ? L("仍有未保存的内容") : L("无法确认草稿是否已保存")
                alert.informativeText = L("断开 %@ 会关闭该主机的工作台，未发送的消息和未保存的修改可能丢失。", host)
                alert.addButton(withTitle: L("取消"))
                alert.addButton(withTitle: L("仍要断开"))
                alert.beginSheetModal(for: self.window) { [weak self] response in
                    guard let self, self.connectionID == attempt, response == .alertSecondButtonReturn else { return }
                    self.disconnect()
                }
            }
            browser.evaluateJavaScript(script) { result, _ in finish(result as? Bool) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { finish(nil) }
            return
        }
        if assignedHost != nil { reconnectHost() }
        else if let host = app?.preferences.lastHost { app?.open(host, from: self) }
        else { chooseHost() }
    }

    @objc func reloadPage() {
        guard let browser = web, tunnel?.isLive == true, !recovery.offline else {
            wokeUp()
            return
        }
        pageRetries = 0
        capture(browser, refresh: true) { [weak browser] in browser?.reload() }
    }

    var canInspectWorkspace: Bool {
        selected && hostConnected && web != nil && workspaceProbe == nil && window.attachedSheet == nil
    }

    func inspectWorkspace() {
        guard canInspectWorkspace, let host = activeHost else { return }
        let id = connectionID
        do {
            let bundle = try RemoteBundle()
            let input = try FileHandle(forReadingFrom: bundle.bootstrap)
            let probe = SSHCommand(host: host, command: RemotePython.probe, input: input)
            workspaceProbe = probe
            probe.onFailure = { [weak self] error in
                guard let self, self.connectionID == id else { return }
                self.workspaceProbe = nil
                self.showWorkspaceError(error)
            }
            probe.onResponse = { [weak self] data in
                guard let self, self.connectionID == id else { return }
                self.workspaceProbe = nil
                guard self.canInspectWorkspace else { return }
                guard let report = try? JSONDecoder().decode(RemoteStatus.self, from: data),
                      report.installed, report.healthy, report.protocolVersion == 1,
                      report.port == self.remotePort, let version = report.version else {
                    self.showWorkspaceError(L("无法验证当前连接的工作台，请重新连接后再检查。"))
                    return
                }
                let newer = RemoteVersion(version).map { $0 < bundle.release } ?? false
                let offer = newer && report.canInstall == true
                let dialog = NSAlert()
                dialog.messageText = L("远程工作台 · %@", host)
                dialog.informativeText = L("远端版本    %@\n本机内置    %@", version, bundle.version)
                dialog.addButton(withTitle: L("关闭"))
                if offer {
                    dialog.informativeText += "\n\n" + L("更新会重启该账号的远端工作台，并中断其他设备的连接。请先保存修改。")
                    dialog.addButton(withTitle: L("更新并重连"))
                } else if newer {
                    dialog.informativeText += "\n" + report.issues.map(AppLanguage.diagnostic).joined(separator: "\n")
                }
                dialog.beginSheetModal(for: self.window) { [weak self] answer in
                    guard offer, answer == .alertSecondButtonReturn, let self, self.connectionID == id,
                          self.selected, let browser = self.web else { return }
                    self.capture(browser, refresh: true) { [weak self] in
                        guard let self, self.connectionID == id, self.selected else { return }
                        let saved = self.snapshot
                        self.disconnect()
                        self.snapshot = saved
                        self.activeHost = host
                        self.install(bundle, host: host, attemptID: self.connectionID)
                    }
                }
            }
            try probe.start(timeout: 24)
        } catch {
            workspaceProbe = nil
            showWorkspaceError(error.localizedDescription)
        }
    }

    private func showWorkspaceError(_ detail: String) {
        guard selected, window.attachedSheet == nil else { return }
        let alert = NSAlert()
        alert.messageText = L("无法查询工作台版本")
        alert.informativeText = detail
        alert.beginSheetModal(for: window)
    }

    func showConnectionInfo() {
        guard let browser = web else { presentConnectionInfo(nil); return }
        let request = UUID()
        infoRequest = request
        browser.evaluateJavaScript(
            "typeof window.workspaceRecoveryStats === 'function' ? window.workspaceRecoveryStats() : null"
        ) { [weak self] value, _ in
            guard let self, self.infoRequest == request else { return }
            self.infoRequest = nil
            self.presentConnectionInfo(value as? [String: Any])
        }
        // A frozen renderer must not hide the connection status.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            guard let self, self.infoRequest == request else { return }
            self.infoRequest = nil
            self.presentConnectionInfo(nil)
        }
    }

    private func presentConnectionInfo(_ stats: [String: Any]?) {
        let info = NSAlert()
        info.messageText = L("连接详情")
        let when = lastVerified.map { DateFormatter.localizedString(from: $0, dateStyle: .none, timeStyle: .medium) } ?? L("尚未验证")
        let route = networkRoute == "offline" ? L("离线") : (networkRoute ?? L("正在检测"))
        let version = Bundle.main.infoDictionary?["VibeClientVersion"] as? String ?? ""
        info.informativeText = L("%@\n网络接口    %@\n上次验证    %@\n隧道重建    %@ 次\n页面重载    %@ 次\n终端恢复    %@\n客户端    %@", status.toolTip ?? status.stringValue, route, when, tunnelRebuilds, pageReloads, recoverySummary(stats), version)
        info.addButton(withTitle: L("关闭"))
        if web != nil { info.addButton(withTitle: L("检查并恢复")) }
        info.beginSheetModal(for: window) { [weak self] answer in
            if answer == .alertSecondButtonReturn { self?.wokeUp() }
        }
    }

    private func recoverySummary(_ stats: [String: Any]?) -> String {
        guard let stats, let count = (stats["count"] as? NSNumber)?.intValue, count > 0 else { return L("暂无记录") }
        let last = (stats["lastMs"] as? NSNumber)?.intValue ?? 0
        let maximum = (stats["maxMs"] as? NSNumber)?.intValue ?? 0
        return L("最近 %@ 毫秒，最多 %@ 毫秒，共 %@ 次", last, maximum, count)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === web else {
            if webView === previewWeb { previewWindow?.close() }
            return
        }
        if snapshot == nil { snapshot = backgroundSnapshot }
        guard pageRetries < 2 else {
            refreshButton.isEnabled = true
            updateConnectionStatus(L("工作台页面反复退出，请点击刷新"))
            return
        }
        pageRetries += 1
        pageRecoveryNeeded = true
        if tunnel?.isLive == true { scheduleCheck(after: 0, resume: true) }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard web === webView, navigationAction.sourceFrame.isMainFrame, navigationAction.targetFrame == nil,
              let target = navigationAction.request.url, let origin,
              target.scheme == origin.scheme, target.host == origin.host, target.port == origin.port,
              target.path == "/", URLComponents(url: target, resolvingAgainstBaseURL: false)?
                .queryItems?.contains(URLQueryItem(name: "previewWindow", value: "1")) == true else { return nil }
        previewWindow?.close()
        let browser = WorkspaceWebView(frame: .zero, configuration: configuration)
        browser.pageZoom = app?.pageZoom ?? 1
        browser.navigationDelegate = self
        browser.uiDelegate = self
        let popup = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 760),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        popup.isReleasedWhenClosed = false
        popup.tabbingMode = .disallowed
        popup.title = L("文件预览")
        popup.minSize = NSSize(width: 480, height: 340)
        popup.contentView = browser
        popup.delegate = self
        previewWeb = browser
        previewWindow = popup
        popup.appearance = window.appearance
        popup.center()
        popup.makeKeyAndOrderFront(nil)
        return browser
    }

    func webViewDidClose(_ webView: WKWebView) {
        if webView === previewWeb { previewWindow?.close() }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let url = frame.request.url
        guard web === webView, frame.isMainFrame, let origin,
              url?.scheme == "http", url?.host == "127.0.0.1", url?.port == origin.port else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let url = message.frameInfo.request.url
        guard message.frameInfo.isMainFrame,
              let web, let sender = message.webView, let origin,
              url?.scheme == "http", url?.host == "127.0.0.1", url?.port == origin.port else { return }
        if message.name == "browserHTMLFile" {
            guard sender === web || sender === previewWeb, url?.path == "/",
                  let owner = sender.window, owner.attachedSheet == nil,
                  let path = message.body as? String, path.hasPrefix("/"), path.utf8.count <= 4096,
                  !path.utf8.contains(0), ["html", "htm"].contains((path as NSString).pathExtension.lowercased()),
                  var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else { return }
            components.path = "/api/file-download"
            components.queryItems = [URLQueryItem(name: "path", value: path)]
            components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            guard let target = components.url else { return }
            interactivePreview.confirmBrowser(from: owner, filename: (path as NSString).lastPathComponent) {
                [weak self, weak sender] in
                guard let self, let sender, self.origin == origin,
                      self.web === sender || self.previewWeb === sender else { return }
                self.startFileDownload(from: sender, request: URLRequest(url: target), openHTML: true)
            }
            return
        }
        if message.name == "interactiveHTML" || message.name == "browserHTML" {
            guard sender === web || sender === previewWeb, url?.path == "/",
                  let markup = message.body as? String, markup.utf8.count <= 32 * 1024 * 1024 else { return }
            if message.name == "browserHTML" {
                guard let owner = sender.window, owner.attachedSheet == nil else { return }
                interactivePreview.openInBrowser(markup, from: owner)
            } else {
                interactivePreview.pageZoom = app?.pageZoom ?? 1
                interactivePreview.open(markup)
            }
            return
        }
        if message.name == "workspaceDisplaySettings", sender === web || sender === previewWeb {
            guard let text = message.body as? String, text.utf8.count <= 64 * 1024,
                  let data = text.data(using: .utf8),
                  let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let action = payload["action"] as? String else { return }
            if action == "language", let choice = payload["choice"] as? String {
                app?.chooseLanguage(choice)
            } else if action == "saveSize" || action == "restoreSize" {
                guard let key = payload["module"] as? String,
                      WorkspaceDisplay.fields.contains(where: { $0.key == key }),
                      sender === web || ["preview", "pdf"].contains(key), let app else { return }
                if action == "saveSize" {
                    guard payload["size"] is NSNull || payload["size"] is Int else { return }
                    app.preferences.saveSize(key, value: payload["size"] as? Int)
                } else if let merged = app.preferences.applyDisplay(app.preferences.displayDefaults ?? WorkspaceDisplay(), only: key) {
                    app.broadcastDisplaySettings(merged)
                }
            } else if action == "set", sender === previewWeb {
                guard let sizes = payload["sizes"] as? [String: Int],
                      let merged = app?.preferences.applyDisplay(WorkspaceDisplay(sizes: sizes), previewOnly: true,
                                                                 theme: payload["theme"] as? [String: String])
                else { return }
                app?.broadcastDisplaySettings(merged)
            } else if action == "set" {
                if payload["seedLayout"] as? Bool == true, hasStoredSharedLayout { return }
                app?.preferences.displaySettingsJSON = text
                app?.broadcastDisplaySettings(text)
            } else if action == "request" {
                sendLanguage()
                if let saved = app?.preferences.displaySettingsJSON { applyDisplaySettings(saved, to: sender) }
            }
            return
        }
        guard sender === web else { return }
        switch message.name {
        case "workspaceSidebar":
            if let state = message.body as? String { updateSidebar(state) }
        case "workspaceFocus":
            if message.body as? String == "present", selected, focusLayout {
                app?.presentFocusWindow(window)
                return
            }
            guard let enabled = message.body as? Bool else { return }
            focusLayout = enabled
            updateConnectionBar()
            if selected && !enabled { app?.dismissFocusWindow(window) }
        case "workspaceLocation":
            guard let location = message.body as? [String: String],
                  let host = activeHost, let path = location["path"] else { return }
            app?.preferences.rememberPath(path, for: host, descendants: location["descendants"] != "0")
        case "workspaceTabs":
            guard let text = message.body as? String, let data = text.data(using: .utf8),
                  let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let action = payload["action"] as? String else { return }
            if action == "switchHost", selected, window.isKeyWindow, window.attachedSheet == nil,
               let host = payload["host"] as? String, let target = app?.window(for: host) {
                target.show()
            } else if action == "hosts", selected, window.isKeyWindow, window.attachedSheet == nil {
                presentHostPicker(forPhone: false)
            } else if action == "sync" {
                guard let host = payload["host"] as? String, host == activeHost else { return }
                tabReport = payload["tabs"] as? [[String: Any]] ?? []
                if let current = tabReport.first(where: { $0["active"] as? Bool == true }) {
                    app?.preferences.rememberActiveTab(current, for: host)
                }
                tabHostLabel = payload["hostLabel"] as? String ?? host
                hasPinnedTabs = payload["pinned"] as? Bool ?? false
                app?.rememberPinnedHost(hasPinnedTabs, for: host)
                app?.broadcastTabs()
            } else if let host = payload["host"] as? String, let key = payload["key"] as? String {
                if action == "activate" && (!selected || window.attachedSheet != nil) { return }
                app?.tabAction(action, host: host, key: key)
            }
        case "workspaceOpenFile":
            guard let text = message.body as? String, text.utf8.count <= 64 * 1024,
                  let data = text.data(using: .utf8),
                  let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let host = payload["host"] as? String, SSHHost.valid(host),
                  let path = payload["path"] as? String, !path.isEmpty, path.utf8.count <= 4096 else { return }
            if host == activeHost {
                deliverFileOpen(payload)
            } else if let target = app?.window(for: host), target.pageLoaded,
                      target.web != nil, target.tunnel?.isLive == true {
                target.pendingFileOpen = payload
                target.flushPendingFileOpen()
            } else {
                app?.open(host, from: self, background: true)
                guard let target = app?.window(for: host) else { return }
                target.pendingFileOpen = payload
                target.flushPendingFileOpen()
            }
        default:
            break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let target = navigationAction.request.url
        if origin != nil, navigationAction.targetFrame?.isMainFrame == false,
           navigationAction.navigationType == .other, target?.absoluteString == "about:srcdoc" {
            decisionHandler(.allow)
            return
        }
        let allowed = origin != nil && target?.scheme == "http"
            && target?.host == "127.0.0.1" && target?.port == origin?.port
            && navigationAction.targetFrame?.isMainFrame == true
        if allowed, target?.path == "/api/file-download" {
            decisionHandler(.cancel)
            if (web === webView || previewWeb === webView), navigationAction.navigationType == .linkActivated,
               navigationAction.sourceFrame.isMainFrame, (navigationAction.request.httpMethod ?? "GET") == "GET" {
                startFileDownload(from: webView, request: navigationAction.request)
            }
            return
        }
        if !allowed, (web === webView || previewWeb === webView), navigationAction.navigationType == .linkActivated,
           navigationAction.sourceFrame.isMainFrame,
           let target, let scheme = target.scheme?.lowercased(),
           (scheme == "http" || scheme == "https"), target.host != nil {
            NSWorkspace.shared.open(target)
        }
        decisionHandler(allowed ? .allow : .cancel)
    }

    private func startFileDownload(from browser: WKWebView, request: URLRequest, openHTML: Bool = false) {
        let path = request.url.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }?
            .queryItems?.first { $0.name == "path" }?.value
        guard let path, path.hasPrefix("/"), !path.hasSuffix("/") else {
            reportDownload(L("无法下载文件，请确认文件仍可读取。"), error: true)
            return
        }
        let meter = DownloadMeter(name: (path as NSString).lastPathComponent)
        downloadList.addArrangedSubview(meter.row)
        meter.row.widthAnchor.constraint(equalTo: downloadList.widthAnchor).isActive = true
        browser.startDownload(using: request) { [weak self, weak browser] download in
            guard let self, let browser, self.web === browser || self.previewWeb === browser else {
                download.cancel()
                meter.row.removeFromSuperview()
                return
            }
            self.register(download, transfer: DownloadTransfer(request: request, meter: meter, openHTML: openHTML))
        }
    }

    private func register(_ download: WKDownload, transfer: DownloadTransfer, resuming: Bool = false) {
        var transfer = transfer
        transfer.active = download
        downloads[ObjectIdentifier(download)] = transfer
        download.delegate = self
        transfer.meter.watch(download.progress, resuming: resuming)
    }

    func download(_ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void) {
        decisionHandler(.cancel)
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let id = ObjectIdentifier(download)
        guard var transfer = downloads.removeValue(forKey: id) else {
            completionHandler(nil)
            return
        }
        guard let http = response as? HTTPURLResponse, [200, 206].contains(http.statusCode),
              http.value(forHTTPHeaderField: "Content-Disposition")?.hasPrefix("attachment;") == true,
              http.url?.path == "/api/file-download", http.url?.host == "127.0.0.1",
              http.url?.scheme == "http", http.url?.port == origin?.port else {
            completionHandler(nil)
            retryDownload(transfer, resumeData: nil)
            return
        }
        let files = FileManager.default
        do {
            let staging: URL
            if let existing = transfer.staging {
                staging = existing
            } else {
                let folder = transfer.openHTML ? files.temporaryDirectory :
                    try files.url(for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                staging = folder.appendingPathComponent(".workspace-download-" + UUID().uuidString, isDirectory: true)
                try files.createDirectory(at: staging, withIntermediateDirectories: false,
                                          attributes: [.posixPermissions: 0o700])
                transfer.staging = staging
            }
            let attemptFolder = staging.appendingPathComponent(String(transfer.attempt), isDirectory: true)
            try files.createDirectory(at: attemptFolder, withIntermediateDirectories: false,
                                      attributes: [.posixPermissions: 0o700])
            let name = transfer.openHTML ? "report.html" : URL(fileURLWithPath: suggestedFilename).lastPathComponent
            let destination = attemptFolder.appendingPathComponent(name.isEmpty || name == "." || name == ".." ? L("下载文件") : name)
            transfer.destination = destination
            if !transfer.openHTML { transfer.meter.title.stringValue = destination.lastPathComponent }
            var offset: Int64 = 0
            if http.statusCode == 206 {
                let range = http.value(forHTTPHeaderField: "Content-Range")?.split(separator: "/")
                transfer.expectedSize = range?.last.flatMap { Int64($0) }
                offset = range?.first?.split(separator: " ").last?.split(separator: "-").first
                    .flatMap { Int64($0) } ?? 0
            } else {
                transfer.expectedSize = response.expectedContentLength
            }
            let message = http.statusCode == 206 ? L("正在续传…") :
                (transfer.attempt == 0 ? L("正在下载…") : L("正在重新下载…"))
            transfer.meter.receiving(total: transfer.expectedSize ?? -1, offset: offset, message: message)
            downloads[id] = transfer
            completionHandler(destination)
        } catch {
            transfer.cleanup()
            completionHandler(nil)
            finishDownload(transfer.meter, message: transfer.openHTML ?
                L("无法下载文件，请确认文件仍可读取。") : L("无法写入「下载」文件夹。"))
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let transfer = downloads.removeValue(forKey: ObjectIdentifier(download)),
              let source = transfer.destination, let staging = transfer.staging else { return }
        let files = FileManager.default
        let attrs = try? files.attributesOfItem(atPath: source.path)
        let size = (attrs?[.size] as? NSNumber)?.int64Value
        if let expected = transfer.expectedSize, expected >= 0, size != expected {
            retryDownload(transfer, resumeData: nil)
            return
        }
        if transfer.openHTML {
            // The preview now owns the private staging directory until the window closes.
            interactivePreview.openBrowserCopy(source, directory: staging)
            finishDownload(transfer.meter, message: L("在浏览器打开"), size: size ?? 0)
            return
        }
        defer { transfer.cleanup() }
        let folder = staging.deletingLastPathComponent()
        let stem = source.deletingPathExtension().lastPathComponent
        let ext = source.pathExtension
        for index in 0..<1000 {
            let name = index == 0 ? source.lastPathComponent :
                stem + " (\(index))" + (ext.isEmpty ? "" : "." + ext)
            do {
                try files.moveItem(at: source, to: folder.appendingPathComponent(name))
                transfer.meter.title.stringValue = name
                finishDownload(transfer.meter, message: L("已保存到「下载」"), size: size ?? 0)
                return
            } catch CocoaError.fileWriteFileExists {
                continue
            } catch {
                break
            }
        }
        finishDownload(transfer.meter, message: L("无法保存到「下载」文件夹。"))
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        guard let transfer = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        retryDownload(transfer, resumeData: resumeData)
    }

    private func retryDownload(_ failed: DownloadTransfer, resumeData: Data?) {
        guard failed.attempt < 3, let browser = web else {
            failed.cleanup()
            finishDownload(failed.meter, message: L("文件下载中断，请重试。"))
            return
        }
        var next = failed
        next.attempt += 1
        failed.meter.reconnecting()
        Task { @MainActor [weak self, weak browser] in
            try? await Task.sleep(for: .seconds(1 << failed.attempt))
            guard let self, let browser, self.web === browser, let origin = self.origin,
                  let current = URLComponents(url: origin, resolvingAgainstBaseURL: false),
                  let url = failed.request.url,
                  var target = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
                failed.cleanup()
                self?.finishDownload(failed.meter, message: L("文件下载已中断。"))
                return
            }
            target.port = current.port
            guard let retryURL = target.url else {
                failed.cleanup()
                self.finishDownload(failed.meter, message: L("文件下载已中断。"))
                return
            }
            let canResume = resumeData != nil && retryURL == url && next.attempt < 3
            let registered: @MainActor @Sendable (WKDownload) -> Void = { [next] in
                guard self.web === browser else {
                    $0.cancel()
                    next.cleanup()
                    next.meter.row.removeFromSuperview()
                    return
                }
                self.register($0, transfer: next, resuming: canResume)
            }
            if let resumeData, canResume {
                browser.resumeDownload(fromResumeData: resumeData, completionHandler: registered)
            } else {
                browser.startDownload(using: URLRequest(url: retryURL), completionHandler: registered)
            }
        }
    }

    private func finishDownload(_ meter: DownloadMeter, message: String, size: Int64? = nil) {
        meter.completed(message, size: size)
        DispatchQueue.main.asyncAfter(deadline: .now() + (size == nil ? 9 : 5)) {
            meter.row.removeFromSuperview()
        }
    }

    private func reportDownload(_ text: String, error: Bool = false) {
        guard let web else { return }
        Task { @MainActor in
            _ = try? await web.callAsyncJavaScript("window.workspaceFileDownloadStatus?.(text, failed)",
                arguments: ["text": text, "failed": error], in: nil, contentWorld: .page)
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        if webView === web { updateSidebar("hidden") }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard web === webView, reconnect == nil, tunnel?.isLive == true, webView.url?.port == origin?.port else { return }
        if pageLoaded { pageReloads += 1 } else { pageLoaded = true }
        restoringOnLaunch = false
        if selected, window.isKeyWindow, let activeHost { app?.preferences.rememberHost(activeHost) }
        recovery.connected()
        lastVerified = Date()
        pageRecoveryNeeded = false
        pageRetries = 0
        backgroundSnapshot = nil
        scheduleCheck(after: 60, resume: false)
        refreshButton.isEnabled = true
        updateConnectionStatus(recovery.offline ? L("等待网络恢复…") : L("SSH 已连接 · %@", activeHost ?? ""))
        focusLayout = false
        updateConnectionBar()
        if let snapshot {
            let port = origin?.port
            Task { [weak self] in
                do {
                    _ = try await webView.callAsyncJavaScript("await window.workspaceRestore?.(selection)",
                        arguments: ["selection": snapshot], in: nil, contentWorld: .page)
                    guard let self, self.reconnect == nil, self.origin?.port == port else { return }
                    self.snapshot = nil
                } catch { }
            }
        }
        // A freshly loaded page needs the tabs already reported by other hosts.
        app?.broadcastTabs()
        flushPendingFileOpen()
        seedSharedLayoutIfNeeded()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        webViewFailed(webView, error: error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        webViewFailed(webView, error: error)
    }

    private func webViewFailed(_ webView: WKWebView, error: Error) {
        let failure = error as NSError
        let failedURL = failure.userInfo[NSURLErrorFailingURLErrorKey] as? URL ??
            (failure.userInfo[NSURLErrorFailingURLStringErrorKey] as? String).flatMap { URL(string: $0) }
        guard web === webView, failure.code != NSURLErrorCancelled,
              failedURL?.path != "/api/file-download" else { return }
        if restoringOnLaunch { connectionFailed(L("工作台加载失败 · %@", error.localizedDescription)) }
        else if tunnel?.isLive == true, pageRetries >= 2 {
            refreshButton.isEnabled = true
            updateConnectionStatus(L("页面加载失败，请点击刷新"))
            scheduleCheck(after: 60, resume: false)
        } else if tunnel?.isLive == true, !pageRecoveryNeeded {
            pageRetries += 1
            pageRecoveryNeeded = true
            scheduleCheck(after: 1, resume: true)
        } else if tunnel?.isLive != true { scheduleReconnect(L("工作台连接中断，正在重新连接 SSH…")) }
    }

}

@MainActor
private final class DisplayDefaultsForm: NSObject {
    let view = NSStackView()
    private let zoom = NSPopUpButton(frame: .zero, pullsDown: false)
    private var controls: [String: NSPopUpButton] = [:]

    init(_ initial: WorkspaceDisplay) {
        super.init()
        let labels = [
            "base": L("默认字号"), "chat": L("对话字号"), "chat-width": L("对话文本行宽"),
            "composer": L("输入框字号"), "terminal": L("终端字号"), "sessions": L("会话列表字号"),
            "sidebar-width": L("会话栏宽度"), "files": L("文件目录字号"), "preview": L("文件预览字号"),
            "table-column": L("表格最小列宽"), "pdf": L("PDF 缩放")
        ]
        let automatic = ["base": "16 px", "chat-width": L("自动（专注时铺满）"), "sidebar-width": L("自动（随默认字号）"),
                         "table-column": "112 px", "pdf": "100%", "terminal": L("自动（随默认字号）")]
        func add(_ popup: NSPopUpButton, _ title: String, _ tag: Int) {
            popup.addItem(withTitle: title)
            popup.lastItem?.tag = tag
        }
        for percent in WorkspaceDisplay.zoomSteps { add(zoom, "\(percent)%", percent) }
        zoom.selectItem(withTag: initial.zoom)
        zoom.setAccessibilityLabel(L("工作台缩放"))
        func row(_ key: String, _ label: String, _ popup: NSPopUpButton) -> [NSView] {
            func control(_ title: String, _ description: String, _ delta: Int) -> NSButton {
                let button = NSButton(title: title, target: self, action: #selector(step(_:)))
                button.identifier = NSUserInterfaceItemIdentifier(key)
                button.tag = delta
                button.toolTip = description
                button.setAccessibilityLabel(label + " " + description)
                return button
            }
            return [NSTextField(labelWithString: label), control("−", L("减小"), -1), popup,
                    control("+", L("增大"), 1), control("↺", L("使用内置值"), 0)]
        }
        var rows = [row("zoom", L("工作台缩放"), zoom)]
        for (key, choices) in WorkspaceDisplay.fields {
            let popup = NSPopUpButton(frame: .zero, pullsDown: false)
            let label = labels[key] ?? key
            popup.setAccessibilityLabel(label)
            let fallback = automatic[key] ?? L("跟随默认字号")
            let hasExplicitChoice = ["base", "table-column", "pdf"].contains(key)
            add(popup, hasExplicitChoice ? L("内置（%@）", fallback) : fallback, -1)
            if let custom = initial.sizes[key], !choices.contains(custom) {
                add(popup, "\(custom) px", custom)
            }
            for size in choices {
                let title = size == 0 ? L("铺满可用宽度") : String(size) + (key == "pdf" ? "%" : " px")
                add(popup, title, size)
            }
            popup.selectItem(withTag: initial.sizes[key] ?? -1)
            controls[key] = popup
            rows.append(row(key, label, popup))
        }
        let grid = NSGridView(views: rows)
        grid.columnSpacing = 5
        grid.rowSpacing = 5
        grid.column(at: 0).xPlacement = .trailing
        grid.column(at: 2).xPlacement = .fill
        grid.rowAlignment = .firstBaseline
        let help = NSTextField(wrappingLabelWithString: L("默认显示在这台 Mac 的所有主机间共享，启动时自动应用。临时缩放后按 Control 0 恢复默认比例。"))
        help.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        help.textColor = .secondaryLabelColor
        help.preferredMaxLayoutWidth = 330
        help.widthAnchor.constraint(equalToConstant: 330).isActive = true
        let reset = NSButton(title: L("使用内置值"), target: self, action: #selector(useBuiltIn))
        view.orientation = .vertical
        view.alignment = .leading
        view.spacing = 10
        view.addArrangedSubview(grid)
        view.addArrangedSubview(help)
        view.addArrangedSubview(reset)
    }

    var value: WorkspaceDisplay {
        WorkspaceDisplay(sizes: controls.mapValues { $0.selectedTag() }, zoom: zoom.selectedTag())
    }

    @objc private func step(_ sender: NSButton) {
        guard let key = sender.identifier?.rawValue, let popup = key == "zoom" ? zoom : controls[key] else { return }
        if sender.tag == 0 {
            popup.selectItem(withTag: key == "zoom" ? 100 : -1)
            return
        }
        let base = value.sizes["base"] ?? 16
        let fallback = ["base": 16, "terminal": base - 2, "pdf": 100, "table-column": 112,
                        "sidebar-width": Int((23.5 * Double(base)).rounded()), "chat-width": 880]
        let current = popup.selectedTag() == -1 ? fallback[key] ?? base : popup.selectedTag()
        func rank(_ n: Int) -> Int { key == "chat-width" && n == 0 ? Int.max : n }
        let choices = popup.itemArray.map { $0.tag }.filter { $0 >= 0 }.sorted { rank($0) < rank($1) }
        let next = sender.tag > 0 ? choices.first { rank($0) > rank(current) } : choices.last { rank($0) < rank(current) }
        if let next { popup.selectItem(withTag: next) }
    }

    @objc private func useBuiltIn() {
        zoom.selectItem(withTag: 100)
        for popup in controls.values { popup.selectItem(withTag: -1) }
    }
}

@MainActor
final class WorkbenchApp: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    private var zoomPercent = 100
    var pageZoom: CGFloat { CGFloat(zoomPercent) / 100 }
    private var zoomMonitor: Any?
    private var zoomLabel: NSMenuItem?
    private weak var focusWindow: NSWindow?
    private var enteringFocus = false

    let preferences = WorkspacePreferences()
    private let recentPreference = "sshRecentAliases"
    private var windows: [WorkspaceWindow] = []
    private var upgrades = StartupUpgrades<UpgradeOffer>(hosts: [])
    private var upgradePromptScheduled = false
    private let updates = ClientUpdates()

    @objc private func showAbout() {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = (info["VibeClientVersion"] ?? info["CFBundleShortVersionString"]) as? String ?? ""
        let alert = NSAlert()
        alert.messageText = "Vibe Anywhere"
        alert.informativeText = version
        let credits = NSStackView(views: [
            ProjectCredits.line("GitHub  ·  Apache-2.0", links: [
                ("GitHub", ProjectCredits.repository),
                ("Apache-2.0", ProjectCredits.repository + "/blob/master/LICENSE")
            ]),
            ProjectCredits.footer()
        ])
        credits.orientation = .vertical
        credits.alignment = .centerX
        credits.spacing = 10
        credits.setFrameSize(NSSize(width: 280, height: credits.fittingSize.height))
        alert.accessoryView = credits
        alert.addButton(withTitle: L("关闭"))
        alert.addButton(withTitle: L("检查更新…"))
        if alert.runModal() == .alertSecondButtonReturn { checkUpdates() }
    }

    @objc private func checkUpdates() { updates.check(manual: true) }

    var recentHosts: [String] {
        (UserDefaults.standard.stringArray(forKey: recentPreference) ?? []).filter(SSHHost.valid)
    }

    var hostChoicesJSON: String {
        let configured = SSHConfigAliases(home: FileManager.default.homeDirectoryForCurrentUser,
                                          systemConfig: URL(fileURLWithPath: "/etc/ssh/ssh_config"),
                                          environment: ProcessInfo.processInfo.environment)
            .read(override: SSHHost.configurationOverride)
        var choices = SSHConfigAliases.suggestions(recent: recentHosts, configured: configured)
        for window in windows {
            if let host = window.hostAlias, !choices.contains(host) {
                choices.append(host)
            }
        }
        guard let data = try? JSONSerialization.data(withJSONObject: choices),
              let json = String(data: data, encoding: .utf8) else { return "[]" }
        return json
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSWindow.allowsAutomaticWindowTabbing = false
        if let saved = preferences.displayDefaults {
            preferences.applyDisplay(saved)
            zoomPercent = saved.zoom
        }
        setupMenus()
        // Handle Control before WebKit/xterm can forward it to the active PTY.
        zoomMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self, self.zoomTarget(event.window),
                  event.modifierFlags.intersection([.control, .command, .option, .function]) == .control,
                  let key = event.charactersIgnoringModifiers,
                  let action = WorkspaceDisplay.ZoomAction.shortcut(key, shift: event.modifierFlags.contains(.shift))
            else { return event }
            guard let owner = event.window,
                  let target = self.windows.compactMap({ $0.previewTarget(in: owner) }).first else {
                self.adjustZoom(action)
                return nil
            }
            let step: Int
            switch action {
            case .increase: step = 1
            case .decrease: step = -1
            case .reset: step = 0
            }
            target.evaluateJavaScript("window.workspacePreviewZoom?.(\(step))") { [weak self, weak target] result, _ in
                guard let self, let target, target.window === owner, self.zoomTarget(owner),
                      !target.isHiddenOrHasHiddenAncestor, result as? Bool != true else { return }
                self.adjustZoom(action)
            }
            return nil
        }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1140, height: 760),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.tabbingMode = .disallowed
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 620, height: 420)
        window.center()
        let first = WorkspaceWindow(app: self, window: window)
        windows.append(first)
        first.show()
        NSApp.activate(ignoringOtherApps: true)
        if UserDefaults.standard.object(forKey: "checkGitHubUpdates") as? Bool != false { updates.check(manual: false) }
        guard preferences.restoreAtLaunch else { return }
        let startup = preferences.startupHost
        let hosts = [startup].compactMap { $0 } + preferences.pinnedHosts.filter { $0 != startup }
        upgrades = StartupUpgrades(hosts: hosts)
        guard let host = hosts.first else { return }
        first.openHost(host, restoring: true)
        for alias in hosts.dropFirst() { open(alias, from: first, restoring: true) }
        first.show()
    }

    fileprivate func checked(_ host: String, offer: UpgradeOffer? = nil) {
        upgrades.checked(host, offer: offer)
        advanceUpgrades()
    }

    fileprivate func finishedUpgrade(_ host: String) {
        upgrades.remove(host)
        // Let the previous SSH callback or window close finish before starting another install.
        DispatchQueue.main.async { [weak self] in self?.advanceUpgrades() }
    }

    private func advanceUpgrades() {
        if let (host, offer) = upgrades.next() {
            guard let target = windows.first(where: { $0.hostAlias == host }) else {
                finishedUpgrade(host)
                return
            }
            target.startUpgrade(offer, host: host, response: .alertFirstButtonReturn)
            return
        }
        guard upgrades.ready, !upgradePromptScheduled else { return }
        upgradePromptScheduled = true
        DispatchQueue.main.async { [weak self] in self?.reviewUpgrades() }
    }

    private func reviewUpgrades() {
        defer { upgradePromptScheduled = false }
        let pending = upgrades.waiting
        guard upgrades.ready, let first = pending.first else { return }
        // Keep one upgrade prompt across hosts.
        let dialog = NSAlert()
        dialog.messageText = L("更新 %@ 台主机的工作台？", pending.count)
        let list = pending.map { "\($0.0)    \($0.1.installed)" }.joined(separator: "\n")
        dialog.informativeText = L("%@\n\n将依次更新到 %@，每台主机的工作台会短暂重启。单台失败后继续更新其余主机。", list, first.1.bundle.version)
        dialog.addButton(withTitle: pending.count == 1 ? L("更新并连接") : L("全部更新并连接"))
        dialog.addButton(withTitle: L("继续使用现有版本"))
        dialog.addButton(withTitle: L("取消"))
        let response = dialog.runModal()
        if response == .alertFirstButtonReturn {
            upgrades.approve()
            advanceUpgrades()
        } else {
            for (host, offer) in upgrades.waiting {
                windows.first { $0.hostAlias == host }?.startUpgrade(offer, host: host, response: response)
            }
        }
    }

    func open(_ alias: String, from current: WorkspaceWindow, restoring: Bool = false, background: Bool = false) {
        guard SSHHost.valid(alias), windows.contains(where: { $0 === current }) else { return }
        UserDefaults.standard.set(Array(([alias] + recentHosts.filter { $0 != alias }).prefix(12)),
                                  forKey: recentPreference)
        if let existing = windows.first(where: { $0.assignedHost == alias }) {
            if !restoring && !background { existing.show() }
            existing.openHost(alias, restoring: restoring)
            return
        }
        if current.assignedHost == nil {
            current.openHost(alias, restoring: restoring)
            return
        }
        let next = WorkspaceWindow(app: self, window: current.window)
        windows.append(next)
        if !restoring && !background { next.show() }
        next.openHost(alias, restoring: restoring)
        broadcastTabs()
    }

    func window(for host: String) -> WorkspaceWindow? {
        windows.first(where: { $0.assignedHost == host })
    }

    func closed(_ window: WorkspaceWindow) {
        windows.removeAll { $0 === window }
        broadcastTabs()
    }

    func rememberPinnedHost(_ pinned: Bool, for alias: String) {
        preferences.rememberPinned(pinned, for: alias)
    }

    // Share session tabs with the other hosts, including inactive pages.
    func broadcastTabs() {
        let ordered = windows
        let hosts = ordered.compactMap { item -> [String: Any]? in
            guard let host = item.hostAlias else { return nil }
            return ["key": host, "connected": item.hostConnected]
        }
        var all: [[String: Any]] = []
        for window in ordered {
            guard let host = window.hostAlias else { continue }
            let label = window.tabHostLabel.isEmpty ? host : window.tabHostLabel
            for tab in window.tabReport {
                var entry = tab
                entry["host"] = host
                entry["hostLabel"] = label
                all.append(entry)
            }
        }
        for window in ordered {
            guard let host = window.hostAlias else { continue }
            window.setForeignTabs(all.filter { ($0["host"] as? String) != host }, hosts: hosts)
        }
    }

    func broadcastDisplaySettings(_ text: String) {
        for window in windows {
            window.applyDisplaySettings(text)
        }
    }

    func tabAction(_ action: String, host: String, key: String) {
        guard let target = windows.first(where: { $0.hostAlias == host }) else { return }
        switch action {
        case "activate":
            target.show()
            target.activateTab(key)
        case "close":
            target.closeTab(key)
        case "pin":
            target.togglePinTab(key)
        default:
            break
        }
    }

    private var activeWindow: WorkspaceWindow? {
        let key = NSApp.keyWindow?.sheetParent ?? NSApp.keyWindow ?? NSApp.mainWindow
        return windows.first { $0.selected && $0.window === key }
    }

    var openHosts: [String] { windows.compactMap(\.hostAlias) }

    func closeHostIfMultiple(_ current: WorkspaceWindow) -> Bool {
        guard windows.count > 1, let index = windows.firstIndex(where: { $0 === current }) else { return false }
        windows.remove(at: index)
        windows[min(index, windows.count - 1)].show()
        current.shutdown()
        broadcastTabs()
        return true
    }

    @objc private func cycleHost(_ sender: NSMenuItem) {
        guard let current = activeWindow, current.window.attachedSheet == nil,
              let index = windows.firstIndex(where: { $0 === current }) else { return }
        windows[(index + sender.tag + windows.count) % windows.count].show()
    }

    @objc private func openHostDialog() { activeWindow?.chooseHost() }
    @objc private func exportPhoneCode() { activeWindow?.showPhoneCode() }
    @objc private func connectionInfo() { activeWindow?.showConnectionInfo() }
    @objc private func inspectWorkspace() { activeWindow?.inspectWorkspace() }
    @objc private func reloadActivePage() { activeWindow?.reloadPage() }
    @objc private func toggleFocus() { activeWindow?.toggleFocus() }

    // Only dismiss full screen if focus mode initiated it for this window.
    private func ownsFocusWindow(_ window: NSWindow) -> Bool {
        guard let focusWindow else { return false }
        return window === focusWindow
    }

    func presentFocusWindow(_ window: NSWindow) {
        guard window.isKeyWindow, window.attachedSheet == nil, focusWindow == nil,
              !window.styleMask.contains(.fullScreen) else { return }
        focusWindow = window
        enteringFocus = true
        window.toggleFullScreen(nil)
    }

    func didEnterFocusWindow(_ window: NSWindow, focused: Bool) {
        guard ownsFocusWindow(window) else { return }
        enteringFocus = false
        if !focused { dismissFocusWindow(window) }
    }

    @discardableResult
    func clearFocusWindow(_ window: NSWindow) -> Bool {
        guard ownsFocusWindow(window) else { return false }
        focusWindow = nil
        enteringFocus = false
        return true
    }

    func dismissFocusWindow(_ window: NSWindow) {
        guard !enteringFocus, window.isKeyWindow, window.styleMask.contains(.fullScreen),
              clearFocusWindow(window) else { return }
        window.toggleFullScreen(nil)
    }

    private func zoomTarget(_ owner: NSWindow?) -> Bool {
        guard let owner, owner.isKeyWindow, owner.attachedSheet == nil, NSApp.modalWindow == nil else { return false }
        return windows.contains { $0.containsPage(in: owner) }
    }

    private func setZoom(_ percent: Int) {
        zoomPercent = percent
        zoomLabel?.title = L("工作台缩放 · %@", "\(percent)%")
        for window in windows { window.applyZoom(pageZoom) }
    }

    private func adjustZoom(_ action: WorkspaceDisplay.ZoomAction) {
        let value = action.apply(to: zoomPercent, defaultZoom: preferences.displayDefaults?.zoom ?? 100)
        if value != zoomPercent { setZoom(value) }
    }

    @objc private func zoomIn() { adjustZoom(.increase) }
    @objc private func zoomOut() { adjustZoom(.decrease) }
    @objc private func resetZoom() { adjustZoom(.reset) }
    @objc private func saveCurrentDisplay() {
        preferences.displayDefaults = preferences.currentDisplay(zoom: zoomPercent)
    }
    @objc private func restoreDisplay() {
        guard let saved = preferences.displayDefaults else { return }
        setZoom(saved.zoom)
        if let text = preferences.applyDisplay(saved) { broadcastDisplaySettings(text) }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(inspectWorkspace):
            return activeWindow?.canInspectWorkspace == true
        case #selector(cycleHost(_:)):
            return windows.count > 1 && activeWindow != nil && activeWindow?.window.attachedSheet == nil
        case #selector(toggleFocus):
            return activeWindow?.window === NSApp.keyWindow && zoomTarget(NSApp.keyWindow)
        case #selector(zoomIn), #selector(zoomOut), #selector(resetZoom), #selector(saveCurrentDisplay):
            return zoomTarget(NSApp.keyWindow)
        case #selector(restoreDisplay):
            return preferences.displayDefaults != nil
        default:
            return true
        }
    }

    @objc private func showSettings() { presentSettings(display: false) }
    @objc private func showDisplayDefaults() { presentSettings(display: true) }

    private func presentSettings(display: Bool) {
        let dialog = NSAlert()
        dialog.messageText = L("设置")
        let restore = NSButton(checkboxWithTitle: L("启动时自动恢复工作区"), target: nil, action: nil)
        restore.state = preferences.restoreAtLaunch ? .on : .off
        restore.sizeToFit()
        let language = NSPopUpButton(frame: .zero, pullsDown: false)
        language.addItems(withTitles: [L("跟随系统"), "简体中文", "English"])
        language.selectItem(at: AppLanguage.choices.firstIndex(of: AppLanguage.choice) ?? 0)
        let row = NSStackView(views: [NSTextField(labelWithString: L("界面语言")), language])
        row.spacing = 12
        let automatic = NSButton(checkboxWithTitle: L("启动时检查 GitHub 更新"), target: nil, action: nil)
        automatic.state = UserDefaults.standard.object(forKey: "checkGitHubUpdates") as? Bool == false ? .off : .on
        let options = NSStackView(views: [row, restore, automatic])
        options.orientation = .vertical
        options.alignment = .leading
        options.spacing = 12
        let initial = preferences.displayDefaults ?? preferences.currentDisplay(zoom: 100)
        let form = DisplayDefaultsForm(initial)
        let tabs = NSTabView()
        func addTab(_ title: String, content: NSView) -> NSTabViewItem {
            let item = NSTabViewItem(identifier: title)
            item.label = title
            let container = NSView()
            container.addSubview(content)
            content.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                content.topAnchor.constraint(equalTo: container.topAnchor, constant: 12),
                content.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 12)
            ])
            item.view = container
            tabs.addTabViewItem(item)
            return item
        }
        let generalTab = addTab(L("通用"), content: options)
        let displayTab = addTab(L("默认显示"), content: form.view)
        tabs.frame.size = NSSize(width: max(options.fittingSize.width, form.view.fittingSize.width) + 48,
                                height: max(options.fittingSize.height, form.view.fittingSize.height) + 82)
        tabs.selectTabViewItem(display ? displayTab : generalTab)
        dialog.accessoryView = tabs
        dialog.addButton(withTitle: L("确定"))
        dialog.addButton(withTitle: L("取消"))
        if dialog.runModal() == .alertFirstButtonReturn {
            UserDefaults.standard.set(automatic.state == .on, forKey: "checkGitHubUpdates")
            preferences.restoreAtLaunch = restore.state == .on
            if form.value != initial || tabs.selectedTabViewItem === displayTab {
                preferences.displayDefaults = form.value
                restoreDisplay()
            }
            chooseLanguage(AppLanguage.choices[language.indexOfSelectedItem])
        }
    }

    func chooseLanguage(_ choice: String) {
        guard AppLanguage.choices.contains(choice), choice != AppLanguage.choice else { return }
        UserDefaults.standard.set(choice, forKey: "vibeUILanguage")
        setupMenus()
        windows.forEach { $0.updateLanguage() }
    }

    private func setupMenus() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        let about = appMenu.addItem(withTitle: L("关于 Vibe Anywhere"),
                                   action: #selector(showAbout), keyEquivalent: "")
        about.target = self
        let check = appMenu.addItem(withTitle: L("检查更新…"), action: #selector(checkUpdates), keyEquivalent: "")
        check.target = self
        updates.menu = check
        appMenu.addItem(.separator())
        let settings = appMenu.addItem(withTitle: L("设置…"), action: #selector(showSettings), keyEquivalent: ",")
        settings.target = self
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: L("退出 Vibe Anywhere"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        let editItem = NSMenuItem()
        main.addItem(editItem)
        let edit = NSMenu(title: L("编辑"))
        for (title, selector, key) in [
            (L("撤销"), "undo:", "z"), (L("剪切"), "cut:", "x"), (L("复制"), "copy:", "c"),
            (L("粘贴"), "paste:", "v"), (L("全选"), "selectAll:", "a")
        ] { edit.addItem(withTitle: title, action: NSSelectorFromString(selector), keyEquivalent: key) }
        editItem.submenu = edit
        let viewItem = NSMenuItem()
        main.addItem(viewItem)
        let view = NSMenu(title: L("视图"))
        viewItem.submenu = view
        let focus = view.addItem(withTitle: L("切换全屏专注"), action: #selector(toggleFocus), keyEquivalent: "f")
        focus.keyEquivalentModifierMask = [.command, .shift]
        focus.target = self
        view.addItem(.separator())
        let status = view.addItem(withTitle: L("工作台缩放 · %@", "\(zoomPercent)%"), action: nil, keyEquivalent: "")
        zoomLabel = status
        for (title, selector, key) in [
            (L("放大工作台"), #selector(zoomIn), "+"),
            (L("缩小工作台"), #selector(zoomOut), "-"),
            (L("恢复默认缩放"), #selector(resetZoom), "0")
        ] {
            let item = view.addItem(withTitle: title, action: selector, keyEquivalent: key)
            item.keyEquivalentModifierMask = [.control]
            item.target = self
        }
        view.addItem(withTitle: L("设置默认显示…"), action: #selector(showDisplayDefaults), keyEquivalent: "").target = self
        view.addItem(withTitle: L("将当前显示设为默认"), action: #selector(saveCurrentDisplay), keyEquivalent: "").target = self
        view.addItem(withTitle: L("恢复默认显示"), action: #selector(restoreDisplay), keyEquivalent: "").target = self
        view.addItem(.separator())
        let reload = view.addItem(withTitle: L("刷新页面"), action: #selector(reloadActivePage), keyEquivalent: "r")
        reload.target = self
        view.addItem(withTitle: L("远程工作台…"), action: #selector(inspectWorkspace), keyEquivalent: "").target = self
        view.addItem(withTitle: L("连接详情…"), action: #selector(connectionInfo), keyEquivalent: "").target = self
        let hosts = view.addItem(withTitle: L("选择 SSH 主机…"), action: #selector(openHostDialog), keyEquivalent: "t")
        hosts.target = self
        let phone = view.addItem(withTitle: L("手机扫码添加连接…"), action: #selector(exportPhoneCode), keyEquivalent: "")
        phone.target = self
        view.addItem(.separator())
        let previous = view.addItem(withTitle: L("上一台主机"), action: #selector(cycleHost(_:)), keyEquivalent: "[")
        previous.target = self
        previous.tag = -1
        previous.keyEquivalentModifierMask = [.command, .shift]
        let next = view.addItem(withTitle: L("下一台主机"), action: #selector(cycleHost(_:)), keyEquivalent: "]")
        next.target = self
        next.tag = 1
        next.keyEquivalentModifierMask = [.command, .shift]
        let close = view.addItem(withTitle: L("关闭当前主机"), action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        close.keyEquivalentModifierMask = [.command]
        NSApp.mainMenu = main
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        if let zoomMonitor { NSEvent.removeMonitor(zoomMonitor) }
        windows.forEach { $0.shutdown() }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let workbench = WorkbenchApp()
    app.setActivationPolicy(.regular)
    app.delegate = workbench
    withExtendedLifetime(workbench) { app.run() }
}

import AppKit

/// One client update per process, independent of SSH host windows and service upgrades.
@MainActor
final class ClientUpdates: NSObject {
    private let current = Bundle.main.infoDictionary?["VibeClientVersion"] as? String ?? ""
    private let build = Int(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "") ?? 0
    private let feed: ReleaseFeed? = Bundle.main.url(forResource: "update", withExtension: "json")
        .flatMap { try? Data(contentsOf: $0) }
        .flatMap { try? JSONDecoder().decode(ReleaseFeed.self, from: $0) }
    private var request: ReleaseRequest?
    private var sequence = 0
    private var manual = false
    private var offer: ReleaseFeed.Manifest?
    private var saved: URL?
    private var panel: NSPanel?
    private let heading = NSTextField(labelWithString: "")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let progress = NSProgressIndicator()
    private let primary = NSButton()
    private let secondary = NSButton()
    private let website = NSButton()
    weak var menu: NSMenuItem?

    func check(manual: Bool) {
        if request != nil || saved != nil || offer != nil {
            if manual {
                if !self.manual && offer == nil {
                    display(L("正在检查更新…"), feed?.repository ?? "", action: nil)
                }
                self.manual = true
                show()
            }
            return
        }
        self.manual = manual
        menu?.toolTip = nil
        guard let feed else {
            if manual {
                display(L("检查更新"), L("更新信息无效"), action: nil)
                show()
            }
            return
        }
        if manual {
            display(L("正在检查更新…"), feed.repository, action: nil)
            show()
        }
        let current = current, build = build
        fetch(feed.index, limit: 2_097_152, parse: { try feed.candidate($0, current: current) }) { [weak self] version in
            guard let self else { return }
            guard let version else {
                if self.manual { self.display(L("已是最新版本"), current, action: nil) }
                return
            }
            self.fetch(feed.asset(version, "update.json"), limit: 16384, parse: {
                try feed.verify($0, version: version, build: build)
            }) { [weak self] update in
                guard let self else { return }
                self.offer = update
                self.display(L("发现新版本"), "\(current) → \(version)   ·   \(self.bytes(update.macos.size))", action: L("下载更新"))
                self.secondary.title = L("稍后提醒")
                self.show()
            }
        }
    }

    private func fetch<T>(_ url: String, limit: Int, downloading: Bool = false,
                          parse: @escaping (Data) throws -> T, done: @escaping (T) -> Void) {
        sequence += 1
        let id = sequence
        let job = ReleaseRequest(limit, progress: { [weak self] received in
            guard downloading else { return }
            DispatchQueue.main.async {
                guard let self, self.sequence == id, self.request != nil else { return }
                let percent = received * 100 / limit
                self.progress.doubleValue = Double(percent)
                self.detail.stringValue = "\(percent)%   ·   \(self.bytes(received)) / \(self.bytes(limit))"
                self.menu?.title = L("下载更新") + " · \(percent)%"
            }
        }, complete: { [weak self] result in
            let output = Result { try parse(result.get()) }
            DispatchQueue.main.async {
                guard let self, self.sequence == id else { return }
                self.request = nil
                self.menu?.title = L("检查更新…")
                switch output {
                case .success(let value): done(value)
                case .failure(let error): self.failed(error, download: downloading)
                }
            }
        })
        request = job
        job.start(url)
    }

    private func failed(_ error: Error, download: Bool) {
        let reason: String
        switch error {
        case ReleaseFeed.Problem.empty: reason = L("暂无可用的发行版")
        case ReleaseFeed.Problem.incomplete: reason = L("发行附件不完整")
        case ReleaseFeed.Problem.invalid, is DecodingError: reason = L("更新校验失败，已停止下载。")
        case ReleaseFeed.Problem.save: reason = L("无法写入「下载」文件夹。")
        default: reason = L("无法获取更新，请重试或前往发布页手动下载。")
        }
        menu?.toolTip = reason
        guard manual || download else {
            if case ReleaseFeed.Problem.empty = error { return }
            menu?.title = L("更新检查失败，重试…")
            return
        }
        offer = nil
        display(L("检查更新"), reason, action: L("重试"))
        if download { menu?.title = L("更新失败…") }
    }

    private func download(_ update: ReleaseFeed.Manifest) {
        guard let feed else { return }
        manual = true
        display(L("正在下载…") + "  " + update.version, bytes(update.macos.size), action: L("取消"))
        secondary.title = L("收起")
        progress.doubleValue = 0
        progress.isHidden = false
        fetch(feed.asset(update.version, update.file), limit: update.macos.size, downloading: true, parse: { data in
            try update.macos.verify(data)
            return data
        }) { [weak self] data in
            guard let self else { return }
            self.display(L("正在保存…"), update.file, action: nil)
            self.menu?.title = L("正在保存…")
            DispatchQueue.global(qos: .utility).async {
                let file = try? Self.store(data, name: update.file)
                DispatchQueue.main.async {
                    guard let file else { self.failed(ReleaseFeed.Problem.save, download: true); return }
                    self.saved = file
                    self.menu?.title = L("显示已下载的更新…")
                    self.display(L("更新包已验证"), L("解压后退出应用，将新版拖入「应用程序」替换旧版。"), action: L("在 Finder 中显示"))
                }
            }
        }
    }

    nonisolated private static func store(_ data: Data, name: String) throws -> URL {
        let fs = FileManager.default
        let folder = try fs.url(for: .downloadsDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let temporary = folder.appendingPathComponent(".vibe-\(UUID().uuidString)")
        defer { try? fs.removeItem(at: temporary) }
        try data.write(to: temporary, options: .withoutOverwriting)
        let quarantine = "0081;\(String(Int(Date().timeIntervalSince1970), radix: 16));Vibe Anywhere;\(UUID().uuidString)"
        guard quarantine.withCString({ setxattr(temporary.path, "com.apple.quarantine", $0, strlen($0), 0, 0) }) == 0
            else { throw ReleaseFeed.Problem.save }
        var target = folder.appendingPathComponent(name)
        if fs.fileExists(atPath: target.path) {
            target = folder.appendingPathComponent("\(target.deletingPathExtension().lastPathComponent)-\(UUID().uuidString.prefix(6)).zip")
        }
        try fs.moveItem(at: temporary, to: target)
        return target
    }

    private func bytes(_ n: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(n), countStyle: .file)
    }

    @objc private func act() {
        if let saved {
            NSWorkspace.shared.activateFileViewerSelecting([saved])
            panel?.orderOut(nil)
        } else if let offer {
            if request != nil {
                sequence += 1
                request?.cancel()
                request = nil
                menu?.title = L("检查更新…")
                self.offer = nil
                panel?.orderOut(nil)
            } else { download(offer) }
        } else { check(manual: true) }
    }

    @objc private func releasePage() {
        if let feed, let url = URL(string: feed.page), ReleaseFeed.trusted(url) { NSWorkspace.shared.open(url) }
    }

    private func display(_ title: String, _ text: String, action: String?) {
        if panel == nil {
            let p = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 440, height: 172),
                            styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
            p.isReleasedWhenClosed = false
            p.isFloatingPanel = true
            let stack = NSStackView()
            stack.orientation = .vertical
            stack.spacing = 12
            stack.alignment = .leading
            stack.edgeInsets = NSEdgeInsets(top: 18, left: 20, bottom: 18, right: 20)
            heading.font = .boldSystemFont(ofSize: 16)
            detail.textColor = .secondaryLabelColor
            detail.preferredMaxLayoutWidth = 400
            progress.isIndeterminate = false
            progress.maxValue = 100
            progress.widthAnchor.constraint(equalToConstant: 400).isActive = true
            for button in [website, secondary, primary] { button.bezelStyle = .rounded }
            primary.target = self
            primary.action = #selector(act)
            secondary.target = p
            secondary.action = #selector(NSWindow.performClose(_:))
            website.target = self
            website.action = #selector(releasePage)
            let buttons = NSStackView(views: [website, NSView(), secondary, primary])
            buttons.widthAnchor.constraint(equalToConstant: 400).isActive = true
            for view: NSView in [heading, detail, progress, buttons] { stack.addArrangedSubview(view) }
            p.contentView = stack
            p.center()
            panel = p
        }
        panel?.title = "Vibe Anywhere · GitHub Releases"
        heading.stringValue = title
        detail.stringValue = text
        progress.isHidden = true
        website.title = L("发布页")
        secondary.title = L("关闭")
        primary.title = action ?? ""
        primary.isHidden = action == nil
    }

    private func show() {
        if let panel {
            if panel.isMiniaturized { panel.deminiaturize(nil) }
            panel.orderFront(nil)
        }
    }
}

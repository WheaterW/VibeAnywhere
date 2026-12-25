import AppKit
import WebKit

/// A report never shares the workspace's user content controller, cookies or origin.
@MainActor
final class InteractivePreview: NSObject, WKNavigationDelegate, NSWindowDelegate {
    private var panel: NSWindow?
    var pageZoom: CGFloat = 1 {
        didSet { (panel?.contentView as? WKWebView)?.pageZoom = pageZoom }
    }

    func owns(_ window: NSWindow) -> Bool { panel === window }

    func open(_ markup: String) {
        close()
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let browser = WKWebView(frame: .zero, configuration: configuration)
        browser.pageZoom = pageZoom
        browser.navigationDelegate = self
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1000, height: 760),
                              styleMask: [.titled, .closable, .resizable, .miniaturizable],
                              backing: .buffered, defer: false)
        panel = window
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.title = L("HTML 动态预览 · 离线")
        window.contentView = browser
        window.delegate = self
        window.center()
        window.makeKeyAndOrderFront(nil)
        browser.loadHTMLString(markup, baseURL: nil)
    }

    func close() { panel?.close() }

    func windowWillClose(_ notification: Notification) {
        (panel?.contentView as? WKWebView)?.stopLoading()
        panel?.contentView = nil
        panel = nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let local = action.request.url?.absoluteString == "about:blank" &&
            action.targetFrame?.isMainFrame == true && action.navigationType == .other
        decisionHandler(local ? .allow : .cancel)
    }

    // Hand only the original HTML to the default browser. Never expose the
    // authenticated workspace URL, its cookies, or any SSH service to it.
    func confirmBrowser(from window: NSWindow, filename: String? = nil, proceed: @escaping () -> Void) {
        let prompt = NSAlert()
        prompt.messageText = L("用默认浏览器打开这份 HTML？")
        prompt.informativeText = (filename.map { $0 + "\n\n" } ?? "") +
            L("将在本机创建临时副本。浏览器会运行脚本，页面可能联网。请只打开可信文件。\n只下载当前 HTML，引用同目录文件的图片和脚本可能无法加载。")
        prompt.addButton(withTitle: L("在浏览器打开"))
        prompt.addButton(withTitle: L("取消"))
        prompt.beginSheetModal(for: window) { answer in
            if answer == .alertFirstButtonReturn { proceed() }
        }
    }

    func openInBrowser(_ source: String, from window: NSWindow) {
        confirmBrowser(from: window) { [weak self] in
            guard let self else { return }
            let fs = FileManager.default
            let directory = fs.temporaryDirectory.appendingPathComponent("vibe-report-" + UUID().uuidString)
            do {
                try fs.createDirectory(at: directory, withIntermediateDirectories: false,
                                       attributes: [.posixPermissions: 0o700])
                let file = directory.appendingPathComponent("report.html")
                try Data(source.utf8).write(to: file, options: .withoutOverwriting)
                self.openBrowserCopy(file, directory: directory)
            } catch {
                try? fs.removeItem(at: directory)
                NSApp.presentError(error)
            }
        }
    }

    func openBrowserCopy(_ file: URL, directory: URL) {
        let workspace = NSWorkspace.shared
        guard let browser = workspace.urlForApplication(toOpen: URL(string: "https://example.com")!) else {
            try? FileManager.default.removeItem(at: directory)
            NSApp.presentError(ConnectionError(L("找不到默认浏览器")))
            return
        }
        browserCopies.append(directory)
        workspace.open([file], withApplicationAt: browser, configuration: NSWorkspace.OpenConfiguration()) { _, error in
            if let error { DispatchQueue.main.async { NSApp.presentError(error) } }
        }
    }

    private var browserCopies: [URL] = []

    func cleanUp() {
        close()
        for directory in browserCopies { try? FileManager.default.removeItem(at: directory) }
        browserCopies.removeAll()
    }
}

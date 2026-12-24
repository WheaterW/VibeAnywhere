import AppKit
import Network

/// One window, one immutable target, one short-lived phone claim.
@MainActor
final class PhoneEnrollment: NSObject {
    private weak var window: NSWindow?
    private let profile: PhoneConfiguration
    private let text: String
    private let pairing = PhonePairing()
    private var sheet: NSAlert?
    private var incoming: PhoneInvitation.Claim?
    private var phone: PhonePublicKey?
    private var command: SSHCommand?
    private var closed = false
    var finished: (() -> Void)?

    init(window: NSWindow, profile: PhoneConfiguration, text: String) {
        self.window = window
        self.profile = profile
        self.text = text
    }

    func start(address: IPv4Address?) {
        pairing.onReady = { [weak self] ticket in self?.showCode(ticket) }
        pairing.onClaim = { [weak self] claim in
            guard let self, let window = self.window, let sheet = self.sheet else { self?.cancel(); return }
            self.incoming = claim
            window.endSheet(sheet.window, returnCode: NSApplication.ModalResponse(rawValue: 1100))
        }
        pairing.onExpire = { [weak self] in self?.cancel() }
        pairing.start(profile: text, address: address)
    }

    func cancel() {
        guard !closed else { return }
        closed = true
        pairing.stop()
        command?.stop()
        command = nil
        if let sheet, sheet.window.sheetParent != nil { window?.endSheet(sheet.window) }
        sheet = nil
        finished?()
    }

    private func present(_ alert: NSAlert, action: @escaping (NSApplication.ModalResponse) -> Void) {
        guard !closed, let window, window.attachedSheet == nil else { cancel(); return }
        sheet = alert
        alert.beginSheetModal(for: window) { [weak self] result in
            guard let self, !self.closed else { return }
            self.sheet = nil
            DispatchQueue.main.async { [weak self] in
                guard let self, !self.closed else { return }
                action(result)
            }
        }
    }

    private func showCode(_ ticket: String?) {
        let alert = NSAlert()
        alert.messageText = L("添加 %@ 到手机", profile.sshAlias)
        let png = try? profile.qrPNG(pairing: ticket)
        let live = ticket != nil && png != nil
        if !live { pairing.stop() }
        let code = (png ?? (try? profile.qrPNG())).flatMap { NSImage(data: $0) }
        alert.informativeText = live
            ? L("用同一局域网内的 Android 手机扫码，点「保存并请求授权」。Mac 只为目标机授权。")
            : L("局域网配对不可用。可复制配置到手机，再手动授权。")
        let details = NSStackView()
        details.orientation = .vertical
        details.alignment = .leading
        details.spacing = 6
        details.widthAnchor.constraint(equalToConstant: 350).isActive = true
        func addEndpoint(_ title: String, _ endpoint: PhoneConfiguration.Endpoint) {
            let heading = NSTextField(labelWithString: title)
            heading.font = .systemFont(ofSize: 13, weight: .semibold)
            details.addArrangedSubview(heading)
            for (line, size) in [(endpoint.destination, CGFloat(13)), (endpoint.fingerprint, 11)] {
                let label = NSTextField(wrappingLabelWithString: line)
                label.font = .monospacedSystemFont(ofSize: size, weight: .regular)
                label.widthAnchor.constraint(equalToConstant: 350).isActive = true
                label.lineBreakMode = .byCharWrapping
                label.isSelectable = true
                details.addArrangedSubview(label)
                if size == 11 { details.setCustomSpacing(18, after: label) }
            }
        }
        addEndpoint(L("目标主机"), profile.target)
        if let jump = profile.jump { addEndpoint(L("SSH 跳板"), jump) }
        let note = NSTextField(wrappingLabelWithString:
            live ? L("一次性配对码，2 分钟内有效。请保持此窗口打开，只用自己的手机扫描。") : L("此码仅导入配置。可在手机上复制 SSH 公钥，再点下方「粘贴手机公钥」。"))
        note.widthAnchor.constraint(equalToConstant: 350).isActive = true
        note.textColor = .secondaryLabelColor
        details.addArrangedSubview(note)
        let content = NSStackView()
        content.spacing = 18
        content.alignment = .centerY
        if let code, let pixels = code.representations.first?.pixelsWide {
            let side = CGFloat(pixels) / 2
            code.size = NSSize(width: side, height: side)
            let image = NSImageView(image: code)
            image.imageScaling = .scaleNone
            image.setAccessibilityLabel(L("手机 SSH 连接配置二维码"))
            content.addArrangedSubview(image)
        }
        content.addArrangedSubview(details)
        content.setFrameSize(content.fittingSize)
        alert.accessoryView = content
        alert.addButton(withTitle: L("关闭"))
        alert.addButton(withTitle: L("复制配置"))
        alert.addButton(withTitle: L("粘贴手机公钥"))
        present(alert) { [weak self] response in
            guard let self else { return }
            if response.rawValue == 1100, let claim = self.incoming {
                self.confirm(claim.phone, code: claim.code)
            } else if response == .alertThirdButtonReturn {
                self.pairing.stop()
                self.paste()
            } else {
                if response == .alertSecondButtonReturn {
                    // Clipboard and saved profiles never carry the live invitation.
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(self.text, forType: .string)
                }
                self.cancel()
            }
        }
    }

    private func paste() {
        let alert = NSAlert()
        alert.messageText = L("粘贴手机 SSH 公钥")
        alert.informativeText = L("在自己的手机「设置 → SSH 授权」中复制公钥。下一步可核对设备指纹和目标机。")
        let key = NSTextField(frame: NSRect(x: 0, y: 0, width: 370, height: 25))
        key.placeholderString = "ecdsa-sha2-nistp256 AAAA…"
        key.usesSingleLineMode = true
        alert.accessoryView = key
        alert.window.initialFirstResponder = key
        alert.addButton(withTitle: L("下一步"))
        alert.addButton(withTitle: L("取消"))
        present(alert) { [weak self] response in
            guard let self, response == .alertFirstButtonReturn else { self?.cancel(); return }
            guard let phone = try? PhonePublicKey(text: key.stringValue) else {
                self.report(false, L("请使用手机的「复制手机 SSH 公钥」，不要粘贴授权命令或跳板授权行。"))
                return
            }
            self.confirm(phone, code: nil)
        }
    }

    private func keyDetails(_ phone: PhonePublicKey, code: String? = nil) -> NSView {
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 8
        func line(_ value: String, size: CGFloat, mono: Bool = false) {
            let field = NSTextField(wrappingLabelWithString: value)
            field.widthAnchor.constraint(equalToConstant: 395).isActive = true
            field.lineBreakMode = .byCharWrapping
            field.font = mono ? .monospacedSystemFont(ofSize: size, weight: .medium) : .systemFont(ofSize: size)
            field.isSelectable = true
            stack.addArrangedSubview(field)
        }
        if let code { line(L("核对码    ") + code, size: 20, mono: true) }
        line(L("目标机    ") + profile.target.destination, size: 14)
        line(L("手机公钥指纹"), size: 13)
        line(phone.fingerprint, size: 12, mono: true)
        if let jump = profile.jump {
            line(L("跳板机    ") + jump.destination, size: 14)
            line(L("请将原始公钥粘贴到跳板机的独立授权入口。此处不会修改跳板机权限。"), size: 13)
        }
        let copy = NSButton(title: L("复制手机 SSH 公钥"), target: self, action: #selector(copyPhoneKey(_:)))
        stack.addArrangedSubview(copy)
        stack.setFrameSize(stack.fittingSize)
        return stack
    }

    @objc private func copyPhoneKey(_ sender: NSButton) {
        guard let phone else { return }
        NSPasteboard.general.clearContents()
        if NSPasteboard.general.setString(phone.raw, forType: .string) { sender.title = L("已复制手机 SSH 公钥") }
    }

    private func confirm(_ phone: PhonePublicKey, code: String?) {
        self.phone = phone
        let alert = NSAlert()
        alert.messageText = L("允许手机访问 %@？", profile.sshAlias)
        alert.informativeText = (code == nil ? L("请核对手机公钥指纹。") : L("请确认手机显示相同的核对码。")) +
            L("授权后，手机可通过工作台使用该账号的终端和文件。")
        alert.accessoryView = keyDetails(phone, code: code)
        alert.addButton(withTitle: L("取消"))
        alert.addButton(withTitle: L("授权目标机"))
        present(alert) { [weak self] response in
            guard let self, response == .alertSecondButtonReturn else { self?.cancel(); return }
            self.pairing.beginApproval()
            self.authorize(phone)
        }
    }

    private func authorize(_ phone: PhonePublicKey) {
        let waiting = NSAlert()
        waiting.messageText = L("正在为 %@ 登记手机公钥…", profile.sshAlias)
        waiting.informativeText = profile.target.destination
        waiting.addButton(withTitle: L("请稍候")).isEnabled = false
        present(waiting) { _ in }
        let alias = profile.sshAlias
        let resolve = Task.detached { try PhoneConfiguration.load(alias: alias).payload() }
        Task { [weak self] in
            let current = try? await resolve.value
            guard let self, !self.closed else { return }
            guard current == self.text else {
                self.complete(false, L("SSH 配置或主机公钥已变化，请重新核验后扫码。"))
                return
            }
            do {
                // Only the alias selected by the Mac user may be the SSH destination.
                let add = SSHCommand(host: alias, command: PhonePublicKey.command, input: try phone.input())
                self.command = add
                add.onResponse = { [weak self] receipt in
                    self?.complete(phone.matchesReceipt(receipt), L("目标机返回的公钥指纹不匹配，请核对已登记设备。"))
                }
                add.onFailure = { [weak self] reason in self?.complete(false, reason) }
                try add.start(timeout: 18)
            } catch { self.complete(false, error.localizedDescription) }
        }
    }

    private func complete(_ ok: Bool, _ message: String) {
        guard !closed else { return }
        command = nil
        pairing.stop(ok ? .authorized : .failed)
        if let sheet { window?.endSheet(sheet.window) }
        DispatchQueue.main.async { [weak self] in self?.report(ok, message) }
    }

    private func report(_ ok: Bool, _ message: String) {
        let alert = NSAlert()
        alert.messageText = ok ? L("目标机已授权") : L("未能确认目标机授权")
        alert.informativeText = ok ? L("手机公钥已登记到 %@。", profile.sshAlias) : message
        if let phone { alert.accessoryView = keyDetails(phone) }
        alert.addButton(withTitle: L("完成"))
        present(alert) { [weak self] _ in self?.cancel() }
    }
}

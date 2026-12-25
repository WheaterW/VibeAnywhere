import SwiftUI
import AnywhereCore
import VisionKit
import AVFoundation

enum ImportMode: Int, Identifiable {
    case scan, paste, manual
    var id: Int { rawValue }
}

private struct HostFields {
    var address: String
    var port: String
    var user: String
    var key: String
    init(_ endpoint: Endpoint?) {
        address = endpoint?.address ?? ""
        port = String(endpoint?.port ?? 22)
        user = endpoint?.user ?? ""
        key = endpoint?.key ?? ""
    }
    func endpoint() throws -> Endpoint {
        try Endpoint(address: address.trimmingCharacters(in: .whitespaces), port: Int(port) ?? 0,
                     user: user.trimmingCharacters(in: .whitespaces), key: key)
    }
}

private struct HostForm: View {
    @Binding var fields: HostFields
    var body: some View {
        TextField(l("Hostname or IP address"), text: $fields.address).keyboardType(.URL)
        LabeledContent(l("Port")) {
            TextField("22", text: $fields.port).multilineTextAlignment(.trailing).keyboardType(.numberPad)
        }
        TextField(l("SSH user"), text: $fields.user)
        Text(l("Server host public key")).font(.caption).foregroundStyle(.secondary)
        TextField("ssh-ed25519 AAAA…", text: $fields.key, axis: .vertical)
            .lineLimit(2...6).font(.callout.monospaced())
    }
}

struct AddServer: View {
    @Environment(\.dismiss) private var dismiss
    @State private var mode: ImportMode
    @State private var raw = ""
    @State private var invitation: Enrollment?
    @State private var profile: Profile?
    @State private var verification: String?
    @State private var pairing: Task<Void, Never>?
    @State private var scanning = false
    @State private var error: String?
    @State private var target: HostFields
    @State private var jump: HostFields
    @State private var viaJump: Bool
    @State private var name: String
    let editing: Profile?
    let onSave: (Profile, Bool) -> Void

    init(mode: ImportMode, editing: Profile? = nil, onSave: @escaping (Profile, Bool) -> Void) {
        _mode = State(initialValue: mode)
        self.editing = editing
        _target = State(initialValue: HostFields(editing?.target))
        _jump = State(initialValue: HostFields(editing?.jump))
        _viaJump = State(initialValue: editing?.jump != nil)
        _name = State(initialValue: editing?.label ?? "")
        self.onSave = onSave
    }

    var body: some View {
        NavigationStack {
            Form {
                if let profile {
                    Section(l("Verify the fingerprints with your Mac or server administrator.")) {
                        endpoint(profile.target, title: profile.label)
                        if let jump = profile.jump { endpoint(jump, title: l("Jump host")) }
                    }
                    if let editing, editing.id != profile.id {
                        Text(l("Changing the SSH route closes the old connection and clears its local drafts."))
                    }
                    if profile.jump != nil {
                        Section { Text(l("Register the separate jump host key on the jump host before connecting."))
                            .font(.footnote) }
                    }
                    if let verification {
                        Section {
                            HStack {
                                ProgressView()
                                Text(verification).font(.title2.monospaced().bold()).textSelection(.enabled)
                            }
                        } header: { Text(l("Waiting for approval")) }
                        footer: { Text(l("Only approve the request on your Mac if both codes match.")) }
                    } else {
                        Section {
                            if let invitation, invitation.canRequest {
                                Button(l("Request access and connect")) { request(invitation) }
                            } else {
                                Button(l("Save and connect")) { finish(profile, connect: true) }
                            }
                            Button(l("Save without connecting")) { finish(profile, connect: false) }
                        } footer: {
                            if invitation?.canRequest == true {
                                Text(l("Request access to send this device’s SSH public key automatically. Verify both codes before approving."))
                            } else {
                                Text(l("Saving a profile does not grant SSH access. You can enroll the device key from the server list."))
                            }
                        }
                    }
                } else {
                    if editing == nil {
                    Picker(l("Method"), selection: $mode) {
                        Text(l("Scan")).tag(ImportMode.scan)
                        Text(l("Paste")).tag(ImportMode.paste)
                        Text(l("Manual")).tag(ImportMode.manual)
                    }.pickerStyle(.segmented).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                    }
                    switch mode {
                    case .scan:
                        Section {
                            Button { scan() } label: { Label(l("Scan QR code"), systemImage: "qrcode.viewfinder") }
                        } footer: {
                            Text(l("Open the phone QR code in Vibe Anywhere on your Mac. For one-time pairing, connect both devices to the same local network."))
                        }
                    case .paste:
                        Section(l("Connection code from Mac")) {
                            TextField("VIBE-SSH-1:…", text: $raw, axis: .vertical)
                                .lineLimit(4...8).font(.callout.monospaced())
                            Button(l("Review connection")) { parse(raw) }.disabled(raw.isEmpty)
                        }
                    case .manual:
                        Section(l("Server")) {
                            TextField(l("Name (optional)"), text: $name)
                            HostForm(fields: $target)
                        }
                        Section {
                            Toggle(l("Jump host"), isOn: $viaJump)
                            if viaJump { HostForm(fields: $jump) }
                        } footer: { Text(l("Use the public key from a trusted server administrator. Never paste a private key.")) }
                        Button(l("Review connection")) {
                            do {
                                let endpoint = try target.endpoint()
                                let hop = viaJump ? try jump.endpoint() : nil
                                let unchanged = editing?.target == endpoint && editing?.jump == hop
                                profile = try Profile(id: unchanged ? (editing?.id ?? UUID()) : UUID(),
                                                      label: name, target: endpoint, jump: hop)
                            } catch { self.error = (error as? ClientIssue ?? .invalidProfile).message }
                        }
                    }
                }
            }
            .autocorrectionDisabled().textInputAutocapitalization(.never)
            .navigationTitle(profile == nil ? (editing == nil ? l("Add server") : l("Edit server")) : l("Verify server"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if profile != nil && verification == nil {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(l("Back")) { profile = nil; invitation = nil }
                    }
                }
                ToolbarItem(placement: .cancellationAction) {
                    Button(l("Cancel")) { pairing?.cancel(); dismiss() }
                }
            }
            .task { if mode == .scan { scan() } }
            .onDisappear { pairing?.cancel() }
            .fullScreenCover(isPresented: $scanning) {
                ZStack(alignment: .topTrailing) {
                    Scanner { value in
                        scanning = false
                        if let value { parse(value) } else { scanFailed() }
                    }.ignoresSafeArea()
                    Button(l("Cancel")) { scanning = false }.buttonStyle(.borderedProminent).padding()
                }
            }
            .alert(l("Unable to add server"), isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button(l("OK")) {}
            } message: { Text(error ?? "") }
        }
    }

    private func endpoint(_ endpoint: Endpoint, title: String) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).bold()
            Text(endpoint.destination)
            Text(endpoint.fingerprint).font(.footnote.monospaced()).foregroundStyle(.secondary)
        }.textSelection(.enabled)
    }

    private func scan() {
        guard DataScannerViewController.isSupported else { scanFailed(); return }
        Task {
            if await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isAvailable {
                scanning = true
            } else { scanFailed() }
        }
    }

    private func scanFailed() {
        mode = .paste
        error = l("Camera unavailable. Allow camera access or paste the connection code.")
    }

    private func parse(_ value: String) {
        do {
            let parsed = try Enrollment(value)
            raw = ""
            invitation = parsed
            profile = parsed.profile
        } catch { self.error = (error as? ClientIssue ?? .invalidProfile).message }
    }

    private func request(_ invitation: Enrollment) {
        guard pairing == nil else { return }
        pairing = Task {
            defer { verification = nil; pairing = nil }
            do {
                let request = try invitation.request(using: DeviceKey.workspace.load())
                verification = request.code
                try await request.send()
                if !Task.isCancelled { finish(invitation.profile, connect: true) }
            } catch {
                if !Task.isCancelled { self.error = (error as? ClientIssue ?? .pairing).message }
            }
        }
    }

    private func finish(_ profile: Profile, connect: Bool) {
        onSave(profile, connect)
        dismiss()
    }
}

private struct Scanner: UIViewControllerRepresentable {
    let completion: (String?) -> Void
    func makeCoordinator() -> Handler { Handler(completion) }
    func makeUIViewController(context: Context) -> DataScannerViewController {
        let view = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                             isHighlightingEnabled: true)
        view.delegate = context.coordinator
        Task { @MainActor in
            do { try view.startScanning() }
            catch { context.coordinator.resolve(nil) }
        }
        return view
    }
    func updateUIViewController(_ view: DataScannerViewController, context: Context) {}
    static func dismantleUIViewController(_ view: DataScannerViewController, coordinator: Handler) {
        coordinator.callback = nil
        view.stopScanning()
    }

    @MainActor final class Handler: NSObject, DataScannerViewControllerDelegate {
        var callback: ((String?) -> Void)?
        init(_ callback: @escaping (String?) -> Void) { self.callback = callback }
        func resolve(_ value: String?) { let action = callback; callback = nil; action?(value) }
        func dataScanner(_ scanner: DataScannerViewController, didAdd items: [RecognizedItem], allItems: [RecognizedItem]) {
            for case .barcode(let barcode) in items {
                if let text = barcode.payloadStringValue {
                    scanner.stopScanning()
                    resolve(text)
                    break
                }
            }
        }
        func dataScanner(_ scanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            resolve(nil)
        }
    }
}

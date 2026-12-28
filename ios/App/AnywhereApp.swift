import SwiftUI
import AnywhereCore

@main struct AnywhereApp: App {
    static let productName = "Vibe Anywhere"
    @State private var servers = ServerList()
    var body: some Scene {
        WindowGroup { Home(servers: servers) }
    }
}

struct Home: View {
    let servers: ServerList
    @Environment(\.scenePhase) private var scene
    @State private var desk = Desk()
    @Environment(\.horizontalSizeClass) private var width
    @AppStorage("language") private var language = "system"
    @AppStorage("display") private var displaySettings = ""

    private var workspaceScheme: ColorScheme? {
        guard let settings = try? JSONSerialization.jsonObject(with: Data(displaySettings.utf8)) as? [String: Any],
              let theme = settings["theme"] as? [String: String] else { return nil }
        switch theme["mode"] {
        case "dark": return .dark
        case "light": return .light
        default: return nil
        }
    }
    @State private var panel: Panel?
    @State private var editing: Profile?

    enum Panel: Int, Identifiable {
        case settings, tabs, diagnostics, keys
        var id: Int { rawValue }
    }
    @State private var column: NavigationSplitViewColumn = .sidebar
    @State private var columns: NavigationSplitViewVisibility = .all
    @State private var adding: ImportMode?


    var body: some View {
        Group {
            if servers.entries.isEmpty {
                NavigationStack {
                    welcome.toolbar {
                        ToolbarItemGroup(placement: .topBarTrailing) { keyButton; settingsButton }
                    }
                }
            } else {
                NavigationSplitView(columnVisibility: $columns, preferredCompactColumn: $column) {
                    List {
                        Section {
                            ForEach(servers.entries) { profile in
                                serverRow(profile)
                            }
                        } footer: {
                            Text(l("Removing a profile only removes it from this device. Revoke access on the server."))
                        }
                        Section {
                            Button { adding = .scan } label: { Label(l("Scan QR code"), systemImage: "qrcode.viewfinder") }
                            Button { adding = .paste } label: { Label(l("Add server"), systemImage: "plus") }
                        }
                    }
                    .navigationTitle(l("Servers"))
                    .navigationSplitViewColumnWidth(min: 245, ideal: 300)
                    .toolbar { ToolbarItemGroup(placement: .topBarTrailing) { keyButton; settingsButton } }
                } detail: {
                    if let session = desk.current { workspace(session) }
                    else {
                        ContentUnavailableView {
                            VStack(spacing: 14) {
                                appMark
                                Text(l("Choose a server"))
                            }
                        } description: {
                            Text(l("Open your remote sessions and files over SSH."))
                        }
                    }
                }.navigationSplitViewStyle(.balanced)
            }
        }
        .environment(\.locale, language == "system" ? .current : Locale(identifier: language))
        .sheet(item: $adding) { mode in
            AddServer(mode: mode) { profile, connect in
                let entry = servers.add(profile)
                desk.update(servers.entries)
                if connect { open(entry) }
            }
        }
        .sheet(item: $editing) { old in
            AddServer(mode: .manual, editing: old) { profile, connect in
                let entry = servers.replace(old, with: profile)
                if entry.id != profile.id {
                    desk.notice = l("That route already exists. The original server was kept.")
                    return
                }
                desk.update(servers.entries)
                if connect { open(entry) }
                else if desk.selected == nil { column = .sidebar }
            }
        }
        .sheet(item: $panel) { panel in
            switch panel {
            case .settings: SettingsPanel(desk: desk)
            case .tabs: TabPanel(desk: desk)
            case .diagnostics: if let session = desk.current { Diagnostics(session: session) }
            case .keys: KeyList()
            }
        }
        .sheet(item: $desk.sharedFile) { item in SharePanel(file: item) }
        .fullScreenCover(item: $desk.report) { report in
            NavigationStack {
                IsolatedReport(report: report)
                    .navigationTitle(l("Offline HTML preview")).navigationBarTitleDisplayMode(.inline)
                    .toolbar { Button(l("Done")) { desk.report = nil } }
            }
        }
        .onAppear {
            desk.begin(servers)
            if desk.selected != nil { column = .detail }
        }
        .onChange(of: servers.entries) { _, new in
            desk.update(new)
            if desk.selected == nil { column = .sidebar }
        }
        .onChange(of: desk.selected) { _, id in if id != nil { column = .detail } }
        .preferredColorScheme(workspaceScheme)
        .onChange(of: language) { _, _ in desk.applyLanguage() }
        .onChange(of: scene) { _, phase in
            if phase != .inactive { desk.foreground(phase == .active) }
            else { desk.current?.checkpoint() }
        }
        .alert(l("Open HTML in the default browser?"), isPresented: Binding(
            get: { desk.browserReport != nil }, set: { if !$0 { desk.browserReport = nil } }),
            presenting: desk.browserReport) { report in
            Button(l("Cancel"), role: .cancel) {}
            Button(l("Open in browser")) { desk.openInBrowser(report) }
        } message: { _ in
            Text(l("Scripts in this temporary copy can access the network. Only open files you trust."))
        }
        .alert(AnywhereApp.productName, isPresented: Binding(get: { desk.notice != nil },
                                                   set: { if !$0 { desk.notice = nil } })) {
            Button(l("OK")) {}
        } message: { Text(desk.notice ?? "") }
    }

    private func serverRow(_ profile: Profile) -> some View {
        let selected = desk.selected == profile.id
        let page = desk.pages[profile.id]
        return Button { open(profile) } label: {
            HStack(spacing: 12) {
                Image(systemName: "server.rack").font(.title3)
                    .foregroundStyle(selected ? Color.accentColor : .secondary)
                VStack(alignment: .leading, spacing: 4) {
                    Text(profile.label).font(.headline)
                    Text(profile.target.destination).font(.caption).foregroundStyle(.secondary)
                }.lineLimit(1)
                Spacer()
                if let page {
                    if !desk.online { Label(l("Disconnected"), systemImage: "wifi.slash").font(.caption).foregroundStyle(.secondary) }
                    else if page.issue != nil {
                        Label(page.failureTitle, systemImage: "exclamationmark.circle").font(.caption).foregroundStyle(.red)
                    } else if page.ready {
                        Image(systemName: page.completed != nil ? "arrow.down.circle.fill" : "checkmark.circle.fill")
                            .foregroundStyle(.green).accessibilityLabel(l("Connected"))
                    } else {
                        Text(l(page.reconnecting ? "Reconnecting…" : "Connecting…")).font(.caption).foregroundStyle(.orange)
                    }
                }
            }.padding(.vertical, 5).contentShape(Rectangle())
        }.buttonStyle(.plain)
        .listRowBackground(selected ? Color.accentColor.opacity(0.11) : Color(uiColor: .secondarySystemGroupedBackground))
        .swipeActions(allowsFullSwipe: false) {
            Button(l("Remove"), role: .destructive) { servers.remove(profile) }
            Button(l("Edit server")) { editing = profile }.tint(.blue)
        }
        .contextMenu {
            Button(l("Edit server")) { editing = profile }
            if page != nil { Button(l("Disconnect")) { desk.close(profile) } }
        }
    }

    private func open(_ profile: Profile) {
        desk.select(profile)
        column = .detail
    }

    private var keyButton: some View {
        Button { panel = .keys } label: { Label(l("Device keys"), systemImage: "key") }
    }

    private var settingsButton: some View {
        Button { panel = .settings } label: { Label(l("Settings"), systemImage: "gearshape") }
            .keyboardShortcut(",", modifiers: .command)
    }

    private var appMark: some View {
        Image("VAMark").resizable().scaledToFit()
            .frame(width: 72, height: 72).accessibilityHidden(true)
    }

    private var welcome: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 26) {
                VStack(alignment: .leading, spacing: 14) {
                    appMark
                    Text(AnywhereApp.productName).font(.largeTitle.bold())
                    Text(l("Connect to your SSH server to use coding agents, terminals and project files."))
                        .font(.title3).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                VStack(spacing: 12) {
                    Button { adding = .scan } label: {
                        Label(l("Scan code from Mac"), systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
                    }.buttonStyle(.borderedProminent)
                    Button { adding = .paste } label: {
                        Label(l("Paste connection code"), systemImage: "doc.on.clipboard").frame(maxWidth: .infinity)
                    }.buttonStyle(.bordered)
                    Button(l("Enter SSH details manually")) { adding = .manual }.font(.body)
                }.controlSize(.large).fontWeight(.semibold)
                Divider()
                Label(l("Use a server with Vibe Anywhere installed. You can close the app while your tmux sessions keep running."),
                      systemImage: "info.circle").foregroundStyle(.secondary).font(.footnote)
            }.frame(maxWidth: 430).padding(28).frame(maxWidth: .infinity)
        }.defaultScrollAnchor(.center)
    }

    private func workspace(_ session: Workspace) -> some View {
        let profile = session.profile
        return VStack(spacing: 0) {
            if !desk.online {
                Label(l("Offline. Waiting for a network…"), systemImage: "wifi.slash")
                    .font(.footnote).padding(8).frame(maxWidth: .infinity).background(.orange.opacity(0.14))
            }
            ZStack {
                if let page = session.page {
                    Browser(page: page).id(ObjectIdentifier(page)).opacity(session.ready || session.recovering ? 1 : 0)
                        .allowsHitTesting(session.ready && session.serviceProgress == nil)
                }
                if let issue = session.issue {
                    ContentUnavailableView {
                        Label(session.failureTitle, systemImage: "network.slash").foregroundStyle(.red)
                    } description: {
                        Text(issue.message)
                    } actions: {
                        Button(l("Reconnect")) { session.restart() }.buttonStyle(.borderedProminent)
                        Button(l("Device keys")) { panel = .keys }
                    }
                } else if session.recovering {
                    HStack {
                        ProgressView().controlSize(.small)
                        Text(l("Reconnecting…")).font(.footnote).foregroundStyle(.orange)
                    }.padding(10).background(.regularMaterial, in: Capsule())
                        .frame(maxHeight: .infinity, alignment: .top).padding(.top, 8)
                } else if !session.ready {
                    VStack(spacing: 14) {
                        ProgressView()
                        Text(session.retry == 0 ? l("Connecting…") : l("Reconnecting…") + " (\(session.retry)/6)").font(.headline).foregroundStyle(.orange)
                        Text(profile.target.destination).font(.callout).foregroundStyle(.secondary)
                    }
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
            if let progress = session.serviceProgress {
                HStack { ProgressView(); Text(progress).font(.footnote) }.padding(8)
            }
            TransferStrip(session: session)
        }
        .sheet(isPresented: Binding(get: { session.serviceInfo != nil },
                                    set: { if !$0 { session.serviceInfo = nil } })) {
            if let info = session.serviceInfo {
                ServicePanel(session: session, info: info)
                    .presentationDetents([.medium, .large])
            }
        }
        .navigationTitle(profile.label).navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if width == .regular { filesButton(session) }
                Button { panel = .tabs } label: { Label(l("All tabs"), systemImage: "square.on.square") }
                    .keyboardShortcut("t", modifiers: [.command, .shift])
                Menu {
                    Text(profile.target.destination)
                    if width != .regular { filesButton(session) }
                    Button { session.inspectService() } label: { Label(l("Remote workspace"), systemImage: "arrow.down.circle") }
                        .disabled(!session.ready || session.serviceProgress != nil)
                    Button { panel = .diagnostics } label: { Label(l("Diagnostics"), systemImage: "waveform.path.ecg") }
                    Button { session.restart() } label: { Label(l("Reconnect"), systemImage: "arrow.clockwise") }
                    Button { editing = profile } label: { Label(l("Edit server"), systemImage: "pencil") }
                    keyButton
                    settingsButton
                    if desk.pages.count > 1 {
                        Button(l("Previous server")) { desk.cycle(-1) }.keyboardShortcut(.leftArrow, modifiers: [.command, .option])
                        Button(l("Next server")) { desk.cycle(1) }.keyboardShortcut(.rightArrow, modifiers: [.command, .option])
                    }
                    Button(role: .destructive) {
                        desk.close(profile)
                        column = .sidebar
                        columns = .all
                    } label: { Label(l("Disconnect"), systemImage: "power") }
                } label: { Label(l("Connection"), systemImage: "ellipsis.circle") }
                .disabled(session.serviceProgress != nil)
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button(l("Hide keyboard")) { session.page?.endEditing(true) }
            }
        }
    }

    private func filesButton(_ session: Workspace) -> some View {
        Button { session.command("window.workspaceToggleFiles?.()") } label: {
            Label(l("Files"), systemImage: "folder")
        }.disabled(!session.ready).keyboardShortcut("f", modifiers: [.command, .shift])
    }
}

private struct KeyList: View {
    @Environment(\.dismiss) private var dismiss
    @State private var selected: DeviceKey = .workspace
    @State private var copied = false
    @State private var identity: DeviceIdentity?
    @State private var keyIssue = ClientIssue.keychain
    var body: some View {
        NavigationStack {
            Form {
                Picker(l("Key"), selection: $selected) {
                    ForEach(DeviceKey.allCases) { key in Text(key.title).tag(key) }
                }.pickerStyle(.segmented).listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                if let identity {
                    Section(l("Fingerprint")) {
                        Text(identity.fingerprint).font(.footnote.monospaced()).textSelection(.enabled)
                    }
                    Section {
                        Text(identity.publicKey).font(.footnote.monospaced()).textSelection(.enabled)
                        Button {
                            UIPasteboard.general.string = identity.publicKey
                            copied = true
                        } label: {
                            Label(copied ? l("Copied") : l("Copy public key"), systemImage: copied ? "checkmark" : "doc.on.doc")
                        }
                    } header: { Text(l("Public key")) }
                    footer: {
                        Text(selected == .workspace
                            ? l("Paste this public key in the Mac device enrollment dialog or register it with device.py on the server.")
                            : l("Ask the jump host administrator to authorize this key for forwarding only to the target SSH port."))
                    }
                } else { Text(keyIssue.message) }
            }
            .onChange(of: selected, initial: true) { _, key in
                copied = false
                do { identity = try key.load() }
                catch { identity = nil; keyIssue = error as? ClientIssue ?? .keychain }
            }
            .navigationTitle(l("Device keys")).navigationBarTitleDisplayMode(.inline)
            .toolbar { Button(l("Done")) { dismiss() } }
        }
    }
}

private struct SharePanel: UIViewControllerRepresentable {
    let file: SharedFile
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [file.url], applicationActivities: nil)
    }
    func updateUIViewController(_ uiViewController: UIActivityViewController, context: Context) {}
}

private struct ServicePanel: View {
    let session: Workspace
    let info: WorkspaceTunnel.ServiceInfo
    @State private var restoring = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section(session.profile.label) {
                    LabeledContent(l("Remote workspace version"), value: info.current)
                    LabeledContent(l("Installed app version"), value: session.clientVersion)
                }
                Section {
                    if info.needsDesktop(for: session.clientVersion) {
                        Text(l("This workspace cannot install an RC from mobile. Upgrade once using the matching Mac or Windows client."))
                    } else if info.canUpgrade(to: session.clientVersion) {
                        Button(l("Update and reconnect") + " · " + session.clientVersion) { apply(false) }
                    } else { Text(l("No newer workspace required.")) }
                    if !info.previous.isEmpty {
                        Button(l("Restore previous workspace") + " · " + info.previous, role: .destructive) {
                            restoring = true
                        }
                    }
                } footer: {
                    Text(l("Only the Linux workspace changes. This app stays on its current version."))
                    Text(l("The service will restart for all connected devices. Save your edits first."))
                }
            }
            .navigationTitle(l("Remote workspace")).navigationBarTitleDisplayMode(.inline)
            .toolbar { Button(l("Close")) { dismiss() } }
            .alert(l("Restore previous workspace") + " · " + info.previous, isPresented: $restoring) {
                Button(l("Restore previous workspace"), role: .destructive) { apply(true) }
                Button(l("Cancel"), role: .cancel) {}
            } message: { Text(l("Older versions may need a desktop to upgrade again.")) }
        }
    }

    private func apply(_ rollback: Bool) {
        dismiss()
        session.changeService(info, rollback: rollback)
    }
}

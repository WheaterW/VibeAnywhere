import SwiftUI
import AnywhereCore

struct SettingsPanel: View {
    @Environment(\.dismiss) private var dismiss
    @AppStorage("language") private var language = "system"
    @AppStorage("autoConnect") private var autoConnect = false
    let desk: Desk
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker(l("Language"), selection: $language) {
                        Text(l("System")).tag("system")
                        Text("简体中文").tag("zh-CN")
                        Text("English").tag("en")
                    }
                    Toggle(l("Auto-connect at launch"), isOn: $autoConnect)
                } footer: { Text(l("Reconnect to the last server and servers with pinned tabs.")) }
                if let current = desk.current, current.ready {
                    Button(l("Workspace settings")) {
                        dismiss()
                        current.command("window.workspaceOpenDisplaySettings?.()")
                    }
                }
                Section(l("Keyboard shortcuts")) {
                    LabeledContent(l("All tabs"), value: "⌘⇧T")
                    LabeledContent(l("Files"), value: "⌘⇧F")
                    LabeledContent(l("Switch server"), value: "⌘⌥← →")
                    LabeledContent(l("Settings"), value: "⌘,")
                }
                Section {
                    NavigationLink {
                        AboutPanel()
                    } label: {
                        LabeledContent(l("About Vibe Anywhere"), value: AboutPanel.version)
                    }
                }
            }
            .navigationTitle(l("Settings")).navigationBarTitleDisplayMode(.inline)
            .toolbar { Button(l("Done")) { dismiss() } }
        }
    }
}

private struct AboutPanel: View {
    static let version: String = {
        let info = Bundle.main.infoDictionary ?? [:]
        let name = info["VibeClientVersion"] as? String ?? info["CFBundleShortVersionString"] as? String ?? ""
        guard let build = info["CFBundleVersion"] as? String else { return name }
        return "\(name) (\(build))"
    }()
    static let author = URL(string: "https://github.com/WheaterW")!
    static let project = author.appendingPathComponent("VibeAnywhere")

    static var credit: some View {
        Link("© 2026 WheaterW & contributors", destination: author)
            .font(.footnote).foregroundStyle(.secondary)
            .padding(.vertical, 8).frame(maxWidth: .infinity)
    }

    var body: some View {
        Form {
            Section {
                VStack(spacing: 8) {
                    Image("VAMark").resizable().frame(width: 72, height: 72).accessibilityHidden(true)
                    Text(AnywhereApp.productName).font(.title2.bold())
                    Text(Self.version).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity).padding(.vertical)
            }
            Section {
                Link("GitHub", destination: Self.project)
                Link(l("View releases"), destination: Self.project.appendingPathComponent("releases"))
                Link("Apache-2.0", destination: Self.project.appendingPathComponent("blob/master/LICENSE"))
            } footer: {
                Self.credit
            }
        }
        .navigationTitle(l("About Vibe Anywhere")).navigationBarTitleDisplayMode(.inline)
    }
}

struct Diagnostics: View {
    @Environment(\.dismiss) private var dismiss
    let session: Workspace
    var body: some View {
        NavigationStack {
            Form {
                Section(session.profile.label) {
                    Text(session.profile.target.destination).textSelection(.enabled)
                    if let jump = session.profile.jump { LabeledContent(l("Jump host"), value: jump.destination) }
                    Text(session.profile.target.fingerprint).font(.footnote.monospaced()).textSelection(.enabled)
                }
                Section(l("Connection")) {
                    if let issue = session.issue { Text(issue.message).foregroundStyle(.orange) }
                    if let time = session.connectionTime { LabeledContent(l("Time to workspace"), value: "\(time) ms") }
                    if let time = session.latency { LabeledContent(l("Health check"), value: "\(time) ms") }
                    if let last = session.checkedAt { LabeledContent(l("Last checked")) { Text(last, style: .time) } }
                    LabeledContent(l("SSH reconnects"), value: String(session.reconnects))
                    LabeledContent(l("Terminal recoveries"), value: String(session.recoveryCount))
                    if session.recoveryCount > 0 {
                        LabeledContent(l("Last terminal recovery"), value: "\(session.recoveryTime) ms")
                    }
                    if let ms = session.wakeStats["wakeStatusMs"] {
                        LabeledContent(l("Resume · Auth check"), value: "\(ms) ms")
                    }
                    if let ms = session.wakeStats["wakeHistoryMs"] {
                        LabeledContent(l("Resume · Chat sync"), value: "\(ms) ms")
                    }
                    if let ms = session.wakeStats["wakeTerminalMs"] {
                        LabeledContent(l("Resume · Terminal response"), value: "\(ms) ms")
                    }
                    Button(l("Check now")) { session.checkNow() }.disabled(!session.ready)
                    Button(l("Reconnect")) { session.restart(); dismiss() }
                }
            }
            .task { await session.readRecoveryStats() }
            .navigationTitle(l("Diagnostics")).navigationBarTitleDisplayMode(.inline)
            .toolbar { Button(l("Done")) { dismiss() } }
        }
    }
}

struct TabPanel: View {
    @Environment(\.dismiss) private var dismiss
    let desk: Desk
    var body: some View {
        NavigationStack {
            List {
                ForEach(desk.profileList) { profile in
                    if let page = desk.pages[profile.id] {
                        Section(profile.label) {
                            Button {
                                desk.select(profile)
                                dismiss()
                            } label: {
                                Label(l("Open workspace"), systemImage: "server.rack")
                            }
                            ForEach(page.tabs) { tab in
                                HStack {
                                    Button {
                                        desk.select(profile)
                                        page.command("window.workspaceActivateTab?.(value)", value: tab.key)
                                        dismiss()
                                    } label: {
                                        HStack {
                                            Circle().fill(tab.connection == "online" ? Color.green :
                                                tab.connection == "connecting" ? .orange : tab.connection == "failed" ? .red : .gray).frame(width: 7, height: 7)
                                            Text(tab.title).lineLimit(2).foregroundStyle(.primary)
                                            Spacer()
                                            if tab.active && page === desk.current { Image(systemName: "checkmark") }
                                        }.contentShape(Rectangle())
                                    }
                                    Button {
                                        page.command("window.workspaceTogglePin?.(value)", value: tab.key)
                                    } label: {
                                        Image(systemName: tab.pinned ? "pin.fill" : "pin").frame(width: 44, height: 44)
                                    }.accessibilityLabel(tab.pinned ? l("Unpin") : l("Pin"))
                                }.buttonStyle(.borderless).disabled(!page.ready)
                                .swipeActions {
                                    Button(l("Close tab"), role: .destructive) {
                                        page.command("window.workspaceCloseTab?.(value)", value: tab.key)
                                    }.disabled(!page.ready)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle(l("All tabs")).navigationBarTitleDisplayMode(.inline)
            .toolbar { Button(l("Done")) { dismiss() } }
        }
    }
}

struct TransferStrip: View {
    let session: Workspace
    var body: some View {
        if let download = session.download {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(download.name).lineLimit(1).truncationMode(.middle)
                    if let total = download.total, total > 0 {
                        ProgressView(value: Double(download.received), total: Double(total))
                    } else { ProgressView().controlSize(.small) }
                }
                if let total = download.total, total > 0 {
                    Text((Double(download.received) / Double(total)).formatted(.percent.precision(.fractionLength(0))))
                        .monospacedDigit()
                }
                Button { session.toggleDownload() } label: {
                    Image(systemName: session.paused ? "play" : "pause").frame(width: 40, height: 44)
                }.accessibilityLabel(session.paused ? l("Resume") : l("Pause"))
                Button { session.cancelDownload() } label: { Image(systemName: "xmark").frame(width: 40, height: 44) }
                    .accessibilityLabel(l("Cancel"))
            }.padding(.horizontal).font(.footnote).background(.bar)
        } else if let completed = session.completed {
            HStack {
                Button { session.share() } label: {
                    Label(completed.url.lastPathComponent, systemImage: "square.and.arrow.up").lineLimit(1)
                }
                Spacer()
                Button(l("Cancel")) { session.cancelDownload() }
            }.padding().background(.bar)
        }
    }
}

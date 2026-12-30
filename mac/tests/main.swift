import CryptoKit
import Foundation

precondition(AppLanguage.resolve("system", system: "zh-Hant-TW") == "zh-CN")
precondition(AppLanguage.resolve("system", system: "fr-FR") == "en")
precondition(AppLanguage.resolve("zh-CN", system: "en") == "zh-CN")
precondition(AppLanguage.resolve("en", system: "zh-CN") == "en")
precondition(L("SSH 已连接 · %@", "demo-%@") == "SSH 已连接 · demo-%@")
precondition(AppLanguage.connectionStatus("SSH connected · demo", host: "demo") == "SSH 已连接 · demo")
precondition(AppLanguage.connectionStatus("No SSH host selected", host: nil) == "尚未选择 SSH 主机")
precondition(AppLanguage.connectionStatus("Disconnected", host: nil) == "已断开")
precondition(L("已断开 · %@", "demo-%@") == "已断开 · demo-%@")
precondition(AppLanguage.connectionStatus("custom detail", host: "demo") == "custom detail")

let fs = FileManager.default
let root = fs.temporaryDirectory.appendingPathComponent("vibe-ssh-config-" + UUID().uuidString)
let home = root.appendingPathComponent("home")
let system = root.appendingPathComponent("system/ssh_config")
try fs.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
defer { try? fs.removeItem(at: root) }

func write(_ relative: String, _ contents: String) throws {
    let destination = root.appendingPathComponent(relative)
    try fs.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
    try contents.write(to: destination, atomically: true, encoding: .utf8)
}

try write("home/.ssh/config", """
    # Host ignored
    hOsT alpha ALPHA beta * ?host *.example !disabled # Host from-comment
      Include=conf.d/*.conf "extra files/a.conf" ${VA_TEST_PATH}/external.conf %d/.ssh/home.conf
      Include missing/*.conf %h/config ~/outside.conf
    Match exec "touch should-not-execute"
    Host last
    """)
try write("home/.ssh/conf.d/10.conf", """
    Host=child-a
    Include repeat.conf
    """)
try write("home/.ssh/conf.d/20.conf", "Host child-b ALPHA")
try write("home/.ssh/repeat.conf", "Include config\nHost child-recursive")
try write("home/.ssh/extra files/a.conf", "Host = quoted")
try write("outside/external.conf", "Host external")
try write("home/.ssh/home.conf", "Host home-token")
try write("home/outside.conf", "Host tilde")
try write("system/ssh_config", "Host * System-one\nInclude ssh_config.d/*.conf")
try write("system/ssh_config.d/10.conf", "Host system-extra beta")
try write("override.conf", "Host override-only\nInclude repeat.conf")

let reader = SSHConfigAliases(home: home, systemConfig: system,
                              environment: ["VA_TEST_PATH": root.appendingPathComponent("outside").path])
let expected = ["alpha", "beta", "child-a", "child-recursive", "child-b", "quoted", "external",
                "home-token", "tilde", "last", "System-one", "system-extra"]
precondition(reader.read() == expected)
precondition(reader.read(override: root.appendingPathComponent("override.conf").path) ==
             ["override-only", "alpha", "beta", "child-a", "child-b", "quoted", "external",
              "home-token", "tilde", "last", "child-recursive"])
precondition(SSHConfigAliases.suggestions(recent: ["BETA", "extra", "beta", "*"], configured: expected)
                == ["BETA", "extra"] + expected.filter { $0 != "beta" })
precondition(!fs.fileExists(atPath: "should-not-execute"))
print("Explicit aliases, Includes, overrides, comment handling and recent-host ordering passed.")

let pythonStub = """
    #!/bin/sh
    if [ "$2" = -c ]; then
        [ "${0##*/}" = "$VIBE_TEST_PYTHON" ]
        exit
    fi
    IFS= read -r input
    printf '%s|%s|%s\\n' "${0##*/}" "$3" "$input"
    """
for executable in ["python-bin/python3.10", "python-bin/python3.11", "python-bin/python3.13", "python-bin/python3.14", "python-bin/python3.12", "python-bin/python3", "home/.vibe-anywhere/current/.venv/bin/python"] {
    try write(executable, pythonStub)
    try fs.setAttributes([.posixPermissions: 0o700], ofItemAtPath: root.appendingPathComponent(executable).path)
}

func runPythonSelection(_ invocation: String, usable: String) throws -> String {
    let shell = Process()
    let pipe = Pipe()
    let input = root.appendingPathComponent("bootstrap-input")
    try "sample bootstrap\n".write(to: input, atomically: true, encoding: .utf8)
    let bootstrap = try FileHandle(forReadingFrom: input)
    defer { try? bootstrap.close() }
    shell.executableURL = URL(fileURLWithPath: "/bin/bash")
    // Keep these simulated hosts independent of the Mac test runner's system Python paths.
    shell.arguments = ["-c", """
        command() {
            case "$2" in /usr/bin/python3*|/usr/local/bin/python3*) return 1 ;; esac
            builtin command "$@"
        }
        \(invocation)
        """]
    shell.environment = ["HOME": home.path, "PATH": root.appendingPathComponent("python-bin").path,
                         "VIBE_TEST_PYTHON": usable]
    shell.standardInput = bootstrap
    shell.standardOutput = pipe
    try shell.run()
    let result = pipe.fileHandleForReading.readDataToEndOfFile()
    shell.waitUntilExit()
    precondition(shell.terminationStatus == 0)
    return String(decoding: result, as: UTF8.self)
}

let fallbackPython = try runPythonSelection(RemotePython.probe, usable: "python3")
precondition(fallbackPython == "python3|status|sample bootstrap\n")
for name in ["python3.10", "python3.11", "python3.13", "python3.14"] {
    let found = try runPythonSelection(RemotePython.probe, usable: name)
    precondition(found == name + "|status|sample bootstrap\n")
}
let installedPython = try runPythonSelection(RemotePython.probe, usable: "python")
precondition(installedPython == "python|status|sample bootstrap\n")
let preferredPython = try runPythonSelection(RemotePython.probe, usable: "python3.12")
precondition(preferredPython == "python3.12|status|sample bootstrap\n")
print("Remote Python selection validates candidates and preserves the bootstrap input stream.")

let suite = "app.vibeanywhere.tests.\(UUID().uuidString)"
let settings = UserDefaults(suiteName: suite)!
defer { settings.removePersistentDomain(forName: suite) }
let preferences = WorkspacePreferences(defaults: settings)
preferences.rememberEndpoint(40500, for: "alpha", version: "1")
precondition(preferences.endpointPort(for: "alpha", version: "1") == 40500)
precondition(preferences.endpointPort(for: "alpha", version: "2") == nil)
precondition(preferences.endpointPort(for: "beta", version: "1") == nil)
preferences.rememberEndpoint(22, for: "beta", version: "1")
precondition(preferences.endpointPort(for: "beta", version: "1") == nil)
preferences.forgetEndpoint(for: "alpha")
precondition(preferences.endpointPort(for: "alpha", version: "1") == nil)
precondition(preferences.restoreAtLaunch && preferences.startupHost == nil)
settings.set("-bad", forKey: "sshSelectedAlias")
precondition(preferences.startupHost == nil)
// Upgrade from a standalone release with a saved alias and per-host directories.
settings.set("alpha", forKey: "sshSelectedAlias")
settings.set(["alpha": "/projects/测试 + #1", "beta": "/home/foo", "invalid": "relative"],
             forKey: "workspaceLocationsByAlias")
precondition(preferences.startupHost == "alpha" && preferences.path(for: "alpha") == "/projects/测试 + #1")
precondition(preferences.path(for: "invalid") == nil)
preferences.restoreAtLaunch = false
let relaunched = WorkspacePreferences(defaults: UserDefaults(suiteName: suite)!)
precondition(relaunched.startupHost == nil && relaunched.lastHost == "alpha")
relaunched.rememberHost("beta")
relaunched.rememberHost("bad host")
relaunched.rememberPath("/home/new", for: "beta")
relaunched.rememberPath("relative", for: "beta")
relaunched.restoreAtLaunch = true
precondition(preferences.startupHost == "beta" && preferences.path(for: "beta") == "/home/new")
preferences.rememberPath("", for: "beta")
precondition(preferences.path(for: "beta") == nil && preferences.path(for: "alpha") == "/projects/测试 + #1")
// The active session supplies a directory only if the user never selected one.
let currentTab: [String: Any] = ["kind": "codex", "id": "s1", "cwd": "/work/项目 + #1"]
preferences.rememberActiveTab(currentTab, for: "alpha")
preferences.rememberActiveTab(currentTab, for: "beta")
preferences.rememberActiveTab(currentTab, for: "gamma")
preferences.rememberPath("/work/项目 + #1", for: "alpha", descendants: false)
preferences.rememberActiveTab(["kind": "agy", "id": "s2", "cwd": "/other"], for: "alpha")
let restarted = WorkspacePreferences(defaults: UserDefaults(suiteName: suite)!)
precondition(restarted.path(for: "alpha") == "/work/项目 + #1" && !restarted.includesDescendants(for: "alpha"))
precondition(restarted.lastTab(for: "alpha") == "agy:s2")
precondition(restarted.path(for: "beta") == nil && restarted.includesDescendants(for: "beta"))
precondition(restarted.path(for: "gamma") == "/work/项目 + #1" && restarted.lastTab(for: "gamma") == "codex:s1")
restarted.rememberActiveTab(["kind": "shell", "id": NSNull(), "token": "w_test", "cwd": "/"], for: "gamma")
precondition(restarted.lastTab(for: "gamma") == "shell:w_test" && restarted.path(for: "gamma") == "/")
// Pinned session tabs remember their host so it reconnects at launch; invalid aliases are ignored.
preferences.rememberPinned(true, for: "alpha")
preferences.rememberPinned(true, for: "beta")
preferences.rememberPinned(true, for: "bad host")
preferences.rememberPinned(false, for: "alpha")
preferences.rememberPinned(true, for: "alpha")
precondition(preferences.pinnedHosts == ["beta", "alpha"])
preferences.rememberPinned(false, for: "beta")
precondition(WorkspacePreferences(defaults: UserDefaults(suiteName: suite)!).pinnedHosts == ["alpha"])
// Display and input settings are shared by every host window in the client.
let displaySettings = #"{"sizes":{"chat":18},"draftLines":5}"#
preferences.displaySettingsJSON = displaySettings
precondition(WorkspacePreferences(defaults: UserDefaults(suiteName: suite)!).displaySettingsJSON == displaySettings)
preferences.displaySettingsJSON = nil
precondition(WorkspacePreferences(defaults: UserDefaults(suiteName: suite)!).displaySettingsJSON == nil)
// Layout, operator choices and unrelated settings survive explicit display defaults.
preferences.displaySettingsJSON = #"{"sizes":{"chat":18,"preview":15,"error-notice":8},"layout":{"filesWidth":300},"hiddenAgents":["agy"],"draftLines":5,"focusLayout":true}"#
precondition(preferences.displayDefaults == nil)
let preset = WorkspaceDisplay(sizes: ["base": 17, "chat-width": 0, "terminal": 13, "chat": 99, "other": 18], zoom: 120)
precondition(preset.sizes == ["base": 17, "chat-width": 0, "terminal": 13])
precondition(WorkspaceDisplay(zoom: 900).zoom == 100)
preferences.displayDefaults = preset
let savedDefaults = WorkspacePreferences(defaults: UserDefaults(suiteName: suite)!)
precondition(savedDefaults.displayDefaults == preset)
savedDefaults.applyDisplay(preset)
precondition(savedDefaults.currentDisplay(zoom: 120) == preset)
let projected = try JSONSerialization.jsonObject(with: Data(savedDefaults.displaySettingsJSON!.utf8)) as! [String: Any]
precondition(projected["hiddenAgents"] as? [String] == ["agy"])
precondition(projected["draftLines"] as? Int == 5 && projected["focusLayout"] as? Bool == true)
precondition(projected["layout"] as? [String: Int] == ["filesWidth": 300])
precondition((projected["sizes"] as? [String: Int])?["error-notice"] == 8)
preferences.applyDisplay(WorkspaceDisplay(sizes: ["preview": 22, "pdf": 150, "base": 12]), previewOnly: true,
                         theme: ["mode": "dark", "light": "classic", "dark": "vscode"])
precondition(preferences.themeMode == "dark")
precondition(preferences.currentDisplay(zoom: 90).sizes == ["base": 17, "chat-width": 0, "terminal": 13, "preview": 22, "pdf": 150])
precondition(preferences.displayDefaults == preset)
let dragged = WorkspaceDisplay(sizes: ["sidebar-width": 317, "chat-width": 913], zoom: 110)
preferences.applyDisplay(dragged)
precondition(preferences.themeMode == "dark")
preferences.displayDefaults = preferences.currentDisplay(zoom: 110)
precondition(savedDefaults.displayDefaults == dragged && dragged.sizes.count == 2)
precondition(WorkspaceDisplay(sizes: ["sidebar-width": 0, "chat-width": 299]).sizes.isEmpty)
precondition(WorkspaceDisplay(sizes: ["sidebar-width": 4097, "chat-width": 16385]).sizes.isEmpty)
preferences.applyDisplay(WorkspaceDisplay())
precondition(preferences.currentDisplay(zoom: 100).sizes.isEmpty)
preferences.displayDefaults = WorkspaceDisplay()
precondition(preferences.displayDefaults == WorkspaceDisplay())
preferences.displayDefaults = nil
precondition(preferences.displayDefaults == nil)
preferences.saveSize("preview", value: 19)
preferences.applyDisplay(WorkspaceDisplay(sizes: ["preview": 23, "chat": 21]))
precondition(savedDefaults.displayDefaults?.sizes == ["preview": 19, "chat": 21])
preferences.saveSize("preview", value: 99)
preferences.applyDisplay(savedDefaults.displayDefaults!, only: "preview")
precondition(preferences.currentDisplay(zoom: 100).sizes == ["preview": 19, "chat": 21])
preferences.displayDefaults = preset
preferences.saveSize("preview", value: 18)
precondition(preferences.displayDefaults?.sizes["terminal"] == 13 && preferences.displayDefaults?.zoom == 120)
preferences.saveSize("preview", value: nil)
precondition(preferences.displayDefaults == preset)
preferences.displayDefaults = nil
typealias Zoom = WorkspaceDisplay.ZoomAction
for key in ["+", "="] {
    precondition(Zoom.shortcut(key, shift: false)?.apply(to: 100, defaultZoom: 120) == 110)
    precondition(Zoom.shortcut(key, shift: true)?.apply(to: 200, defaultZoom: 120) == 200)
}
precondition(Zoom.shortcut("-", shift: false)?.apply(to: 100, defaultZoom: 120) == 90)
precondition(Zoom.decrease.apply(to: 60, defaultZoom: 120) == 60)
precondition(Zoom.shortcut("0", shift: false)?.apply(to: 60, defaultZoom: 120) == 120)
precondition(Zoom.shortcut("-", shift: true) == nil && Zoom.shortcut("_", shift: true) == nil)
precondition(Zoom.shortcut("c", shift: false) == nil)
print("Display presets, preview isolation, zoom limits and shortcuts passed.")
print("Launch defaults, opt-out, legacy aliases, invalid values, independent working directories and pinned hosts passed.")

for error in ["channel_setup_fwd_listener_tcpip: cannot listen to port: 9876",
              "Could not request local forwarding.", "Error: remote port forwarding failed for listen port 9876"] {
    let message = SSHHost.failureMessage(error, status: 255)
    precondition(message.contains("专用别名") && message.contains(error))
}
precondition(SSHHost.failureMessage("Host key verification failed.", status: 255).contains("指纹"))
precondition(SSHHost.failureMessage("Permission denied (publickey).", status: 255) == "Permission denied (publickey).")
print("SSH forwarding conflict, host key and permission diagnostics passed.")

if ProcessInfo.processInfo.environment["VIBE_ANYWHERE_TEST_SYSTEM_SSH_CONFIG"] == "1" {
    let real = SSHConfigAliases(home: fs.homeDirectoryForCurrentUser, systemConfig: URL(fileURLWithPath: "/etc/ssh/ssh_config"),
                                environment: ProcessInfo.processInfo.environment)
    print("Configured SSH aliases on this Mac: \(real.read().count)")
}

// Resolve test fixtures through the same OpenSSH executables as the app, with
// an isolated -F config and no connection. Only synthetic public data is used.
func ed25519(_ byte: UInt8) -> String {
    let blob = Data([0, 0, 0, 11]) + Data("ssh-ed25519".utf8) +
        Data([0, 0, 0, 32]) + Data(repeating: byte, count: 32)
    return "ssh-ed25519 " + blob.base64EncodedString()
}
let salt = Data(repeating: 11, count: 20)
let hash = HMAC<Insecure.SHA1>.authenticationCode(for: Data("[host.test]:2222".utf8), using: SymmetricKey(data: salt))
let record = "|1|\(salt.base64EncodedString())|\(Data(hash).base64EncodedString())"
let knownHosts = """
    \(record) \(ed25519(1)) private-comment
    [proxy.test]:3333 \(ed25519(2))
    [proxy.test]:4444 \(ed25519(3))
    alias-key \(ed25519(4))
    """
let longAlias = String(repeating: "A", count: 56)
let config = root.appendingPathComponent("transfer.conf").path
try write("keys", knownHosts)
try write("transfer.conf", """
    Host *
      UserKnownHostsFile \(root.appendingPathComponent("keys").path)
      GlobalKnownHostsFile none
      IdentityFile /do/not/export/private_path
    Host via
      ProxyJump relay
    Host explicit
      ProxyJump override@relay:4444
    Host many
      ProxyJump relay,relay2
    Host nested
      ProxyJump via
    Host custom
      ProxyCommand /bin/false
    Host direct via explicit many custom nested \(longAlias)
      HostName host.test
      Port 2222
      User owner
    Host relay
      HostName proxy.test
      Port 3333
      User relayuser
    Host alias
      HostKeyAlias alias-key
      HostName alias.test
      Port 33
    """)
func load(_ name: String) throws -> PhoneConfiguration {
    try PhoneConfiguration.load(alias: name, configuration: config)
}
func mustReject(_ name: String, _ fragment: String) {
    do {
        _ = try load(name)
        preconditionFailure("Unexpected mobile export for \(name)")
    } catch {
        precondition(error.localizedDescription.contains(fragment), error.localizedDescription)
    }
}
let direct = try load("direct")
precondition(direct.jump == nil && direct.target.destination == "owner@host.test:2222")
precondition(direct.target.key == ed25519(1))
let via = try load("via")
precondition(via.jump?.destination == "relayuser@proxy.test:3333" && via.jump?.key == ed25519(2))
let explicit = try load("explicit")
precondition(explicit.jump?.destination == "override@proxy.test:4444" && explicit.jump?.key == ed25519(3))
let alias = try load("alias")
precondition(alias.target.key == ed25519(4) && alias.target.port == 33)
let long = try load(longAlias)
precondition(long.sshAlias == longAlias && long.label.count == 44)
let payload = try via.payload()
let prefix = "VIBE-SSH-1:"
precondition(payload.hasPrefix(prefix))
precondition(!payload.contains("private") && !payload.contains(root.path))
let json = try JSONSerialization.jsonObject(with: Data(payload.dropFirst(prefix.count).utf8)) as! [String: Any]
precondition(Set(json.keys) == ["label", "sshAlias", "target", "jump"])
precondition(Set((json["target"] as! [String: Any]).keys) == ["address", "port", "user", "key"])
mustReject("absent", "已知主机公钥")
mustReject("many", "一层")
mustReject("nested", "一层")
mustReject("custom", "ProxyCommand")
mustReject("-invalid", "别名")
try write("keys", knownHosts + "\n[host.test]:2222 " + ed25519(5))
mustReject("direct", "冲突")
try write("keys", knownHosts + "\n@revoked [host.test]:2222 " + ed25519(1))
mustReject("direct", "已撤销")
print("Phone export passed for hashed host keys, SSH aliases, direct and jump routes, payload privacy and refusals.")

// A temporary phone key. Neither this test nor the QR tests contact an SSH server.
let signer = P256.Signing.PrivateKey()
let sshBlob = Data([0,0,0,19]) + Data("ecdsa-sha2-nistp256".utf8) + Data([0,0,0,8]) +
    Data("nistp256".utf8) + Data([0,0,0,65]) + signer.publicKey.x963Representation
let ticket = PhoneInvitation(profile: payload, address: "192.168.1.5", port: 50321)
let parts = ticket.text.split(separator: ":", maxSplits: 4)
precondition(String(parts[4]) == payload)
let secret = SymmetricKey(data: Data(base64Encoded: String(parts[3]))!)
let binding = Data(SHA256.hash(data: Data(ticket.text.utf8)))
func sealTest(_ key: P256.Signing.PrivateKey) throws -> Data {
    let signature = try key.signature(for: binding)
    return try AES.GCM.seal(sshBlob + signature.derRepresentation, using: secret, authenticating: binding).combined!
}
let packet = try sealTest(signer)
let claim = try ticket.open(packet)
let rawKey = "ecdsa-sha2-nistp256 " + sshBlob.base64EncodedString()
precondition(claim.phone.raw == rawKey && claim.code.count == 8)
let copy = try PhonePublicKey(text: rawKey)
precondition(copy.fingerprint == claim.phone.fingerprint)
precondition((try? PhonePublicKey(text: "restrict " + rawKey)) == nil)
let piped = try claim.phone.input().readDataToEndOfFile()
precondition(piped == Data((rawKey + "\n").utf8))
let receipt = try JSONSerialization.data(withJSONObject: ["fingerprint": copy.fingerprint])
precondition(copy.matchesReceipt(receipt) && !copy.matchesReceipt(Data("{}".utf8)))
var edited = packet
edited[0] ^= 1
precondition((try? ticket.open(edited)) == nil)
let forged = try sealTest(P256.Signing.PrivateKey())
precondition((try? ticket.open(forged)) == nil)
let expired = PhoneInvitation(profile: payload, address: "192.168.1.5", port: 50321)
precondition((try? expired.open(packet)) == nil)
for status in [PhoneInvitation.Result.declined, .authorized, .failed] {
    let result = try ticket.answer(status, to: claim)!
    let box = try AES.GCM.SealedBox(combined: result)
    let actual = try AES.GCM.open(box, using: secret, authenticating: claim.digest)
    precondition(actual == Data([status.rawValue]))
}
print("Pairing, phone key format, proof of possession, invalid packets, receipts and response binding passed.")

var recovery = Recovery()
precondition(recovery.path(available: false, hasTunnel: true, opening: false) == .waitForNetwork)
precondition(recovery.result(false) == .waitForNetwork)
precondition(recovery.path(available: true, hasTunnel: true, opening: false) == .check)
precondition(recovery.result(false) == .check)
precondition(recovery.result(true) == .none)
precondition(recovery.result(false) == .check)
precondition(recovery.result(false) == .reconnect)
precondition(recovery.path(available: true, hasTunnel: false, opening: true) == .none)
precondition(recovery.path(available: true, hasTunnel: false, opening: false) == .reconnect)
precondition((0..<7).map { _ in recovery.delay(immediate: false) } == [1, 2, 4, 8, 16, 30, 30])
recovery.connected()
precondition(recovery.delay(immediate: false) == 1)
print("Offline, path change, double probe, single-flight and backoff checks passed.")

let provisionJSON = #"{"installed":false,"healthy":false,"version":null,"port":null,"protocol":1,"issues":["远端需要 CPython 3.10–3.14。"],"canInstall":false,"canProvidePython":true}"#
let provisionReport = try JSONDecoder().decode(RemoteStatus.self, from: Data(provisionJSON.utf8))
precondition(provisionReport.canInstall == false && provisionReport.canProvidePython == true
             && provisionReport.issues.count == 1)
let legacyReport = try JSONDecoder().decode(RemoteStatus.self, from:
    Data(#"{"installed":false,"healthy":false,"issues":[],"canInstall":true}"#.utf8))
precondition(legacyReport.canProvidePython == nil && legacyReport.canInstall == true)
print("Remote status decoding keeps legacy hosts and detects Python provisioning.")

var batch = StartupUpgrades<Int>(hosts: ["first", "second", "offline", "current", "first", "closed"])
batch.checked("second", offer: 2)
batch.checked("closed", offer: 4)
batch.checked("current")
batch.checked("first", offer: 1)
batch.checked("second", offer: 99)
precondition(!batch.ready && batch.next() == nil)
batch.remove("offline")
batch.remove("closed")
precondition(batch.ready && batch.waiting.map { $0.0 } == ["first", "second"])
precondition(batch.next() == nil)
batch.approve()
precondition(batch.next()?.1 == 1)
precondition(batch.next() == nil)
batch.remove("offline")
precondition(batch.next() == nil)
batch.remove("first") // failed, cancelled or installed
precondition(batch.next()?.1 == 2)
batch.remove("first")
batch.remove("second")
precondition(batch.next() == nil && !batch.ready)
print("Startup upgrade ordering, deduplication, failure, cancellation and serial execution passed.")

// A release is discoverable before it is trusted. All fixtures stay local.
do {
    let signer = Curve25519.Signing.PrivateKey()
    let feed = ReleaseFeed(repository: "demo/client", publicKey: signer.publicKey.rawRepresentation.base64EncodedString())
    func release(_ version: String, draft: Bool = false) -> [String: Any] {
        ["tag_name": "v" + version, "draft": draft, "prerelease": version.contains("-"),
         "assets": [["name": "update.json"], ["name": "vibe-anywhere-\(version)-macos-universal.zip"]]]
    }
    let index = try JSONSerialization.data(withJSONObject: [release("1.0.0-beta.9"), release("1.0.0-beta.10"),
                                                            release("1.1.0", draft: true), release("0.9.0")])
    let next = try feed.candidate(index, current: "1.0.0-beta.8")
    let stable = try feed.candidate(index, current: "0.9.0")
    precondition(next == "1.0.0-beta.10" && stable == nil)
    let rcIndex = try JSONSerialization.data(withJSONObject: [release("0.3.0-rc.10"), release("0.3.0-beta.999"),
        release("0.4.0-rc.0"), release("0.4.0-rc.01"), release("0.2.0")])
    let nextRC = try feed.candidate(rcIndex, current: "0.3.0-rc.2")
    let stableOnly = try feed.candidate(rcIndex, current: "0.2.0")
    let finalIndex = try JSONSerialization.data(withJSONObject: [release("0.3.0")])
    let finalVersion = try feed.candidate(finalIndex, current: "0.3.0-rc.10")
    precondition(nextRC == "0.3.0-rc.10" && stableOnly == nil && finalVersion == "0.3.0")
    do {
        _ = try feed.candidate(Data("[]".utf8), current: "0.9.0")
        fatalError("Empty feed incorrectly treated as up to date")
    } catch ReleaseFeed.Problem.empty {}
    let file = Data("test".utf8)
    let digest = SHA256.hash(data: file).map { String(format: "%02x", $0) }.joined()
    let payload = try JSONSerialization.data(withJSONObject: ["schema": 1, "repository": "demo/client",
        "version": "1.0.0", "macos": ["build": 4, "size": file.count, "sha256": digest]])
    let envelope = try JSONSerialization.data(withJSONObject: ["payload": payload.base64EncodedString(),
        "signature": signer.signature(for: payload).base64EncodedString()])
    let checked = try feed.verify(envelope, version: "1.0.0", build: 3)
    try checked.macos.verify(file)
    let wrong = ReleaseFeed(repository: "demo/client", publicKey: Curve25519.Signing.PrivateKey().publicKey.rawRepresentation.base64EncodedString())
    precondition((try? wrong.verify(envelope, version: "1.0.0", build: 3)) == nil)
    precondition((try? feed.verify(envelope, version: "1.0.1", build: 3)) == nil)
    precondition((try? feed.verify(envelope, version: "1.0.0", build: 4)) == nil)
    precondition((try? checked.macos.verify(Data("fail".utf8))) == nil)
    precondition(!ReleaseFeed.trusted(URL(string: "https://github.com.example.org/")))
    precondition(!ReleaseFeed.trusted(URL(string: "http://github.com/")))
    precondition(ReleaseFeed.trusted(URL(string: "https://release-assets.githubusercontent.com/x")))
    if let path = ProcessInfo.processInfo.environment["VIBE_TEST_RELEASE_DIR"] {
        let dir = URL(fileURLWithPath: path)
        let real = try JSONDecoder().decode(ReleaseFeed.self, from: Data(contentsOf: URL(fileURLWithPath: "../packaging/update.json")))
        let version = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: "../packaging/package.json"))) as! [String: Any]
        let update = try real.verify(Data(contentsOf: dir.appendingPathComponent("update.json")), version: version["version"] as! String, build: 0)
        try update.macos.verify(Data(contentsOf: dir.appendingPathComponent(update.file)))
    }
    print("GitHub release ordering, trust, manifest and package verification passed.")
}

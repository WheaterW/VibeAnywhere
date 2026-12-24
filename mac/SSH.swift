import Darwin
import Foundation

private let responsePrefix = "VIBE-ANYWHERE "

struct RemoteStatus: Decodable {
    let installed: Bool
    let healthy: Bool
    let version: String?
    let port: Int?
    let protocolVersion: Int?
    let issues: [String]
    let canInstall: Bool?
    let canProvidePython: Bool?

    enum CodingKeys: String, CodingKey {
        case installed, healthy, version, port, issues, canInstall, canProvidePython
        case protocolVersion = "protocol"
    }
}

private struct RemoteSession: Decodable {
    struct Cookie: Decodable {
        let name: String
        let value: String
        let maxAge: Int
    }

    let port: Int
    let version: String
    let protocolVersion: Int
    let proof: String
    let cookie: Cookie

    enum CodingKeys: String, CodingKey {
        case port, version, proof, cookie
        case protocolVersion = "protocol"
    }
}

struct ConnectionError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

struct RemoteVersion: Comparable {
    private let core: [Int]
    private let prerelease: [String]

    init?(_ value: String) {
        guard value.range(of: #"^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:-[a-z0-9]+(?:\.[a-z0-9]+)*)?$"#,
                          options: .regularExpression) != nil else { return nil }
        let parts = value.split(separator: "-", maxSplits: 1)
        core = parts[0].split(separator: ".").compactMap { Int($0) }
        prerelease = parts.count > 1 ? parts[1].split(separator: ".").map(String.init) : []
        guard !prerelease.contains(where: { $0.count > 1 && $0.hasPrefix("0") && Self.isNumeric($0) }) else {
            return nil
        }
    }

    static func < (lhs: Self, rhs: Self) -> Bool {
        if lhs.core != rhs.core { return lhs.core.lexicographicallyPrecedes(rhs.core) }
        if lhs.prerelease.isEmpty { return false }
        if rhs.prerelease.isEmpty { return true }
        for (left, right) in zip(lhs.prerelease, rhs.prerelease) where left != right {
            let leftNumeric = isNumeric(left), rightNumeric = isNumeric(right)
            if leftNumeric != rightNumeric { return leftNumeric }
            if leftNumeric, left.count != right.count { return left.count < right.count }
            return left < right
        }
        return lhs.prerelease.count < rhs.prerelease.count
    }

    private static func isNumeric(_ value: String) -> Bool {
        value.utf8.allSatisfy { (48...57).contains($0) }
    }
}

enum SSHHost {
    static func valid(_ alias: String) -> Bool {
        alias.range(of: #"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"#, options: .regularExpression) != nil
    }

    static var configurationOverride: String? {
        guard let config = ProcessInfo.processInfo.environment["VIBE_ANYWHERE_SSH_CONFIG"],
              config.hasPrefix("/") else { return nil }
        return config
    }

    static func arguments(for alias: String, forward: String? = nil, command: String) -> [String] {
        var args = [
            "-T", "-S", "none", "-o", "ControlMaster=no", "-o", "BatchMode=yes",
            "-o", "StrictHostKeyChecking=yes", "-o", "ExitOnForwardFailure=yes",
            "-o", "ConnectTimeout=8", "-o", "ServerAliveInterval=15",
            "-o", "ServerAliveCountMax=2", "-o", "ForkAfterAuthentication=no",
            "-o", "RemoteCommand=none", "-o", "PermitLocalCommand=no",
            "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "Tunnel=no"
        ]
        if let config = configurationOverride {
            args += ["-F", config]
        }
        if let forward {
            args += ["-L", forward]
        } else {
            args += ["-o", "ClearAllForwardings=yes"]
        }
        return args + ["--", alias, command]
    }

    static func failureMessage(_ detail: String, status: Int32) -> String {
        if detail.contains("Host key verification failed") || detail.contains("REMOTE HOST IDENTIFICATION HAS CHANGED") {
            return L("SSH 主机密钥未验证或发生变化。请核对目标主机指纹后，在系统终端完成验证。")
        }
        if detail.contains("Could not request local forwarding") ||
            detail.contains("cannot listen to port") || detail.contains("remote port forwarding failed") {
            return L("SSH 端口转发失败。请检查端口占用，或使用没有额外端口转发的专用别名。\n") + String(detail.suffix(500))
        }
        return detail.isEmpty ? L("SSH 已结束，未收到有效的远端响应（状态 %@）", status) : AppLanguage.diagnostic(String(detail.suffix(1000)))
    }
}

enum RemotePython {
    static var probe: String { command("- status") }

    static func install(loader: String, sha256: String) -> String {
        command("-c " + quote(loader) + " " + quote(sha256))
    }

    static func session(challenge: String, hold: Bool = true) -> String {
        command(#""$HOME/.vibe-anywhere/bin/bootstrap.py" session "# + quote(challenge), installedFirst: true) +
            (hold ? " && /bin/cat >/dev/null" : "")
    }

    private static func command(_ arguments: String, installedFirst: Bool = false) -> String {
        let installed = #""$HOME/.vibe-anywhere/current/.venv/bin/python""#
        let managed = #""$HOME/.vibe-anywhere/python/bin/python3.12""#
        let names = ["python3.12", "python3", "python3.14", "python3.13", "python3.11", "python3.10"]
        let system = names + [managed] + names.flatMap { name in
            ["/usr/bin/" + name, "/usr/local/bin/" + name, "\"$HOME/.local/bin/" + name + "\""]
        }
        let candidates = (installedFirst ? [installed] + system : system + [installed]).joined(separator: " ")
        let check = quote("import sys, venv, sqlite3, ssl, zlib; sys.exit(not ((3, 10) <= sys.version_info[:2] <= (3, 14) and sys.implementation.name == 'cpython'))")
        return """
        va_python=; va_fallback=;
        for va_candidate in \(candidates); do
            command -v "$va_candidate" >/dev/null 2>&1 || continue;
            if [ -z "$va_fallback" ]; then va_fallback=$va_candidate; fi;
            if "$va_candidate" -I -c \(check) </dev/null >/dev/null 2>&1; then
                va_python=$va_candidate;
                break;
            fi;
        done;
        "${va_python:-${va_fallback:-python3}}" -I \(arguments)
        """
    }

    private static func quote(_ argument: String) -> String {
        "'" + argument.replacingOccurrences(of: "'", with: "'\"'\"'") + "'"
    }
}

struct RemoteBundle {
    private struct Manifest: Decodable { let version: String }

    let bootstrap: URL
    let archive: URL
    let sha256: String
    let version: String
    let release: RemoteVersion

    init() throws {
        guard let prefix = Bundle.main.resourceURL?.appendingPathComponent("remote") else {
            throw ConnectionError(L("安装包缺少远端组件"))
        }
        bootstrap = prefix.appendingPathComponent("bootstrap.py")
        archive = prefix.appendingPathComponent("server.tar.gz")
        let manifest = try Data(contentsOf: prefix.appendingPathComponent("manifest.json"))
        version = try JSONDecoder().decode(Manifest.self, from: manifest).version
        guard let release = RemoteVersion(version) else { throw ConnectionError(L("远端安装包版本无效")) }
        self.release = release
        sha256 = try String(contentsOf: prefix.appendingPathComponent("server.sha256"), encoding: .ascii)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard sha256.range(of: #"^[0-9a-f]{64}$"#, options: .regularExpression) != nil else {
            throw ConnectionError(L("远端安装包校验值无效"))
        }
    }

    static let installer = """
    import sys
    stream = sys.stdin.buffer
    size = int.from_bytes(stream.read(8), "big")
    if not 0 < size <= 1048576:
        sys.exit("Invalid bootstrap size")
    source = stream.read(size)
    if len(source) != size:
        sys.exit("Incomplete bootstrap")
    sys.argv = ["bootstrap.py", "install", "-", sys.argv[1]]
    exec(compile(source, "<bootstrap>", "exec"), {"__name__": "__main__", "__file__": "bootstrap.py", "BOOTSTRAP_SOURCE": source})
    """

    var installCommand: String { RemotePython.install(loader: Self.installer, sha256: sha256) }

    func installInput() throws -> (FileHandle, URL) {
        let fs = FileManager.default
        let temporary = fs.temporaryDirectory.appendingPathComponent("vibe-anywhere-" + UUID().uuidString,
                                                                     isDirectory: true)
        try fs.createDirectory(at: temporary, withIntermediateDirectories: false,
                               attributes: [.posixPermissions: 0o700])
        do {
            let frame = temporary.appendingPathComponent("install")
            let bootstrapSource = try Data(contentsOf: bootstrap)
            var length = UInt64(bootstrapSource.count).bigEndian
            let size = withUnsafeBytes(of: &length) { Data($0) }
            try size.write(to: frame, options: .withoutOverwriting)
            let output = try FileHandle(forWritingTo: frame)
            defer { try? output.close() }
            let source = try FileHandle(forReadingFrom: archive)
            defer { try? source.close() }
            try output.seekToEnd()
            try output.write(contentsOf: bootstrapSource)
            while let chunk = try source.read(upToCount: 256 * 1024), !chunk.isEmpty {
                try Task.checkCancellation()
                try output.write(contentsOf: chunk)
            }
            return (try FileHandle(forReadingFrom: frame), temporary)
        } catch {
            try? fs.removeItem(at: temporary)
            throw error
        }
    }
}

@MainActor
final class SSHCommand {
    private let process = Process()
    private let output = Pipe()
    private let errorOutput = Pipe()
    private let input: FileHandle?
    private let heldInput: Pipe?
    private let waitsForExit: Bool
    private var deadline: DispatchWorkItem?
    private var stdout = Data()
    private var stderr = Data()
    private var outputClosed = false
    private var errorClosed = false
    private(set) var exitStatus: Int32?
    private var result: Data?
    private var stopped = false
    var onResponse: ((Data) -> Void)?
    var onFailure: ((String) -> Void)?
    var isRunning: Bool { !stopped && process.isRunning }

    init(host: String, command: String, forward: String? = nil, input: FileHandle? = nil) {
        self.input = input
        waitsForExit = forward == nil
        heldInput = forward == nil ? nil : Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/ssh")
        process.arguments = SSHHost.arguments(for: host, forward: forward, command: command)
        if let heldInput { process.standardInput = heldInput }
        else { process.standardInput = input ?? FileHandle.nullDevice }
        process.standardOutput = output
        process.standardError = errorOutput
    }

    func start(timeout seconds: TimeInterval) throws {
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            if bytes.isEmpty { handle.readabilityHandler = nil }
            DispatchQueue.main.async { self?.received(bytes) }
        }
        errorOutput.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            if bytes.isEmpty { handle.readabilityHandler = nil }
            DispatchQueue.main.async {
                guard let self, !self.stopped else { return }
                self.stderr.append(bytes)
                if self.stderr.count > 4096 { self.stderr = Data(self.stderr.suffix(4096)) }
                if bytes.isEmpty { self.errorClosed = true; self.finishIfExited() }
            }
        }
        process.terminationHandler = { [weak self] finished in
            let status = finished.terminationStatus
            DispatchQueue.main.async {
                guard let self, !self.stopped else { return }
                self.exitStatus = status
                self.finishIfExited()
            }
        }
        do {
            try process.run()
        } catch {
            stop()
            throw error
        }
        let work = DispatchWorkItem { [weak self] in self?.fail(L("SSH 请求超时")) }
        deadline = work
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }

    private func received(_ bytes: Data) {
        guard !stopped else { return }
        if bytes.isEmpty { outputClosed = true; finishIfExited(); return }
        if result != nil { return }
        stdout.append(bytes)
        while let newline = stdout.firstIndex(of: 10) {
            let line = String(decoding: stdout[..<newline], as: UTF8.self)
            stdout.removeSubrange(...newline)
            guard line.hasPrefix(responsePrefix) else { continue }
            let response = Data(line.dropFirst(responsePrefix.count).utf8)
            result = response
            stdout.removeAll()
            if !waitsForExit {
                deadline?.cancel()
                onResponse?(response)
            }
            break
        }
        if stdout.count > 64 * 1024 { fail(L("SSH 输出格式异常")) }
    }

    private func finishIfExited() {
        guard let exitStatus, outputClosed, errorClosed else { return }
        if waitsForExit, exitStatus == 0, let result {
            stop()
            onResponse?(result)
        } else {
            let detail = String(decoding: stderr, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            fail(SSHHost.failureMessage(detail, status: exitStatus))
        }
    }

    private func fail(_ message: String) {
        stop()
        onFailure?(message)
    }

    func stop() {
        guard !stopped else { return }
        stopped = true
        deadline?.cancel()
        output.fileHandleForReading.readabilityHandler = nil
        errorOutput.fileHandleForReading.readabilityHandler = nil
        process.terminationHandler = nil
        try? input?.close()
        try? heldInput?.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
        stdout.removeAll()
        stderr.removeAll()
        result = nil
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

private struct ServiceProof: Decodable {
    let service: String
    let protocolVersion: Int
    let version: String
    let proof: String

    enum CodingKeys: String, CodingKey {
        case service, version, proof
        case protocolVersion = "protocol"
    }

    static func verify(_ expected: RemoteSession, at url: URL, challenge: String) async throws {
        var endpoint = URLComponents(url: url.appendingPathComponent("api/status"), resolvingAgainstBaseURL: false)!
        endpoint.queryItems = [URLQueryItem(name: "challenge", value: challenge)]
        let data = try await fetch(endpoint.url!, limit: 8192)
        guard let actual = try? JSONDecoder().decode(Self.self, from: data),
              actual.service == "vibe-anywhere", actual.protocolVersion == expected.protocolVersion,
              actual.version == expected.version, actual.proof == expected.proof else {
            throw ConnectionError(L("本地转发的服务身份与 SSH 端返回的信息不符"))
        }
    }

    private static func fetch(_ url: URL, limit: Int) async throws -> Data {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 3
        config.timeoutIntervalForResource = 4
        let client = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
        defer { client.invalidateAndCancel() }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        for attempt in 0..<5 {
            do {
                let (data, response) = try await client.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200,
                      response.url == request.url, data.count <= limit else {
                    throw ConnectionError(L("SSH 转发未返回预期的工作台响应"))
                }
                return data
            } catch let error as URLError where error.code == .cannotConnectToHost && attempt < 4 {
                try await Task.sleep(for: .milliseconds(250))
            }
        }
        throw ConnectionError(L("SSH 转发端口未就绪"))
    }
}

@MainActor
final class SSHTunnel {
    private static let cookieName = "vibe_anywhere_auth"
    private let command: SSHCommand
    private let remotePort: Int
    private let host: String
    private var challenge = SSHTunnel.nonce()
    private var verifiedSession: RemoteSession?
    var serviceVersion: String? { verifiedSession?.version }
    private(set) var needsPreflight = false
    private var renewal: SSHCommand?
    private(set) var renewAt = Date.distantFuture
    private var expiresAt = Date.distantPast
    private(set) var revisitDelay: TimeInterval = 5
    private static func nonce() -> String {
        UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }
    private var verification: Task<Void, Never>?
    private var ready = false
    let origin: URL
    var isLive: Bool { ready && command.isRunning }
    var onReady: ((HTTPCookie) -> Void)?
    var onFailure: ((String) -> Void)?

    init(host: String, port: Int) throws {
        guard (1024...65535).contains(port) else { throw ConnectionError(L("远端服务端口无效")) }
        self.host = host
        remotePort = port
        let localPort = try Self.loopbackPort()
        origin = URL(string: "http://127.0.0.1:\(localPort)/")!
        let args = RemotePython.session(challenge: challenge)
        command = SSHCommand(host: host, command: args, forward: "127.0.0.1:\(localPort):127.0.0.1:\(port)")
    }

    func start() throws {
        command.onResponse = { [weak self] data in self?.verify(data) }
        command.onFailure = { [weak self] error in
            guard let self else { return }
            if let status = self.command.exitStatus, status != 255, !self.ready {
                self.needsPreflight = true
            }
            self.stop()
            self.onFailure?(self.ready ? L("SSH 连接已断开") : error)
        }
        try command.start(timeout: 18)
    }

    func stop() {
        verification?.cancel()
        verification = nil
        renewal?.stop()
        renewal = nil
        command.stop()
    }

    func probe() async throws {
        guard let session = verifiedSession, isLive else { throw ConnectionError(L("SSH 尚未就绪")) }
        try await ServiceProof.verify(session, at: origin, challenge: challenge)
    }

    // Authenticate a new lease using the same SSH alias, then check the
    // challenge on the original forwarded port before changing WebKit cookies.
    func renew() {
        guard isLive, renewal == nil, verification == nil else { return }
        let next = Self.nonce()
        let request = SSHCommand(host: host, command: RemotePython.session(challenge: next, hold: false))
        renewal = request
        request.onResponse = { [weak self] data in
            self?.renewal = nil
            self?.verify(data, next: next)
        }
        request.onFailure = { [weak self] _ in self?.deferRenewal() }
        do { try request.start(timeout: 18) }
        catch { deferRenewal() }
    }

    var onRenewalFailure: (() -> Void)?

    private func deferRenewal() {
        renewal = nil
        verification = nil
        renewAt = Date().addingTimeInterval(30)
        onRenewalFailure?()
    }

    private func verify(_ data: Data, next: String? = nil) {
        let challenge = next ?? self.challenge
        guard let session = try? JSONDecoder().decode(RemoteSession.self, from: data),
              session.port == remotePort, session.protocolVersion == 1,
              session.proof.range(of: #"^[0-9a-f]{64}\z"#, options: .regularExpression) != nil,
              session.cookie.name == Self.cookieName, (1...28800).contains(session.cookie.maxAge),
              session.cookie.value.range(of: #"^[0-9]{1,12}\.[0-9a-f]{64}\z"#,
                                         options: .regularExpression) != nil else {
            needsPreflight = !ready
            stop()
            onFailure?(L("SSH 返回的远端端口、协议或登录凭据无效"))
            return
        }
        let header = ["Set-Cookie": "\(Self.cookieName)=\(session.cookie.value); Path=/; HttpOnly; SameSite=Strict"]
        guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: header, for: origin).first else {
            stop()
            onFailure?(L("无法建立网页登录状态"))
            return
        }
        verification = Task { [weak self, origin, challenge] in
            do {
                try await ServiceProof.verify(session, at: origin, challenge: challenge)
                try Task.checkCancellation()
                guard let self, self.command.isRunning else { return }
                self.verification = nil
                self.verifiedSession = session
                self.challenge = challenge
                self.revisitDelay = max(0, self.expiresAt.timeIntervalSinceNow) + 5
                self.expiresAt = Date().addingTimeInterval(Double(session.cookie.maxAge))
                self.renewAt = self.expiresAt.addingTimeInterval(-min(120, Double(session.cookie.maxAge) / 2))
                self.ready = true
                self.onReady?(cookie)
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled else { return }
                if next != nil { self?.deferRenewal(); return }
                self?.stop()
                self?.onFailure?(error.localizedDescription)
            }
        }
    }

    private static func loopbackPort() throws -> Int {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { throw ConnectionError(L("无法选择本地 SSH 转发端口")) }
        defer { Darwin.close(fd) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let port = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                guard Darwin.bind(fd, $0, length) == 0,
                      getsockname(fd, $0, &length) == 0 else { return 0 }
                return Int(UInt16(bigEndian: pointer.pointee.sin_port))
            }
        }
        guard port > 0 else { throw ConnectionError(L("无法选择本地 SSH 转发端口")) }
        return port
    }
}

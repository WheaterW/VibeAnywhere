import Foundation
import CoreImage
import CryptoKit

/// An explicit allowlist: never serialize ssh -G output, local paths or device credentials.
struct PhoneConfiguration: Encodable {
    struct Endpoint: Encodable {
        let address: String
        let user: String
        let port: Int
        let key: String

        var destination: String {
            let host = address.contains(":") ? "[\(address)]" : address
            return "\(user)@\(host):\(port)"
        }

        var fingerprint: String {
            let blob = Data(base64Encoded: String(key.split(separator: " ")[1]))!
            return "SHA256:" + Data(SHA256.hash(data: blob)).base64EncodedString().replacingOccurrences(of: "=", with: "")
        }
    }

    let label: String
    let sshAlias: String
    let target: Endpoint
    let jump: Endpoint?

    func payload() throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return "VIBE-SSH-1:" + String(decoding: try encoder.encode(self), as: UTF8.self)
    }

    /// Integer module sizes in logical points, rendered at twice that resolution.
    func qrPNG(pairing: String? = nil) throws -> Data {
        let error = ConnectionError(L("此配置无法生成二维码，请改用复制配置。"))
        guard let generator = CIFilter(name: "CIQRCodeGenerator") else { throw error }
        let data = Data(try (pairing ?? payload()).utf8)
        guard data.count <= 2300 else { throw error }
        generator.setValue(data, forKey: "inputMessage")
        generator.setValue("M", forKey: "inputCorrectionLevel")
        guard let symbol = generator.outputImage else { throw error }
        let square = symbol.extent.insetBy(dx: -4, dy: -4)
        let scale = floor(320 / square.width) * 2
        let paper = CIImage(color: .white).cropped(to: square)
        let code = symbol.composited(over: paper).transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext(options: [.useSoftwareRenderer: true])
        guard let png = context.pngRepresentation(of: code, format: .RGBA8, colorSpace: CGColorSpaceCreateDeviceRGB())
        else { throw error }
        return png
    }

    static func load(alias: String, configuration: String? = SSHHost.configurationOverride) throws -> Self {
        guard SSHHost.valid(alias) else { throw ConnectionError(L("请选择有效的 SSH 主机别名。")) }
        let server = try resolved(alias, configuration: configuration)
        var jump: Endpoint?
        if let via = server["proxyjump"] {
            guard !via.contains(","), !via.contains("%"),
                  let route = URLComponents(string: "ssh://" + via),
                  let host = route.host, !host.isEmpty, route.password == nil, route.path.isEmpty,
                  route.query == nil, route.fragment == nil else {
                throw ConnectionError(L("手机当前支持直连或一层 SSH 跳板，请选择相应的 SSH 别名。"))
            }
            var options = [String]()
            if let user = route.user { options += ["-l", user] }
            if let port = route.port { options += ["-p", String(port)] }
            let name = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            let proxy = try resolved(name, configuration: configuration, options: options)
            guard proxy["proxyjump"] == nil else { throw ConnectionError(L("手机当前只支持一层 SSH 跳板。")) }
            jump = try endpoint(proxy, role: L("跳板"))
        }
        let target = try endpoint(server, role: L("目标主机"))
        return Self(label: String(alias.prefix(44)), sshAlias: alias, target: target, jump: jump)
    }

    private static func resolved(_ name: String, configuration: String?,
                                 options: [String] = []) throws -> [String: String] {
        var arguments = ["-G", "-T", "-o", "BatchMode=yes"]
        if let configuration { arguments += ["-F", configuration] }
        let text = try run("/usr/bin/ssh", arguments + options + ["--", name])
        var fields = [String: String]()
        let keys = ["hostname", "user", "port", "proxyjump", "proxycommand", "hostkeyalias",
                    "userknownhostsfile", "globalknownhostsfile"]
        for line in text.split(whereSeparator: \.isNewline) {
            let pair = line.split(maxSplits: 1, whereSeparator: \.isWhitespace)
            if pair.count == 2, keys.contains(String(pair[0])) {
                fields[String(pair[0])] = String(pair[1])
            }
        }
        if fields["proxycommand"] != nil {
            throw ConnectionError(L("当前 SSH 别名使用 ProxyCommand。手机支持直连或一层 ProxyJump 跳板。"))
        }
        return fields
    }

    private static func endpoint(_ fields: [String: String], role: String) throws -> Endpoint {
        guard let address = fields["hostname"], let user = fields["user"],
              let port = Int(fields["port"] ?? ""), (1...65535).contains(port),
              address.range(of: #"^[A-Za-z0-9:][A-Za-z0-9_.:-]{0,252}$"#, options: .regularExpression) != nil,
              user.range(of: #"^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$"#, options: .regularExpression) != nil else {
            throw ConnectionError(L("%@的 SSH 地址、端口或用户名不适用于手机。", role))
        }

        let host = fields["hostkeyalias"] ?? (port == 22 ? address : "[\(address)]:\(port)")
        var keys = [String: Set<String>]()
        let algorithms = ["ssh-ed25519", "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384",
                          "ecdsa-sha2-nistp521", "ssh-rsa"]
        let files = ["userknownhostsfile", "globalknownhostsfile"].compactMap { fields[$0] }
        for path in Set(files.flatMap { $0.split(whereSeparator: \.isWhitespace).map(String.init) }) {
            guard path != "none", path != "/dev/null", FileManager.default.fileExists(atPath: path) else { continue }
            let records = try run("/usr/bin/ssh-keygen", ["-F", host, "-f", path], allowMissing: true)
            for line in records.split(whereSeparator: \.isNewline) where !line.hasPrefix("#") {
                let parts = line.split(whereSeparator: \.isWhitespace).map(String.init)
                if parts.first == "@revoked" {
                    throw ConnectionError(L("%@ %@ 存在已撤销的主机密钥，请先核验并更新 Mac 的 known_hosts。", role, host))
                }
                guard parts.count >= 3, algorithms.contains(parts[1]),
                      let blob = Data(base64Encoded: parts[2]), blob.count > parts[1].utf8.count + 4,
                      blob.starts(with: [0, 0, 0, UInt8(parts[1].utf8.count)] + parts[1].utf8) else { continue }
                keys[parts[1], default: []].insert(parts[2])
            }
        }
        guard !keys.values.contains(where: { $0.count > 1 }) else {
            throw ConnectionError(L("%@ %@ 有冲突的主机公钥，请先在 Mac 上核对 known_hosts。", role, host))
        }
        for algorithm in algorithms {
            if let key = keys[algorithm]?.first {
                return Endpoint(address: address, user: user, port: port, key: algorithm + " " + key)
            }
        }
        throw ConnectionError(L("未找到%@ %@ 的已知主机公钥。请先在 Mac 终端核验主机指纹，确认已记录到 known_hosts。", role, host))
    }

    // Called off the main thread. Never connect, prompt or run a remote command.
    private static func run(_ executable: String, _ arguments: [String], allowMissing: Bool = false) throws -> String {
        let process = Process()
        let pipe = Pipe()
        process.executableURL = URL(fileURLWithPath: executable)
        process.arguments = arguments
        process.standardInput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        process.standardOutput = pipe
        try process.run()
        let timeout = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + 5, execute: timeout)
        defer { timeout.cancel() }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        guard process.terminationReason == .exit &&
              (process.terminationStatus == 0 || (allowMissing && process.terminationStatus == 1)) else {
            throw ConnectionError(L("无法读取 SSH 配置或已核验的公钥，请检查 Mac 的 SSH 配置和 known_hosts 文件。"))
        }
        return String(decoding: data, as: UTF8.self)
    }
}

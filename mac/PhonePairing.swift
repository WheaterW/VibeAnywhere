import CryptoKit
import Darwin
import Foundation
import Network

struct PhonePublicKey {
    private static let algorithm = "ecdsa-sha2-nistp256"
    private static let header = Data([0,0,0,19] + algorithm.utf8 + [0,0,0,8] + "nistp256".utf8 + [0,0,0,65])
    static let size = 104
    let raw: String
    let fingerprint: String
    let signingKey: P256.Signing.PublicKey

    init(blob: Data) throws {
        guard blob.count == Self.size, blob.starts(with: Self.header) else { throw ConnectionError(L("手机公钥格式无效。")) }
        signingKey = try P256.Signing.PublicKey(x963Representation: blob.suffix(65))
        raw = Self.algorithm + " " + blob.base64EncodedString()
        fingerprint = "SHA256:" + Data(SHA256.hash(data: blob)).base64EncodedString().replacingOccurrences(of: "=", with: "")
    }

    init(text: String) throws {
        let parts = text.split(whereSeparator: \.isWhitespace)
        guard parts.count == 2, parts[0] == Self.algorithm, parts[1].count < 160,
              let blob = Data(base64Encoded: String(parts[1])) else { throw ConnectionError(L("请粘贴手机生成的原始 SSH 公钥。")) }
        try self.init(blob: blob)
    }

    // No user-controlled shell arguments. The validated key is supplied via stdin.
    static let command = #"test -x "$HOME/.vibe-anywhere/current/.venv/bin/python" || { echo '请先在目标账号安装 Vibe Anywhere 远端服务。' >&2; exit 1; }; exec "$HOME/.vibe-anywhere/current/.venv/bin/python" "$HOME/.vibe-anywhere/current/device.py" add"#

    func input() throws -> FileHandle {
        let pipe = Pipe()
        try pipe.fileHandleForWriting.write(contentsOf: Data((raw + "\n").utf8))
        try pipe.fileHandleForWriting.close()
        return pipe.fileHandleForReading
    }

    func matchesReceipt(_ data: Data) -> Bool {
        struct Receipt: Decodable { let fingerprint: String }
        return (try? JSONDecoder().decode(Receipt.self, from: data))?.fingerprint == fingerprint
    }
}

struct PhoneInvitation {
    let text: String
    private let key: SymmetricKey
    private let binding: Data

    init(profile: String, address: String, port: UInt16) {
        let secret = SymmetricKey(size: .bits256)
        key = secret
        let encoded = secret.withUnsafeBytes { Data($0).base64EncodedString() }
        text = "VIBE-SSH-2:\(address):\(port):\(encoded):" + profile
        binding = Data(SHA256.hash(data: Data(text.utf8)))
    }

    struct Claim {
        let phone: PhonePublicKey
        let digest: Data
        var code: String { digest.prefix(4).map { String(format: "%02X", $0) }.joined() }
    }

    // The QR secret stays off the wire. Authenticate the profile and require proof
    // of possession of the Android Keystore key before displaying any request.
    func open(_ packet: Data) throws -> Claim {
        let box = try AES.GCM.SealedBox(combined: packet)
        let plain = try AES.GCM.open(box, using: key, authenticating: binding)
        let phone = try PhonePublicKey(blob: plain.prefix(PhonePublicKey.size))
        let proof = try P256.Signing.ECDSASignature(derRepresentation: plain.dropFirst(PhonePublicKey.size))
        guard phone.signingKey.isValidSignature(proof, for: binding) else { throw ConnectionError(L("手机签名无效。")) }
        return Claim(phone: phone, digest: Data(SHA256.hash(data: packet)))
    }

    enum Result: UInt8 { case declined = 0, authorized = 1, failed = 2 }

    func answer(_ result: Result, to claim: Claim) throws -> Data? {
        try AES.GCM.seal(Data([result.rawValue]), using: key, authenticating: claim.digest).combined
    }
}

// Only expose the ephemeral listener on one selected LAN interface.
enum PhoneLAN {
    static func privateIP(_ ip: IPv4Address) -> Bool {
        let b = ip.rawValue
        return b[0] == 10 || (b[0] == 172 && (16...31).contains(b[1])) || (b[0] == 192 && b[1] == 168)
    }

    static func address(preferred: [String]) -> IPv4Address? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return nil }
        defer { freeifaddrs(first) }
        var candidates = [String: IPv4Address]()
        for node in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let entry = node.pointee
            let name = String(cString: entry.ifa_name)
            guard name.hasPrefix("en"), entry.ifa_flags & UInt32(IFF_UP) != 0,
                  let sa = entry.ifa_addr, sa.pointee.sa_family == AF_INET else { continue }
            var ip = sa.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.pointee.sin_addr }
            if let host = IPv4Address(Data(bytes: &ip, count: 4)), privateIP(host) { candidates[name] = host }
        }
        return (preferred + candidates.keys.sorted()).compactMap { candidates[$0] }.first
    }
}

@MainActor
final class PhonePairing {
    private var listener: NWListener?
    private var clients: [ObjectIdentifier: NWConnection] = [:]
    private var invitation: PhoneInvitation?
    private var accepted: (NWConnection, PhoneInvitation.Claim)?
    private var timer: DispatchWorkItem?
    private var waitingForApproval = false
    var onReady: ((String?) -> Void)?
    var onClaim: ((PhoneInvitation.Claim) -> Void)?
    var onExpire: (() -> Void)?

    func start(profile: String, address: IPv4Address?) {
        guard let address else { ready(nil); return }
        let params = NWParameters.tcp
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(address), port: .any)
        guard let service = try? NWListener(using: params) else { ready(nil); return }
        listener = service
        service.newConnectionHandler = { [weak self] peer in
            MainActor.assumeIsolated {
                guard let self, self.listener != nil, self.invitation != nil, self.clients.count < 5 else {
                    peer.cancel()
                    return
                }
                self.receive(peer)
            }
        }
        service.stateUpdateHandler = { [weak self, weak service] state in
            MainActor.assumeIsolated {
                guard let self, let service, self.listener === service else { return }
                switch state {
                case .ready:
                    guard let port = service.port, self.invitation == nil else { return }
                    let ip = address.rawValue.map { String($0) }.joined(separator: ".")
                    let ticket = PhoneInvitation(profile: profile, address: ip, port: port.rawValue)
                    self.invitation = ticket
                    self.ready(ticket.text)
                case .failed: self.expire()
                default: break
                }
            }
        }
        deadline(5)
        service.start(queue: .main)
    }

    private func ready(_ text: String?) {
        let handler = onReady
        onReady = nil
        if text != nil { deadline(120) }
        handler?(text)
    }

    private func deadline(_ seconds: Int) {
        timer?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.expire() }
        timer = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(seconds), execute: work)
    }

    private func expire() {
        let ready = onReady
        let expired = onExpire
        stop()
        if let ready { ready(nil) } else { expired?() }
    }

    private func discard(_ peer: NWConnection) {
        clients.removeValue(forKey: ObjectIdentifier(peer))
        peer.cancel()
    }

    private func receive(_ peer: NWConnection) {
        let id = ObjectIdentifier(peer)
        clients[id] = peer
        peer.start(queue: .main)
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, weak peer] in
            if let self, let peer, self.clients[id] != nil { self.discard(peer) }
        }
        peer.receive(minimumIncompleteLength: 2, maximumLength: 2) { [weak self] bytes, _, _, _ in
            MainActor.assumeIsolated {
                guard let self, self.clients[id] != nil else { return }
                guard let bytes, bytes.count == 2 else { self.discard(peer); return }
                let count = Int(bytes[0]) * 256 + Int(bytes[1])
                guard (140...204).contains(count) else { self.discard(peer); return }
                peer.receive(minimumIncompleteLength: count, maximumLength: count) { [weak self] data, _, _, _ in
                    MainActor.assumeIsolated {
                        guard let self, self.clients[id] != nil else { return }
                        guard let data, data.count == count, let ticket = self.invitation,
                              let claim = try? ticket.open(data) else { self.discard(peer); return }
                        self.clients.removeValue(forKey: id)
                        self.closeListener()
                        self.accepted = (peer, claim)
                        self.waitingForApproval = true
                        self.deadline(110)
                        peer.receive(minimumIncompleteLength: 1, maximumLength: 1) { [weak self] _, _, _, _ in
                            MainActor.assumeIsolated {
                                if let self, self.waitingForApproval { self.expire() }
                            }
                        }
                        self.onClaim?(claim)
                    }
                }
            }
        }
    }

    func beginApproval() {
        waitingForApproval = false
        timer?.cancel()
    }

    private func closeListener() {
        listener?.cancel()
        listener = nil
        for client in clients.values { client.cancel() }
        clients.removeAll()
    }

    func stop(_ result: PhoneInvitation.Result = .declined) {
        beginApproval()
        closeListener()
        if let (peer, claim) = accepted {
            if let response = try? invitation?.answer(result, to: claim) {
                peer.send(content: response, completion: .contentProcessed { _ in peer.cancel() })
                DispatchQueue.main.asyncAfter(deadline: .now() + 3) { peer.cancel() }
            } else { peer.cancel() }
        }
        invitation = nil
        accepted = nil
        onClaim = nil
        onExpire = nil
        onReady = nil
    }
}

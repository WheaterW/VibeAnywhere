import CryptoKit
import Foundation
import Network

/// The QR secret lives in memory only. Persist the profile, never the invitation.
public struct Enrollment: Sendable {
    public let profile: Profile
    private let invitation: Invitation?
    public var canRequest: Bool { invitation != nil }

    public init(_ input: String) throws {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.utf8.count <= 16384 else { throw ClientIssue.invalidProfile }
        var payload = text
        if text.hasPrefix("VIBE-SSH-2:") {
            let fields = text.split(separator: ":", maxSplits: 4, omittingEmptySubsequences: false)
            guard fields.count == 5, let ip = IPv4Address(String(fields[1])),
                  let port = UInt16(fields[2]), port > 0,
                  let secret = Data(base64Encoded: String(fields[3])), secret.count == 32
            else { throw ClientIssue.invalidProfile }
            let b = ip.rawValue
            guard b[0] == 10 || (b[0] == 172 && (16...31).contains(b[1])) || (b[0] == 192 && b[1] == 168)
            else { throw ClientIssue.invalidProfile }
            invitation = Invitation(ip: ip, port: port, key: SymmetricKey(data: secret),
                                    binding: Data(SHA256.hash(data: Data(text.utf8))))
            payload = String(fields[4])
        } else { invitation = nil }
        struct Route: Decodable { let label: String; let target: Endpoint; let jump: Endpoint? }
        let header = "VIBE-SSH-1:"
        guard payload.hasPrefix(header) else { throw ClientIssue.invalidProfile }
        let route = try JSONDecoder().decode(Route.self, from: Data(payload.dropFirst(header.count).utf8))
        profile = try Profile(label: route.label, target: route.target, jump: route.jump)
    }

    public func request(using identity: DeviceIdentity) throws -> PairingRequest {
        guard let invitation else { throw ClientIssue.pairing }
        let proof = try identity.signingKey.signature(for: invitation.binding)
        let blob = Data(base64Encoded: String(identity.publicKey.split(separator: " ")[1]))!
        let box = try AES.GCM.seal(blob + proof.derRepresentation, using: invitation.key, authenticating: invitation.binding)
        guard let bytes = box.combined else { throw ClientIssue.pairing }
        return PairingRequest(ticket: invitation, bytes: bytes)
    }
}

private struct Invitation: Sendable {
    let ip: IPv4Address
    let port: UInt16
    let key: SymmetricKey
    let binding: Data
}

public struct PairingRequest: Sendable {
    fileprivate let ticket: Invitation
    let bytes: Data
    private var digest: Data { Data(SHA256.hash(data: bytes)) }
    public var code: String { digest.prefix(4).map { String(format: "%02X", $0) }.joined() }

    func verify(_ reply: Data) throws {
        let box = try AES.GCM.SealedBox(combined: reply)
        let result = try AES.GCM.open(box, using: ticket.key, authenticating: digest)
        guard result == Data([1]) else { throw result == Data([0]) ? ClientIssue.declined : ClientIssue.pairing }
    }

    public func send() async throws {
        let peer = NWConnection(host: .ipv4(ticket.ip), port: .init(rawValue: ticket.port)!, using: .tcp)
        let queue = DispatchQueue(label: "app.vibeanywhere.pair")
        let deadline = DispatchWorkItem { peer.cancel() }
        queue.asyncAfter(deadline: .now() + 110, execute: deadline)
        defer { deadline.cancel(); peer.cancel() }
        let packet = Data([0, UInt8(bytes.count)]) + bytes
        let reply: Data = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { result in
                peer.stateUpdateHandler = { [weak peer] state in
                    if case .failed = state { peer?.cancel() }
                }
                peer.start(queue: queue)
                peer.send(content: packet, completion: .contentProcessed { error in
                    guard error == nil else { return result.resume(throwing: ClientIssue.pairing) }
                    peer.receive(minimumIncompleteLength: 29, maximumLength: 29) { data, _, _, _ in
                        guard let data, data.count == 29 else { return result.resume(throwing: ClientIssue.pairing) }
                        result.resume(returning: data)
                    }
                })
            }
        } onCancel: { peer.cancel() }
        try Task.checkCancellation()
        try verify(reply)
    }
}

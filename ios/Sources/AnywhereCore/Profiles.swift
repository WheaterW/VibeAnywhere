import Foundation
import CryptoKit
import NIOSSH

public enum ClientIssue: Error, Equatable {
    case invalidProfile, unsupportedKey, changedKey, denied, timeout, unavailable, expired
    case pairing, declined, keychain, signing, connection, incompatible
}

public struct Endpoint: Codable, Equatable, Sendable {
    public let address: String
    public let port: Int
    public let user: String
    public let key: String

    public init(address: String, port: Int, user: String, key: String) throws {
        let parts = key.split(whereSeparator: \.isWhitespace)
        guard (1...65535).contains(port),
              address.range(of: #"\A[A-Za-z0-9:][A-Za-z0-9_.:-]{0,252}\z"#, options: .regularExpression) != nil,
              address != ":",
              user.range(of: #"\A[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\z"#, options: .regularExpression) != nil,
              parts.count >= 2, parts[1].count <= 8192 else { throw ClientIssue.invalidProfile }
        let value = parts.prefix(2).joined(separator: " ")
        guard let parsed = try? NIOSSHPublicKey(openSSHPublicKey: value),
              String(openSSHPublicKey: parsed) == value else { throw ClientIssue.unsupportedKey }
        self.address = address
        self.user = user
        self.port = port
        self.key = value
    }

    private enum CodingKeys: CodingKey { case address, port, user, key }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(address: c.decode(String.self, forKey: .address),
                      port: c.decode(Int.self, forKey: .port),
                      user: c.decode(String.self, forKey: .user),
                      key: c.decode(String.self, forKey: .key))
    }
    public var fingerprint: String { DeviceIdentity.fingerprint(key) }
    public var destination: String { "\(user)@\(address.contains(":") ? "[\(address)]" : address):\(port)" }
}

public struct Profile: Codable, Identifiable, Equatable, Sendable {
    public let id: UUID
    public let label: String
    public let target: Endpoint
    public let jump: Endpoint?

    public init(id: UUID = UUID(), label: String, target: Endpoint, jump: Endpoint? = nil) throws {
        let name = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard name.count <= 80, name.rangeOfCharacter(from: .controlCharacters) == nil,
              target != jump else { throw ClientIssue.invalidProfile }
        self.id = id
        self.label = name.isEmpty ? target.address : name
        self.target = target
        self.jump = jump
    }
}

public struct DeviceIdentity: Sendable {
    let signingKey: P256.Signing.PrivateKey
    public init() { signingKey = .init() }
    public init(raw: Data) throws { signingKey = try .init(rawRepresentation: raw) }
    public var raw: Data { signingKey.rawRepresentation }
    public var publicKey: String {
        String(openSSHPublicKey: NIOSSHPrivateKey(p256Key: signingKey).publicKey)
    }
    public var fingerprint: String { Self.fingerprint(publicKey) }
    static func fingerprint(_ key: String) -> String {
        let blob = Data(base64Encoded: String(key.split(separator: " ")[1]))!
        return "SHA256:" + Data(SHA256.hash(data: blob)).base64EncodedString()
            .replacingOccurrences(of: "=", with: "")
    }
}

public struct WorkspaceLogin: Sendable {
    public let cookie: String
    public let expiration: Date
    public static let name = "vibe_anywhere_auth"

    init(_ response: String, now: Date = Date()) throws {
        let prefix = "VIBE-ANYWHERE-WEB "
        guard let line = response.split(whereSeparator: \.isNewline).prefix(8).first(where: { $0.hasPrefix(prefix) })
        else { throw ClientIssue.unavailable }
        let cookie = String(line.dropFirst(prefix.count))
        guard cookie.range(of: #"\Ad\.[0-9a-f]{32}\.[0-9]{1,12}\.[0-9a-f]{64}\z"#, options: .regularExpression) != nil,
              let epoch = Double(cookie.split(separator: ".")[2]) else { throw ClientIssue.incompatible }
        expiration = Date(timeIntervalSince1970: epoch)
        guard expiration > now else { throw ClientIssue.expired }
        self.cookie = cookie
    }

    static func validate(_ data: Data) throws {
        struct Status: Decodable {
            var authenticated: Bool
            var service: String
            var `protocol`: Int
        }
        guard data.count <= 8192, let value = try? JSONDecoder().decode(Status.self, from: data),
              value.service == "vibe-anywhere", value.protocol == 1 else { throw ClientIssue.incompatible }
        guard value.authenticated else { throw ClientIssue.expired }
    }
}

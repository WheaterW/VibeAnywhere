@testable import AnywhereCore
import CryptoKit
import NIOCore
import NIOPosix
import NIOSSH
import XCTest

private let ticket = "d.\(String(repeating: "a", count: 32)).4102444800.\(String(repeating: "b", count: 64))"
private struct FixtureAuth: NIOSSHServerUserAuthenticationDelegate {
    let expected: String
    var supportedAuthenticationMethods: NIOSSHAvailableUserAuthenticationMethods { .publicKey }
    func requestReceived(request: NIOSSHUserAuthenticationRequest, responsePromise: EventLoopPromise<NIOSSHUserAuthenticationOutcome>) {
        guard request.username == "test", case .publicKey(let key) = request.request,
              String(openSSHPublicKey: key.publicKey) == expected else {
            responsePromise.succeed(.failure)
            return
        }
        responsePromise.succeed(.success)
    }
}

// Fixed protocol fixture: no shell, subprocesses, external host or port forwarding.
private final class FixtureSession: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    typealias OutboundOut = SSHChannelData
    let legacy: Bool
    init(legacy: Bool) { self.legacy = legacy }
    var relay = false
    var received: Int?
    var header = ""
    func respond(_ text: String, _ context: ChannelHandlerContext) {
        let channel = context.channel
        context.writeAndFlush(wrapOutboundOut(.init(type: .channel, data: .byteBuffer(ByteBuffer(string: text)))))
            .whenComplete { _ in channel.close(promise: nil) }
    }
    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        guard let exec = event as? SSHChannelRequestEvent.ExecRequest else { return }
        switch exec.command {
        case "vibe-anywhere-open": respond("VIBE-ANYWHERE-WEB \(ticket)\n", context)
        case "vibe-anywhere-http": relay = true
        case "vibe-anywhere-workspace-info:0.0.0" where legacy:
            respond(#"{"current":"0.2.1-beta.28","previous":"","newer":false,"token":"fixture"}"#, context)
        case "vibe-anywhere-workspace-info" where !legacy:
            respond(#"{"current":"0.9.0","previous":"0.8.0","token":"fixture"}"#, context)
        case "vibe-anywhere-workspace-upgrade:1.0.0:fixture": received = 0
        case "vibe-anywhere-workspace-rollback:0.8.0:fixture": respond(#"{"ok":true}"#, context)
        default: context.close(promise: nil)
        }
    }
    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        if let count = received, case .byteBuffer(let packet) = unwrapInboundIn(data).data {
            received = count + packet.readableBytes
            if received == 3 * 1024 * 1024 { respond(#"{"ok":true}"#, context) }
            return
        }
        guard relay, case .byteBuffer(let bytes) = unwrapInboundIn(data).data else {
            context.close(promise: nil)
            return
        }
        header += String(decoding: bytes.readableBytesView, as: UTF8.self)
        if header.contains("\r\n\r\n") {
            let ok = header.hasPrefix("GET /api/status ") && header.contains("vibe_anywhere_auth=" + ticket)
            let body = "{\"service\":\"vibe-anywhere\",\"protocol\":1,\"authenticated\":\(ok)}"
            respond("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: \(body.utf8.count)\r\n\r\n" + body, context)
        }
    }
}

final class CoreTests: XCTestCase {
    func testProfileAndBinding() throws {
        let key = DeviceIdentity()
        XCTAssertEqual(try DeviceIdentity(raw: key.raw).publicKey, key.publicKey)
        let route = #"VIBE-SSH-1:{"label":"demo","target":{"address":"example.com","user":"test","port":22,"key":"\#(key.publicKey)"}}"#
        let token = Data(repeating: 7, count: 32)
        let text = "VIBE-SSH-2:192.168.0.4:1234:\(token.base64EncodedString()):" + route
        let enrollment = try Enrollment(text)
        XCTAssertEqual(enrollment.profile.target.fingerprint, key.fingerprint)
        XCTAssertFalse(try Enrollment(route).canRequest)
        XCTAssertThrowsError(try Enrollment(text.replacingOccurrences(of: "192.168.0.4", with: "127.0.0.1")))
        XCTAssertThrowsError(try Enrollment(route.replacingOccurrences(of: "example.com", with: "bad/path")))
        let request = try enrollment.request(using: key)
        let binding = Data(SHA256.hash(data: Data(text.utf8)))
        let secret = SymmetricKey(data: token)
        let claim = try AES.GCM.open(.init(combined: request.bytes), using: secret, authenticating: binding)
        XCTAssertEqual(claim.prefix(104).base64EncodedString(), String(key.publicKey.split(separator: " ")[1]))
        let signature = try P256.Signing.ECDSASignature(derRepresentation: claim.dropFirst(104))
        XCTAssertTrue(key.signingKey.publicKey.isValidSignature(signature, for: binding))
        XCTAssertEqual(request.code.count, 8)
        let receipt = try AES.GCM.seal(Data([1]), using: secret, authenticating: Data(SHA256.hash(data: request.bytes))).combined!
        try request.verify(receipt)
        XCTAssertThrowsError(try enrollment.request(using: key).verify(receipt))
        let saved = try JSONEncoder().encode(enrollment.profile)
        XCTAssertEqual(try JSONDecoder().decode(Profile.self, from: saved), enrollment.profile)
        XCTAssertFalse(String(decoding: saved, as: UTF8.self).contains(token.base64EncodedString()))
    }

    func testInvalidLoginAndProtocol() throws {
        XCTAssertThrowsError(try WorkspaceLogin("VIBE-ANYWHERE-WEB " + ticket + "; a=b"))
        XCTAssertThrowsError(try WorkspaceLogin("VIBE-ANYWHERE-WEB " + ticket, now: Date(timeIntervalSince1970: 4102444801)))
        for value in [
            #"{"authenticated":false,"protocol":1,"service":"vibe-anywhere"}"#,
            #"{"authenticated":true,"protocol":2,"service":"vibe-anywhere"}"#,
            #"{"authenticated":true,"protocol":1,"service":"other"}"#
        ] { XCTAssertThrowsError(try WorkspaceLogin.validate(Data(value.utf8))) }
    }

    func testWorkspaceOrder() throws {
        let json = #"{"current":"0.3.0-rc.2","previous":"0.2.0","token":"t"}"#
        let info = try JSONDecoder().decode(WorkspaceTunnel.ServiceInfo.self, from: Data(json.utf8))
        XCTAssertTrue(info.canUpgrade(to: "0.3.0-rc.10"))
        XCTAssertTrue(info.canUpgrade(to: "0.3.0"))
        for target in ["0.3.0-beta.999", "0.3.0-rc.2", "0.4.0-rc.01", "0.4.0-rc.0", "unknown"] {
            XCTAssertFalse(info.canUpgrade(to: target))
        }
    }

    func testLocalSSH() async throws { try await exerciseTunnel(legacy: false) }
    func testLegacyWorkspaceQuery() async throws { try await exerciseTunnel(legacy: true) }

    private func exerciseTunnel(legacy: Bool) async throws {
        let device = DeviceIdentity()
        let host = NIOSSHPrivateKey(ed25519Key: .init())
        let group = MultiThreadedEventLoopGroup.singleton
        let server = try await ServerBootstrap(group: group).childChannelInitializer { channel in
            channel.eventLoop.makeCompletedFuture {
                let handler = NIOSSHHandler(role: .server(.init(hostKeys: [host],
                    userAuthDelegate: FixtureAuth(expected: device.publicKey))), allocator: channel.allocator,
                    inboundChildChannelInitializer: { child, kind in
                        guard kind == .session else { return child.eventLoop.makeFailedFuture(ClientIssue.denied) }
                        return child.eventLoop.makeCompletedFuture {
                            try child.pipeline.syncOperations.addHandler(FixtureSession(legacy: legacy))
                        }
                    })
                try channel.pipeline.syncOperations.addHandler(handler)
            }
        }.bind(host: "127.0.0.1", port: 0).get()
        defer { server.close(promise: nil) }
        func profile(_ key: String) throws -> Profile {
            let endpoint = try Endpoint(address: "127.0.0.1", port: XCTUnwrap(server.localAddress?.port), user: "test", key: key)
            return try Profile(label: "local", target: endpoint)
        }
        let correct = try profile(String(openSSHPublicKey: host.publicKey))
        let tunnel = try await WorkspaceTunnel.open(correct, identity: device)
        XCTAssertEqual(tunnel.origin.host, "127.0.0.1")
        XCTAssertEqual(tunnel.login.cookie, ticket)
        try await tunnel.check()
        let info = try await tunnel.serviceInfo()
        if legacy {
            defer { tunnel.close() }
            XCTAssertEqual(info.current, "0.2.1-beta.28")
            XCTAssertTrue(info.needsDesktop(for: "0.3.0-rc.2"))
            XCTAssertFalse(info.canUpgrade(to: "0.3.0-rc.2"))
            XCTAssertTrue(info.canUpgrade(to: "0.3.0"))
            return
        }
        XCTAssertTrue(info.canUpgrade(to: "1.0.0"))
        XCTAssertEqual(info.current, "0.9.0")
        try await tunnel.changeService(info, version: "1.0.0", archive: Data(repeating: 7, count: 3 * 1024 * 1024))
        try await tunnel.changeService(info, version: info.previous, archive: nil)
        try await tunnel.check()
        tunnel.close()
        for (route, key, issue) in [(try profile(device.publicKey), device, ClientIssue.changedKey),
                                    (correct, DeviceIdentity(), ClientIssue.denied)] {
            do {
                _ = try await WorkspaceTunnel.open(route, identity: key)
                XCTFail("Accepted invalid credential")
            } catch { XCTAssertEqual(error as? ClientIssue, issue) }
        }
    }
}

import Foundation
import NIOCore
import NIOPosix
import NIOSSH

// One event loop keeps the two ends of each relay serialized. No remote shell,
// password fallback or automatic trust of an unknown host.
private final class Credentials: NIOSSHClientUserAuthenticationDelegate, NIOSSHClientServerAuthenticationDelegate {
    let endpoint: Endpoint
    let identity: DeviceIdentity
    var offered = false
    init(_ endpoint: Endpoint, _ identity: DeviceIdentity) {
        self.endpoint = endpoint
        self.identity = identity
    }

    func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise result: EventLoopPromise<Void>) {
        guard String(openSSHPublicKey: hostKey) == endpoint.key else {
            result.fail(ClientIssue.changedKey)
            return
        }
        result.succeed(())
    }

    func nextAuthenticationType(availableMethods: NIOSSHAvailableUserAuthenticationMethods,
                                nextChallengePromise result: EventLoopPromise<NIOSSHUserAuthenticationOffer?>) {
        guard !offered, availableMethods.contains(.publicKey) else {
            result.fail(ClientIssue.denied)
            return
        }
        offered = true
        let key = NIOSSHPrivateKey(p256Key: identity.signingKey)
        result.succeed(.init(username: endpoint.user, serviceName: "", offer: .privateKey(.init(privateKey: key))))
    }
}

private final class SessionEvents: ChannelInboundHandler {
    typealias InboundIn = ByteBuffer
    let ready: EventLoopPromise<Void>
    init(_ promise: EventLoopPromise<Void>) { ready = promise }
    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        if event is UserAuthSuccessEvent { ready.succeed(()) }
        context.fireUserInboundEventTriggered(event)
    }
    func channelInactive(context: ChannelHandlerContext) {
        ready.fail(ClientIssue.connection)
        context.fireChannelInactive()
    }
    func errorCaught(context: ChannelHandlerContext, error: Error) {
        ready.fail(error)
        context.close(promise: nil)
    }
}

private final class Bytes: ChannelDuplexHandler {
    typealias InboundIn = SSHChannelData
    typealias InboundOut = ByteBuffer
    typealias OutboundIn = ByteBuffer
    typealias OutboundOut = SSHChannelData
    let command: String?
    init(command: String? = nil) { self.command = command }
    func channelActive(context: ChannelHandlerContext) {
        if let command {
            let channel = context.channel
            context.triggerUserOutboundEvent(SSHChannelRequestEvent.ExecRequest(command: command, wantReply: false))
                .whenFailure { _ in channel.close(promise: nil) }
        }
        context.fireChannelActive()
    }
    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let block = unwrapInboundIn(data)
        guard block.type == .channel, case .byteBuffer(let bytes) = block.data else { return }
        context.fireChannelRead(wrapInboundOut(bytes))
    }
    func write(context: ChannelHandlerContext, data: NIOAny, promise: EventLoopPromise<Void>?) {
        context.write(wrapOutboundOut(.init(type: .channel, data: .byteBuffer(unwrapOutboundIn(data)))), promise: promise)
    }
}

private final class CommandReply: ChannelInboundHandler {
    typealias InboundIn = ByteBuffer
    private var data = Data()
    let result: EventLoopPromise<Data>
    init(_ result: EventLoopPromise<Data>) { self.result = result }
    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        self.data.append(contentsOf: unwrapInboundIn(data).readableBytesView)
        if self.data.count > 8192 {
            result.fail(ClientIssue.incompatible)
            context.close(promise: nil)
        }
    }
    func errorCaught(context: ChannelHandlerContext, error: Error) {
        result.fail(error)
        context.close(promise: nil)
    }
    func channelInactive(context: ChannelHandlerContext) {
        result.succeed(data)
        context.fireChannelInactive()
    }
}

// Backpressure is propagated in both directions, including large reports and uploads.
private final class Forward: ChannelInboundHandler {
    typealias InboundIn = ByteBuffer
    private let peer: Channel
    init(_ peer: Channel) { self.peer = peer }
    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let channel = context.channel
        peer.writeAndFlush(unwrapInboundIn(data)).whenFailure { _ in channel.close(promise: nil) }
    }
    func channelWritabilityChanged(context: ChannelHandlerContext) {
        peer.setOption(ChannelOptions.autoRead, value: context.channel.isWritable).whenFailure { [peer] _ in
            peer.close(promise: nil)
        }
    }
    func channelInactive(context: ChannelHandlerContext) { peer.close(promise: nil) }
    func errorCaught(context: ChannelHandlerContext, error: Error) { context.close(promise: nil) }
}

private func configure(_ channel: Channel, _ endpoint: Endpoint, _ identity: DeviceIdentity,
                       _ ready: EventLoopPromise<Void>) throws {
    let auth = Credentials(endpoint, identity)
    let handler = NIOSSHHandler(role: .client(.init(userAuthDelegate: auth, serverAuthDelegate: auth)),
                                allocator: channel.allocator, inboundChildChannelInitializer: nil)
    try channel.pipeline.syncOperations.addHandler(handler)
    try channel.pipeline.syncOperations.addHandler(SessionEvents(ready))
}

private func child(_ parent: Channel, type: SSHChannelType = .session,
                   setup: @escaping @Sendable (Channel) throws -> Void) -> EventLoopFuture<Channel> {
    parent.eventLoop.flatSubmit {
        guard parent.isActive, let handler = try? parent.pipeline.syncOperations.handler(type: NIOSSHHandler.self)
        else { return parent.eventLoop.makeFailedFuture(ClientIssue.connection) }
        let created = parent.eventLoop.makePromise(of: Channel.self)
        handler.createChannel(created, channelType: type) { channel, _ in
            channel.eventLoop.makeCompletedFuture { try setup(channel) }
        }
        return created.futureResult
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// Reserve the WebView's loopback origin while replacing a failed SSH transport.
// New local requests fail closed until the replacement has authenticated.
private final class ForwardTarget: @unchecked Sendable {
    private let lock = NSLock()
    private var channel: Channel?
    init(_ channel: Channel) { self.channel = channel }
    var current: Channel? {
        get { lock.withLock { channel } }
        set { lock.withLock { channel = newValue } }
    }
}

public final class WorkspaceTunnel: Sendable {
    private let forwarding: ForwardTarget
    private let profileID: UUID
    private static let group = MultiThreadedEventLoopGroup(numberOfThreads: 1)
    private let root: Channel
    private let target: Channel
    private let listener: Channel
    public let login: WorkspaceLogin
    public let origin: URL

    private init(root: Channel, target: Channel, listener: Channel, login: WorkspaceLogin, port: Int,
                 forwarding: ForwardTarget, profileID: UUID) {
        self.forwarding = forwarding
        self.profileID = profileID
        self.root = root
        self.target = target
        self.listener = listener
        self.login = login
        origin = URL(string: "http://127.0.0.1:\(port)")!
    }

    public func suspendTransport() {
        forwarding.current = nil
        root.close(promise: nil)
    }

    public func route(to replacement: WorkspaceTunnel) -> Bool {
        guard profileID == replacement.profileID, listener.isActive, replacement.target.isActive else { return false }
        forwarding.current = replacement.target
        return true
    }

    public func close() {
        listener.close(promise: nil)
        root.close(promise: nil)
    }
    deinit { close() }
    public func whenClosed(_ action: @escaping @Sendable () -> Void) {
        target.closeFuture.whenComplete { _ in action() }
    }

    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }

    private static func request(_ target: Channel, _ command: String, upload: Data? = nil,
                                seconds: Int64 = 15) async throws -> Data {
        let loop = target.eventLoop
        let result = loop.makePromise(of: Data.self)
        let timeout = loop.scheduleTask(in: .seconds(seconds)) { result.fail(ClientIssue.connection) }
        defer { timeout.cancel() }
        child(target) { channel in
            try channel.pipeline.syncOperations.addHandler(Bytes(command: command))
            try channel.pipeline.syncOperations.addHandler(CommandReply(result))
        }.whenComplete { opened in
            switch opened {
            case .failure(let error): result.fail(error)
            case .success(let channel):
                result.futureResult.whenComplete { _ in channel.close(promise: nil) }
                if let upload {
                    var buffer = channel.allocator.buffer(capacity: upload.count)
                    buffer.writeBytes(upload)
                    channel.writeAndFlush(buffer).cascadeFailure(to: result)
                }
            }
        }
        return try await result.futureResult.get()
    }

    public struct ServiceInfo: Decodable, Sendable {
        public let current: String
        public let previous: String
        fileprivate let token: String
        fileprivate var legacy = false
        private enum CodingKeys: String, CodingKey { case current, previous, token }

        public func needsDesktop(for target: String) -> Bool {
            legacy && current.hasPrefix("0.2.") && target.contains("-rc.")
        }

        public func canUpgrade(to target: String) -> Bool {
            guard !needsDesktop(for: target), let installed = Self.order(current),
                  let next = Self.order(target) else { return false }
            return installed.lexicographicallyPrecedes(next)
        }

        private static func order(_ version: String) -> [Int]? {
            guard version.range(of: #"\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-(?:beta|rc)\.[1-9][0-9]{0,8})?\z"#,
                                options: .regularExpression) != nil else { return nil }
            let parts = version.split(separator: "-")
            let core = parts[0].split(separator: ".").compactMap { Int($0) }
            guard parts.count > 1 else { return core + [2, 0] }
            let suffix = parts[1].split(separator: ".")
            guard let number = Int(suffix[1]) else { return nil }
            return core + [suffix[0] == "beta" ? 0 : 1, number]
        }
    }

    public func serviceInfo() async throws -> ServiceInfo {
        let command = "vibe-anywhere-workspace-info"
        var data = try await Self.request(target, command)
        // The old forced command closes with no stdout for an unsupported query.
        let legacy = data.isEmpty
        if legacy { data = try await Self.request(target, command + ":0.0.0") }
        var info = try JSONDecoder().decode(ServiceInfo.self, from: data)
        info.legacy = legacy
        return info
    }

    public func changeService(_ info: ServiceInfo, version: String, archive: Data?) async throws {
        let action = archive == nil ? "rollback" : "upgrade"
        let command = "vibe-anywhere-workspace-\(action):\(version):\(info.token)"
        let reply = try await Self.request(target, command, upload: archive, seconds: 300)
        guard try JSONDecoder().decode([String: Bool].self, from: reply)["ok"] == true else {
            throw ClientIssue.unavailable
        }
    }

    public func check(timeout: TimeInterval = 6) async throws {
        guard target.isActive, listener.isActive else { throw ClientIssue.connection }
        guard login.expiration.timeIntervalSinceNow > 120 else { throw ClientIssue.expired }
        var request = URLRequest(url: origin.appendingPathComponent("api/status"))
        request.timeoutInterval = timeout
        request.setValue("\(WorkspaceLogin.name)=\(login.cookie)", forHTTPHeaderField: "Cookie")
        let session = Self.session()
        defer { session.invalidateAndCancel() }
        let (data, response) = try await session.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: break
        case 401: throw ClientIssue.expired
        case 502, 503, 504: throw ClientIssue.connection
        default: throw ClientIssue.unavailable
        }
        try WorkspaceLogin.validate(data)
    }

    public static func open(_ profile: Profile, identity: DeviceIdentity, jumpIdentity: DeviceIdentity? = nil) async throws -> WorkspaceTunnel {
        let first = profile.jump ?? profile.target
        guard (profile.jump == nil) == (jumpIdentity == nil) else { throw ClientIssue.invalidProfile }
        let loop = group.next()
        let auth = loop.makePromise(of: Void.self)
        let root: Channel
        do {
            root = try await ClientBootstrap(group: loop)
                .connectTimeout(.seconds(10))
                .channelOption(ChannelOptions.socketOption(.so_keepalive), value: 1)
                .channelInitializer { channel in
                    loop.makeCompletedFuture { try configure(channel, first, jumpIdentity ?? identity, auth) }
                }.connect(host: first.address, port: first.port).get()
        } catch {
            auth.fail(error)
            throw error
        }
        let deadline = loop.scheduleTask(in: .seconds(28)) {
            auth.fail(ClientIssue.timeout)
            root.close(promise: nil)
        }
        defer { deadline.cancel() }
        return try await withTaskCancellationHandler {
            do {
                try await auth.futureResult.get()
                let target: Channel
                if profile.jump != nil {
                    let hop = SSHChannelType.DirectTCPIP(targetHost: profile.target.address, targetPort: profile.target.port,
                        originatorAddress: try SocketAddress(ipAddress: "127.0.0.1", port: 0))
                    let inner = loop.makePromise(of: Void.self)
                    do {
                        target = try await child(root, type: .directTCPIP(hop)) { session in
                            try session.pipeline.syncOperations.addHandler(Bytes())
                            try configure(session, profile.target, identity, inner)
                        }.get()
                        try await inner.futureResult.get()
                    } catch { inner.fail(error); throw error }
                } else { target = root }
                try Task.checkCancellation()
                let ticket = try await request(target, "vibe-anywhere-open")
                let login = try WorkspaceLogin(String(decoding: ticket, as: UTF8.self))
                let forwarding = ForwardTarget(target)
                let listener = try await listen(forwarding).get()
                guard let port = listener.localAddress?.port else {
                    listener.close(promise: nil)
                    throw ClientIssue.connection
                }
                let tunnel = WorkspaceTunnel(root: root, target: target, listener: listener, login: login, port: port,
                                             forwarding: forwarding, profileID: profile.id)
                try await tunnel.check()
                try Task.checkCancellation()
                return tunnel
            } catch {
                root.close(promise: nil)
                throw error
            }
        } onCancel: { root.close(promise: nil) }
    }

    private static func listen(_ forwarding: ForwardTarget) -> EventLoopFuture<Channel> {
        ServerBootstrap(group: group)
            .childChannelInitializer { local in
                guard let target = forwarding.current else {
                    return local.eventLoop.makeFailedFuture(ClientIssue.connection)
                }
                return child(target) { remote in
                    try remote.pipeline.syncOperations.addHandler(Bytes(command: "vibe-anywhere-http"))
                    try remote.pipeline.syncOperations.addHandler(Forward(local))
                    try local.pipeline.syncOperations.addHandler(Forward(remote))
                }.map { _ in () }
            }
            .bind(host: "127.0.0.1", port: 0)
    }
}

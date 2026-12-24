import Foundation

/// Opt-in integration test. Uses only bootstrap status, session and /api/status,
/// without attaching any live terminal or logging the response cookie.
@main
struct TunnelSmoke {
    @MainActor static func main() async throws {
        guard CommandLine.arguments.count == 3, SSHHost.valid(CommandLine.arguments[1]),
              let port = Int(CommandLine.arguments[2]) else { throw ConnectionError("Expected alias and port") }
        let host = CommandLine.arguments[1]
        let start = ProcessInfo.processInfo.systemUptime
        let input = try FileHandle(forReadingFrom: URL(fileURLWithPath: "../remote/bootstrap.py"))
        let probe = SSHCommand(host: host, command: RemotePython.probe, input: input)
        let result: Data = try await withCheckedThrowingContinuation { continuation in
            probe.onResponse = { continuation.resume(returning: $0) }
            probe.onFailure = { continuation.resume(throwing: ConnectionError($0)) }
            do { try probe.start(timeout: 24) }
            catch { continuation.resume(throwing: error) }
        }
        let status = try JSONDecoder().decode(RemoteStatus.self, from: result)
        guard status.healthy, status.port == port else { throw ConnectionError("Preflight failed or port changed") }
        let ready = ProcessInfo.processInfo.systemUptime
        let tunnel = try SSHTunnel(host: host, port: port)
        defer { tunnel.stop() }
        let origin = tunnel.origin
        let events = AsyncThrowingStream<HTTPCookie, Error> { continuation in
            tunnel.onReady = { continuation.yield($0) }
            tunnel.onFailure = { continuation.finish(throwing: ConnectionError($0)) }
            tunnel.onRenewalFailure = { continuation.finish(throwing: ConnectionError("Renewal failed")) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 50) {
                continuation.finish(throwing: ConnectionError("Timed out"))
            }
        }
        var iterator = events.makeAsyncIterator()
        try tunnel.start()
        guard let first = try await iterator.next() else { throw ConnectionError("No login") }
        guard tunnel.serviceVersion == status.version else { throw ConnectionError("Service version changed") }
        let login = ProcessInfo.processInfo.systemUptime
        print("Preflight \(Int((ready - start) * 1000)) ms, verified SSH tunnel \(Int((login - ready) * 1000)) ms.")
        try await tunnel.probe()
        try await Task.sleep(for: .seconds(1.1))
        tunnel.renew()
        guard let renewed = try await iterator.next(), first.value != renewed.value,
              tunnel.isLive, tunnel.origin == origin else { throw ConnectionError("No new lease") }
        try await tunnel.probe()
        var request = URLRequest(url: origin.appendingPathComponent("api/status"))
        request.httpShouldHandleCookies = false
        request.setValue(renewed.name + "=" + renewed.value, forHTTPHeaderField: "Cookie")
        let (data, _) = try await URLSession.shared.data(for: request)
        guard let body = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              body["authenticated"] as? Bool == true else { throw ConnectionError("Renewal not accepted") }
        print("SSH login, two service proofs and authenticated renewal on the original port passed.")
    }
}

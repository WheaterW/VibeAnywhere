import Foundation

/// Only the relative query survives a tunnel change. Never send a cookie to a stored URL.
public struct DownloadCursor: Sendable {
    public let query: String
    public let name: String
    public private(set) var received: Int64 = 0
    public private(set) var total: Int64?
    private var revision: String?
    static let chunk: Int64 = 4 * 1024 * 1024

    public init(url: URL) throws {
        guard url.path == "/api/file-download",
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              let query = parts.percentEncodedQuery, query.utf8.count <= 65536,
              let path = parts.queryItems?.first(where: { $0.name == "path" })?.value,
              let file = path.split(separator: "/").last,
              file != ".", file != "..", !file.contains("\0") else { throw ClientIssue.invalidProfile }
        self.query = query
        name = String(file)
    }

    func request(origin: URL, login: WorkspaceLogin) throws -> URLRequest {
        guard var url = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
            throw ClientIssue.incompatible
        }
        url.path = "/api/file-download"
        url.percentEncodedQuery = query
        guard let target = url.url else { throw ClientIssue.incompatible }
        var request = URLRequest(url: target, timeoutInterval: 45)
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        request.setValue("\(WorkspaceLogin.name)=\(login.cookie)", forHTTPHeaderField: "Cookie")
        let end = min(total ?? Int64.max, received + min(Self.chunk, Int64.max - received)) - 1
        request.setValue("bytes=\(received)-\(end)", forHTTPHeaderField: "Range")
        if let revision { request.setValue(revision, forHTTPHeaderField: "If-Range") }
        return request
    }

    /// Validate before touching the destination. A changed revision must never be appended.
    mutating func accept(_ response: HTTPURLResponse, length: Int64) throws {
        guard response.statusCode != 401 else { throw ClientIssue.expired }
        guard let tag = response.value(forHTTPHeaderField: "ETag"), tag.hasPrefix("\""), tag.hasSuffix("\""),
              revision == nil || revision == tag, response.expectedContentLength == length
        else { throw ClientIssue.unavailable }
        switch response.statusCode {
        case 200 where received == 0:
            total = length
        case 206:
            guard length > 0, length <= Self.chunk, received <= Int64.max - length,
                  let range = response.value(forHTTPHeaderField: "Content-Range"),
                  let part = range.split(separator: "/").last, let size = Int64(part),
                  total == nil || total == size, received + length <= size,
                  range == "bytes \(received)-\(received + length - 1)/\(size)" else { throw ClientIssue.incompatible }
            total = size
        default: throw ClientIssue.unavailable
        }
        revision = tag
        received += length
    }

    public var finished: Bool { total == received }

    /// Commit only complete chunks. On interruption the caller still has the last good cursor.
    public func next(over tunnel: WorkspaceTunnel, to file: URL) async throws -> Self {
        var request = try request(origin: tunnel.origin, login: tunnel.login)
        let session = WorkspaceTunnel.session()
        defer { session.invalidateAndCancel() }
        var (temp, response) = try await session.download(for: request)
        defer { try? FileManager.default.removeItem(at: temp) }
        if received == 0, let http = response as? HTTPURLResponse, http.statusCode == 416,
           http.value(forHTTPHeaderField: "Content-Range") == "bytes */0" {
            try? FileManager.default.removeItem(at: temp)
            request.setValue(nil, forHTTPHeaderField: "Range")
            (temp, response) = try await session.download(for: request)
        }
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, response.url == request.url,
              let size = try temp.resourceValues(forKeys: [.fileSizeKey]).fileSize else { throw ClientIssue.unavailable }
        var updated = self
        try updated.accept(http, length: Int64(size))
        let input = try FileHandle(forReadingFrom: temp)
        defer { try? input.close() }
        let output = try FileHandle(forWritingTo: file)
        defer { try? output.close() }
        guard try output.seekToEnd() >= UInt64(received) else { throw ClientIssue.unavailable }
        try output.truncate(atOffset: UInt64(received))
        try output.seek(toOffset: UInt64(received))
        while let block = try input.read(upToCount: 256 * 1024), !block.isEmpty {
            try Task.checkCancellation()
            try output.write(contentsOf: block)
        }
        guard try output.offset() == UInt64(updated.received) else { throw ClientIssue.unavailable }
        return updated
    }
}

public enum RecoveryPolicy {
    public static func retryDelay(for error: ClientIssue, attempt: Int) -> Int? {
        guard [.connection, .timeout, .expired].contains(error), (0..<6).contains(attempt) else { return nil }
        return 1 << attempt
    }

    public static func canResume(_ error: ClientIssue?) -> Bool {
        guard let error else { return true }
        return error == .keychain || retryDelay(for: error, attempt: 0) != nil
    }
}

import CryptoKit
import Foundation

// The GitHub API only discovers a tag. Only the signed payload can authorize a download.
struct ReleaseFeed: Decodable {
    let repository: String
    let publicKey: String
    var page: String { "https://github.com/\(repository)/releases" }
    var index: String { "https://api.github.com/repos/\(repository)/releases?per_page=30" }
    func asset(_ version: String, _ name: String) -> String { "\(page)/download/v\(version)/\(name)" }

    struct Release: Decodable {
        let tag_name: String
        let draft: Bool
        let prerelease: Bool
        struct Asset: Decodable { let name: String }
        let assets: [Asset]
    }
    struct Package: Decodable {
        let build: Int
        let size: Int
        let sha256: String

        func verify(_ bytes: Data) throws {
            guard bytes.count == size,
                  SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == sha256 else {
                throw Problem.invalid
            }
        }
    }
    struct Manifest: Decodable {
        let schema: Int
        let repository: String
        let version: String
        let macos: Package
        var file: String { "vibe-anywhere-\(version)-macos-universal.zip" }
    }
    private struct Envelope: Decodable { let payload: Data; let signature: Data }
    enum Problem: Error { case invalid, unavailable, empty, incomplete, save }

    func candidate(_ data: Data, current: String) throws -> String? {
        guard let installed = RemoteVersion(current) else { throw Problem.invalid }
        let releases = try JSONDecoder().decode([Release].self, from: data)
        let choices: [(RemoteVersion, String, Release)] = releases.compactMap { item in
            guard !item.draft, item.tag_name.hasPrefix("v") else { return nil }
            let name = String(item.tag_name.dropFirst())
            guard name.range(of: #"^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-(?:beta|rc)\.[1-9][0-9]{0,8})?$"#,
                             options: .regularExpression) != nil,
                  current.contains("-") || (!item.prerelease && !name.contains("-")),
                  let version = RemoteVersion(name) else { return nil }
            return (version, name, item)
        }
        guard let (version, name, release) = choices.max(by: { $0.0 < $1.0 }) else { throw Problem.empty }
        guard installed < version else { return nil }
        let assets = Set(release.assets.map(\.name))
        guard assets.contains("update.json"), assets.contains("vibe-anywhere-\(name)-macos-universal.zip")
            else { throw Problem.incomplete }
        return name
    }

    func verify(_ data: Data, version: String, build: Int) throws -> Manifest {
        let outer = try JSONDecoder().decode(Envelope.self, from: data)
        guard let rawKey = Data(base64Encoded: publicKey),
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: rawKey),
              key.isValidSignature(outer.signature, for: outer.payload) else { throw Problem.invalid }
        let manifest = try JSONDecoder().decode(Manifest.self, from: outer.payload)
        guard manifest.schema == 1, manifest.repository == repository, manifest.version == version,
              manifest.macos.build > build, (1...134217728).contains(manifest.macos.size),
              manifest.macos.sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
            throw Problem.invalid
        }
        return manifest
    }

    static func trusted(_ url: URL?) -> Bool {
        guard let url, url.scheme == "https", let host = url.host?.lowercased(), url.user == nil,
              url.password == nil, url.port == nil || url.port == 443 else { return false }
        return ["api.github.com", "github.com", "release-assets.githubusercontent.com",
                "objects.githubusercontent.com", "github-releases.githubusercontent.com"].contains(host)
    }
}

// One ephemeral session per request. All delegate work stays on its serial queue.
final class ReleaseRequest: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private var body = Data()
    private var failure: Error?
    private let limit: Int
    private var redirects = 0
    private let progress: (Int) -> Void
    private let complete: (Result<Data, Error>) -> Void
    private var task: URLSessionDataTask?

    init(_ limit: Int, progress: @escaping (Int) -> Void, complete: @escaping (Result<Data, Error>) -> Void) {
        self.limit = limit
        self.progress = progress
        self.complete = complete
    }

    func start(_ address: String) {
        guard let url = URL(string: address), ReleaseFeed.trusted(url) else {
            complete(.failure(ReleaseFeed.Problem.invalid))
            return
        }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = limit > 2_097_152 ? 25 : 8
        config.timeoutIntervalForResource = limit > 2_097_152 ? 300 : 15
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        var request = URLRequest(url: url)
        request.setValue("Vibe-Anywhere-Updater", forHTTPHeaderField: "User-Agent")
        task = session.dataTask(with: request)
        task?.resume()
        session.finishTasksAndInvalidate()
    }

    func cancel() { task?.cancel() }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        redirects += 1
        completionHandler(redirects <= 4 && ReleaseFeed.trusted(request.url) ? request : nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.expectedContentLength <= limit else {
            failure = ReleaseFeed.Problem.unavailable
            completionHandler(.cancel)
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard data.count <= limit - body.count else {
            failure = ReleaseFeed.Problem.invalid
            dataTask.cancel()
            return
        }
        let last = body.count * 100 / limit
        body.append(data)
        if body.count * 100 / limit != last { progress(body.count) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error = failure ?? error { complete(.failure(error)) }
        else { complete(.success(body)) }
    }
}

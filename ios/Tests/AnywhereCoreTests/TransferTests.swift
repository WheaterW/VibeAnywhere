@testable import AnywhereCore
import Foundation
import XCTest

final class TransferTests: XCTestCase {
    let url = URL(string: "http://127.0.0.1:5000/api/file-download?host=local&path=%2Ftmp%2Fa%20b.html")!
    func response(_ status: Int, _ size: Int, _ range: String = "", tag: String = "v1") throws -> HTTPURLResponse {
        try XCTUnwrap(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: [
            "ETag": "\"\(tag)\"", "Content-Range": range, "Content-Length": String(size)
        ]))
    }

    func testResumeWithNewTunnelAndRevision() throws {
        var cursor = try DownloadCursor(url: url)
        XCTAssertEqual(cursor.name, "a b.html")
        try cursor.accept(response(206, 3, "bytes 0-2/5"), length: 3)
        let ticket = "d." + String(repeating: "0", count: 32) + ".4102444800." + String(repeating: "a", count: 64)
        let login = try WorkspaceLogin("VIBE-ANYWHERE-WEB " + ticket)
        let request = try cursor.request(origin: URL(string: "http://127.0.0.1:6000")!, login: login)
        XCTAssertEqual(request.url?.port, 6000)
        XCTAssertEqual(request.value(forHTTPHeaderField: "Range"), "bytes=3-4")
        XCTAssertEqual(request.value(forHTTPHeaderField: "If-Range"), "\"v1\"")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Cookie"), "vibe_anywhere_auth=" + ticket)
        for bad in [try response(200, 5, tag: "v2"), try response(206, 2, "bytes 3-4/5", tag: "v2"),
                    try response(206, 2, "bytes 2-3/5"), try response(206, 2, "bytes 3-4/6"),
                    try response(206, 1, "bytes 3-3/5"), try response(401, 0), try response(302, 0)] {
            XCTAssertThrowsError(try cursor.accept(bad, length: 2))
            XCTAssertEqual(cursor.received, 3)
            XCTAssertEqual(cursor.total, 5)
        }
        try cursor.accept(response(206, 2, "bytes 3-4/5"), length: 2)
        XCTAssertTrue(cursor.finished)
    }

    func testEmptyFileAndInvalidDestination() throws {
        var cursor = try DownloadCursor(url: url)
        try cursor.accept(response(200, 0), length: 0)
        XCTAssertTrue(cursor.finished)
        for path in ["/api/file-download?path=..", "/api/file-download?path=%2F", "/api/status?path=x",
                     "/api/file-download?path=%00", "/api/file-download"] {
            XCTAssertThrowsError(try DownloadCursor(url: URL(string: "http://127.0.0.1" + path)!))
        }
    }

    func testRecoveryOnlyRetriesTransientFailures() {
        XCTAssertEqual((0...10).compactMap { RecoveryPolicy.retryDelay(for: .connection, attempt: $0) }, [1, 2, 4, 8, 16, 32])
        for error: ClientIssue in [.denied, .changedKey, .unsupportedKey, .incompatible, .invalidProfile] {
            XCTAssertFalse(RecoveryPolicy.canResume(error))
            XCTAssertNil(RecoveryPolicy.retryDelay(for: error, attempt: 0))
        }
        XCTAssertTrue(RecoveryPolicy.canResume(.keychain))
        XCTAssertTrue(RecoveryPolicy.canResume(.expired))
        XCTAssertTrue(RecoveryPolicy.canResume(.timeout))
    }
}

import Darwin
import Foundation

/// Finds explicit names to offer in the chooser. OpenSSH still evaluates the
/// configuration, canonicalization and Match rules when the user connects.
struct SSHConfigAliases {
    let home: URL
    let systemConfig: URL
    let environment: [String: String]

    func read(override: String? = nil) -> [String] {
        let userDirectory = home.appendingPathComponent(".ssh", isDirectory: true)
        var aliases: [String] = []
        var seen = Set<String>()
        let userConfig = override.map { URL(fileURLWithPath: $0) } ?? userDirectory.appendingPathComponent("config")
        scan(userConfig, relativeTo: userDirectory, userConfig: true, aliases: &aliases, seen: &seen)
        if override == nil {
            scan(systemConfig, relativeTo: systemConfig.deletingLastPathComponent(), userConfig: false,
                 aliases: &aliases, seen: &seen)
        }
        return aliases
    }

    static func suggestions(recent: [String], configured: [String]) -> [String] {
        var seen = Set<String>()
        return (recent + configured).filter { SSHHost.valid($0) && seen.insert($0.lowercased()).inserted }
    }

    private func scan(_ root: URL, relativeTo base: URL, userConfig: Bool,
                      aliases: inout [String], seen: inout Set<String>) {
        var visited = Set<URL>()
        func visit(_ source: URL, depth: Int) {
            guard depth <= 16, visited.count < 256 else { return }
            let file = source.resolvingSymlinksInPath().standardizedFileURL
            guard visited.insert(file).inserted, let contents = Self.readConfig(file) else { return }
            for line in contents.split(whereSeparator: \.isNewline) {
                let text = line.drop(while: \.isWhitespace)
                guard let split = text.firstIndex(where: { $0.isWhitespace || $0 == "=" }) else { continue }
                let keyword = text[..<split].lowercased()
                guard keyword == "host" || keyword == "include" else { continue }
                var value = text[split...].drop(while: \.isWhitespace)
                if value.first == "=" { value = value.dropFirst() }
                let arguments = Self.arguments(value)
                if keyword == "host" {
                    for alias in arguments where SSHHost.valid(alias) && seen.insert(alias.lowercased()).inserted {
                        aliases.append(alias)
                    }
                } else {
                    for pattern in arguments {
                        guard let path = expand(pattern, relativeTo: base, userConfig: userConfig) else { continue }
                        for match in Self.matches(path) { visit(match, depth: depth + 1) }
                    }
                }
            }
        }
        visit(root, depth: 0)
    }

    private static func readConfig(_ file: URL) -> String? {
        let fd = open(file.path, O_RDONLY | O_CLOEXEC | O_NONBLOCK)
        guard fd >= 0 else { return nil }
        let reader = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? reader.close() }
        var info = stat()
        let limit = 1_048_576
        guard fstat(fd, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_size <= limit,
              let data = try? reader.read(upToCount: limit + 1), data.count <= limit else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    private static func arguments(_ line: Substring) -> [String] {
        var values: [String] = []
        var token = ""
        var quote: Character?
        var escaped = false
        for character in line {
            if escaped {
                // Keep glob escapes in an Include path for glob(3).
                if !" \"'\\\t#".contains(character) { token.append("\\") }
                token.append(character)
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else if let activeQuote = quote {
                if character == activeQuote { quote = nil }
                else { token.append(character) }
            } else if character == "\"" || character == "'" {
                quote = character
            } else if character.isWhitespace {
                if !token.isEmpty { values.append(token); token = "" }
            } else if character == "#" && token.isEmpty {
                break
            } else {
                token.append(character)
            }
        }
        guard quote == nil, !escaped else { return [] }
        if !token.isEmpty { values.append(token) }
        return values
    }

    private func expand(_ pattern: String, relativeTo base: URL, userConfig: Bool) -> String? {
        var remaining = pattern[...]
        var path = ""
        while let next = remaining.popFirst() {
            if next == "%" {
                switch remaining.popFirst() {
                case "%": path += "%"
                case "d": path += home.path
                case "u": path += NSUserName()
                default: return nil // A host-dependent Include cannot be enumerated here.
                }
            } else if next == "$" && remaining.first == "{" {
                remaining.removeFirst()
                guard let end = remaining.firstIndex(of: "}"),
                      let value = environment[String(remaining[..<end])] else { return nil }
                path += value
                remaining = remaining[remaining.index(after: end)...]
            } else {
                path.append(next)
            }
        }
        guard !path.isEmpty, !path.contains("\0") else { return nil }
        if userConfig && path.hasPrefix("~/") { path = home.path + String(path.dropFirst()) }
        else if userConfig && path.hasPrefix("~") { path = (path as NSString).expandingTildeInPath }
        return path.hasPrefix("/") ? path : base.path + "/" + path
    }

    private static func matches(_ path: String) -> [URL] {
        var result = glob_t()
        defer { globfree(&result) }
        guard glob(path, GLOB_LIMIT, nil, &result) == 0, let paths = result.gl_pathv else { return [] }
        return (0..<result.gl_pathc).compactMap { paths[$0].map { URL(fileURLWithPath: String(cString: $0)) } }
    }
}

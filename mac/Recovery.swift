import Foundation

/// All decisions are scoped to a single host window. Keep the old page alive
/// while the path is unavailable or one reachability probe is inconclusive.
struct Recovery {
    enum Action: Equatable {
        case waitForNetwork, check, reconnect, none
    }

    private(set) var offline = false
    private(set) var misses = 0
    private(set) var attempts = 0

    mutating func path(available: Bool, hasTunnel: Bool, opening: Bool) -> Action {
        offline = !available
        misses = 0
        if offline { return .waitForNetwork }
        if opening { return .none }
        return hasTunnel ? .check : .reconnect
    }

    mutating func result(_ success: Bool) -> Action {
        if offline { return .waitForNetwork }
        if success {
            misses = 0
            return .none
        }
        misses += 1
        return misses < 2 ? .check : .reconnect
    }

    mutating func delay(immediate: Bool) -> TimeInterval {
        misses = 0
        defer { attempts += 1 }
        return immediate ? 0 : min(30, Double(1 << min(attempts, 5)))
    }

    mutating func connected() {
        misses = 0
        attempts = 0
    }
}


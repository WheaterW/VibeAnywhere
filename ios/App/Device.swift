import AnywhereCore
import Foundation
import Security

func l(_ key: String) -> String {
    let language = ClientSettings.language
    if language == "en" { return key }
    if language == "zh-CN", let path = Bundle.main.path(forResource: "zh-Hans", ofType: "lproj"),
       let bundle = Bundle(path: path) { return bundle.localizedString(forKey: key, value: key, table: nil) }
    return NSLocalizedString(key, comment: "")
}

enum DeviceKey: String, CaseIterable, Identifiable {
    case workspace, jump
    var id: String { rawValue }
    var title: String { self == .workspace ? l("Workspace key") : l("Jump host key") }

    func load() throws -> DeviceIdentity {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.vibeanywhere.ios.ssh",
            kSecAttrAccount as String: rawValue
        ]
        var item: CFTypeRef?
        let request = query.merging([kSecReturnData as String: true]) { _, new in new }
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecSuccess, let bytes = item as? Data, let key = try? DeviceIdentity(raw: bytes) {
            return key
        }
        // Never replace a stored key if the device is locked or Keychain is unavailable.
        if status == errSecMissingEntitlement { throw ClientIssue.signing }
        guard status == errSecItemNotFound else { throw ClientIssue.keychain }
        let key = DeviceIdentity()
        var create = query
        create[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        create[kSecValueData as String] = key.raw
        let added = SecItemAdd(create as CFDictionary, nil)
        if added == errSecMissingEntitlement { throw ClientIssue.signing }
        guard added == errSecSuccess else { throw ClientIssue.keychain }
        return key
    }
}

extension ClientIssue {
    var message: String {
        switch self {
        case .invalidProfile: return l("Check the SSH address, port, user and host public key.")
        case .unsupportedKey: return l("Use an Ed25519 or ECDSA host public key in OpenSSH format.")
        case .changedKey: return l("Host key mismatch. Verify the server fingerprint before importing a new profile.")
        case .denied: return l("SSH access denied. Check the user and enroll this device’s public key. Jump hosts require a separate key.")
        case .timeout: return l("The SSH handshake timed out.")
        case .unavailable: return l("Check that the workspace service is installed and this device is authorized.")
        case .expired: return l("The workspace login expired. Reconnect to renew it.")
        case .pairing: return l("Pairing failed. Check local network access, then scan a fresh code from the Mac.")
        case .declined: return l("The Mac declined the request.")
        case .signing: return l("Keychain access failed. Sign the app again with the same Apple Account and app identifier, then reinstall over the existing app.")
        case .keychain: return l("Unlock this device to access the SSH key.")
        case .connection: return l("Unable to reach the server. Check the network and SSH address.")
        case .incompatible: return l("The server returned an incompatible workspace response.")
        }
    }
}

@MainActor @Observable final class ServerList {
    private(set) var entries: [Profile] = []
    private let key = "profiles.v1"
    init() {
        if let data = UserDefaults.standard.data(forKey: key) {
            entries = (try? JSONDecoder().decode([Profile].self, from: data)) ?? []
        }
    }

    func add(_ profile: Profile) -> Profile {
        if let existing = entries.first(where: { $0.target == profile.target && $0.jump == profile.jump }) {
            return existing
        }
        entries.append(profile)
        persist()
        return profile
    }

    func replace(_ old: Profile, with profile: Profile) -> Profile {
        guard let index = entries.firstIndex(of: old) else { return add(profile) }
        if let other = entries.first(where: { $0.id != old.id && $0.target == profile.target && $0.jump == profile.jump }) {
            return other
        }
        entries[index] = profile
        persist()
        return profile
    }

    func restorePins(_ profile: Profile) -> Bool {
        UserDefaults.standard.bool(forKey: "autoConnect") && UserDefaults.standard.bool(forKey: "pins." + profile.id.uuidString)
    }

    func remove(_ profile: Profile) {
        entries.removeAll { $0.id == profile.id }
        persist()
    }

    private func persist() {
        UserDefaults.standard.set(try? JSONEncoder().encode(entries), forKey: key)
    }
}

# Security and access

[Home](README.en.md)

For unauthorized access, data disclosure, cross-host mix-ups, or unintended command execution, use [Report a vulnerability](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately) in the repository's Security tab. If unavailable, open an issue asking for a private contact channel. Keep the details private.

Include client, host, and CLI versions, prerequisites, minimal reproduction steps, and impact. Use synthetic data. Remove addresses, usernames, paths, conversation contents, cookies, tokens, private keys, pairing codes, and identifying log entries.

## What a connection allows

- Authorized devices on the same Linux account can change [agent commands and proxy settings](docs/en/features.md#agent-settings). Use only trusted launchers and proxies. Review these settings after revoking a device, especially on shared accounts.
- The service listens on the Linux host's loopback interface. It can read CLI history, edit files, and run commands as the target user. Use a trusted host and consider a dedicated unprivileged account. Keep the service port off the public network.
- macOS uses system OpenSSH host verification. Android, iOS and iPadOS check saved host keys. Verify both the destination and any jump host. Clients check the forwarded service before using the workspace. A cached port alone grants no access.
- QR pairing uses a single-use code valid for two minutes. On a trusted LAN, compare the eight-character code and the phone public key fingerprint. Android stores device keys in Android Keystore. iPhone and iPad use local Keychain items accessible only when the device is unlocked. Manage jump-host grants separately.
- tmux jobs can outlive a tab. Trash hides agent sessions in the workspace while their original CLI history stays on disk. Hiding an agent button leaves account permissions unchanged.

## Mobile workspace updates

Paired target devices can inspect installed versions, upgrade the service and restore the previous installation. The paired client checks installed versions over SSH and compares them locally. Older clients can still use the versioned query. After confirmation the mobile client uses the bundled Linux ZIP and signed manifest if present, otherwise it downloads them from GitHub. Only the upgrade or rollback command selects a target. The client reads back the installed version after a change. Both endpoints verify the pinned publisher signature, repository, version, size and digest. The server rechecks the device grant and installation record under the installer lock. Rollback uses the previous local installation. Either operation restarts the user service for all connected devices. Revoke untrusted devices before upgrading.

## Client updates

On Mac and Android, startup checks contact the GitHub Releases API by default. GitHub receives standard network request metadata, including the device's outbound IP. The check uses no GitHub account, SSH profiles, or conversation content. Disable it in settings. An explicitly selected Android SSH update source uses the configured host instead.

For GitHub updates, these clients verify a signed Ed25519 manifest with an embedded public key, then check the package size and SHA-256 digest. Android also checks the APK identity and signing certificate. The Mac 0.4.0 release uses an ad hoc signature and requires manual replacement. Follow the [installation and verification steps](docs/en/quickstart.md#macos) for the first download. Keep the release signing key and Android keystore private and backed up.

iPhone and iPad use [manual installation](ios/README.en.md#ipa). Download the original unsigned IPA from the project's `ios-v` prerelease. Verify its SHA-256 digest before signing. The checksum checks file integrity and shares the release's trust boundary. Only use a signing tool you trust. Keep Apple Account credentials, verification codes and signed builds private.

## Lost device or unexpected authorization

From a trusted device, [list and revoke grants](docs/en/android.md#revoke). Check every target account and jump host separately, including active SSH connections and terminals. Rotate other exposed credentials through their providers. Keep raw diagnostics out of public posts.

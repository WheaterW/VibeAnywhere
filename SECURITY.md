# Security and access

[Home](README.en.md)

For unauthorized access, data disclosure, cross-host mix-ups, or unintended command execution, use [Report a vulnerability](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately) in the repository's Security tab. If unavailable, open an issue asking for a private contact channel. Keep the details private.

Include client, host, and CLI versions, prerequisites, minimal reproduction steps, and impact. Use synthetic data. Remove addresses, usernames, paths, conversation contents, cookies, tokens, private keys, pairing codes, and identifying log entries.

## What a connection allows

- Authorized devices on the same Linux account can change [agent commands and proxy settings](docs/en/features.md#agent-settings). Use only trusted launchers and proxies. Review these settings after revoking a device, especially on shared accounts.
- The service listens on the Linux host's loopback interface. It can read CLI history, edit files, and run commands as the target user. Use a trusted host and consider a dedicated unprivileged account. Keep the service port off the public network.
- macOS uses system OpenSSH host verification. Android checks saved host keys. Verify both the destination and any jump host. Clients check the forwarded service before using the workspace. A cached port alone grants no access.
- QR pairing uses a single-use code valid for two minutes. On a trusted LAN, compare the eight-digit code and the phone public key fingerprint. Android Keystore holds the device's private key. Manage jump-host grants separately.
- tmux jobs can outlive a tab. Trash hides agent sessions in the workspace while their original CLI history stays on disk. Hiding an agent button leaves account permissions unchanged.

## Client updates

Startup checks contact the GitHub Releases API by default. GitHub receives standard network request metadata, including the device's outbound IP. The check uses no GitHub account, SSH profiles, or conversation content. Disable it in settings. An explicitly selected Android SSH update source uses the configured host instead.

For GitHub updates, the clients verify a signed Ed25519 manifest with an embedded public key, then check the package size and SHA-256 digest. Android also checks the APK identity and signing certificate. The Mac beta uses an ad hoc signature and requires manual replacement. Follow the [installation and verification steps](docs/en/quickstart.md#macos) for the first download. Keep the release signing key and Android keystore private and backed up.

## Lost device or unexpected authorization

From a trusted device, [list and revoke grants](docs/en/android.md#revoke). Check every target account and jump host separately, including active SSH connections and terminals. Rotate other exposed credentials through their providers. Keep raw diagnostics out of public posts.

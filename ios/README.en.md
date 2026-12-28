# iPhone and iPad client

[简体中文](README.md) · [Home](../README.en.md) · [Architecture](../docs/en/architecture.md)

**For iOS and iPadOS 17 or later.** One download covers both iPhone and iPad. Look for **Anywhere** on the Home Screen. Either device can start and control agents directly on your server.

<a id="ipa"></a>
## Download and install the IPA

For the first installation, have a Mac or Windows PC, a data cable, and your own Apple Account ready. The prebuilt IPA skips Xcode and the simulator. You need to sign it on the computer before you can install it.

1. On [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases), choose the matching version. Expand **Assets** and download the file ending in `-unsigned.ipa` and its matching `SHA256SUMS` into the same folder. If no such release is listed, a public build is still pending.
2. **Verify the original file before signing.** In that folder on macOS, run `grep -- '-unsigned.ipa$' SHA256SUMS | shasum -a 256 -c -` and look for `OK`. On Windows, run `Get-FileHash .\*.ipa -Algorithm SHA256` in PowerShell and compare the digest with the entry for that filename. Stop if they differ.
3. Install [Sideloadly](https://sideloadly.io/) from its official site and follow the driver instructions. Connect and unlock the device, then tap **Trust**. Select your device in Sideloadly, drag in the IPA, enter your Apple Account, and click **Start**. Complete verification in the local signing tool. Keep your account credentials and verification codes private.
4. When prompted, turn on [Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device) in **Settings → Privacy & Security**, restart, and confirm. If the option is missing, pair the device and attempt installation first. If iOS reports an untrusted developer, verify and trust your own identity under **Settings → General → VPN & Device Management**.
5. Open **Anywhere** and [connect to a server](#connect). Try running `pwd` in a regular terminal, disconnecting, and reconnecting to the same session.

Already using [AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore)? Select the IPA under **My Apps → ＋** and use AltServer to sign and install it.

### Refresh and upgrade

[Free Personal Team profiles expire after 7 days](https://developer.apple.com/help/account/basics/about-your-developer-account/). Sign and reinstall over the existing copy with the same tool before expiry. To upgrade, download and verify the new IPA, then sign and install it the same way. Updates require manual installation.

Keep the original app, Apple Account, signing team, and **effective bundle ID after signing**. Check these when switching from Xcode as some tools change the identifier automatically. A different identity may install a separate app or lose access to the original SSH keys in Keychain. Verify the new connection before removing an old installation.

## Connect

[Install the workspace service](../docs/en/quickstart.md#manual) under your Linux account. For direct internet access the device must reach the server’s public IP and SSH port. You can also import a route with one SSH jump host.

- **Scan from Mac.** Connect both devices to the same LAN. Open the phone QR code on the Mac, scan it, and verify the host fingerprints. Tap **Request access and connect**. Compare both eight-character codes before approving on the Mac. The device can then connect independently.
- **Paste or enter details.** Select **Pair phone → Manual mode** on the Mac to copy a profile, or enter the host, port, user and trusted OpenSSH host public key. Tap the key in the toolbar, copy the workspace public key, and enroll it on the Mac. Alternatively, run the following command under the target Linux account, paste the public key on one line and press Return.

```bash
~/.vibe-anywhere/current/.venv/bin/python ~/.vibe-anywhere/current/device.py add --name iOS
```

The client accepts Ed25519 and ECDSA host keys and stops on a mismatch. Register the separate jump host key on the jump host with forwarding restricted to the target SSH port. QR approval enrolls the target account only. After removing a local profile, [revoke access](../docs/en/android.md#revoke) on the server if needed.

## Everyday use

- **Servers and tabs** — With Linux workspace 0.2.0 or later, tabs from connected SSH servers appear together in the same window. Tap a labeled tab to switch servers. Pinning and closing affect only the selected tab on its own server. Swipe or hold a server to edit it. Use the overlapping squares to switch between tabs grouped by server, pin a tab or swipe to close it. Each server has its own SSH tunnel and ephemeral web store.
- **Settings** — Use the gear to choose English or Chinese. Optional launch auto-connect restores the last server and hosts with pinned tabs. Workspace settings control font sizes and agent buttons.
- **Files** — Drag files to the destination folder to upload them. Pause a file or ZIP download and resume at the last complete chunk. Save to Files or share after completion. Cancel and start over if the source changes. Download progress lasts for the current app process. Interactive HTML uses an isolated viewer with embedded resources.
- **Controls** — Use ⌘⇧T for all tabs, ⌘⇧F for files, ⌘⌥←/→ to switch connected servers and ⌘, for settings. In narrow windows, swipe right from the left side of the chat to return to sessions. iPad supports sidebar and split layouts.

## Recovery and diagnostics

Device keys stay in the local Keychain. The app checks connections on foreground and network changes. Transient failures use exponential backoff. Host key mismatches and access denials stop the connection. Open **… → Diagnostics** to inspect startup time, health check latency and reconnect counts. Server-side tmux sessions can continue while iOS suspends networking.

Per-server snapshots include the working directory, tabs, drafts and pending receipts. They use device file protection and are excluded from backups. Snapshots over 8 MiB stay in memory. Removing a profile or changing its SSH route clears the old snapshot. Recovery checks receipts without resending. Check the terminal and history before retrying any message with an uncertain receipt.

## Build from source with Xcode

For a distributable unsigned IPA, see [Build and publish](../docs/en/build.md#ipa).

Use a Mac with Xcode supporting Swift 6.2 and the OS on your device. Device builds do not need a simulator runtime.

1. Sign in under Xcode → Settings → Apple Accounts. A free Personal Team is enough to test on your own devices.
2. Connect the unlocked device over USB and trust the Mac when prompted. Open [VibeAnywhere.xcodeproj](VibeAnywhere.xcodeproj) and wait for package resolution.
3. Select the blue project icon, then **TARGETS → VibeAnywhere → Signing & Capabilities**. Enable **Automatically manage signing** and select your **Team**. If the Bundle Identifier is taken, choose a unique one such as `com.yourname.anywhere.dev`. Keep personal signing settings out of commits.
4. Choose **VibeAnywhere** and your device in the Xcode toolbar. Click **Register Device** if offered. On the device, enable **Settings → Privacy & Security → Developer Mode**, restart and confirm. Pair with Xcode first if the switch is missing.
5. Press **⌘R** to sign, install and run. The Home Screen name is **Anywhere**. Select the other device as the run destination and repeat the pairing and installation steps.
6. Free Personal Team provisioning profiles expire **7 days** after issuance. Keep the same Team and Bundle Identifier and run again from Xcode to renew. Leave the app installed to retain its local data.

See Apple's [device setup](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices), [Developer Mode](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device) and [account limits](https://developer.apple.com/help/account/basics/about-your-developer-account/).

For UI tests, choose an installed simulator and keep the default simulator signing enabled for Keychain access. Verify QR pairing and local network access on hardware.

## Tests

From the repository root, run the following tests. Swift tests use disposable keys and a local SSH fixture. The JavaScript tests need Node.js.

```bash
cd ios
swift test
node --test Tests/bridge.test.cjs
```

On physical devices, check QR enrollment, jump hosts, unlocking and network changes, IME composition, repeated identical messages, Claude Code Goal, download resumption and iPad drag and drop in split view.

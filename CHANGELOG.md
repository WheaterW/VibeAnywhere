# Changelog

[Quickstart](docs/en/quickstart.md) · [Key features](docs/en/features.md)

## Unreleased

### 0.2.0-beta.26 · Testing

macOS build 60 · Windows x64 build 4 · Android build 37 · Linux service `0.2.0-beta.26`

- Unified the Android app name as **Anywhere** on the home screen, in system settings and inside the app. macOS and Windows keep **Vibe Anywhere**.
- Added draggable sidebar and conversation widths, saved display preferences, keyboard zoom and a compact focus mode on Mac.
- Updated the VA icons and desktop shortcut layout. Windows and macOS now package the same independently built Linux service. Updating a Linux account once makes the new service available to every client of that account.
- Windows adds persistent interface zoom, F11 focus mode, compact layouts for 720p, LAN pairing retry and a confirmation before exiting an agent session.

- Added project credits and a link to WheaterW’s GitHub profile in the desktop, mobile and web interfaces.

- Moved Usage into the iPad shortcut bar and removed browser sign-out from native clients.
- Kept touch zoom inside image, diagram and PDF previews. The workspace stays at the selected scale.
- Added a LAN pairing retry on Mac and moved manual public key entry behind a link under the code.

### iOS and iPadOS 0.1.0 · Build 3

- Updated the welcome screen and About panel to match the Home Screen name **Anywhere**.

### iOS and iPadOS 0.1.0 · Build 2

- Show tabs from all connected SSH hosts in the same window. Switch, pin and close tabs on their owning host. Update the Linux workspace to beta.26 before testing.

### iOS and iPadOS 0.1.0 · Build 1

- One unsigned IPA for iPhone and iPad running version 17 or later. Sign it locally before installation. See the [installation guide](ios/README.en.md).
- Pair by QR code from a Mac or add an SSH server manually. Switch hosts, approve actions, transfer files and use iPad split view. Reconnects check pending receipts before you decide whether to resend.
- The updated Linux workspace stores iOS pins and display preferences separately from the other platforms. On the original beta.24 service the app uses local fallback storage.
- iOS uses separate `ios-v` prerelease tags. Existing desktop, Android and Linux release versions are unchanged.

## 0.2.0-beta.24 · First public beta

macOS build 58 · Android build 34 · Linux service `0.2.0-beta.24`

- Connect to a Linux account over SSH. Use Codex, Claude Code, AGY and shell sessions across macOS and Android.
- Pair Android using a QR code or enroll the device manually. The Android launcher label is **Anywhere**.
- Configure agent commands and proxies on the server. Switch between English and Simplified Chinese.
- Keep drafts across reconnects, track queued submissions, and carry starred inputs through a fork point.
- Reuse CPython 3.10–3.14 with offline dependencies. Supported hosts can provision 3.12 if needed.
- Check GitHub Releases in the background. Downloads require confirmation and a valid signed manifest.
- See the [Windows development guide](windows/README.en.md) for contributor tasks.

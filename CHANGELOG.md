# Changelog

[Quickstart](docs/en/quickstart.md) · [Key features](docs/en/features.md)

## 0.2.1-beta.1 (local development)

macOS build 62 · Windows x64 build 7 · Android build 40 · iOS and iPadOS build 6 · Linux service `0.2.1-beta.1`

- Restore the last visible message and its offset after a workspace reload. Limit cached history in inactive tabs and checkpoint changes to iOS tabs and drafts using explicit events.
- Recover the server's Enter timestamp when the workspace closes during a send. Recheck the original request and session without typing again.
- Add local timing summaries for tunnel setup, workspace startup, server writes and scroll handling. About on iOS shows the full client version and build number.
- Closing a model or usage panel also dismisses its recognized CLI menus. Manual terminal sessions and unrelated approval prompts keep their state.
- Chat handles Codex follow-up questions and Claude Code question pages. Recall queued Claude Code messages for editing when the CLI offers it.
- Show readable Codex question replies and automation placeholders in chat. Keep raw output in Terminal.
- Adjust display sizes with minus and plus buttons. Save and restore one default at a time. Author credits appear only in About.
- Chat now groups model selection, reasoning effort and usage in panels. Other agent shortcuts are under More. Unknown CLI menus can still be handled in Terminal.
- Live replies keep updating when Codex hides its Working indicator. Markdown, tables, math and code render while the reply grows.
- Composer messages have per-request receipts. A reconnect checks the prior submission and keeps uncertain drafts for review. Idle terminal connections now have a liveness check.

## 0.2.0 · First stable release

macOS build 61 · Windows x64 build 6 · Android build 39 · iOS and iPadOS build 5 · Linux service `0.2.0`

- Android, iPhone and iPad show **Anywhere** under the Home Screen icon and **Vibe Anywhere** inside the app. If you installed Android build 38 or iOS build 4, reinstall manually to see this change.
- Added draggable sidebar and conversation widths, saved display preferences, keyboard zoom and a compact focus mode on Mac.
- Updated the VA icons and desktop shortcut layout. Windows and macOS now package the same independently built Linux service. Updating a Linux account once makes the new service available to every client of that account.
- Windows retries WebView2 startup when the profile is busy, reports unwritable storage and keeps About dialog controls visible at high DPI.
- Windows adds persistent interface zoom, F11 focus mode, compact layouts for 720p, LAN pairing retry and a confirmation before exiting an agent session.

- Added project credits and a link to WheaterW’s GitHub profile in the desktop, mobile and web interfaces.

- Moved Usage into the iPad shortcut bar and removed browser sign-out from native clients.
- Kept touch zoom inside image, diagram and PDF previews. The workspace stays at the selected scale.
- Added a LAN pairing retry on Mac and moved manual public key entry behind a link under the code.

### iPhone and iPad

- Install the same **Anywhere** IPA on iPhone and iPad running iOS or iPadOS 17 or later. [Sign it locally](ios/README.en.md#ipa) before installation.
- Pair by QR code or add a server manually. Switch between tabs across SSH hosts, approve actions and transfer files. On iPad, use split view and the Usage shortcut.
- Reconnects check pending receipts before you decide whether to resend. Install the matching Linux workspace for cross-host tabs and per-platform settings.

## 0.2.0-beta.24 · First public beta

macOS build 58 · Android build 34 · Linux service `0.2.0-beta.24`

- Connect to a Linux account over SSH. Use Codex, Claude Code, AGY and shell sessions across macOS and Android.
- Pair Android using a QR code or enroll the device manually. The Android launcher label is **Anywhere**.
- Configure agent commands and proxies on the server. Switch between English and Simplified Chinese.
- Keep drafts across reconnects, track queued submissions, and carry starred inputs through a fork point.
- Reuse CPython 3.10–3.14 with offline dependencies. Supported hosts can provision 3.12 if needed.
- Check GitHub Releases in the background. Downloads require confirmation and a valid signed manifest.
- See the [Windows development guide](windows/README.en.md) for contributor tasks.

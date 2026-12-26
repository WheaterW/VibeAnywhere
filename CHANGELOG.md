# Changelog

[Quickstart](docs/en/quickstart.md) · [Key features](docs/en/features.md)

## 0.2.1-beta.11 (local development)

macOS build 72 · Windows x64 build 13 · Android build 50 · iOS and iPadOS build 12 · Linux service `0.2.1-beta.11`

- Keep old Codex terminal replies from reappearing beneath a follow-up. Remove a stale streaming or syncing preview when conversation history catches up, while continuing to follow the current reply.

## 0.2.1-beta.10 (local development)

macOS build 71 · Windows x64 build 12 · Android build 49 · iOS and iPadOS build 11 · Linux service `0.2.1-beta.10`

- Open the Codex Goal panel to inspect the full objective, status, creation time and cumulative run time. Pause, resume, clear or replace the goal from the panel.
- Verify that the previous goal is cleared before creating a replacement, then check the new objective and timer. Opening the panel leaves the CLI mode unchanged.
- Show the remaining Codex quota and reset time in Beijing time (UTC+8). Label weekly and shorter limits separately when both apply.
- Keep mobile Chat and Terminal tabs in place, tighten the More icon and separate Esc from the other keys.
- Synchronize pixel scrolling with terminal row paints in the live view and saved history. Commit desktop input method text before a following key can clear it.

## 0.2.1-beta.9 (local development)

macOS build 70 · Windows x64 build 11 · Android build 48 · iOS and iPadOS build 10 · Linux service `0.2.1-beta.9`

- Keep saved Markdown links and tables when Codex redraws a completed reply with relative or wrapped paths.
- If the history revision is unchanged and a finished preview remains unmatched, fetch the latest page once without moving the reading position.

## 0.2.1-beta.8 (local development)

macOS build 69 · Windows x64 build 10 · Android build 47 · iOS and iPadOS build 9 · Linux service `0.2.1-beta.8`

- Read AGY's paged Models & Quota screen, including split progress bars and refresh times. Reuse open quota and model panels.
- Support the AGY Switch Model search panel with separate model and effort controls. Check each cursor movement and verify the committed footer.
- Show Codex, Claude Code and AGY side replies inside Chat. Keep Codex follow-ups together and use AGY's advertised navigation controls.

## 0.2.1-beta.7 (local development)

macOS build 68 · Windows x64 build 9 · Android build 46 · iOS and iPadOS build 8 · Linux service `0.2.1-beta.7`

- Keep the Codex activity and elapsed time below the chat during streaming. A small dot pulses unless reduced motion is enabled. Activity text stays out of replies, copied text and forks.
- Include the side chat script in the Windows offline workspace and keep the local scripts together on older supported services.
- Package all four clients together with `--all`. Check that desktop resources match the Linux service and that the IPA covers iPhone and iPad.

## 0.2.1-beta.6 (local development)

macOS build 67 · Android build 45 · Linux service `0.2.1-beta.6`

- Give the desktop tab strip a separate horizontal scrollbar track only when tabs overflow.
- Open a native /btw side question from the toolbar or composer. Keep the main draft separate and check the CLI's exit hint before sending a key.
- Read AGY quota with `agy usage --json` outside the active terminal. Recognize selected slash completions for interactive usage and model menus.
- Recognize Codex prompts with solid backgrounds. Check recent history soon after the server writes Enter and free the composer while checking the previous submission. Preserve unconfirmed text across reconnects.

## 0.2.1-beta.5 (local development)

macOS build 66 · Android build 44 · Linux service `0.2.1-beta.5`

- Use one Ctrl+C action under More in Chat and Terminal. Keep the running indicator in the chat toolbar.

## 0.2.1-beta.4 (local development)

macOS build 65 · Android build 43 · Linux service `0.2.1-beta.4`

- Recognize the Codex Advanced Reasoning menu, including Max and Ultra. Check the live cursor after a redraw before acting on a pending click.
- Show recorded usage while refreshing Codex limits. Keep the newer result if replies arrive out of order.
- Support Claude Code session-only model selection, horizontal effort controls, cost-only reports and unavailable Fast mode. Recognize grouped AGY limits and fixed effort.
- Move terminal Ctrl+C to More and hide the virtual key row in the Mac and Windows clients.

## 0.2.1-beta.3 (local development)

macOS build 64 · Android build 42 · Linux service `0.2.1-beta.3`

- Open additional models and reasoning levels in submenus. Keep the effort slider limited to actual levels and return one menu at a time.
- Tolerate partial terminal redraws and delayed responses. Check the active model, effort and prompt when reselecting the same level. Read the terminal again after a timeout without replaying input.

## 0.2.1-beta.2 (local development)

macOS build 63 · Windows build 8 (source) · Android build 41 · iOS and iPadOS build 7 · Linux service `0.2.1-beta.2`

- Give Codex chat its own terminal dimensions and join growing tables across redraws, including when the first row scrolls away. Terminal view still fits the device.
- Keep My inputs, Fast, Goal and Usage in the toolbar. Collapse labels to icons as space decreases. Show remaining limits on demand.
- Open controls above their buttons or in a bottom sheet. Codex can change model, reasoning effort and Fast during a running task when the CLI exposes the command and the prompt is empty.
- Smooth touch scrolling between terminal lines. Check for stale sockets on resume, refresh the active conversation and reuse the iOS workspace after SSH reconnects. Shorten Android tunnel checks after a network change.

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

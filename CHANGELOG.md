# Changelog

[Quickstart](docs/en/quickstart.md) · [Key features](docs/en/features.md)

## 0.4.0

macOS build 124 · Windows x64 build 42 · Android build 81 · iOS and iPadOS build 41 · Linux service `0.4.0`

- **Session bookmarks.** Mark several reading positions in a long conversation and jump back by number. Bookmarks stay with the open tab until you close it or reload the page.
- **Workspace layout.** A more compact sidebar leaves room for conversation text. The active session tab shows more of its title. Switching or pinning sessions keeps the tab strip in view. Desktop users can switch between files and side chat in the right pane. Side chat groups tool output and supports follow-ups.
- **Appearance and reading.** Light and dark themes each offer four backgrounds and six accents. Light mode defaults to Soft white. Select Light gray to keep the previous background. PDF previews preload the next page.
- **Settings.** Opening a right-hand tab keeps agent settings available in Display & input. Use the T button at the top right of a file preview for preview font size and PDF zoom.
- **Remote workspace.** Check the connected host’s version against the bundled version on macOS and Windows. Review available upgrades before reconnecting.

Release builds also support multi-agent roundtables and independent advisors in the right pane. Roundtable members speak in order before the host gives an assessment. Mentions take priority after the opening round. Release builds include additional modules such as the AI multi-agent collaboration engine. These modules are not currently open source.

## 0.3.1

macOS build 98 · Windows x64 build 37 · Android build 76 · iOS and iPadOS build 36 · Linux service `0.3.1`

Update the Linux workspace to see the new interface. Android build 76 also updates the native workspace header and system bars in dark mode.

- Slow side chats now show their status in the panel. The message clears as soon as the terminal confirms the side chat, without resending the question.
- Refreshing Usage keeps the last successful quota visible while the new check runs. The panel distinguishes reset times, successful refreshes and fallback session records.
- Dark mode uses neutral gray backgrounds for the workspace, terminals and code blocks. All six accent colors remain available.
- On Mac and Windows, the sidebar toggle sits below the SSH host switcher, beside Favorite projects or the current session title.

## 0.3.0 · Stable release

macOS build 97 · Windows x64 build 36 · Android build 75 · iOS and iPadOS build 35 · Linux service `0.3.0`

**Device testing**　Tested on macOS and Android devices. Windows and iOS / iPadOS have not yet been tested on physical devices. [Report any issues on GitHub](https://github.com/WheaterW/VibeAnywhere/issues).

### Changes since [v0.2.0](https://github.com/WheaterW/VibeAnywhere/releases/tag/v0.2.0)

- Choose Light, Dark or System default in Display & input. The workspace saves an independent accent for each scheme on this device. Six accents include classic blue and VS Code blue.
- Select models and reasoning effort in chat where supported. Search notes and star replies independently in My inputs.
- Manage Codex goals in chat and review a reminder before sending it. Refresh usage with one action and scroll long side chats independently.
- Keep running commands and tables from earlier turns out of live Codex replies. Preview desktop width changes before reflowing large messages.
- Create files and folders separately, select multiple files, download directories as ZIPs and rename or delete folders. Deletion permanently removes the folder and its contents.
- Resume the active session first on mobile. Android and iOS bundle a signed Linux workspace and verify its version after an update.

**Upgrading from 0.2.0**　Update the Linux workspace with the 0.3.0 Mac or Windows client or follow the [manual instructions](docs/en/quickstart.md#manual). Save your edits before restarting the service.

## 0.3.0-rc.5 (local release candidate)

macOS build 96 · Windows x64 build 35 · Android build 74 · iOS and iPadOS build 34 · Linux service `0.3.0-rc.5`

- Add light, dark and system appearance settings with six independent accent choices for each scheme.

## 0.3.0-rc.4 (local release candidate)

macOS build 95 · Windows x64 build 34 · Android build 73 · iOS and iPadOS build 33 · Linux service `0.3.0-rc.4`

- Preview the conversation width and both sidebar widths with moving guides on desktop. Reflow long replies, tables and formulas once on release and keep the current reading position. Press Esc to cancel.

## 0.3.0-rc.3 (local release candidate)

macOS build 94 · Windows x64 build 33 · Android build 72 · iOS and iPadOS build 32 · Linux service `0.3.0-rc.3`

- Prevent a table from a previous Codex answer appearing under a new live reply during terminal redraws and context compaction. Keep intentional repeats and long tables readable.
- Use the saved reply once a subsequent tool call confirms the paragraph has ended. Keep side chat text stable during compaction.

## 0.3.0-rc.2 (local release candidate)

macOS build 93 · Windows x64 build 32 · Android build 71 · iOS and iPadOS build 31 · Linux service `0.3.0-rc.2`

- Use a single Refresh action in Usage. Prefer live data and only type a fallback command into an idle, empty terminal. Keep the last reading when the session is busy.
- Query the installed workspace without a target version. Mobile clients compare versions locally, fall back to the old query on older hosts, and recheck the installed version after a change. Existing clients can still query the new service.
- Include the signed workspace in both mobile release candidates. RC1 workspaces can upgrade via SSH. Use the desktop installer or Linux bundle to move from 0.2.x to RC2.
- Verify the active Windows workspace version after installation.
- Separate file and folder creation, uploads, folder downloads and multi-file actions. Rename folders or confirm permanent deletion from the folder menu. Update favorite file paths on the same host.
- Keep the desktop workspace fixed when scrolling over blank areas. File trees and conversations still scroll independently.

## 0.3.0-rc.1 (local development)

macOS build 92 · Windows x64 build 31 · Android build 70 · iOS and iPadOS build 30 · Linux service `0.3.0-rc.1`

Changes since 0.2.0

- Read and manage Codex goals in chat. Draft a reminder and review it before sending. Read long side chats independently of the main thread.
- Separate command activity from live replies. Navigate long messages with the side controls and use the round button to return to the latest message.
- Reuse recent workspace data and prioritize the active conversation when returning to the foreground. Check connection status and recovery timings on mobile.
- Distinguish app and workspace versions. Android includes a signed Linux workspace. The updated release readers recognize Beta, RC and stable versions in that order for the same version number.
- Install the RC desktop client manually and use it to upgrade 0.2.x workspaces, or install the matching Linux bundle. The old paired-device command parser cannot accept RC targets.

## 0.2.1-beta.28 (local development)

macOS build 91 · Windows x64 build 30 · Android build 69 · iOS and iPadOS build 29 · Linux service `0.2.1-beta.28`

- The active Goal hint now explains how to notify the model using “Draft a reminder” and “Send”.

## 0.2.1-beta.27 (local development)

macOS build 90 · Windows x64 build 29 · Android build 68 · iOS and iPadOS build 28 · Linux service `0.2.1-beta.27`

- Android build 68 includes a signed Linux workspace for direct SSH upgrades. Show the package source and distinguish download, verification and installation failures. Round the home screen icon.
- Keep active Codex shell commands and wrapped arguments out of live replies and side chats. The background activity timer stays visible.
- On mobile, merge consecutive resume notifications, check stalled handshakes sooner and prioritize the active conversation. Show elapsed times for authorization, chat sync and terminal response.
- Reuse readers for session lists, CLI availability and Codex usage. Prewarm the recent-history reader and skip CLI help probes for direct quota calls.
- Scan historical Goal events in blocks while preserving fork boundaries and partially written lines.

## 0.2.1-beta.26 (local development)

macOS build 89 · Windows x64 build 28 · Android build 66 · iOS and iPadOS build 27 · Linux service `0.2.1-beta.26`

- Reuse a dedicated read-only worker for Codex Goal lookups. Direct socket requests skip the CLI help probe. Changes to goals still run in separate processes.
- Keep the beginning of long Codex side replies when lists scroll out of view. Recover missing text from matching terminal scrollback or the side thread when available.
- Add start and end buttons to overflowing side chats. Preserve the reading position during updates.

## 0.2.1-beta.25 (local development)

macOS build 88 · Windows x64 build 27 · Android build 65 · iOS and iPadOS build 26 · Linux service `0.2.1-beta.25`

- Reserve the full horizontal scrollbar track under session tabs in WebKit. Keep the toolbar controls aligned with the tabs and the conversation clear of the scrollbar.
- Give Parent the same hover highlight as Fork and Rename in the session list.

## 0.2.1-beta.24 (local development)

macOS build 87 · Windows x64 build 26 · Android build 64 · iOS and iPadOS build 25 · Linux service `0.2.1-beta.24`

- Use the right-hand controls to jump within long inputs and replies. Keep the separate jump to latest and remove the duplicate arrow below replies. Compact desktop session actions and show the tab scrollbar on interaction.
- Align connection status labels and colors. Check for unsaved input before manually disconnecting on desktop. Reload the Windows workspace after a service version change and keep stable Windows clients on stable releases.
- Show the app and Linux workspace versions separately on mobile. Check draft recovery before a workspace update or rollback. Hosts running 0.2.0 need a desktop or manual service upgrade first.
- Show the verified Codex goal after submission and offer an editable reminder. Reuse recent reads, merge simultaneous lookups and defer fallback CLI discovery until needed.

## 0.2.1-beta.23 (local development)

macOS build 86 · Windows x64 build 25 · Android build 63 · iOS and iPadOS build 24 · Linux service `0.2.1-beta.23`

- Put the session title, host, agent and directory in a single row with a refresh action. Refresh saved history without attaching a terminal.

## 0.2.1-beta.22 (local development)

macOS build 85 · Windows x64 build 24 · Android build 62 · iOS and iPadOS build 23 · Linux service `0.2.1-beta.22`

- Show prompt controls in Chat only when needed. Handle approvals and questions inline, or open the same session in Terminal for complex interactions. Remove the duplicate terminal preview from More.

## 0.2.1-beta.21 (local development)

macOS build 84 · Windows x64 build 23 · Android build 61 · iOS and iPadOS build 22 · Linux service `0.2.1-beta.21`

- Give message actions consistent icons. Desktop users can hover or focus to read the action, while touch users see labels and larger targets.
- Jump to the start or end of the long input or reply being read. Keep the separate shortcut to the latest message.
- Align the composer toolbar and redraw the usage gauge. In turn notes, press Enter to save or Shift + Enter for a new line.

## 0.2.1-beta.20 (local development)

macOS build 83 · Windows x64 build 22 · Android build 60 · iOS and iPadOS build 21 · Linux service `0.2.1-beta.20`

- Center the Mac SSH status, label the connection controls including Refresh, and offer one-click reconnection to the current tab’s host after disconnecting.
- Outline inactive session filters and keep them compact in the sidebar.
- Show a floating down arrow in the conversation when newer messages are below the visible area.
- Keep the focus outline inside the note editor and My inputs list. Align input and reply timestamps and stars.

## 0.2.1-beta.19 (local development)

macOS build 80 · Windows x64 build 21 · Android build 59 · iOS and iPadOS build 20 · Linux service `0.2.1-beta.19`

- Add searchable turn notes and independent reply favorites in My inputs. Distinguish input, reply and combined favorites in collapsed rows.
- Move the desktop sidebar toggle to the window controls. Keep session tabs and the exit control visible in Focus.
- Fit PDFs and images to width or height, enter a zoom percentage, and collapse the preview toolbars.
- Turn horizontal PDF pages one at a time and preserve preview zoom when the workspace layout changes.
- Keep Codex compaction notices and old reply tails out of live answers. Preserve table columns when emoji widths differ between the CLI and terminal.

## 0.2.1-beta.18 (local development)

macOS build 79 · Windows x64 build 20 · Android build 58 · iOS and iPadOS build 19 · Linux service `0.2.1-beta.18`

- Use the new white and blue VA icon on a graphite background across desktop, mobile and web.

## 0.2.1-beta.17 (local development)

macOS build 78 · Windows x64 build 19 · Android build 57 · iOS and iPadOS build 18 · Linux service `0.2.1-beta.17`

- Tap the up arrow beside Copy and Fork to return to the start of that reply, even while it is streaming.

## 0.2.1-beta.16 (local development)

macOS build 77 · Windows x64 build 18 · Android build 56 · iOS and iPadOS build 17 · Linux service `0.2.1-beta.16`

- On Android, both Back controls return from the session list to the SSH host list while keeping workspaces connected.
- Keep Codex model selection in chat. Dismiss the matching parent menu after effort confirmation, including when the user closes the panel during a redraw. Preserve unsent drafts.
- Move macOS connection actions into the title bar. Collapse the actions horizontally on Mac and Windows without resizing the workspace.
- Check the remote workspace version from Android, iPhone and iPad. After confirmation, transfer the matching signed release over SSH or restore the previous installation. Older servers need one desktop or manual upgrade to enable these commands.

## 0.2.1-beta.15 (local development)

macOS build 76 · Windows x64 build 17 · Android build 54 · iOS and iPadOS build 16 · Linux service `0.2.1-beta.15`

- Check live usage on every open. Prefer the Codex session service and AGY account CLI. Query Claude Code directly and fall back to a terminal command for missing limits only when the session is idle and input is clear.
- Identify live limits and show when an automatic check was skipped.

## 0.2.1-beta.14 (local development)

macOS build 75 · Windows x64 build 16 · Android build 53 · iOS and iPadOS build 15 · Linux service `0.2.1-beta.14`

- Show Claude Code's model cache warning before switching. Recognize other two-choice Yes/No questions without a keyboard hint when Claude displays a divider, question and selection cursor.
- Open a temporary HTML copy in the default browser on Android, iPhone and iPad after confirmation.
- Open Markdown images full screen. Use pinch gestures and visible zoom controls for images and PDFs. Route desktop Ctrl shortcuts to the open viewer before changing workspace zoom.

## 0.2.1-beta.13 (local development)

macOS build 74 · Windows x64 build 15 · Android build 52 · iOS and iPadOS build 14 · Linux service `0.2.1-beta.13`

- Recognize Claude Code's model picker on narrow terminals, including wrapped session-only shortcuts and the current model checkmark. Open Fast mode separately from model and effort selection.
- Collect all pages of an AGY CLI quota query automatically. Merge overlapping lines and refresh times across pages. Stop on stalled or unexpected screens.

## 0.2.1-beta.12 (local development)

macOS build 73 · Windows x64 build 14 · Android build 51 · iOS and iPadOS build 13 · Linux service `0.2.1-beta.12`

- Size the side panel to short questions and answers. Scroll longer replies within the panel and render Markdown in current and previous side replies.
- Recognize Codex side chat exit hints such as `^c to close`. Check the current footer again before sending the indicated shortcut.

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

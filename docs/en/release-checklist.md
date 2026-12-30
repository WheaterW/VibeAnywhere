# Release checks for 0.4.0

[简体中文](../zh-CN/release-checklist.md) · [Setup](quickstart.md) · [Features](features.md)

**Device testing**　Version 0.3.0 was tested on macOS and Android devices. Physical device testing is pending for 0.4.0 on all platforms. [Report an issue](https://github.com/WheaterW/VibeAnywhere/issues).

Use a test account and interruptible sessions for these repeatable checks. Record both versions and steps to reproduce any issue.

## Installation order

1. Check the files against the accompanying `SHA256SUMS`. The universal Mac build has an ad hoc signature. Extract the entire Windows x64 folder. Android supports installation over a copy with the same signer. Sign the shared iPhone and iPad IPA locally.
2. Use the 0.4.0 Mac or Windows client to upgrade a 0.2.0 workspace. See [manual installation](quickstart.md#manual). All devices on the same account briefly disconnect during restart.
3. Reconnect each client. On mobile, check both versions under **⋯ → Remote workspace**. The updated UI comes from the Linux workspace.

## Acceptance checks

- [ ] **Usage timestamps** Refresh and reopen Usage after a successful check. A log arriving first can update context but must leave the quota and refresh time intact. Check both timestamps in UTC+8 and the Recorded label for log-only results.
- [ ] **Sidebar and dark mode** On Mac and Windows, collapse the sidebar. Verify the toggle stays below the host switcher beside the session title. Switch schemes and check the sidebar, code blocks, terminal and Android header.

- [ ] **Appearance** Try all six accents. Choose teal in Light and violet in Dark. Switch between them, follow the system, reset one accent and check the other. Reconnect and verify the settings on other hosts on this device, including the Mac preview window.

- [ ] **Desktop resizing** Drag both edges of a long reply with tables and formulas, then the session and file dividers. Check that only guides move until release. Verify the reading position, bottom follow, Esc, keyboard shortcuts and persistence after reconnecting.

- [ ] **Table redraws** Ask Codex for a long table, then ask a question that needs only prose. Check for stale tables during tool calls, context compaction and terminal switches. Also test intentional repeats, headers scrolling off screen and long tables in side chat.

- [ ] **Files** Create a file and a folder under a temporary directory. Test upload and ZIP download with a subfolder selected and after deselecting it. Check multi-file download and exit selection. Right-click another folder or use **•••** to check conflicts, favorite paths and cancellation. Confirm recursive deletion only on disposable data.
- [ ] **Desktop scrolling** Scroll over blank space and past both ends of the file tree and chat. The workspace should stay below the host bar and each pane should scroll independently.
- [ ] **Usage** Verify one Refresh button. Repeated clicks must not duplicate a request. If live checks fail, only an idle terminal may receive the fallback command. Check that drafts, approvals and running tasks are preserved.
- [ ] **0.3.0 migration** Test Android and iOS separately with SSH access only. Verify the 0.4.0 client and 0.3.0 workspace, update, reconnect and confirm 0.4.0. Restore and confirm 0.3.0. Check that a lost reply never causes a second install.

- [ ] **Older workspaces** Before step 2, verify the rounded home icon on Android build 75. On Android and iOS check **⋯ → Remote workspace** against 0.2.1-beta.16 through beta.28 for versions and update options. Version 0.2.0 may provide no version information. After migration, check both versions, drafts and other hosts.
- [ ] **Version order** With the same base version, Beta comes before RC, rc.2 before rc.10, and stable comes last. Stable installations should skip RC offers.
- [ ] **Tool activity** Run a long Codex command. Check that the timer stays visible, that neither the main nor side chat streams the `Running …` header or wrapped arguments, and that the next reply appears.
- [ ] **Goal**　Add an objective during a running test task. Verify the text, active status and timer. Check that the hint names both “Draft a reminder” and “Send”. Draft a reminder, check that existing input is preserved, then send it manually to request a response.
- [ ] **Slow side chat** Simulate startup delays over 6.5 and 30 seconds. Check that status stays inside the panel and clears when `Side 1/1 from main thread` appears. Verify the answer, a single submission and no late Enter after an expired paste echo.
- [ ] **Side chat**　Ask Codex for a reply longer than two screens ending in a list. Verify the opening, list and ending. Scroll inside the panel, jump to both ends, switch to Terminal and follow up. Check the main scroll position and draft. Switch sessions during recovery and check that replies stay in the right thread.
- [ ] **Read latency**　Time the first open and compare with a manual refresh. Reopen Goal within three seconds for an immediate result. Reopen later to see the previous goal during verification. Refresh for the latest state. Switch sessions to check isolation. A stale panel must not overwrite a pause from another device.
- [ ] **Reading and notes**　Jump to both ends of long inputs and replies, then use the round arrow to reach the latest message. Check Copy and eligible Fork actions. Inspect star and time alignment. Enter saves a note, Shift+Enter adds a line and IME confirmation keeps editing.
- [ ] **Layout**　Check that Parent has the same hover highlight as Fork and that Delete stays on the same row. Open enough tabs to overflow. The entire scrollbar thumb should be visible while scrolling and hide after interaction without moving the chat pane. Check touch targets and long titles on mobile.
- [ ] **Mobile resume**　Leave an unsent draft on iOS and Android. Lock the screen for 10 seconds, 5 minutes and 30 minutes. Switch between Wi-Fi and cellular. Check visible history, recent messages, terminal input, other tabs and draft integrity. Record auth, chat sync and terminal timings, plus page reload counts on Android.
- [ ] **Usage and catalog**　Open Usage twice and distinguish saved and live readings. Check for new sessions after refreshing the list. Read chat history and goals during a quota request.
- [ ] **Recovery**　Disconnect the network, restore it and disconnect manually. Check orange connecting and reconnecting indicators, gray disconnected and red reconnect failures. Reconnect to the same host. Cancel a desktop disconnect and verify foreground and background drafts.
- [ ] **Upgrades**　Verify that Windows reloads after a remote upgrade. Mobile must stop before an update or rollback if edits cannot be preserved. Check desktop upgrade guidance on legacy hosts. Verify online update notifications and release signatures separately.

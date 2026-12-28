# Client roadmap

[Home](../../README.en.md) · [简体中文](../zh-CN/roadmap.md) · [Current architecture](architecture.md) · [Shipped features](features.md)

Starting from v0.2.0, we want people to handle everyday tasks in chat, then improve typing, switching sessions and recovery on phones and tablets. Version headings suggest an order of work. A checked item has passed its acceptance checks.

Keep the native clients and shared web workspace. Native code on macOS and Windows continues to manage windows, SSH and OS integration. All clients share chat rendering, Markdown, math, diagrams and the xterm.js terminal. The Linux service adapts each agent to a common set of capabilities and states.

## v0.4.0 · Session tree

- [ ] **[Session tree design and acceptance checks](session-tree.md)**. After several forks, open any branch to see its ancestors, siblings and descendants. Switch sessions while keeping the sidebar’s recent order, directory and search filters.
- [ ] **Verify relationships first.** Use parent IDs from the session catalog in the first iteration. Add “Jump to fork point” once exact turn references can be stored and verified.

## P0 · v0.3.0 starts with controls in chat

The 0.3.0 includes [chat controls](../../web/static/agent-controls.js), [message receipts](../../web/static/delivery.js) and live rich text. Local replay covers recorded Codex menus and a synthetic reply. Live Claude Code and AGY menus, network changes and device handoffs still need validation.

Run `workspaceTimingStats()` in the workspace console to see median and P95 milliseconds for up to 100 recent samples per category. Native clients measure SSH tunnel setup through workspace authentication. Workspace timing begins at navigation, terminal timing at WebSocket creation and submission timing at send. The server measures paste and Enter separately. Stream rendering covers text detection through DOM update. Scroll timing covers the event handler only. Each phase uses its own monotonic clock. Samples stay in page memory.

**Proposed chat toolbar** (illustrative values)

```text
[Chat | Terminal]   [Current model · High ▾]   [My inputs] [Fast] [Goal] [Usage]   [⋯]
[Message…                                                    ] [Send]
```

Open a popover on desktop and a bottom sheet on phones. Shorten labels on narrow screens so model and usage stay accessible without horizontal scrolling. Keep terminal keys available in regular shell sessions.

- [ ] **Start with read-only queries.** Start with Codex and verify each capability separately for Claude Code and AGY. Show the active session’s actual model and reasoning effort. Open usage details to see each limit window, reset time, last refresh and a manual refresh action. Separate account limits from context usage. Label consumption alone as “Usage”. Show “Unavailable” for missing data and never guess the percentage left.
- [ ] **Add model switching.** Get available options for the connected server and account. Group model, reasoning effort and Fast mode where supported. Explain whether changes affect the active session, the next turn or new sessions. Read back the effective state before updating the label. Mark new-session defaults separately and never restart a task silently.
- [ ] **Reduce toolbar clutter.** Keep My inputs, Fast, Goal and Usage visible. Put Fork in the overflow menu. Show previous and next only while browsing inputs, and jump to latest only when away from the bottom. Keep Stop accessible while a task runs. Keep approvals and unresolved receipts visible.

### Integration and acceptance checks

Prefer structured interfaces that can inspect the active session. Use the [Codex Goal adapter](../../web/worker.py) as a reference. Test each CLI version, login method and custom launcher separately. Distinguish read access, write access and terminal-only operations per capability. Offer an explicit “Open in terminal” action when confirmation is unreliable. Opening a panel must never inject commands, arrows or Enter into a live terminal.

Test all three agents while idle, running, awaiting approval and recovering from disconnection. Where direct controls are supported, complete queries and changes without leaving chat. Use the [two-host fixture](../examples/workspaces.json) with identical session IDs and discard late results after a host or account switch. Test both languages and narrow screens. Canceling, timing out or tapping twice must produce no extra messages.

## P1 · Reliability work alongside v0.3.0

The 0.3.0 includes P1 receipt reconciliation, per-session reading positions, iOS state events and stage timings. Automated checks cover identical submissions, lost receipts, switching connections and page reloads in four layouts. Network changes and handoff between physical devices still need validation.

- [ ] **Locate delays.** Record SSH setup, workspace readiness, Send, server receipt, terminal write, CLI confirmation and the first visible running indicator. Compare median and P95 by stage. Calculate intervals on a common clock and exclude message bodies, keys and tokens from diagnostics.
- [ ] **Improve receipts.** Give each intentional send a distinct ID. Deduplicate by ID within an account and session on the server. Distinguish pending, received by server, queued by agent, submitted, running and unknown. Require evidence for each transition. On reconnect, check receipts first. Preserve uncertain drafts without replaying them. Test identical consecutive messages, lost receipts and switching devices during submission.
- [ ] **Improve recovery and scrolling.** Use explicit events for tabs, drafts and receipts, gradually replacing DOM observation in the [iOS bridge](../../ios/App/WorkspaceBridge.js). Measure memory across hosts and scrolling performance in long chats. After network changes, backgrounding or WebView eviction, verify drafts and reading positions stay with their original sessions.

## v0.4.0 prioritizes mobile interactions

- [ ] Pilot a native composer and keyboard toolbar using the shared send path. Test Enter during Chinese text composition, multiline paste, hardware keyboards and scroll position when dismissing the keyboard.
- [ ] Introduce native host and session switching, back gestures, file selection, sharing, saving, and image and PDF previews one component at a time. Improve split view and drag and drop on iPad. After each change, check that desktop and mobile can still resume the same session.

## When to consider a native chat list

Prototype a virtualized native list only if measurements still identify shared rendering as the bottleneck. Compare first paint, dropped frames and peak memory on the same device and long conversation. Check code copying, tables, math, streaming and scroll restoration. Expand the pilot only if it shows clear gains and retains these features. Keep xterm.js for the terminal.

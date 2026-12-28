# Session tree

[Client roadmap](roadmap.md) · [简体中文](../zh-CN/session-tree.md) · [Current session actions](features.md)

**Status**　Proposed for 0.4.0. This design builds on `0.2.1-beta.22` and has not shipped.

After several forks, people may remember how their work branched more easily than they remember every session title. Starting from any session, the tree should show where it came from, which branches share its parent, and what work followed.

## Finding another branch

Imagine reading “Check figures” and wanting to revisit a parallel effort, “Reproduce experiments”. Today, selecting the parent action puts the parent ID into the sidebar search, selects all agent types and clears the directory. Search also matches parent IDs, so results can include the parent and several children in recent activity order. Going up another level takes another search.

Keep the sidebar in recent activity order and open a collapsible tree on demand. This example starts from “Check figures” and uses fictional names.

```text
Session tree                                    Close
Example project · Codex                    5 sessions

▾ Research plan
  ├─ ▾ Paper draft
  │    ├─ Check figures                     Current
  │    └─ Revise text                       Yesterday
  └─ Reproduce experiments                  Terminal running
```

“Check figures” came from “Paper draft”. “Reproduce experiments” and “Paper draft” both came from “Research plan”. Select “Reproduce experiments” directly without opening either ancestor.

## First iteration

1. **Entry points.** Replace the parent action on session cards with “Session tree”. Show it for sessions with a recorded parent or known children, including roots. Offer the same action in the current chat’s More menu when applicable. Use a popover on desktop and a bottom sheet on phones.
2. **Initial view.** Follow parent IDs up to the highest known ancestor and show only that group. Expand the path to the selected session and reveal its immediate children. Scroll the selection into view. If opened from a different card, distinguish the selected row from the active chat marked “Current”.
3. **Rows.** Show the title and status or last update. Show the number of direct children on collapsed rows. Order siblings by most recent update, using the ID to break ties. Disambiguate identical titles with a directory or short ID. Allow inspection of truncated titles and cap indentation on narrow screens.
4. **Navigation.** Select a disclosure arrow to expand or collapse. Select a title to reuse an open tab or view history first. Connecting a terminal or resuming a task requires an explicit action. Preserve the sidebar query, directory, filters, scroll position, drafts and reading positions. Support keyboard navigation, expansion, selection and Escape to dismiss.
5. **Scope.** Build the tree from all sessions visible to the current connection. Sidebar filters affect the entry list. Show paths for related sessions outside the selected directory. Keep rename, delete and Fork in their existing locations.

## Feasibility and data boundaries

The [worker](../../web/worker.py) already collects parent IDs. The [server](../../web/server.py) merges the index and details, filters trash and applies custom titles in `/api/catalog`. The [shared workspace](../../web/static/app.js) can index those relationships before filtering the list. The first iteration needs no new endpoint or per-session transcript reads.

| Source | Evidence | Handling |
| --- | --- | --- |
| Workspace Fork | When the child ID is known, `forks.jsonl` records the agent kind, child ID and parent ID | Merge with the same session from the native catalog |
| Codex | `forked_from_id` or the source thread in `history_base` | Respect existing exclusions for subagents and side chats |
| Claude Code | `forkedFrom` or `forkedFromSessionId` | Skip sidechain entries and allow details to arrive later |
| AGY | `parent_conversation_id` for top-level sessions | Link a native `/fork` only when a parent ID is available |

**Check catalog merging first.** A parent ID recorded by the workspace can arrive before native details. Currently `merge_catalog` overwrites the index whenever details contain a `parent` field, and Claude Code details can contain an empty string. Test that empty details preserve a valid indexed parent. If two valid IDs disagree, flag the conflict during the server merge, while both values are still available.

- **Identity and refresh.** Isolate connection profiles and accounts. Within a host, key nodes by agent kind and stable session ID. Build node and child indexes in one pass. Merge history, live and open-tab representations. Exclude shells and temporary terminals without stable IDs. Preserve focus and expansion by ID across refreshes. Discard stale responses after a host or account change.
- **Incomplete data.** Link only explicit parent IDs. If a referenced parent is unavailable, use a disabled “Parent unavailable” row. Keep visible descendants and omit hidden titles. Reconnect the branch when details arrive or the parent returns from Trash. Stop at a missing parent ID. Break self-links, cycles and detectable conflicting links, retain accessible nodes and mark the affected relationships as unverified.
- **Exact fork points are a follow-up.** The existing `forks.jsonl` has no turn reference. The temporary `after` value used for favorite inheritance depends on input favorites and is removed after matching. A future version could save the parent input anchor separately after a successful turn-specific fork. Verify access to the parent and anchor before offering “Jump to fork point”. Show only the relationship for older forks without reliable evidence. Never infer a turn from similar text or timestamps.

## Acceptance checks

- [ ] Open the five-session example from the root, parent and leaf. Identify siblings and navigate directly from “Check figures” to “Reproduce experiments”.
- [ ] Test identical titles, different directories and a filter showing only one leaf. Opening and closing the tree preserves sidebar state and sends no messages, starts no terminals and resumes no tasks.
- [ ] Cover workspace and native forks, nested forks, delayed catalog details, renaming, trashing and restoring a parent. Check for duplicates after refresh and verify that drafts and reading positions stay with their sessions.
- [ ] Use the [two-host fixture](../examples/workspaces.json) and identical IDs across accounts and agents. Check isolation and ensure traversal terminates on missing parents, self-links and cycles.
- [ ] Check both languages, long titles, keyboard and touch on desktop and at 320 pixels wide. Test wide and deep trees. Render only expanded rows and verify that opening the tree triggers no per-session history requests.

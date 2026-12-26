# Key features

[Home](../../README.en.md) · [简体中文](../zh-CN/features.md) · [Quickstart](quickstart.md)

## Control coding agents on your server

Vibe Anywhere works much like VS Code Remote - SSH. You provide the Linux server and sign in to Codex, Claude Code, or AGY under your own account there. You can control those agents over SSH from your computer, phone, or tablet.

| On your device | On the server |
| --- | --- |
| Choose a project and start an agent | The CLI starts in the selected directory with the remote account’s environment and permissions |
| Send instructions and approve actions | The agent edits files and runs commands on the server. You can review diffs and terminal output on your device |
| Disconnect your computer and connect your phone to the same account | The phone reattaches to the server’s tmux session. Running tasks can continue with your computer offline |

Direct access over the internet requires SSH login through the server’s public IP address and SSH port. An SSH jump host can also provide access to a private server. See the [connection test](quickstart.md#linux).

## Resume a task

1. **Choose a project.** Select **Working directory** and star the folder. **Include subfolders** includes subprojects. **All directories** clears the directory filter.
2. **Find a session.** Search by title, path, ID, or input. The All and Codex filters also search Codex input history. In **My inputs**, select a prompt or expand it to jump to individual replies.
3. **Pin a tab.** Pinned tabs come first and reopen when possible on reconnect. Tabs show their source hosts. Add a host with `⌘T` on Mac or tap the host name on Android. On [iPhone and iPad](../../ios/README.en.md#everyday-use), use the overlapping squares to switch tabs. iPad also supports split view and file drag and drop.
4. **Inspect execution.** **Chat** renders Markdown, tables, math, and code. **Terminal** shows the CLI screen, including diffs, tool output, and approval prompts. Both views refer to the same session.
5. **Branch from a specific turn.** In **Chat**, select **Fork** below the reply. The new session keeps stars in **My inputs** through that turn. Adding or removing a star later affects only that session. For branches created in a CLI, matching stars requires a known parent and shared history.

<a id="agents"></a>
## CLI support and Goal

| CLI | Goal controls | Other shortcuts |
| --- | --- | --- |
| Codex | Set, pause, resume, or clear a goal via app-server | Model, reasoning effort, usage, Fast, history forks |
| Claude Code | Submit native `/goal` or clear with `/goal clear` | Model, reasoning effort, usage, Fast, history forks |
| AGY | No dedicated Goal button | Model, reasoning effort, usage, native `/fork` |

**Chat toolbar in development builds** (unreleased)

- Codex activity and elapsed time stay below the conversation while text streams. The status clears when the task ends and stays out of copied replies and forks.

- Click the model name to see the available choices. In Codex, adjust the reasoning slider and confirm. Open **More models** or **More reasoning levels** when available and use **Back** to return one level. Codex accepts model and Fast changes during a task when supported. The CLI determines when they take effect.
- If confirmation is delayed, **Read terminal again** checks the current screen without resending your selection. Check Terminal for pending approvals, drafts and unknown menus.
- When Codex offers advanced reasoning, open **More reasoning levels** to see Max and Ultra. Claude Code uses the session-only model selection when available.
- **Usage** shows available account limits, reset times and recent context usage separately. Codex reads recent records while checking the service that owns the session. The panel labels historical values. AGY first runs `agy usage --json` outside your terminal. If unavailable, use **Query CLI** to send `/usage` in the session.
- If AGY already shows quota, **Usage** reads the visible group's weekly and five-hour balances and refresh times. Choose **Read next page** to collect more groups. To switch models, select a model, adjust the available effort level and confirm the selection.
- Open **Side chat** or type `/btw` followed by your question. Codex, Claude Code and AGY show a separate side panel below the conversation and preserve the main draft. Codex supports follow-ups. AGY can expand and switch between questions when the CLI offers these keys. **Return to main chat** uses the exit key shown by the CLI. The panel mirrors visible terminal content. Check Terminal for longer replies.
- In Chat and Terminal, choose **••• → Interrupt current task (Ctrl+C)** to send Ctrl+C to the active session. **Respond to prompt** shows a terminal preview and keys for selecting, confirming or canceling a choice. Mac and Windows clients hide the virtual key row by default. Phones and tablets keep it visible.
- My inputs, Fast, Goal and Usage stay in the toolbar when available. Labels collapse to icons on smaller screens. Controls open above the button or at the bottom of a phone. Find Fork under **•••**. Codex chat uses independent terminal dimensions and joins table rows across redraws until the transcript arrives.
- Viewing usage information sends no keystrokes. After you explicitly open a CLI menu, closing the panel dismisses only recognized menus opened by that panel. Choose **Open terminal** to keep the menu open.
- For a queued Codex question, click **Answer questions**, select an option and confirm. Claude Code supports single choice, multiple choice and answer review. When offered, **Edit queued messages** recalls the queue into the CLI. Edit the text, insert it, check the prompt and press Enter to send. Claude Code may combine several messages. Use **Prompt controls** if the full text cannot be verified.
- Chat shows readable Codex question replies and inert automation placeholders. Terminal retains the original output.

Availability depends on the remote CLI version, login state, and account. **Display & input → Visible agents** lets you hide individual launch and filter buttons. Existing sessions remain available under **All**.

In Codex Chat, open **Goal** or send `/goal` alone in the workspace composer to see the full objective, status, creation time and cumulative run time. Refresh to read the latest timer. Pausing and resuming preserve elapsed time. Submitting a replacement or sending `/goal new objective` clears any existing goal, checks that it is gone, then creates the new goal and verifies the timer. Clearing from the panel requires confirmation. If the old goal was cleared but the replacement could not be verified, refresh before resubmitting the saved draft.

**Usage** shows the remaining percentage and reset time in Beijing time (UTC+8). Simultaneous limits have separate labels. Relative reset times reported by the CLI retain their original wording.

For example, select Goal and enter “Fix the pagination test, run it, and explain the result.” In Claude Code, resolve pending approvals and clear the terminal input first. The workspace checks the full command echo before sending Enter. If confirmation fails, inspect the terminal input. The goal text is retained. Check the CLI response to confirm activation.

**Display defaults**

In **Display & input**, use − and + or pick a size from the list. Click **Set default** to save only that font size, width or PDF zoom. Click ↺ to restore it. Select and save the first list item to follow the inherited size again.

<a id="agent-settings"></a>
## Configure agents on the server

Connect to the server and open **Display & input → Agent settings · Proxy and launch commands**. Use the workspace settings icon on desktop or the **⋯** menu on Android. Check the host name, then select **Save to server**. The Linux account stores its settings in `~/.vibe-anywhere/state/agent-settings.json`. Reopen the panel on another device to read the latest values.

### Network proxy

| Mode | Behavior for newly started agents |
| --- | --- |
| Use server environment (default) | Default. Use the server environment or launch function |
| Set HTTP proxy manually | Enter the IP address and port. The workspace sets both cases of `HTTP_PROXY` and `HTTPS_PROXY`, keeps existing exclusions, and adds loopback addresses |
| Clear proxy variables | Clear both cases of `HTTP_PROXY`, `HTTPS_PROXY`, and `ALL_PROXY` before launch. The CLI or a wrapper can still set its own proxy |

If the HTTP proxy runs at `127.0.0.1:7890` on the server, enter `127.0.0.1` and `7890` in the two fields. Loopback refers to the **Linux server**. Start the proxy there first and keep its port private. Only programs that honor these environment variables will use them. Regular shells, SSH connections, and system-wide settings stay unchanged.

### Advanced settings · Launch commands

Under **Advanced · Launch commands**, enter an executable name or interactive Bash function for each agent. Blank fields default to `codex`, `claude`, and `agy`. If the account sets `VIBE_ANYWHERE_CODEX`, `VIBE_ANYWHERE_CLAUDE`, or `VIBE_ANYWHERE_AGY`, a blank field inherits that override. The server checks that each name exists before saving.

For example, define this function in `~/.bashrc` on the server and enter `my_codex` in the Codex field. The workspace adds arguments such as the working directory and session ID. Pass them through with `"$@"`.

```bash
my_codex() {
    export HTTP_PROXY=http://127.0.0.1:7890
    export HTTPS_PROXY="$HTTP_PROXY"
    command codex "$@"
}
```

If you already have a wrapper, enter its name and choose **Use server environment (default)** to avoid configuring the proxy twice. Each field accepts one name. Put multi-step setup in the function.

**When changes take effect.** New agent processes and their children pick up the settings. Reconnecting reattaches to the original process. Start a new session to verify changes. Running agents, shared Codex services, and background jobs retain their original environment. A custom Codex command or explicit proxy mode favors launching a new session in its own environment. Some Codex versions need a shared service for Goal. If a writer conflict occurs, check which process owns the session.

## Did my message go through?

| UI label | Meaning | What to do |
| --- | --- | --- |
| Sending | Writing to the terminal | Wait for the write to finish |
| Awaiting receipt | Enter was sent, awaiting evidence from the CLI | Hold off on resending |
| Queued | The agent queued your input | Check the queue in Terminal |
| Submitted | The input appears in conversation history | Follow the reply |
| Unconfirmed. Check Terminal | The workspace cannot verify receipt yet | Check Terminal and history before retrying |

After the server writes Enter, you can start drafting the next message. Send stays disabled while the previous submission is pending. **Stop waiting** restores the original to an empty composer or keeps it under **View unconfirmed input** alongside your new draft. Reconnecting does not resend it.

Development builds also distinguish server receipt, paste and Enter for ordinary messages. The workspace checks terminal echoes or history before marking them queued or submitted. The service retains request IDs per session in memory for up to 15 minutes. Reconnecting only checks status. Check for text already in the CLI input before pasting again.

The test build restores drafts and reading positions by host, agent and session after a workspace reload. It verifies the message ID before restoring a position in a transcript that may have changed. iOS saves checkpoints when tabs, drafts, receipts or reading positions change. Drafts stay on the original device.

## Files and reports

- Open absolute or relative paths in the file panel. Check **Default file host** and the path before opening a cross-host link.
- Drag folders onto the desktop client to upload them, or download a directory as a ZIP. Review hidden files before sharing archives.
- Edit Markdown beside its preview. If the remote file changed, copy your edits before resolving the conflict.
- Preview HTML and HTM files up to 32 MiB. Static mode disables scripts by default. Use offline interactive preview only for trusted reports. Its 32 MiB limit includes embedded assets.
- For larger reports on Mac, select **Open in browser ↗** in the preview window and confirm. The client downloads a temporary copy of the HTML file over SSH and opens it in your default browser. Scripts can run and access the network. Images and scripts stored in adjacent files may be missing. On a phone, download the original file.
- PDFs support scrolling, swiping, zoom, and page navigation.

## Disconnect, exit, or delete

| Action | Effect |
| --- | --- |
| Close a tab or disconnect SSH | Remote tmux processes normally continue. Reattach later |
| Exit a session or run `exit` in a regular shell | Requests termination of that CLI or shell |
| Delete an agent session | One confirmation moves it to **Trash**. You can restore it. Native CLI history stays on disk |
| Delete a terminal | Running jobs may stop. Check processes and unsaved work first |

Try **Check and recover** first. On reload the app tries to restore tabs, drafts, and preview positions from memory. The snapshot excludes pending uploads and unsent terminal keystrokes. Android caps it at 524,288 UTF-16 code units. On iPhone and iPad, snapshots larger than 8 MiB stay in memory only. Save files before disconnecting, switching hosts, upgrading, or quitting.

Cross-host tabs show connected hosts only. You can pin up to 40 tabs per host.

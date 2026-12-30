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
5. **Branch from a specific turn.** In **Chat**, select **Fork** below the reply. The new session copies input stars and notes through that turn, including notes on unstarred inputs. Later edits affect only the session you edit. Reply stars stay in the original session. For CLI branches, matching stars and notes requires a known parent and shared history.

Use the right-hand up and down controls to jump to the start or end of a long input or reply. The round arrow jumps to the latest message. Each reply offers Copy and, where available, Fork. On desktop, scroll, hover or focus a tab with the keyboard to reveal the horizontal scrollbar. Hover over compact sidebar icons for labels.

<a id="agents"></a>
### Returning to the app on mobile

The workspace checks your login and keeps the visible conversation in place. For a loaded Codex chat it requests recent messages first and checks the full history in the background. A replacement SSH tunnel reconnects the terminals.

Open Connection details on Android or Diagnostics on iOS to see the last auth check, chat sync and terminal response times. Each measurement starts when the page begins resuming. Do not add the times together. Stages without a response are omitted. On Android you can also check page reloads. On iOS, review SSH reconnects and terminal recoveries.

## CLI support and Goal

| CLI | Goal controls | Other shortcuts |
| --- | --- | --- |
| Codex | Set, pause, resume, or clear a goal via app-server | Model, reasoning effort, usage, Fast, history forks |
| Claude Code | Submit native `/goal` or clear with `/goal clear` | Model, reasoning effort, usage, Fast, history forks |
| AGY | No dedicated Goal button | Model, reasoning effort, usage, native `/fork` |

**Chat toolbar in the 0.3.0**

- Codex activity and elapsed time stay below the conversation while text streams. The status clears when the task ends and stays out of copied replies and forks.

- Click the model name to choose a model or adjust effort. In Claude Code, the lightning button opens Fast mode separately. If the CLI warns about reloading conversation history, check the target model and confirm or go back. In Codex, adjust the reasoning slider and confirm. Open **More models** or **More reasoning levels** when available and use **Back** to return one level. Codex accepts model and Fast changes during a task when supported. The CLI determines when they take effect.
- If confirmation is delayed, **Read terminal again** checks the current screen without resending your selection. Check Terminal for pending approvals, drafts and unknown menus.
- When Codex offers advanced reasoning, open **More reasoning levels** to see Max and Ultra. Claude Code uses the session-only model selection when available.
- Opening **Usage** and pressing **Refresh** run the same check. The button is disabled during the request. Claude Code checks `/usage`. Codex queries the current session service and AGY runs `agy usage --json`. If live balances are unavailable, the workspace tries `/status` for Codex or `/usage` for AGY in an idle terminal. Previous records are labeled separately.
- When AGY displays `/usage` in the terminal, the workbench automatically reads through the last page and combines each group's weekly and five-hour balances and refresh times. If you opened the quota screen manually or paging stalls, choose **Read next page** to continue. To switch models, select a model, adjust the available effort level and confirm the selection.
- Open **Side chat** or type `/btw` followed by your question. Side chat opens in a right-hand tab on desktop and below the conversation on phones. Your main draft stays in place. Expand grouped tool calls to see their output. Side replies and follow-up history support Markdown. Scroll within the panel to read longer replies. Codex supports follow-ups. AGY can expand and switch between questions when the CLI offers these keys. **Return to main chat** uses the exit key shown by the CLI. Use the header arrows to jump to the start or end when the panel overflows. Codex keeps earlier text and checks terminal scrollback or the matching side thread for missing sections. If neither source contains the beginning, the panel can only show the available text.
- In Chat and Terminal, choose **••• → Interrupt current task (Ctrl+C)** to send Ctrl+C to the active session. Handle approvals and questions directly in Chat. For more complex requests, choose **Handle in Terminal** to open the same session. The prompt disappears from Chat when resolved. Mac and Windows clients hide the virtual key row by default. Phones and tablets keep it visible.
- In **My inputs**, star a prompt or expand it to star individual replies. A gold outline marks a favorite input. A gold fill means at least one reply is a favorite. Both can appear together. **Favorites** shows turns with either type of star.
- Select the note icon beside a star to add a searchable note for the turn. Clear the text and choose **Delete note** to remove it. Notes and stars stay on the connected server and are never sent to the model.
- **Session bookmarks.** Click the bookmark with a plus sign on the right of the conversation to mark your reading position. Add several marks, click a number to jump back or click × to remove one. Bookmarks survive tab switches and clear when you close the tab or reload the page. To keep a reply longer, star it in **My inputs**.
- My inputs, Fast, Goal and Usage stay in the toolbar when available. Labels collapse to icons on smaller screens. Controls open above the button or at the bottom of a phone. Find Fork under **•••**. Codex chat uses independent terminal dimensions and joins table rows across redraws until the transcript arrives.
- Automatic commands are skipped during a task, while waiting for approval or when input is pending. Reopen **Usage** or choose **Refresh** once the session is idle. Closing the panel dismisses only recognized menus it opened. Choose **Open terminal** to keep the menu open.
- For a queued Codex question, click **Answer questions**, select an option and confirm. Claude Code supports single choice, multiple choice and answer review. When offered, **Edit queued messages** recalls the queue into the CLI. Edit the text, insert it, then check the prompt in Terminal and press Enter to send. Claude Code may combine several messages. If the app cannot verify the full text, it opens Terminal directly.
- Chat shows readable Codex question replies and inert automation placeholders. Terminal retains the original output.

Availability depends on the remote CLI version, login state, and account. **Display & input → Visible agents** lets you hide individual launch and filter buttons. Existing sessions remain available under **All**.

In Codex Chat, open **Goal** or send `/goal` alone in the workspace composer to see the full objective, status, creation time and cumulative run time. Refresh to read the latest timer. Pausing and resuming preserve elapsed time. Submitting a replacement or sending `/goal new objective` clears any existing goal, checks that it is gone, then creates the new goal and verifies the timer. Clearing from the panel requires confirmation. If the old goal was cleared but the replacement could not be verified, refresh before resubmitting the saved draft.

**Adding a goal during a task**　The workspace checks the saved objective and status with Codex. Active confirms activation. A command may still be running, and there is no model read receipt. To request an acknowledgment, select **Draft a reminder**, review the goal and reminder in the composer, then choose **Send**. Existing drafts are preserved.

Reopening Goal in the same session within three seconds reuses the last result. Later opens show the previous goal while checking for changes. Select **Refresh** for a live check.

**Usage** shows the remaining percentage, reset time and last successful refresh time. Both times use Beijing time (UTC+8). The previous result stays visible during a refresh. If the live check fails and only a session log is available, its timestamp is labeled **Recorded**. Simultaneous limits have separate labels. Relative reset times reported by the CLI retain their original wording.

For example, select Goal and enter “Fix the pagination test, run it, and explain the result.” In Claude Code, resolve pending approvals and clear the terminal input first. The workspace checks the full command echo before sending Enter. If confirmation fails, inspect the terminal input. The goal text is retained. Check the CLI response to confirm activation.

**Workspace appearance**

Open **Display & input → Appearance** to select Light, Dark or System default. Light starts with classic blue and Dark with VS Code blue. Each remembers its own accent on this device. Choose classic blue, VS Code blue, teal, violet, rose or amber. Light backgrounds include White, Soft white (default), Light gray (previous background) and Ivory. Dark offers Graphite, Ash (default), Mist and Warm. System default remembers each scheme’s background and accent separately. **Reset color** only resets the current accent. Documents keep their original colors.

With a session open on Mac or Windows, click the icon to the left of **Favorite projects** to hide the sidebar. Click the same icon beside the session title to bring it back. If session details are hidden, look for the icon at the left end of the tab strip.

**Display defaults**

Use **Display & input** at the bottom left to change appearance, agent settings, default font size and options for the current view. Agent settings remain available with the right pane open. Use the **T** button at the top right of a file preview for preview font size and PDF zoom.

Use − and + or pick a value from the list. Click **Set default** to save just that value. Click ↺ to restore it. Select and save the first list item to follow the inherited size again.

On desktop, drag either edge of the conversation or the session or file divider. Guides in the current accent color preview the new width. Release to apply it or press Esc to cancel.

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

The 0.3.0 also distinguishes server receipt, paste and Enter for ordinary messages. The workspace checks terminal echoes or history before marking them queued or submitted. The service retains request IDs per session in memory for up to 15 minutes. Reconnecting only checks status. Check for text already in the CLI input before pasting again.

The 0.3.0 restores drafts and reading positions by host, agent and session after a workspace reload. It verifies the message ID before restoring a position in a transcript that may have changed. iOS saves checkpoints when tabs, drafts, receipts or reading positions change. Drafts stay on the original device.

## Files and reports

- **New file** creates Markdown. **New folder** creates a directory. **Upload folder** selects a local folder on supported devices. **Download folder** packs the remote directory.
- Select a folder in the tree to target it. **Deselect** returns creation, uploads and folder downloads to the breadcrumb path. Select multiple files to download them together or delete them.
- Right-click a folder or select it and open **•••** to copy its path, rename it or delete it. Check the host and full path before confirming permanent deletion of all contents, including subfolders and hidden files. Renaming updates favorites on that host.
- Open absolute or relative paths in the file panel. Check **Default file host** and the path before opening a cross-host link.
- Drag folders onto the desktop client to upload them, or download a directory as a ZIP. Review hidden files before sharing archives.
- Edit Markdown beside its preview. If the remote file changed, copy your edits before resolving the conflict.
- Preview HTML and HTM files up to 32 MiB. Static mode disables scripts by default. Use offline interactive preview only for trusted reports. Its 32 MiB limit includes embedded assets.
- On Android, iPhone and iPad, choose **Open in browser ↗** to open a temporary HTML copy up to 32 MiB. Only open trusted files because scripts can access the network. The link works once. Reopen from the workspace to reload.
- For larger reports on Mac, select **Open in browser ↗** in the preview window and confirm. The client downloads a temporary copy of the HTML file over SSH and opens it in your default browser. Scripts can run and access the network. Images and scripts stored in adjacent files may be missing. On a phone, download the original file.
- Tap a Markdown image for full-screen viewing and drag to pan. Pinch or use − / + to zoom images and PDFs. On desktop, Ctrl with plus or minus zooms the current preview. Ctrl+0 fits the image or resets the PDF to 100%. Close the preview to zoom the workspace again. PDFs also support scrolling, swiping and page navigation.
- Select the zoom percentage to enter a value. Press Enter or click elsewhere to apply it, or press Esc to cancel. The toolbar also lets you fit the width or height and reset to 100%. After hiding the toolbar, use the top-right button or Esc to restore it. A separate preview keeps its zoom when you toggle full screen in a session.

## Disconnect, exit, or delete

The circular arrow beside the session title refreshes saved history or a connected chat while keeping your reading position. In Terminal or after a connection loss, it reconnects the terminal. Hover to see which action is available. To close the view, use × on the tab. On a phone with one session open, return to the session list to find its tab.

| Action | Effect |
| --- | --- |
| Close a tab or disconnect SSH | Remote tmux processes normally continue. Reattach later |
| Exit a session or run `exit` in a regular shell | Requests termination of that CLI or shell |
| Delete an agent session | One confirmation moves it to **Trash**. You can restore it. Native CLI history stays on disk |
| Delete a terminal | Running jobs may stop. Check processes and unsaved work first |

Try **Check and recover** first. On reload the app tries to restore tabs, drafts, and preview positions from memory. The snapshot excludes pending uploads and unsent terminal keystrokes. Android caps it at 524,288 UTF-16 code units. On iPhone and iPad, snapshots larger than 8 MiB stay in memory only. Save files before disconnecting, switching hosts, upgrading, or quitting.

Cross-host tabs show connected hosts only. You can pin up to 40 tabs per host.

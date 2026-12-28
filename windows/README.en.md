# Vibe Anywhere · Windows x64

[简体中文](README.md) · [Project](https://github.com/WheaterW/VibeAnywhere) · [Linux setup](https://github.com/WheaterW/VibeAnywhere/blob/master/docs/en/quickstart.md#manual)

Extract the entire ZIP and launch windows/VibeAnywhere.exe. Keep the config, DLLs, static and remote directories beside it. The Windows executable is unsigned. Find published builds on [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases).

Launching from a low-integrity directory can prevent WebView2 from writing local data. If you see a write permission error, use File Explorer to extract the original ZIP again in Downloads and run the newly extracted app. You can keep your settings and run as a standard user.

Requires Windows 10/11 x64, .NET Framework 4.8, Windows OpenSSH Client and the WebView2 Evergreen Runtime.

## Connect

- Open the upper-left menu and choose Offline demo to browse two fictional histories in the real workspace. No live commands, files or models are available in demo mode.
- In PowerShell, replace dev-linux with your alias or user@host. Run `ssh dev-linux` and verify the fingerprint through a trusted channel. Set up a key or ssh-agent so `ssh -o BatchMode=yes dev-linux true` works.
- Choose SSH Hosts. Empty ports use OpenSSH settings and automatic service detection. The client runs the bundled bootstrap.py status probe over SSH. For eligible older versions, choose Update and connect, Keep current version, or Cancel. Startup groups updates into one prompt and applies approved updates one host at a time. An update briefly restarts the workspace. Background reconnects skip the prompt. You can also choose Upgrade remote workspace from the menu. The bundled bootstrap resolves the base Python interpreter before switching releases. Confirm before installing or upgrading the Linux user service in ~/.vibe-anywhere. The installer uses the same Linux service as macOS and may offer to download Python.
- Phone QR supports Android, iPhone and iPad over direct connections and one ProxyJump. Use a trusted LAN. The invitation listens on a private interface for two minutes. Check the code and fingerprint before granting access to files and commands. Retry LAN pairing or switch to manual public key entry if needed.

## Desktop

Disconnect on a session card keeps the session tab. The tab’s × closes the view and unpins it. Both leave remote tasks running. Exit session asks for confirmation before sending `/exit` at an empty prompt. Disconnect host closes SSH for that host and keeps the host tab.

Drag the sidebar or either edge of the conversation to adjust its width. Double-click to reset. F11 toggles focus mode.

Ctrl+T selects a host. Click × or middle-click a host tab to close it. Ctrl+W closes the current host. Ctrl+Shift+[ and ] switch hosts. Ctrl+R restores a snapshot after reload. Ctrl+Shift+B collapses or expands the connection actions. Ctrl+, opens settings. Save work before closing. Click the status for recovery and DPI details. The window follows the monitor work area using Per-Monitor V2.

The layout targets common displays starting at 1280×720. On smaller work areas the project sidebar or session details collapse automatically. You can expand them manually.

Press Ctrl++ or Ctrl+= to zoom in, Ctrl+- to zoom out and Ctrl+0 to reset. The number pad and the ☰ → Zoom menu also work. Zoom ranges from 70% to 150% in 10-point steps and persists across launches. Host tabs, the connection bar and the workspace scale together across main windows. Title bars and separate dialogs follow Windows scaling.

Each host uses a separate private browser profile. Host selections, paths, settings and pinned tabs are stored in %LOCALAPPDATA%\VibeAnywhere\desktop.json. The client does not save SSH private keys, cookies or message drafts there. When SSH exits, the client reconnects and allows five retries. It never replays unconfirmed input. Local interactive HTML uses an isolated profile. Opening HTML in an external browser creates a temporary file and allows network access after confirmation.

## Hosts and recovery

- Drag host tabs to reorder. Use Move tab to new window or Merge all windows to regroup them. Session tabs are shared across windows. Disconnect and Cancel keep an offline host entry. Closing removes it. Both end the local SSH process, so save drafts and files first.
- Recent hosts appear first. The chooser reads user and system SSH configuration, including quoted Include patterns. Enter missing aliases directly. Windows OpenSSH resolves the final configuration.
- The client probes on wake and network changes, then every minute. Two failures two seconds apart trigger a reconnect. Renewal uses an extra SSH command while keeping the data tunnel. Click the status for interface information, verification time, recovery counts and a manual check.
- The active page takes in-memory snapshots every 15 seconds, when switching tabs and when the window loses focus. Renderer recovery can lose changes after the last snapshot. Disconnecting, closing a host or quitting discards the snapshot.
- Confirm a cross-host file request to connect to a saved host and queue the file until its page loads. Each transfer shows progress, average speed and a cancel button. Resumable transfers allow three retries. Oversized HTML can be downloaded and opened externally after confirmation.
- Windows follows the same releases as macOS and Android. Stable builds skip beta releases. After an upgrade, the client reloads the workspace when the service version changes. Save edits before updating. In-app downloads require a windows entry in the newer release's signed update.json. Connection prompts update the Linux workspace only.

## Build and test

Follow the [build guide](../docs/en/build.md) and run `bash scripts/build-remote.sh` from the root to prepare the same Linux bundle used by macOS. You can also copy dist/remote from a trusted build machine or pass `-RemoteDir` with a verified bundle of the same version. The build checks SHA256SUMS, protocol and version, then embeds both file hashes in the executable.

Run the following commands from the repository root on Windows. The first build downloads and checks pinned dependencies. Outputs are dist/windows and `dist/vibe-anywhere-<version>-windows-x64.zip`.

```powershell
.\windows\build.ps1 -Test
.\dist\windows\VibeAnywhere.exe
```

Local tests use WebView2, simulated transports, workspace fixtures and pairing messages. Verify real deployments, mobile pairing and moving between physical monitors separately. For older servers without a Windows client ID, the Windows client supplies a matching local page, scripts, styles and icon and falls back to local pins. Updated server sources support a separate Windows client ID.

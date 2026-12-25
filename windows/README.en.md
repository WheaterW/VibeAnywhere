# Vibe Anywhere for Windows · x64 Preview 3

[简体中文](README.md) · [Project](https://github.com/WheaterW/VibeAnywhere) · [Linux setup](https://github.com/WheaterW/VibeAnywhere/blob/master/docs/en/quickstart.md#manual)

Extract the entire ZIP on Windows 10/11 x64. Keep the config, DLLs, static and remote directories beside VibeAnywhere.exe. This unsigned build needs .NET Framework 4.8, Windows OpenSSH Client and the WebView2 Evergreen Runtime.

## Connect

- Open the upper-left menu and choose Offline demo to browse two fictional histories in the real workspace. No live commands, files or models are available in demo mode.
- In PowerShell, replace dev-linux with your alias or user@host. Run `ssh dev-linux` and verify the fingerprint through a trusted channel. Set up a key or ssh-agent so `ssh -o BatchMode=yes dev-linux true` works.
- Choose SSH Hosts. Empty ports use OpenSSH settings and automatic service detection. The client runs the bundled bootstrap.py status probe over SSH. For eligible older versions, choose Update and connect, Keep current version, or Cancel. Startup groups updates into one prompt and applies approved updates one host at a time. An update briefly restarts the workspace. Background reconnects skip the prompt. You can also choose Upgrade remote workspace from the menu. The bundled bootstrap resolves the base Python interpreter before switching releases. Confirm before installing or upgrading the Linux user service in ~/.vibe-anywhere. The installer uses upstream 0.2.0-beta.24 and may offer to download Python.
- Phone QR supports direct connections and one ProxyJump. Use a trusted LAN. The invitation listens on a private interface for two minutes. Check the code and fingerprint before granting access to files and commands. Manual public key enrollment is also available.

## Desktop

Ctrl+T selects a host. Click × or middle-click a host tab to close it. Ctrl+W closes the current host. Ctrl+Shift+[ and ] switch hosts. Ctrl+R restores a snapshot after reload. Ctrl+Shift+B hides the bar. Ctrl+, opens settings. Save work before closing. Click the status for recovery and DPI details. The window follows the monitor work area using Per-Monitor V2.

Each host uses a separate private browser profile. Host selections, paths, settings and pinned tabs are stored in %LOCALAPPDATA%\VibeAnywhere\desktop.json. The client does not save SSH private keys, cookies or message drafts there. When SSH exits, the client reconnects and allows five retries. It never replays unconfirmed input. Local interactive HTML uses an isolated profile. Opening HTML in an external browser creates a temporary file and allows network access after confirmation.

## Hosts and recovery

- Drag host tabs to reorder. Use Move tab to new window or Merge all windows to regroup them. Session tabs are shared across windows. Disconnect and Cancel keep an offline host entry. Closing removes it. Both end the local SSH process, so save drafts and files first.
- Recent hosts appear first. The chooser reads user and system SSH configuration, including quoted Include patterns. Enter missing aliases directly. Windows OpenSSH resolves the final configuration.
- The client probes on wake and network changes, then every minute. Two failures two seconds apart trigger a reconnect. Renewal uses an extra SSH command while keeping the data tunnel. Click the status for interface information, verification time, recovery counts and a manual check.
- The active page takes in-memory snapshots every 15 seconds, when switching tabs and when the window loses focus. Renderer recovery can lose changes after the last snapshot. Disconnecting, closing a host or quitting discards the snapshot.
- Confirm a cross-host file request to connect to a saved host and queue the file until its page loads. Each transfer shows progress, average speed and a cancel button. Resumable transfers allow three retries. Oversized HTML can be downloaded and opened externally after confirmation.
- Desktop updates require a newer Windows x64 ZIP and a signed update.json with a windows entry. The client checks the version, size, signature and SHA-256 before saving. Extract the verified archive manually. Upstream beta.24 has no Windows package. Connection prompts update the Linux workspace only.

## Build and test

Run from the repository root. The first build downloads and checks pinned dependencies. Outputs are dist/windows and dist/VibeAnywhere-Windows-x64.zip.

```powershell
.\windows\build.ps1 -Test
.\dist\windows\VibeAnywhere.exe
```

Local tests use WebView2, simulated transports, workspace fixtures and pairing messages. Verify real deployments, Android pairing and moving between physical monitors separately. For upstream beta.23 and beta.24 the Windows client supplies two compatible local scripts and a stylesheet and falls back to local pins. Updated server sources support a separate Windows client ID.

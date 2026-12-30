# Quickstart

[Home](../../README.en.md) · [简体中文](../zh-CN/quickstart.md) · [Features](features.md)

**First check that you can log in to your own Linux server over SSH.** Vibe Anywhere is a remote client. Your code, coding agents, and terminal sessions live on the server. For a first test, run `pwd` in a regular terminal and reconnect to it. You can do this without a model account.

- **With a Mac**, check the host requirements below and let the [macOS client](#macos) install the service. You can then pair your phone or tablet.
- **On Windows 10/11 x64**, follow the [Windows setup guide](../../windows/README.en.md) to extract the client, verify the SSH host key and connect.
- **With Android only**, use a computer with SSH to [install the service manually](#manual), then [add your phone](#android).
- **On iPhone or iPad**, [sign and install the IPA](#ios), then pair by QR code or add a host manually.

<a id="language"></a>
## Choose a language

The default is **System default**. Chinese system locales use Simplified Chinese. Other locales use English. You can also choose **English** or **简体中文**.

- **Mac**　Press `⌘,`, choose **Vibe Anywhere → Settings… → Language**, and select **OK**.
- **Android, iPhone and iPad**　Open **Settings → Language**.
- **Connected workspace**　Open **Display & input → Language**. On mobile, open the **⋯** menu first.

Each device saves its own choice for all hosts in that client. Switching languages keeps your session and draft. Messages, agent replies, terminal output, and files stay in their original language.

**Upgrading from an earlier release?** Save open files and update the Linux service once per target account using the latest [Mac client](#macos), [Windows client](../../windows/README.en.md) or [manual package](#manual). Reconnect other devices after the service restarts. Update the client apps separately.

**Coming from 0.2.0**　The app version identifies the installed client. The remote workspace version identifies the Linux service for the selected account. Updating the app alone leaves the old workspace UI in place. If the version is unavailable, check SSH. For a 0.2.0 server, upgrade once from the desktop or with the manual package.

**Check versions on desktop**　After connecting, choose **View → Remote workspace…** on Mac or **Remote workspace…** in the Windows menu. This compares the remote and bundled versions without restarting the service. When an upgrade is available, choose **Update and reconnect** on Mac or **Upgrade remote workspace…** in the Windows menu. Save edits first. Other devices on the same account will briefly disconnect.

**Update from a phone or tablet**　Android, iPhone and iPad check the server version on connection. Open **⋯ → Remote workspace** to inspect versions, update or restore the previous installation. Save edits first. All devices on the same account will briefly disconnect.

**From 0.3.0 or RC1–RC5 to 0.4.0** Install the new mobile app and choose **⋯ → Remote workspace → Update and reconnect**. The Android, iPhone and iPad apps include the signed Linux workspace. Only SSH access to the target host is needed. Builds without a bundle fetch the matching signed manifest and ZIP from GitHub Releases. Both ends verify the package. The server requires OpenSSL 3.

The app reads the current and previous versions and compares versions locally. It falls back to the older query on legacy workspaces. After an upgrade or rollback, it checks the installed version again. If confirmation fails, reconnect and check the version before retrying.

## Linux

**For direct access over the internet**, you need the server’s public IP address, SSH port, and a login account. Test from the network you plan to use. Replace `203.0.113.10`, `22`, and `dev` below with the public IP address, SSH port, and username. Verify the host fingerprint on first connection.

```bash
ssh -p 22 dev@203.0.113.10 pwd
```

If the command prints a directory on the server, such as `/home/dev`, SSH login worked.

**If the server only has a private IP address**, connect directly on the same private network. When away, you can use an SSH jump host with a public IP address and access to the server. Android, iPhone and iPad support one jump host. QR pairing sets up and authorizes the device. Your phone still needs to reach the server or jump host over mobile data.

The following steps use `dev-linux` as the SSH alias. Substitute an existing alias if you have one. To set up a direct connection, add this example to `~/.ssh/config` on your computer, using the connection details you just verified.

```sshconfig
Host dev-linux
    HostName 203.0.113.10
    User dev
    Port 22
```

Use an ordinary account you control. An authorized device can read and write files and run commands as this user.

| Component | Requirements |
| --- | --- |
| Host | Linux x86_64 or aarch64, glibc 2.28+, Bash, tmux, and a working systemd user manager |
| Runtime | CPython 3.10–3.14 with `venv`, `sqlite3`, `ssl` and `zlib`. The bundle includes offline pip. If no compatible interpreter is found, the Mac client can provision 3.12 from GitHub on supported hosts with your confirmation |
| Optional features | Phone enrollment needs `ssh-keygen`. PDF preview needs Poppler's `pdfinfo` and `pdftoppm`. Install and sign in to the CLIs you want under the remote account |

The Mac client requires noninteractive key login. Test with `ssh -o BatchMode=yes dev-linux true`. It should exit successfully without prompting. The workspace service lives under `~/.vibe-anywhere/` on the server and listens only on `127.0.0.1`. The client reaches it over SSH. Keep the workspace port private.

## macOS

**Install the universal ZIP on macOS 14 or later.** One download supports Apple silicon and Intel. The Mac app uses an ad hoc signature and has not been notarized by Apple. It includes the Linux service bundle.

Get `vibe-anywhere-0.4.0-macos-universal.zip` from the maintainer or the project’s release assets. With the ZIP in Downloads, run this command in Terminal.

```bash
shasum -a 256 "$HOME/Downloads/vibe-anywhere-0.4.0-macos-universal.zip"
```

Compare the result with the entry for that ZIP in the trusted release’s `SHA256SUMS`. Stop if they differ. Quit any older copy, unzip the archive, drag `Vibe Anywhere.app` into Applications, and open it.

If macOS blocks the first launch because it cannot verify the developer, run the following **only for the trusted app you just checked**. It verifies the local signature, removes the quarantine attribute from this app only, and opens it. Stop if the signature check fails or macOS reports malware. You can also use [Apple’s Open Anyway instructions](https://support.apple.com/guide/mac-help/mh40616/mac).

```bash
app="/Applications/Vibe Anywhere.app"
codesign --verify --strict --all-architectures "$app" &&
  xattr -dr com.apple.quarantine "$app" &&
  open "$app"
```

### Connect to a server

1. Pick your verified alias in **Choose SSH host**. Check the account and host, approve the installation, and wait for the session list. Save open files before upgrading an existing service.
2. Choose **Working directory → Use this directory**. Select **New terminal** and run `pwd`. Check the directory, disconnect, then reconnect to the same entry under **Terminal**. Run `exit` when you want to end the shell.
3. If your server needs a proxy or custom startup function, [configure the agents](features.md#agent-settings) first. Select Codex, Claude Code, or AGY in the same directory. You can also open existing CLI history from the list.

On Mac, **Disconnect** in the title bar closes the current tab’s SSH connection. Select **Reconnect** in the center of the window or in the title bar to return to that host. Select **Choose another host…** to connect to a different server.

## Android

Use Android 9+ with an updated system WebView. Install a matching APK or [build one](build.md#android). Your phone needs a network path to the host or jump host.

On Android, iPhone and iPad, tap the **VA** icon labeled **Anywhere** on your Home Screen. Inside the app, you’ll see the full name **Vibe Anywhere**, just as on macOS and Windows.

**QR pairing.** On a shared LAN that permits device-to-device connections, select **Pair phone** on Mac and **Scan QR code** on Android. Verify host fingerprints, then tap **Save and request access**. Compare the eight-digit code and phone key fingerprint on both screens before selecting **Authorize host** on Mac. The QR code expires in two minutes. Keep it private.

**Manual setup.** Under **Settings → Connections → Add manually**, enter the account, address, port, and verified host public key. Tap **Authorize** and run the generated command where indicated, on the computer with the alias or under the target account. Authorize the phone's public key separately on any jump host. See [pairing and revocation](android.md).

Once connected, [configure agents](features.md#agent-settings) under **⋯ → Display & input**, open a saved session, or repeat the terminal test in step 2 above.

<a id="ios"></a>
## iPhone and iPad

1. On a Mac or Windows PC, [download, sign and install the universal IPA](../../ios/README.en.md#ipa) for iOS or iPadOS 17+. Open **Anywhere** on the Home Screen.
2. Install the workspace service once under the target Linux account. Use a desktop client or [install it manually](#manual).
3. On the same LAN, scan the Mac’s **Pair phone** QR code. Verify the host fingerprints and matching codes before approving. Alternatively, [enter the SSH details and enroll the device key manually](../../ios/README.en.md#connect).
4. After pairing, connect directly to the server. The computer can be offline. Run `pwd` in a terminal, disconnect, and reconnect to the same session.

**Updates and renewals**　Download each new IPA from GitHub Releases and reinstall with the original signing identity. Renew free Personal Team profiles every 7 days.

<a id="updates"></a>
## macOS and Android client updates

For your first install, get the ZIP or APK from [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases), compare its digest with `SHA256SUMS`, and follow the steps above. The app checks in the background at launch by default. You can connect immediately. Stable clients see stable releases only.

- **Mac**　Choose **Vibe Anywhere → Check for Updates…** to check manually. You can turn off startup checks in **Settings…**. Confirm the download, hide the window, and use the same menu to see progress. After verification, reveal the ZIP in Finder, unzip it, quit the old app, and replace it in Applications.
- **Android**　Go to **Settings → Version & updates** to check or turn off automatic checks. Devices with a custom SSH update source keep that choice. Select GitHub Releases to switch back. Confirm the download, collapse the progress bar if needed, and approve the upgrade in the system installer.

For GitHub downloads, both clients verify the signed manifest, file size, and SHA-256 digest. If the request times out, retry or download manually from the release page. Stop if verification fails. Upgrade each server's workspace service separately when prompted.

<a id="manual"></a>
## Manual Linux installation

Skip this if the Mac or Windows client already installed the service. On a computer with SSH access, download `vibe-anywhere-0.4.0-remote.zip` and verify its digest against `SHA256SUMS` from the trusted release. Extract it, open a terminal in `remote-0.4.0`, and check that the three files below are present before uploading. Developers can run the same commands from a [locally built](build.md#linux) `dist/remote` directory.

```bash
ssh dev-linux 'mkdir -p ~/vibe-remote'
scp bootstrap.py server.tar.gz SHA256SUMS dev-linux:vibe-remote/
ssh dev-linux
```

Run the remaining commands **on the Linux host as the target user**. Check that both files pass verification and `canInstall` is `true`. Before the first installation, `installed` and `healthy` can both be `false`.

Use a compatible interpreter in place of `python3` if needed, for example `python3.11`. The installer also checks versioned interpreters on PATH and in `/usr/bin`, `/usr/local/bin` and `~/.local/bin`.

```bash
cd ~/vibe-remote
sha256sum -c SHA256SUMS
python3 bootstrap.py doctor
```

```bash
sha256sum -c SHA256SUMS && python3 bootstrap.py install server.tar.gz "$(awk '$2 == "server.tar.gz" {print $1}' SHA256SUMS)"
python3 bootstrap.py status
```

Check for `healthy: true` and compare `version` with the [source version](../../packaging/package.json). Continue with [Android](#android) or [iPhone and iPad](#ios).

## Troubleshooting

| Symptom | First check |
| --- | --- |
| SSH fails or a host key changes | Check the same alias and identity in a system terminal. Verify any new fingerprint with the administrator, including the jump host |
| Android connects on Wi-Fi but times out on mobile data | Check whether the saved address only works on your LAN. Verify that you can reach the public IP address and SSH port from outside, or configure a reachable jump host |
| `canInstall` is `false` | Read `issues`. Check `systemctl --user status` as the target user |
| Blank workspace or dropped connection | Try **Check and recover**. If needed, run `~/.vibe-anywhere/bin/vibe-anywhere status` on the host |
| Missing or disabled agent button | Check **Display & input → Visible agents**. Run `command -v codex`, `command -v claude`, or `command -v agy` in the remote shell |
| Old UI after updating the client | The host serves the workspace. Check each target account's version and upgrade via Remote workspace, a desktop client or the manual steps above |

To restore a previous installation, save your work and run `~/.vibe-anywhere/bin/vibe-anywhere rollback` on the host. Upgrades and rollbacks briefly interrupt connections.

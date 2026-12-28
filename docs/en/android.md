# Android connections and device authorization

[简体中文](../zh-CN/android.md) · [Quickstart](quickstart.md) · [Access model](../../SECURITY.md)

## Before connecting

Use Android 9+ and an updated system WebView. Install a trusted matching APK or [build from source](build.md#android). The Linux account needs `ssh-keygen` and a working Vibe Anywhere service. Use [guided setup on Mac](quickstart.md#macos) or [install manually](quickstart.md#manual) from a computer.

**Your phone makes its own SSH connection.** After QR pairing, your Mac can go offline. Away from your LAN, the phone must be able to log in through the server’s public IP address and SSH port or through a single reachable SSH jump host. Turn off Wi-Fi after pairing to [test on mobile data](quickstart.md#troubleshooting).

The app generates a dedicated key in Android Keystore on first use. Share only the public key. Check the host key fingerprints for both the destination and any jump host. An authorized device can run commands as the target user.

## QR pairing

1. Connect both devices to a LAN where they can reach each other. Select **Pair phone** on Mac. The QR code expires in two minutes. Keep it private.
2. Tap **Scan QR code** on Android. Compare the account, address, port, and fingerprint for each host. Tap **Save and request access**. **Save only** imports the profile only.
3. Compare the eight-digit code and phone public key fingerprint on both screens. If they match, select **Authorize host** on Mac.
4. Try connecting directly. For a jump host, choose **Copy phone SSH public key** in the enrollment window or under **Settings → SSH access** on Android. Enroll it separately on the jump host, then choose **Jump host authorized, connect**.

If LAN pairing is unavailable, check that both devices can reach each other on the same network and that the Mac allows local network access. Select **Retry** and scan the new code. On isolated networks choose **Manual mode** or **Try manual mode** below the code.

## Manual setup

- To skip scanning, use **Copy configuration** on Mac and **Paste configuration** on Android. Alternatively, enter verified details under **Settings → Connections → Add manually**.
- Copy the phone's public key and verify it on Mac under **Pair phone → Manual mode → Paste phone key**. Without a Mac, copy the target enrollment command from **Authorize** on Android. If you entered an SSH alias, run it on the computer that defines the alias. Otherwise log into the target account first. Review the account and key before running it.
- If a central identity service shares keys between the destination and jump host and login fails, enable a separate target key under **Authorize** for that profile. Enroll the new key and confirm the connection before revoking the old grant.

## Back navigation and host switching

Use the top-left arrow or Android Back to dismiss open dialogs and files, return from a conversation to the session list, then return to the SSH host list. Choose a connected host to resume its tabs, or open another host. Android Back from the host list backgrounds the app.

## Verify and update

Open a terminal in a test directory and run `pwd`. Change networks and return to the session. Check **⋯ → Connection details** for recovery information. Other useful tests include both PDF reading modes, keyboard input, uploads, downloads, and saving Markdown. Report sanitized OS and WebView versions, steps, and expected results.

An in-place upgrade needs the same APK signature. In-app updates cover the APK. After connecting, open **⋯ → Remote workspace** to [update the service separately](quickstart.md#updates). Re-enroll after a fresh installation or loss of the original device key.

<a id="revoke"></a>
## Revoke a device

Sign in to the target account from a trusted computer. List devices first. Check the ID, replace `DEVICE_ID` with the intended device ID, and run the second command separately.

```bash
~/.vibe-anywhere/current/.venv/bin/python ~/.vibe-anywhere/current/device.py list
~/.vibe-anywhere/current/.venv/bin/python ~/.vibe-anywhere/current/device.py revoke DEVICE_ID
```

Repeat for each authorized account. Revoke any jump-host or central identity grants in the corresponding systems.

Android 0.3.0 build 75 includes a signed workspace. When the dialog shows the bundled source, only an SSH connection to the host is needed. Check the host and save edits first. Use the 0.3.0 desktop client or manual Linux installation to upgrade a 0.2.0 workspace. If SSH loses the confirmation, reconnect and check the installed version before retrying.

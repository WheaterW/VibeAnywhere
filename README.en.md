# Vibe Anywhere

[简体中文](README.md) · **English**　|　[Quickstart](docs/en/quickstart.md) · [Features](docs/en/features.md) · [Contribute](CONTRIBUTING.md)

**Vibe Anywhere is an SSH client for controlling coding agents on your own Linux server from a computer or phone.**

It works much like VS Code Remote - SSH. You send instructions, review changes, and approve actions on your device. **Codex, Claude Code, AGY, and shell commands run on the server.**

Ask Codex to fix a test from your computer, then disconnect. The workspace keeps the terminal open in tmux on the server so the task can continue. Reconnect to the same session from your phone to check the result or send another instruction.

**What you need.** Bring your own [Linux server and SSH account](docs/en/quickstart.md#linux). Install and sign in to your chosen agent on the server. **To connect directly over the internet, you must be able to log in over SSH using the server’s public IP address and SSH port.** You can also reach a private server through an SSH jump host.

![The project sidebar and a Codex conversation with a test report and a terminal switch](docs/assets/workspace-en.png)

*The screenshot uses fictional hosts, projects, and messages.*

**Language**　The app supports English and Simplified Chinese. It follows the system by default. You can [choose a language](docs/en/quickstart.md#language) independently on each device.

## Choose a platform

Download the universal Mac ZIP or Android APK from [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases). Install it once by hand, then [check for updates](docs/en/quickstart.md#updates) from the app.

| Platform | Status | Start here |
| --- | --- | --- |
| macOS 14+ · Apple Silicon / Intel | Beta | [Install the universal ZIP and connect](docs/en/quickstart.md#macos) |
| Android 9+ | Beta | [Pair by QR code or connect manually](docs/en/quickstart.md#android) |
| Windows | Seeking contributors | [Build the desktop client and verify SSH](windows/README.en.md) |

The Mac client can install the workspace service on the server, or you can [install it manually](docs/en/quickstart.md#manual). It listens only on `127.0.0.1`. Keep the workspace port private. An authorized device can edit files and run commands as that user. See the [access model](SECURITY.md). For shell access alone, you can skip agent setup.

## What you can do

- **Configure agents per server.** Set the [network proxy and launch commands](docs/en/features.md#agent-settings) from your computer or phone. Devices that connect to the same Linux account share its settings.
- **Pick up a conversation.** Filter by project, pin tabs across hosts, and jump to a turn from your input history.
- **Check what was sent.** Follow queued and submitted messages in chat. Switch to the terminal for raw output, tool calls, and diffs.
- **Inspect the results.** Edit Markdown, preview HTML and PDF files, upload files, or download a directory.

[CLI features and Goal](docs/en/features.md#agents) · [Recovery and troubleshooting](docs/en/quickstart.md#troubleshooting) · [Architecture](docs/en/architecture.md)

## Help build the Windows client

Join [Windows client development](windows/README.en.md). Start with WIN-01 to test window switching using two fictional hosts. No SSH account is needed. Improvements to existing clients, documentation and tests are welcome too.

[Build and test](docs/en/build.md) · [Contributing](CONTRIBUTING.md) · [Security reports](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

[Apache-2.0](LICENSE) · [Project notice](NOTICE) · [Third-party notices](THIRD-PARTY-NOTICES.md)

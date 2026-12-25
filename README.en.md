# Vibe Anywhere

[简体中文](README.md) · **English**　|　[Quickstart](docs/en/quickstart.md) · [Features](docs/en/features.md) · [Contribute](CONTRIBUTING.md)

**Vibe Anywhere is an SSH client for controlling coding agents on your own Linux server from a computer, phone, or tablet.**

It works much like VS Code Remote - SSH. You send instructions, review changes, and approve actions on your device. **Codex, Claude Code, AGY, and shell commands run on the server.**

Start a task or resume an existing session directly from your phone, tablet, or computer. The workspace keeps your terminal open in tmux on the server so tasks can continue when you disconnect.

**What you need.** Bring your own [Linux server and SSH account](docs/en/quickstart.md#linux). Install and sign in to your chosen agent on the server. **To connect directly over the internet, you must be able to log in over SSH using the server’s public IP address and SSH port.** You can also reach a private server through an SSH jump host.

![The project sidebar and a Codex conversation with a test report and a terminal switch](docs/assets/workspace-en.png)

*The screenshot uses fictional hosts, projects, and messages.*

**Language**　The app supports English and Simplified Chinese. It follows the system by default. You can [choose a language](docs/en/quickstart.md#language) independently on each device.

## Choose a platform

Choose your platform on [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases). The iPhone and iPad preview is available as source. Both use one IPA signed locally. Test this branch with its matching Linux workspace.

| Platform | Status | Start here |
| --- | --- | --- |
| macOS 14+ · Apple Silicon / Intel | Beta | [Install the universal ZIP and connect](docs/en/quickstart.md#macos) |
| Android 9+ | Beta | [Pair by QR code or connect manually](docs/en/quickstart.md#android) |
| iOS / iPadOS 17+ | Preview | [Build, sign, and install the IPA](ios/README.en.md#ipa) |
| Windows 10/11 x64 | Beta | [Download ZIP](https://github.com/WheaterW/VibeAnywhere/releases/download/v0.2.0-beta.24/vibe-anywhere-0.2.0-beta.24-windows-x64.zip) · [Install and connect](windows/README.en.md) |

The Mac and Windows clients can install the workspace service on the server, or you can [install it manually](docs/en/quickstart.md#manual). It listens only on `127.0.0.1`. Keep the workspace port private. An authorized device can edit files and run commands as that user. See the [access model](SECURITY.md). For shell access alone, you can skip agent setup.

## What you can do

- **Configure agents per server.** Set the [network proxy and launch commands](docs/en/features.md#agent-settings) from your computer or phone. Devices that connect to the same Linux account share its settings.
- **Pick up a conversation.** Filter by project, pin tabs across hosts, and jump to a turn from your input history.
- **Check what was sent.** Follow queued and submitted messages in chat. Switch to the terminal for raw output, tool calls, and diffs.
- **Inspect the results.** Edit Markdown, preview HTML and PDF files, upload files, or download a directory.

[CLI features and Goal](docs/en/features.md#agents) · [Recovery and troubleshooting](docs/en/quickstart.md#troubleshooting) · [Architecture](docs/en/architecture.md)

## Contributing

Contributions to all clients, documentation and tests are welcome. The [Windows two-host demo and local integration tests](windows/README.en.md) work without an SSH account.

[Build and test](docs/en/build.md) · [Contributing](CONTRIBUTING.md) · [Security reports](SECURITY.md) · [Changelog](CHANGELOG.md)

## License

[Apache-2.0](LICENSE) · [Project notice](NOTICE) · [Third-party notices](THIRD-PARTY-NOTICES.md)

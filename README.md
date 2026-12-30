# Vibe Anywhere

**简体中文** · [English](README.en.md)　|　[快速上手](docs/zh-CN/quickstart.md) · [关键特性](docs/zh-CN/features.md) · [参与开发](#一起开发)

**Vibe Anywhere 是一款面向编程 Agent 的 SSH 客户端，使用方式类似 VS Code Remote - SSH。**

你可以用电脑、手机或平板远程控制 **Codex、Claude Code 和 AGY**。你在客户端发送指令、查看改动、批准操作，Agent 和终端命令都在你自己的 Linux 服务器上运行。

手机、平板和电脑都能独立连接服务器，发起任务或接回已有会话。工作台用 tmux 在服务器上保留终端，断开连接后任务可以继续运行。

**连接前提**　你需要自备 [Linux 服务器和 SSH 账号](docs/zh-CN/quickstart.md#linux)，并在服务器上安装、登录要用的 Agent。**从外网直连时，服务器必须有公网 IP，且客户端能通过该 IP 和 SSH 端口登录。** 内网服务器也可以通过可达的 SSH 跳板机连接。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/workspace-0.4.0-zh-dark.png">
  <img src="docs/assets/workspace-0.4.0-zh-light.png" alt="Vibe Anywhere 0.4.0 发行版，左侧为项目会话，中间为 Codex 的性能对比，右侧为 Claude Code 和 AGY 参与的圆桌讨论" width="100%">
</picture>

[浅色](docs/assets/workspace-0.4.0-zh-light.png) · [深色](docs/assets/workspace-0.4.0-zh-dark.png)　*发行版界面。图中项目、会话和测试数据均为演示内容。*

**界面语言**　支持简体中文和 English，默认跟随系统。可在[设置](docs/zh-CN/quickstart.md#language)中随时切换，每台设备独立保存。

## 从哪里开始

在 [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases) 选择对应平台的安装包。iPhone 和 iPad 共用一份需要自行签名的 IPA。建议同时更新 Linux 工作台。

发行版额外包含 AI 多智能体协作引擎等模块，该部分暂未开源。

**[下载正式版 0.4.0](https://github.com/WheaterW/VibeAnywhere/releases/tag/v0.4.0)**　请同步更新 Linux 工作台。详见[更新日志](CHANGELOG.md)和[测试清单](docs/zh-CN/release-checklist.md)。

**真机验证**　0.3.0 已在 macOS 和 Android 真机验证，0.4.0 尚待各平台真机复测。遇到问题，欢迎[提 Issue](https://github.com/WheaterW/VibeAnywhere/issues)。

| 平台 | 状态 | 入口 |
| --- | --- | --- |
| macOS 14+ · Apple Silicon / Intel | 0.4.0 | [安装通用版 ZIP 并连接](docs/zh-CN/quickstart.md#macos) |
| Android 9+ | 0.4.0 | [扫码配对或手动连接](docs/zh-CN/quickstart.md#android) |
| iOS / iPadOS 17+ | 0.4.0 | [下载、签名和安装](ios/README.md#ipa) |
| Windows 10/11 x64 | 0.4.0 | [下载 ZIP](https://github.com/WheaterW/VibeAnywhere/releases/download/v0.4.0/vibe-anywhere-0.4.0-windows-x64.zip) · [安装与连接](windows/README.md) |

首次连接时，Mac 和 Windows 客户端可引导安装服务器端的工作台服务，也可以[手动安装](docs/zh-CN/quickstart.md#manual)。服务只监听服务器上的 `127.0.0.1`，无需对公网开放工作台端口。授权设备可读写该账号的文件并执行命令，详见[权限范围（英文）](SECURITY.md)。只用普通终端时，无需安装 Agent。

## 日常使用

- **按服务器配置 Agent**　在电脑或手机上[设置网络代理和启动命令](docs/zh-CN/features.md#agent-settings)。每个 Linux 账号单独保存，连接该账号的设备共享。
- **找回上下文**　按目录筛选、跨主机固定标签，用「我的输入」跳回一轮问答。
- **核对消息状态**　在对话里看排队和提交状态，切到终端查看原始输出、工具调用和编辑差异。
- **查看结果**　编辑 Markdown，预览 HTML 和 PDF，上传文件或下载整个目录。

[代理能力与 Goal](docs/zh-CN/features.md#agents) · [连接恢复与常见问题](docs/zh-CN/quickstart.md#troubleshooting) · [架构与接口](docs/zh-CN/architecture.md) · [客户端路线图](docs/zh-CN/roadmap.md)

## 一起开发

欢迎改进各平台客户端、文档和测试。[Windows 双主机演示与本地集成测试](windows/README.md)无需 SSH 账号。

[构建与测试](docs/zh-CN/build.md) · [贡献指南（英文）](CONTRIBUTING.md) · [安全报告（英文）](SECURITY.md) · [更新日志（英文）](CHANGELOG.md)

## 许可

[Apache-2.0](LICENSE) · [项目声明](NOTICE) · [第三方声明（英文）](THIRD-PARTY-NOTICES.md)

# Windows 客户端开发入口

[English](README.en.md) · [项目首页](../README.md) · [贡献指南（英文）](../CONTRIBUTING.md) · [客户端架构](../docs/zh-CN/architecture.md)

**招募开发者，尚无 Windows 安装包。** 第一阶段的目标是在 Windows 上连接已安装服务的 Linux 测试账号，打开现有工作台，并在断线后接回原终端。

## 可以先认领什么

| 任务 | 从哪里开始 | 完成标志 |
| --- | --- | --- |
| WIN-01　窗口与连接切换 | 用 [双主机样例](../docs/examples/workspaces.json) 做最小窗口，无需 SSH | 切到 B 后收到 A 的迟到响应，仍显示 B 的标题。关闭后没有遗留进程 |
| WIN-02　单主机连接 | 参考 [SSH.swift](../mac/SSH.swift) 和 [隧道测试](../mac/tests/TunnelSmoke.swift) | 验证主机与服务身份后加载页面。指纹变化、端口冲突、取消连接都有明确反馈 |
| WIN-03　终端恢复 | 参考 [Recovery.swift](../mac/Recovery.swift) 和 [重连测试](../web/tests/terminal-reconnect.test.cjs) | 在测试目录运行 `pwd`，断网后重连原终端，未确认的输入不重发 |

建议从系统 OpenSSH 与 WebView2 的小型原型开始。技术栈尚未确定，欢迎先比较部署依赖、登录隔离和安装体验。首版可沿用[手动安装 Linux 服务](../docs/zh-CN/quickstart.md#manual)，后续再做安装向导。

在 Issues 搜索任务号，已有讨论就留言认领。没有时选 **Client development** 模板，标题示例为 `[Windows] WIN-01 双主机窗口原型`。请把 Windows 专用代码放在 `windows/`，共享协议改动单独说明。

# Vibe Anywhere 0.2.0-beta.24 · Windows x64

[English](README.en.md) · [项目首页](https://github.com/WheaterW/VibeAnywhere) · [Linux 安装说明](https://github.com/WheaterW/VibeAnywhere/blob/master/docs/zh-CN/quickstart.md#manual)

## 开始使用

[下载 Windows x64 ZIP](https://github.com/WheaterW/VibeAnywhere/releases/download/v0.2.0-beta.24/vibe-anywhere-0.2.0-beta.24-windows-x64.zip)。此测试版未进行代码签名，请先核对[发布页](https://github.com/WheaterW/VibeAnywhere/releases/tag/v0.2.0-beta.24)中的 SHA-256。解压整个 ZIP，运行 windows 目录内的 VibeAnywhere.exe，保留同目录的配置、DLL、static 和 remote。

需要 Windows 10/11 x64、.NET Framework 4.8、Windows OpenSSH 客户端和 WebView2 Evergreen 运行时。

- 先看界面可以选左上角菜单 → 双主机离线演示。两个标签使用实际工作台和虚构历史，只供浏览。演示没有真实终端、服务器文件或模型。
- 首次连接前用 PowerShell 执行 `ssh dev-linux`，把 dev-linux 换成别名或 user@host。通过可信渠道核验指纹。配置密钥或 ssh-agent，使 `ssh -o BatchMode=yes dev-linux true` 成功。
- 点「SSH 主机…」，选择别名或输入地址。SSH 端口留空沿用配置。工作台端口留空自动探测。客户端会先通过 SSH 运行随包的 bootstrap.py 状态检查。检测到可升级的旧版时，可选「更新并连接」「继续使用现有版本」或「取消」。启动恢复多台主机时合并询问，确认后逐台更新。更新会短暂重启远端工作台。后台自动重连不弹窗。稍后可在左上角菜单选择「升级远端工作台」。如果升级失败，客户端会重新验证可用版本并连接。安装器使用修复了 Python 循环链接的 bootstrap.py 和上游 0.2.0-beta.24 服务包，在 Linux 用户目录 ~/.vibe-anywhere 下部署并启动用户服务，必要时会提示下载 Python。
- 「手机扫码」为 Android 导出已验证的主机配置，支持直连或一层 ProxyJump。在可用的私有局域网地址上临时监听两分钟。请在可信网络使用，核对验证码和公钥指纹后再授权。手动模式可粘贴手机生成的公钥。授权允许读写目标账号文件和执行命令。

## 桌面操作

- Ctrl+T 选择主机，点击主机标签右侧的 × 或用鼠标中键关闭该标签，Ctrl+W 关闭当前主机，Ctrl+Shift+[ 或 ] 切换主机。Ctrl+R 刷新并恢复页面快照，Ctrl+Shift+B 收起连接栏，Ctrl+, 打开设置。关闭前保存文件和草稿。
- 点击状态文字查看连接详情和当前 DPI。采用 Per-Monitor V2，尺寸按屏幕工作区和缩放比例计算。无需手动设置 WebView2 ZoomFactor。
- 菜单提供文件、显示、语言、启动恢复和上游版本检查。每个主机独立使用 WebView2 隐私配置。显示偏好、主机、目录和固定标签在 %LOCALAPPDATA%\VibeAnywhere\desktop.json。不会写入 SSH 私钥、登录 Cookie 或聊天草稿。
- 通过 WebSocket 和 tmux 恢复终端。SSH 退出后自动重连，失败时最多再试五次。若只有服务异常，恢复后可用菜单重新连接。未确认的输入不会自动重新发送。
- 浏览工作台时应信任目标 Linux 账号。内置动态 HTML 预览使用独立配置并限制联网。选择默认浏览器打开时会创建本地临时 HTML，经确认后可联网运行。

## 主机和连接恢复

- 顶部 SSH 主机标签可以拖动排序，或从菜单选择「移到新窗口」「合并所有窗口」。窗口之间共享会话列表。断开或取消连接会保留主机入口，重新连接后会创建新会话。关闭标签会移除入口。两种操作都会结束对应的本地 SSH 进程，请先保存草稿和文件。
- 主机选择器优先显示最近使用的主机，读取用户配置和系统 ssh_config，支持带引号和通配符的 Include 文件名。实际连接由 Windows OpenSSH 解析。如有特殊配置，可手动输入别名。
- 网络恢复或睡眠唤醒时检查工作台。正常连接每分钟检查一次，失败后两秒复查，连续两次失败时重连。凭据续期会另发一次 SSH 命令，保留数据隧道。点击状态可查看网络接口、验证时间和恢复次数，也能手动检查连接。
- 切换标签、窗口失焦和活动页面每隔 15 秒尝试将草稿快照保存在内存中。渲染进程意外退出时尝试恢复，最近一次快照之后的输入可能丢失。关闭程序、手动断开或关闭主机标签会释放快照。
- 跨主机打开文件需要确认，可按需连接已保存的目标主机，等页面就绪后打开。每个下载单独显示进度、平均速度和取消按钮，可续传的下载最多重试三次。超出内置预览限制的 HTML 可以确认后下载并交给系统浏览器。
- Windows 与 macOS、Android 共用发布版本。beta.24 的 Windows 包为后续补发，需手动下载。应用内下载要求新版的签名清单 update.json 包含 windows 条目。连接时的升级提示只更新 Linux 工作台。

## 构建与验证

Windows 源码晚于 beta.24 标签加入仓库。请使用发布说明中的 Windows 源码链接或 master 分支。在仓库根目录使用 PowerShell 执行。首次构建下载并验证依赖。产物位于 dist/windows 和 dist/vibe-anywhere-0.2.0-beta.24-windows-x64.zip。

```powershell
.\windows\build.ps1 -Test
.\dist\windows\VibeAnywhere.exe
```

本地测试覆盖窗口尺寸、WebView2 缩放、真实工作台、跨主机标签、页面草稿恢复、模拟传输、身份校验、Cookie 隔离、二维码及配对消息。手机扫码和不同 DPI 实体屏幕之间拖动需实机验收。

官方 beta.23 和 beta.24 服务尚无 windows 标识。客户端为该版本提供本地 app.js、preview.js 和 style.css，固定标签可回退到本机保存。新服务源码已添加独立 Windows 标识。

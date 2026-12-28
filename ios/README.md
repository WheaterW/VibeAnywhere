# iPhone 与 iPad 客户端

[English](README.en.md) · [首页](../README.md) · [架构](../docs/zh-CN/architecture.md)

**适用于 iOS 和 iPadOS 17 及以上版本。** iPhone 和 iPad 共用一个安装包，主屏幕名称为 **Anywhere**。连接服务器后，两种设备都能直接启动和控制 Agent。

<a id="ipa"></a>
## 下载并安装 IPA

首次安装准备一台 Mac 或 Windows 电脑、数据线和自己的 Apple 账号。使用预编译 IPA 可以跳过 Xcode 和模拟器。IPA 需要在电脑上签名，直接点开文件无法安装。

1. 在 [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases) 选择对应版本，展开 **Assets**。下载以 `-unsigned.ipa` 结尾的文件和同一版本的 `SHA256SUMS` 到同一文件夹。若没有这样的版本，表示还没有公开安装包。
2. **先核对下载文件。** 在 Mac 上进入该文件夹，运行 `grep -- '-unsigned.ipa$' SHA256SUMS | shasum -a 256 -c -`，应显示 `OK`。Windows 用户可在该目录用 PowerShell 运行 `Get-FileHash .\*.ipa -Algorithm SHA256`，与清单中相同文件名的摘要比较。若不一致，停止安装。
3. 从[官网安装 Sideloadly](https://sideloadly.io/)，按页面提示准备驱动。用数据线连接并解锁设备，点「信任」。在 Sideloadly 里选对设备，将 IPA 拖进去，输入自己的 Apple 账号，点 **Start**，按提示完成验证。仅在本地签名工具里操作，无需把账号、密码或验证码交给项目维护者。
4. 按系统提示在「设置 → 隐私与安全性 → [开发者模式](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)」开启并重启确认。若看不到选项，先完成设备配对并尝试安装。若提示开发者未受信任，在「设置 → 通用 → VPN 与设备管理」中核对并信任自己的开发者身份。
5. 打开 **Anywhere**，按[连接步骤](#connect)添加服务器。可以先在普通终端执行 `pwd`，断开后再接回同一会话。

已安装 [AltStore Classic](https://faq.altstore.io/altstore-classic/your-altstore) 的用户也可以在 **My Apps → ＋** 选择 IPA，通过 AltServer 签名安装。

### 续签和升级

[免费 Personal Team 的描述文件有效期为 7 天](https://developer.apple.com/help/account/basics/about-your-developer-account/)。到期前用原工具重新签名覆盖安装即可续期。升级时在发布页下载新版 IPA，核对后按相同步骤操作。应用内不会自动安装更新。

保留原应用，沿用同一 Apple 账号、签名团队和**签名后的实际 Bundle ID**。从 Xcode 切换安装方式前也要核对这些信息，部分工具会自动改写标识。更换身份可能产生一个独立应用，原有钥匙串中的 SSH 密钥也可能无法读取。确认新连接可用后再处理旧应用。

<a id="connect"></a>
## 连接服务器

先在 Linux 账号下[安装工作台服务](../docs/zh-CN/quickstart.md#manual)。从公网直连需要设备能访问服务器的公网 IP 和 SSH 端口。也可以导入一层跳板机。

- **Mac 扫码**　两台设备连接到同一局域网。在 Mac 打开「手机扫码」，在设备上扫码并核对主机指纹。选择「请求授权并连接」，核对两端由数字和字母 A–F 组成的 8 位验证码后在 Mac 批准。此后可独立连接服务器。
- **粘贴或手动填写**　在 Mac「手机扫码」中选择「手动模式」并复制配置，或填写地址、端口、用户名和可信的 OpenSSH 主机公钥。用右上角的钥匙按钮复制工作台公钥，在 Mac 登记。也可以在目标 Linux 账号下运行以下命令，粘贴一行公钥并回车。

```bash
~/.vibe-anywhere/current/.venv/bin/python ~/.vibe-anywhere/current/device.py add --name iOS
```

支持 Ed25519 和 ECDSA 主机公钥。主机密钥不匹配会停止连接。跳板机需要单独登记跳板机公钥，仅允许转发到目标 SSH 端口。Mac 扫码授权只处理目标账号。移除本地配置后，仍需在服务器上[撤销设备授权](../docs/zh-CN/android.md#revoke)。

## 日常使用

- **连接与切换**　使用 0.2.0 或更新版本的 Linux 工作台时，标签栏会合并本窗口中已连接的 SSH 主机。点带主机名的标签即可切换，固定和关闭操作只影响对应主机。侧栏显示连接状态，轻扫或长按主机可以编辑。点叠放方框打开「全部标签页」，按主机切换、固定或轻扫关闭标签。每台主机使用独立的 SSH 隧道和临时网页存储。
- **设置**　齿轮菜单可以切换中文和英文。启动自动连接默认关闭，启用后会连接上次使用的服务器和有固定标签的服务器。工作台设置可调整字号和各助手入口。
- **文件**　将文件拖到目标目录上传。普通文件或打包后的 ZIP 可以暂停下载，再从上个完整分块续传。下载完成后可存储到「文件」或分享。源文件变化时请取消并重新下载。下载进度仅在本次应用进程内保留。动态 HTML 在独立视图中打开，只使用内嵌资源。
- **键盘和手势**　⌘⇧T 打开全部标签，⌘⇧F 切换文件栏，⌘⌥←/→ 切换已连接主机，⌘, 打开设置。窄屏可在聊天内容左侧向右滑回会话列表。iPad 支持侧栏和分屏。

## 恢复与诊断

密钥存放在本机钥匙串。回到前台或网络切换时检查连接。临时错误会退避重试，指纹不匹配和授权拒绝会停止连接。在「… → 连接诊断」查看工作台可用耗时、最近检测耗时和重连次数。进入后台后系统可能暂停网络，服务器上的 tmux 会话可继续运行。

恢复数据按主机保存，包含工作目录、标签、未发送草稿和待确认回执。快照使用设备文件保护并排除在备份之外。超过 8 MiB 的快照仅在内存中保留。移除配置或更改 SSH 路由时清除原快照。重连后只查询回执，不自动重新提交。若界面提示回执未确认，请先核对终端与历史，再决定是否重发。

## 开发者从源码安装

如需生成公开分发用的未签名 IPA，参阅[构建与发布指南](../docs/zh-CN/build.md#ipa)。

Mac 需要支持 Swift 6.2 和设备系统版本的 Xcode。真机安装可以直接选择设备，无需下载模拟器运行环境。

1. 在 Xcode → Settings → Apple Accounts 中登录 Apple 账号。自己测试可以使用免费的 Personal Team。
2. 用数据线连接解锁的设备，按设备提示信任 Mac。打开 [VibeAnywhere.xcodeproj](VibeAnywhere.xcodeproj)，等待依赖解析完成。
3. 在项目导航栏选蓝色工程图标，点 **TARGETS → VibeAnywhere → Signing & Capabilities**。勾选 **Automatically manage signing**，选择自己的 **Team**。若标识已被占用，改用唯一的 Bundle Identifier，例如 `com.yourname.anywhere.dev`。请勿提交个人签名配置。
4. 在 Xcode 顶部选择 **VibeAnywhere** 和已连接的真机。如出现 **Register Device**，点击注册。按提示在设备的「设置 → 隐私与安全性 → 开发者模式」启用开发者模式，重启后确认。若没有该选项，先让 Xcode 和设备配对。
5. 按 **⌘R** 签名、安装和启动。装好后主屏名称为 **Anywhere**。另一台设备只需重新选择运行目标，按提示完成配对和签名。
6. 免费 Personal Team 的描述文件自签发起 **7 天**有效。到期后保持相同的 Team 和 Bundle Identifier，再次用 ⌘R 覆盖安装。保留原应用，避免删除本机配置。

参考 Apple 的[真机运行指南](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)、[开发者模式](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device)和[个人账号限制](https://developer.apple.com/help/account/basics/about-your-developer-account/)。

如果只做界面测试，可选择已安装运行环境的模拟器。请保留 Xcode 默认的模拟器签名，未签名的构建可能无法访问钥匙串。扫码和局域网授权请在真机验证。

## 测试

在仓库根目录运行。Swift 测试使用临时密钥和本机 SSH 服务，JavaScript 测试需要 Node.js。

```bash
cd ios
swift test
node --test Tests/bridge.test.cjs
```

真机验收时重点检查扫码授权、跳板连接、锁屏后恢复、Wi-Fi 切换至移动网络、中文输入、重复相同内容的回执、Claude Code Goal、文件续传及 iPad 分屏拖放。

# 快速上手

[首页](../../README.md) · [English](../en/quickstart.md) · [关键特性](features.md)

**先确认你的设备能通过 SSH 登录自己的 Linux 服务器。** Vibe Anywhere 是远程客户端。代码、编程 Agent 和终端会话都在服务器上。首次连接可先用普通终端运行 `pwd`，断开后再接回同一个终端，全程不用模型账号。

- **有 Mac**　确认下方主机要求，走 [macOS](#macos) 引导安装。可以再用手机或平板扫码配对。
- **使用 Windows 10/11 x64**　按 [Windows 安装指南](../../windows/README.md)解压客户端，验证 SSH 主机指纹后连接。
- **只有 Android**　用一台能 SSH 登录的电脑[手动安装服务](#manual)，再[添加手机](#android)。
- **使用 iPhone 或 iPad**　[自签安装 IPA](#ios)，扫码配对或手动添加服务器。

<a id="language"></a>
## 选择界面语言

默认跟随系统。中文系统使用简体中文，其他系统使用英文。也可以手动选择「简体中文」或「English」。

- **Mac**　按 `⌘,`，在「Vibe Anywhere → 设置… → 界面语言」中选择，然后点「确定」。
- **Android、iPhone 和 iPad**　打开「设置 → 界面语言」。
- **已连接的工作台**　打开「显示与输入设置 → 界面语言」。手机上从「⋯」进入。

选择保存在当前设备，对该客户端中的所有主机生效。切换时保留当前会话与草稿。消息、Agent 回复、终端输出和文件内容保留原文。

**从旧版升级**　先保存打开的文件，再用新版 [Mac 客户端](#macos)、[Windows 客户端](../../windows/README.md)或[手动安装包](#manual)更新 Linux 服务。每个目标账号只需更新一次，服务重启后，其他设备重新连接即可。各设备上的客户端应用单独更新。

**从 0.2.0 升级**　手机上的「本机 App 版本」对应安装包，「远端工作台版本」对应当前 Linux 账号。只更新手机 App 时，旧服务器仍提供旧界面。若无法查询版本，先确认 SSH 已连接。远端仍为 0.2.0 时，用新版电脑客户端或手动安装包升级一次。

**桌面端检查版本**　连接主机后，在 Mac 上选「视图 → 远程工作台…」，在 Windows 上从菜单选「远程工作台…」，对比当前账号的远端版本与本机内置版本。查询不会重启服务。有可用更新时，Mac 可点「更新并重连」，Windows 可从菜单选「升级远端工作台…」。请先保存文件，同一账号的其他设备会短暂断开。

**手机更新远程工作台**　Android、iPhone 和 iPad 连接时会检查版本，也可以打开右上角「⋯ → 远程工作台」查看版本、更新或回退到上一个安装版本。更新前保存修改，同一账号的其他设备也会短暂断开。

**从 0.3.0 或 RC1–RC5 升到 0.4.0**　安装新版手机 App 后，可在「⋯ → 远程工作台」点「更新并重连」。Android、iPhone 和 iPad 的正式包都内置同版签名工作台，只需通过 SSH 连接目标主机。未内置工作台的构建从 GitHub Releases 下载同版签名清单和 Linux 包。手机与工作台都会校验安装包，工作台需要 OpenSSL 3。

新版手机先读取远端当前版本与上一版，在本地判断是否可升级。连接旧工作台时会兼容旧查询方式。安装或回退后，手机会再次读取远端版本。若未能确认，请重连并核对版本再决定是否重试。

## Linux

**从外网直连**需要服务器的公网 IP、SSH 端口和登录账号。请在实际使用的网络上测试登录。下例中的 `203.0.113.10`、`22` 和 `dev` 分别替换为服务器的公网 IP、SSH 端口和用户名。首次连接时先核对主机指纹。

```bash
ssh -p 22 dev@203.0.113.10 pwd
```

看到服务器上的目录路径（如 `/home/dev`）说明 SSH 登录成功。

**如果服务器只有内网 IP**，可以在同一内网直接登录。外出时，可以通过有公网 IP 且能访问目标服务器的 SSH 跳板机连接。Android、iPhone 和 iPad 支持一层跳板。扫码配对只完成设备配置和授权，手机在移动网络下仍需能连到服务器或跳板机。

后文用 `dev-linux` 作为 SSH 别名。已有可用别名就直接替换。首次配置直连时，可以把下例加入电脑的 `~/.ssh/config`，并换成刚才验证过的连接信息。

```sshconfig
Host dev-linux
    HostName 203.0.113.10
    User dev
    Port 22
```

建议使用自己控制的普通账号。授权设备能使用这个账号读写文件和运行命令。

| 项目 | 要求 |
| --- | --- |
| 主机 | Linux x86_64 或 aarch64，glibc 2.28+，Bash、tmux、可用的 systemd 用户服务 |
| 运行环境 | CPython 3.10–3.14，含 `venv`、`sqlite3`、`ssl`、`zlib`。离线包自带 pip。没有兼容环境时，Mac 可在确认后从 GitHub 为受支持的服务器补装 3.12 |
| 可选功能 | 手机授权需要 `ssh-keygen`。PDF 预览需要 Poppler 的 `pdfinfo` 和 `pdftoppm`。要用哪个代理，就在远端账号下安装并登录相应 CLI |

Mac 客户端需要能用密钥自动登录。运行 `ssh -o BatchMode=yes dev-linux true` 验证，确认无需输入密码就能成功退出。工作台服务安装在服务器的 `~/.vibe-anywhere/`，只监听 `127.0.0.1`。客户端通过 SSH 访问服务，无需对公网开放工作台端口。

## macOS

**下载通用版 ZIP 即可安装，无需编译。** 支持 macOS 14 及以上版本，Apple Silicon 和 Intel 使用同一个包。Mac 版已在本地签名，未经 Apple 公证，包内附带 Linux 服务安装文件。

从项目发布页或维护者处获取 `vibe-anywhere-0.4.0-macos-universal.zip`，保存到「下载」目录。在「终端」中核对文件摘要。

```bash
shasum -a 256 "$HOME/Downloads/vibe-anywhere-0.4.0-macos-universal.zip"
```

将结果与可信发布渠道提供的 `SHA256SUMS` 中该 ZIP 的摘要逐字比对。如果不同，请停止安装。校验一致后，退出旧版，解压 ZIP，把 `Vibe Anywhere.app` 拖入「应用程序」，双击打开。

若首次打开时 macOS 提示无法验证开发者，**仅在确认来源可信且摘要一致后**运行下列命令。它会先验证本地签名，再仅移除这个 App 的下载隔离标记并打开应用。签名校验失败或系统提示恶意软件时请停止。也可以按 [Apple 的说明](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac)在「隐私与安全」中选择「仍要打开」。

```bash
app="/Applications/Vibe Anywhere.app"
codesign --verify --strict --all-architectures "$app" &&
  xattr -dr com.apple.quarantine "$app" &&
  open "$app"
```

### 连接服务器

1. 在「选择 SSH 主机」中选已核验的别名。确认账号、主机及安装提示，等待会话列表出现。已有服务时，升级前先保存正在编辑的文件。
2. 选「工作目录 → 使用此目录」，点「新建终端」并运行 `pwd`。看到预期目录后，断开连接，在「终端」筛选下找到刚才的记录并重新连接。用 `exit` 可结束该 Shell。
3. 如果服务器需要网络代理或自定义启动函数，先[配置 Agent](features.md#agent-settings)。在同一目录点 Codex、Claude Code 或 AGY。已有 CLI 历史也可以从列表打开。

Mac 窗口右上角的「断开」会断开当前标签的 SSH 连接。点窗口中央或右上角的「重新连接」可回到该主机。要连接另一台服务器，点「选择其他主机…」。

## Android

使用 Android 9+，更新系统 WebView。安装同版 APK，或按[构建指南](build.md#android)生成。手机需要能通过网络到达目标机或跳板机。

在 Android、iPhone 和 iPad 的主屏幕上，点击标有 **Anywhere** 的 **VA** 图标。打开后，应用内显示完整名称 **Vibe Anywhere**，与 macOS 和 Windows 一致。

**扫码**　两端在可互访的局域网内时，在 Mac 连接栏点「手机扫码」，手机点「扫码添加连接」。核对主机指纹后点「保存并请求授权」。两端的八位码和手机公钥指纹一致时，在 Mac 点「授权目标机」。二维码两分钟内有效，请勿分享。

**手动**　在「设置 → 连接列表 → 手动添加」填账号、地址、端口和已核验的主机公钥。点「授权」，按界面提示在配置了别名的电脑或目标账号执行生成的命令。使用跳板时还需单独登记手机公钥。详见[配对与撤销](android.md)。

连接后可以从「⋯ → 显示与输入设置」[配置 Agent](features.md#agent-settings)，也可以在列表中打开已有会话，或按上面第 2 步测试终端。

<a id="ios"></a>
## iPhone 与 iPad

1. 用 Mac 或 Windows 电脑按[安装指南](../../ios/README.md#ipa)下载、签名并安装 iOS / iPadOS 17+ 通用 IPA。在主屏幕打开 **Anywhere**。
2. 在目标 Linux 账号下安装一次工作台服务。可以用桌面客户端引导安装，也可以[手动安装](#manual)。
3. 在同一局域网，用 iPhone 或 iPad 扫描 Mac「手机扫码」中的二维码，核对主机指纹和验证码并批准。也可[手动录入 SSH 主机和授权设备公钥](../../ios/README.md#connect)。
4. 配对后可直接连接服务器，无需保持电脑在线。打开终端执行 `pwd`，再断开并接回同一会话。

**更新和续签**　新版 IPA 与其他客户端一起发布在 GitHub Releases。手动下载并用原签名身份覆盖安装。免费个人签名需每 7 天续签。

<a id="updates"></a>
## macOS 和 Android 客户端更新

首次安装时，从 [GitHub Releases](https://github.com/WheaterW/VibeAnywhere/releases) 获取对应的 ZIP 或 APK，核对 `SHA256SUMS` 后按上面的步骤安装。客户端默认在启动时后台检查更新，可以直接连接服务器。稳定版只提示正式版。

- **Mac**　在「Vibe Anywhere → 检查更新…」手动检查。可在「设置…」关闭「启动时检查 GitHub 更新」。确认下载后可以收起窗口，再从同一菜单查看进度。校验完成后点「在 Finder 中显示」，解压并退出旧版，将新版拖到「应用程序」替换旧版。
- **Android**　在「设置 → 版本与更新」检查更新或关闭自动检查。已手动指定 SSH 更新源的设备会保留选择，可点「选择更新源 → GitHub Releases」切回。确认下载后可以收起进度，最后由系统安装器确认覆盖安装。

使用 GitHub 时，客户端会验证签名清单、文件大小和 SHA-256。连接超时可重试或打开发布页手动下载。校验失败时请停止安装。更新客户端后，还需按提示单独升级各服务器上的工作台服务。

<a id="manual"></a>
## 手动安装 Linux 服务

Mac 或 Windows 客户端已完成安装时跳过此节。手动安装时，在能通过 SSH 登录服务器的电脑上下载 `vibe-anywhere-0.4.0-remote.zip`，对照可信发布渠道提供的 `SHA256SUMS` 校验后解压。在解压出的 `remote-0.4.0` 目录里打开终端，确认能看到下面这三个文件，再上传。开发者也可以在[自行构建](build.md#linux)的 `dist/remote` 目录下执行同样的步骤。

```bash
ssh dev-linux 'mkdir -p ~/vibe-remote'
scp bootstrap.py server.tar.gz SHA256SUMS dev-linux:vibe-remote/
ssh dev-linux
```

下面的命令在 **Linux 目标账号** 下执行。先确认两个文件校验都为 `OK`，且 `canInstall` 为 `true`。首次安装前 `installed` 和 `healthy` 为 `false` 属正常情况。

如果默认的 `python3` 不在支持范围内，下面的命令可以改用 `python3.11` 等已安装的版本。安装器也会检查 PATH、`/usr/bin`、`/usr/local/bin` 和 `~/.local/bin` 中的版本化命令。

```bash
cd ~/vibe-remote
sha256sum -c SHA256SUMS
python3 bootstrap.py doctor
```

```bash
sha256sum -c SHA256SUMS && python3 bootstrap.py install server.tar.gz "$(awk '$2 == "server.tar.gz" {print $1}' SHA256SUMS)"
python3 bootstrap.py status
```

确认 `healthy` 为 `true`，`version` 和[源码版本](../../packaging/package.json)一致。接着在 [Android](#android) 或 [iPhone 与 iPad](#ios) 上添加连接。

<a id="troubleshooting"></a>
## 连接与恢复

| 现象 | 先检查 |
| --- | --- |
| SSH 登录失败或指纹变化 | 在系统终端验证相同别名和密钥，向管理员核对新指纹。使用跳板时分别核对两台主机 |
| 手机在 Wi-Fi 下可用，切到移动网络后超时 | 检查手机保存的地址是否仅在内网可用，确认从外网能访问公网 IP 的 SSH 端口，或配置可达的跳板机 |
| `canInstall` 为 `false` | 阅读 `issues`。在目标账号执行 `systemctl --user status`，确认用户服务可用 |
| 工作台空白或刚断线 | 先用「检查并恢复」。仍失败时在目标机运行 `~/.vibe-anywhere/bin/vibe-anywhere status` |
| 找不到代理按钮或按钮变灰 | 查看「显示与输入设置 → 显示代理入口」，再在远端终端运行 `command -v codex`、`command -v claude` 或 `command -v agy` |
| 界面仍是旧版 | 工作台由远端服务提供。对每个目标账号核对版本，通过「远程工作台」、桌面端或上方手动步骤升级 |

如需回到已安装的上一版，先保存改动，再在目标机运行 `~/.vibe-anywhere/bin/vibe-anywhere rollback`。升级和回退都会短暂断开连接。

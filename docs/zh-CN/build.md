# 构建与测试

[English](../en/build.md) · [快速上手](quickstart.md) · [架构](architecture.md) · [贡献指南（英文）](../../CONTRIBUTING.md)

安装 Mac 客户端请直接下载[通用版 ZIP](quickstart.md#macos)。以下命令供开发者在仓库根目录执行。仅改文档时，运行 `python3.12 scripts/check-docs.py` 即可。

## 工作台与 Linux 服务

准备 CPython 3.12、Node.js 24、npm、Bash、tmux 和 Poppler 的 `pdfinfo`、`pdftoppm`。测试使用虚构数据和本地套接字，无需 SSH 账号或模型密钥。

```bash
python3.12 -m venv .build/test-env
source .build/test-env/bin/activate
if [ "$(uname -s)" = Darwin ]; then
  python -m pip install aiohttp==3.14.5
else
  python -m pip install --only-binary=:all: --require-hashes -r packaging/requirements.lock
fi
npm ci --prefix packaging --ignore-scripts --no-audit
node --test web/tests/*.test.cjs
python -B -m unittest discover -s web/tests -v
python -B -m unittest discover -s remote/tests -v
```

锁文件覆盖 Linux x86_64 和 aarch64。在 macOS 上，上面的命令会单独安装 aiohttp。检查测试结果中是否有跳过的项目。

<a id="linux"></a>
## 单独构建 Linux 服务

在装有 Bash、Node.js 24、npm、Python 3.10–3.14、pip 和 `shasum` 的电脑上运行 `bash scripts/build-remote.sh`，然后从 `dist/remote` [手动安装](quickstart.md#manual)。构建 Mac 客户端时，下面第一条命令已包含这一步。

以上开发示例使用 3.12。Linux 服务包包含 3.12 的原生加速依赖和其他受支持版本的通用依赖。打包后运行 `python3.11 -IB scripts/test-remote-bundle.py` 可验证离线安装、状态接口和首页，也可换成其他受支持的版本。

## macOS

开发客户端需要 macOS 14 或更高版本、Xcode Command Line Tools、Node.js 24、npm、Python 3.10–3.14、pip 和 ripgrep。首次构建需要访问 npm 和 PyPI。

```bash
bash scripts/build-remote.sh
bash mac/build.sh --remote-dir "$PWD/dist/remote"
open "dist/mac/Vibe Anywhere.app"
```

运行 `bash mac/build.sh --test-ssh-config` 测试配置、恢复和配对。若要实测登录和续期，将 `VIBE_TEST_SSH_HOST` 设为已获授权的 SSH 别名。测试默认使用服务端口 18765，可用 `VIBE_TEST_SSH_PORT` 修改。测试不会接入终端会话。

## Android

使用 JDK 17、Android SDK Platform 35、Build Tools 35.0.1 和 Bash。把 `ANDROID_SDK_ROOT` 设为本机 SDK 路径。示例从 Maven Central 下载 JSch，脚本会获取其他缺失的 JAR 并核对摘要。

```bash
mkdir -p .build
export JSCH_JAR="$PWD/.build/jsch-2.28.8.jar"
curl -fL https://repo.maven.apache.org/maven2/com/github/mwiede/jsch/2.28.8/jsch-2.28.8.jar -o "$JSCH_JAR"
bash android/tests/run.sh
bash android/tests/run-qr.sh
bash android/tests/run-import.sh
bash android/build.sh
```

产物在 `android/dist/`。可用 `BCPROV_JAR`、`ZXING_JAR`、`ANDROID_JSON_JAR` 指向本地依赖。首次构建默认在 `android/.signing/` 生成测试密钥。请私下备份并保管签名材料。覆盖安装需要同一签名。

<a id="ipa"></a>
## iOS 与 iPadOS

[安装预编译 IPA](../../ios/README.md#ipa) 可以跳过本节。构建真机包需要 Mac、带 iOS SDK 的完整 Xcode、Swift 6.2 以上、Python 3.12 和 Node.js。首次构建会下载锁定版本的 Swift 依赖。无需模拟器、Apple 账号或证书。

```bash
swift test --package-path ios --only-use-versions-from-resolved-file -j 3
node --test ios/Tests/bridge.test.cjs
python3.12 scripts/package-ios.py
cd "dist/ios-v$(node -p "require('./packaging/package.json').version")"
shasum -a 256 -c SHA256SUMS
```

`MARKETING_VERSION` 使用不带预发布后缀的版本号，每次分发同步递增 Debug 和 Release 的 `CURRENT_PROJECT_VERSION`。脚本拒绝覆盖已有目录。完成后回到仓库根目录。

1. 在已审核的提交上手动运行 [iOS 工作流](../../.github/workflows/ios.yml)，或推送匹配的 `ios-v` 标签触发。工作流只生成构件。解压下载的构件，校验 IPA，在 iPhone 和 iPad 上按[真机清单](../../ios/README.md#测试)自签测试。
2. 将测试过的原始 `-unsigned.ipa` 与其他客户端放入同一版发布目录，统一生成 `SHA256SUMS`。个人签名包、证书和描述文件留在本机。iOS 和 iPadOS 使用手动签名与更新。

## 四端测试包

默认打包四端。先生成 Linux 工作台，再用同一份工作台构建各端。将 Windows ZIP 放在 `dist/`，按上节生成未签名 IPA。合包脚本会核对版本、内置工作台文件和 IPA 设备支持范围。签名机上设置 `VIBE_REQUIRE_EMBEDDED_WORKSPACE=1` 可在任一移动端缺少内置工作台时中止打包。仅单独测试 Mac 和 Android 时可显式传入 `--mac-android`。

在 Mac 上准备好两端构建环境。妥善保管 Android 签名目录，使用全新的输出路径。Mac 版默认使用本地签名。如需 Developer ID 签名和公证，参阅 [Mac 分发指南](../../mac/RELEASE.md)。

```bash
version=$(node -p "require('./packaging/package.json').version")
export VIBE_REMOTE_OUTPUT="$PWD/dist/remote-$version"
export VIBE_ANYWHERE_MAC_OUTPUT="$PWD/dist/mac-$version"
bash scripts/build-remote.sh
bash mac/build.sh --remote-dir "$VIBE_REMOTE_OUTPUT"
# export VIBE_ANDROID_WORKSPACE_KEY="$PWD/.signing/ota-ed25519.pem"
bash android/build.sh
bash scripts/package-client-beta.sh "$VIBE_ANYWHERE_MAC_OUTPUT/Vibe Anywhere.app" "$VIBE_REMOTE_OUTPUT" --all
(cd "dist/clients-$version" && shasum -a 256 -c SHA256SUMS)
```

在签名机上设置 `VIBE_ANDROID_WORKSPACE_KEY` 为签名密钥路径，可在 APK 中内置工作台。需要在 IPA 中内置工作台时，先生成 Linux 包，再保留 `VIBE_REMOTE_OUTPUT` 并设置 `VIBE_IOS_WORKSPACE_KEY` 为同一密钥路径，运行上节的 IPA 打包脚本。密钥留在签名机。未内置工作台的客户端会从 GitHub 下载。

真机测试包括 Wi-Fi 与移动网络切换、锁屏 10 秒、5 分钟和 30 分钟，以及多会话过夜。Mac 上还要测试睡眠唤醒、切换 VPN 和多个预览窗口。记录恢复时间、隧道重建和页面重载次数，并核对草稿和终端是否回到原来的标签。

## 签名与发布

在干净、已审核的同一提交上构建四端。使用 OpenSSL 3、Python 3.12 和 Android SDK。将 [Windows ZIP](../../windows/README.md) 放入 `dist/clients-<版本>/`。两个桌面客户端必须内置相同的 Linux 服务文件。发布附件 `update.json` 的签名覆盖仓库、版本及 Mac、Windows、Android 安装包和 Linux 工作台 ZIP 的构建号、大小和 SHA-256。签名前会逐项核对工作台 ZIP 与 Mac 内置的安装器和服务包。

独立分发的分支应在构建前更换仓库名和公钥。首次用 `(umask 077 && mkdir -p .signing && test ! -e .signing/ota-ed25519.pem && openssl genpkey -algorithm ED25519 -out .signing/ota-ed25519.pem)` 生成自己的密钥，将私钥保存在 `.signing/ota-ed25519.pem`，权限设为 `0600`。`publicKey` 使用 Ed25519 原始 32 字节公钥的 Base64。私钥和 Android 签名目录需离线备份。后续版本沿用原密钥并递增各端构建号。

```bash
set -e
version=$(node -p "require('./packaging/package.json').version")
folder="$PWD/dist/clients-$version"
test -z "$(git status --porcelain)"
git archive --format=zip --prefix=VibeAnywhere/ -o "$folder/vibe-anywhere-$version-source.zip" HEAD
(cd dist && zip -X "$folder/vibe-anywhere-$version-remote.zip" "remote-$version"/{bootstrap.py,server.tar.gz,SHA256SUMS})
cp "dist/ios-v$version/"*-unsigned.ipa "$folder/"
python3.12 scripts/sign-update.py "$folder"
python3.12 scripts/sign-update.py "$folder" --verify
export VIBE_TEST_RELEASE_DIR="$folder"
bash mac/build.sh --test-ssh-config
bash android/tests/run-import.sh
(cd "$folder" && shasum -a 256 *.apk *.zip *.ipa update.json > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
```

验收完成后，在对应提交上创建 GitHub Release 草稿，标签使用 `v` 加已验证的版本号。上传同目录的四端安装包、Linux 服务 ZIP、源码 ZIP、`update.json` 和 `SHA256SUMS`，核验后发布。

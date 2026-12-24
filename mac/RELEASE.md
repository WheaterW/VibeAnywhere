# Mac 直发包

[English](RELEASE.en.md) · [构建与测试](../docs/zh-CN/build.md)

从独立版项目根目录执行。以下命令假定远端包已生成，`REMOTE` 指向包含 `bootstrap.py` 和 `server.tar.gz` 的绝对路径。只做本地测试时，省略 `--developer-id` 可沿用本地临时签名。发行脚本会拒绝这种签名。

## 构建待公证包

在「钥匙串访问」中找到有效的 Developer ID Application 身份，确认有对应私钥。把该证书的 40 位 SHA-1 指纹填入 `CERT_SHA1`，去掉分隔符。签名时 `codesign` 会向 Apple 请求安全时间戳。缺少指定身份时构建停止。

```bash
export VIBE_ANYWHERE_MAC_OUTPUT="$PWD/dist/mac-signed"
APP="$VIBE_ANYWHERE_MAC_OUTPUT/Vibe Anywhere.app"
OUT="$PWD/dist/mac-release"
bash mac/build.sh --remote-dir "${REMOTE:?}" --developer-id "${CERT_SHA1:?}"
bash mac/package-release.sh --prepare "$APP" "$OUT"
```

最后一行输出待公证 ZIP 路径。它带有 `-for-notarization.zip` 后缀。构建和打包脚本都不会提交安装包。脚本校验双架构签名、强化运行时、安全时间戳、远端包摘要和版本信息。已有输出将保留，重新构建时请选择新目录。

## 单独提交 Apple

以下步骤会把待公证 ZIP 上传给 Apple。经发布负责人确认后，将上一步输出的完整路径填入 `NOTARY_ZIP`，将用 `notarytool store-credentials` 配置的钥匙串配置名填入 `NOTARY_PROFILE`。

```bash
xcrun notarytool submit "${NOTARY_ZIP:?}" --keychain-profile "${NOTARY_PROFILE:?}" --wait
```

仅在结果为 `Accepted` 后继续。若未通过，用返回的提交 ID 查看日志，修复后重新签名和提交。

```bash
xcrun notarytool log "${SUBMISSION_ID:?}" --keychain-profile "${NOTARY_PROFILE:?}"
```

## 生成最终 ZIP

给同一份已签名的 App 装订公证票据，然后重新打包。此时不要改动程序或内置远端组件。

```bash
xcrun stapler staple "$APP"
bash mac/package-release.sh --release "$APP" "$OUT"
```

`--release` 从新生成的 ZIP 解压 App，验证签名、票据及 Gatekeeper 评估。通过后才会在输出目录生成 `vibe-anywhere-版本-macos-universal.zip` 和对应的 `.sha256`。用另一台 Mac 经实际分发渠道下载这个最终包，验证首次启动、SSH 登录、安装或升级远端组件，以及重连。

Apple 提供了[公证流程说明](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)和[签名证书要求](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements)。

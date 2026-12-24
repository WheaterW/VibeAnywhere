# Direct distribution for macOS

[简体中文](RELEASE.md) · [Build and test](../docs/en/build.md)

Run these commands from the repository root. Set `REMOTE` to the absolute path of a verified directory containing `bootstrap.py` and `server.tar.gz`. The local test build can omit `--developer-id`. The release script requires a Developer ID signature.

## Prepare the archive

In Keychain Access, find a valid Developer ID Application identity with its private key. Set `CERT_SHA1` to the 40-character certificate fingerprint without separators. Signing requests a secure timestamp from Apple. A missing identity stops the build.

```bash
export VIBE_ANYWHERE_MAC_OUTPUT="$PWD/dist/mac-signed"
APP="$VIBE_ANYWHERE_MAC_OUTPUT/Vibe Anywhere.app"
OUT="$PWD/dist/mac-release"
bash mac/build.sh --remote-dir "${REMOTE:?}" --developer-id "${CERT_SHA1:?}"
bash mac/package-release.sh --prepare "$APP" "$OUT"
```

The last line prints the ZIP path ending in `-for-notarization.zip`. These scripts build locally. They check both architectures, the signature, hardened runtime, timestamp, service bundle digest, and version. Pick a fresh output directory for each rebuild.

## Submit to Apple

This step uploads the archive. With the release maintainer's approval, set `NOTARY_ZIP` to the full path above and `NOTARY_PROFILE` to a keychain profile configured with `notarytool store-credentials`.

```bash
xcrun notarytool submit "${NOTARY_ZIP:?}" --keychain-profile "${NOTARY_PROFILE:?}" --wait
```

Continue only after `Accepted`. For any other result, inspect the submission log, fix the issue, sign again, and resubmit.

```bash
xcrun notarytool log "${SUBMISSION_ID:?}" --keychain-profile "${NOTARY_PROFILE:?}"
```

## Package the accepted build

Staple the ticket to the same app. Keep the app and embedded bundle unchanged.

```bash
xcrun stapler staple "$APP"
bash mac/package-release.sh --release "$APP" "$OUT"
```

The release script extracts the final archive and checks its signature, ticket, and Gatekeeper result before writing the universal ZIP and its checksum. Test a download on another Mac through the intended distribution channel. Verify first launch, SSH login, host setup or upgrade, and reconnect.

See Apple's [notarization guide](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) and [certificate requirements](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements).

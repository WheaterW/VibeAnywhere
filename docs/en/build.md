# Build and test

[简体中文](../zh-CN/build.md) · [Quickstart](quickstart.md) · [Architecture](architecture.md) · [Contributing](../../CONTRIBUTING.md)

To install the Mac app, use the [universal ZIP](quickstart.md#macos). The commands below are for contributors. Run them from the repository root. For documentation changes, run `python3.12 scripts/check-docs.py`.

## Workspace and Linux service

Use CPython 3.12, Node.js 24, npm, Bash, tmux, and Poppler's `pdfinfo` and `pdftoppm`. The tests use synthetic data and local sockets. You can run them without an SSH account or model key.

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

The wheel lock covers Linux x86_64 and aarch64. On macOS, the commands install aiohttp separately. Check the results for skipped tests.

<a id="linux"></a>
## Build just the Linux service

Run `bash scripts/build-remote.sh` on a computer with Bash, Node.js 24, npm, Python 3.10–3.14, pip, and `shasum`. Follow the [manual installation steps](quickstart.md#manual) from `dist/remote`. The Mac build instructions below already include this step.

The commands above use 3.12 for development. The Linux bundle includes native 3.12 wheels and universal wheels for the other supported interpreters. Use `python3.11 -IB scripts/test-remote-bundle.py` after packaging to test offline installation, the status endpoint and the homepage. Substitute any supported Python version.

## macOS

To build the client, use macOS 14 or later with Xcode Command Line Tools, Node.js 24, npm, Python 3.10–3.14, pip, and ripgrep. The first build fetches packages from npm and PyPI.

```bash
bash scripts/build-remote.sh
bash mac/build.sh --remote-dir "$PWD/dist/remote"
open "dist/mac/Vibe Anywhere.app"
```

Run `bash mac/build.sh --test-ssh-config` for configuration, recovery, and pairing tests. For a live login and renewal test, set `VIBE_TEST_SSH_HOST` to an authorized SSH alias. The test uses service port 18765 unless you set `VIBE_TEST_SSH_PORT`. It does not attach to a terminal.

## Android

Use JDK 17, Android SDK Platform 35, Build Tools 35.0.1, and Bash. Set `ANDROID_SDK_ROOT` to your SDK path. This example downloads JSch from Maven Central. The scripts fetch missing companion JARs and check their hashes.

```bash
mkdir -p .build
export JSCH_JAR="$PWD/.build/jsch-2.28.8.jar"
curl -fL https://repo.maven.apache.org/maven2/com/github/mwiede/jsch/2.28.8/jsch-2.28.8.jar -o "$JSCH_JAR"
bash android/tests/run.sh
bash android/tests/run-qr.sh
bash android/tests/run-import.sh
bash android/build.sh
```

Find the APK in `android/dist/`. Set `BCPROV_JAR`, `ZXING_JAR`, or `ANDROID_JSON_JAR` to use local dependency files. The first build generates a test key under `android/.signing/` by default. Keep the signing material private and backed up. Updates require the same signing key.

<a id="ipa"></a>
## iOS and iPadOS

Skip this section to [install the prebuilt IPA](../../ios/README.en.md#ipa). To build for devices, use a Mac with full Xcode and the iOS SDK, Swift 6.2 or newer, Python 3.12 and Node.js. The first build fetches pinned Swift dependencies. You can build without a simulator, Apple Account or signing certificate.

```bash
swift test --package-path ios --only-use-versions-from-resolved-file -j 3
node --test ios/Tests/bridge.test.cjs
python3.12 scripts/package-ios.py
cd dist/ios-v0.1.0-beta.1
shasum -a 256 -c SHA256SUMS
```

The example uses `MARKETING_VERSION=0.1.0` and `CURRENT_PROJECT_VERSION=1`. Increment the build number in both Debug and Release for each release. The directory and tag use `ios-v<version>-beta.<build>`. Packaging refuses to overwrite an existing directory. Return to the repository root afterward.

1. Run the [iOS workflow](../../.github/workflows/ios.yml) manually on a reviewed commit or push a matching `ios-v` tag. It only builds artifacts. Extract the artifact, verify the IPA, sign locally and run the [hardware checklist](../../ios/README.en.md#tests) on both iPhone and iPad.
2. Create a GitHub prerelease at that same commit. Attach the tested original `-unsigned.ipa` and its matching `SHA256SUMS`. Link both installation guides in the release notes. Keep personal signatures, certificates and profiles local. iOS releases are independent and omit `update.json`.

## Package a macOS and Android beta for testing

Prepare both build environments on a Mac. Keep the Android signing directory private and start with fresh output paths. The Mac beta uses an ad hoc signature. For optional Developer ID signing and notarization, see the [Mac release guide](../../mac/RELEASE.en.md).

```bash
version=$(node -p "require('./packaging/package.json').version")
export VIBE_REMOTE_OUTPUT="$PWD/dist/remote-$version"
export VIBE_ANYWHERE_MAC_OUTPUT="$PWD/dist/mac-$version"
bash scripts/build-remote.sh
bash mac/build.sh --remote-dir "$VIBE_REMOTE_OUTPUT"
bash android/build.sh
bash scripts/package-client-beta.sh "$VIBE_ANYWHERE_MAC_OUTPUT/Vibe Anywhere.app" "$VIBE_REMOTE_OUTPUT"
(cd "dist/clients-$version" && shasum -a 256 -c SHA256SUMS)
```

Test Wi-Fi and cellular transitions, screen locks of 10 seconds, 5 minutes, and 30 minutes, and multiple sessions overnight. On Mac, check sleep and wake, VPN switches, and multiple preview windows. Record recovery time, tunnel rebuilds, page reloads, and whether drafts and terminals return to their original tabs.

## Signing and publishing for macOS and Android

Maintainers should package a clean, reviewed commit as above. The commands below require OpenSSL 3, Python 3.12, and the Android SDK. Both clients embed `packaging/update.json` with the repository name and verification key. The generated release asset `update.json` carries a signature over the repository, version, and both client packages’ build numbers, sizes, and SHA-256 digests. Keep the two files separate.

Independent distributors should replace the repository and public key before building. Generate your own key once with `(umask 077 && mkdir -p .signing && test ! -e .signing/ota-ed25519.pem && openssl genpkey -algorithm ED25519 -out .signing/ota-ed25519.pem)`. Store the private key in `.signing/ota-ed25519.pem` with mode `0600`. Set `publicKey` to the Base64 encoding of the raw 32-byte Ed25519 public key. Back up this key pair and the Android signing directory offline. Reuse the signing keys and increment both build numbers for each update.

```bash
set -e
version=$(node -p "require('./packaging/package.json').version")
folder="$PWD/dist/clients-$version"
test -z "$(git status --porcelain)"
git archive --format=zip --prefix=VibeAnywhere/ -o "$folder/vibe-anywhere-$version-source.zip" HEAD
(cd dist && zip -X "$folder/vibe-anywhere-$version-remote.zip" "remote-$version"/{bootstrap.py,server.tar.gz,SHA256SUMS})
python3.12 scripts/sign-update.py "$folder"
python3.12 scripts/sign-update.py "$folder" --verify
export VIBE_TEST_RELEASE_DIR="$folder"
bash mac/build.sh --test-ssh-config
bash android/tests/run-import.sh
(cd "$folder" && shasum -a 256 *.apk *.zip update.json > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
```

These commands only create local files. After testing, draft a GitHub Release with a tag such as `v0.2.0-beta.24` and mark it as a pre-release. Attach the Mac ZIP, Android APK, Linux service ZIP, source ZIP, `update.json`, and `SHA256SUMS` from that directory. Verify the assets before publishing. Give each fix a new version and tag.

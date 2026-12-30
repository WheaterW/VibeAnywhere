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
cd "dist/ios-v$(node -p "require('./packaging/package.json').version")"
shasum -a 256 -c SHA256SUMS
```

Set `MARKETING_VERSION` to the version without the prerelease suffix. Increment `CURRENT_PROJECT_VERSION` for both Debug and Release on each distribution. Packaging refuses to overwrite an existing directory. Return to the repository root afterward.

1. Run the [iOS workflow](../../.github/workflows/ios.yml) manually on a reviewed commit or push a matching `ios-v` tag. It only builds artifacts. Extract the artifact, verify the IPA, sign locally and run the [hardware checklist](../../ios/README.en.md#tests) on both iPhone and iPad.
2. Place the tested original `-unsigned.ipa` alongside the other clients for the same release and generate one `SHA256SUMS`. Keep personal signatures, certificates and profiles local. Sign and update manually on iOS and iPadOS.

## Package all four clients

Packaging defaults to all four clients. Generate the Linux workspace first and use it for each client. Place the Windows ZIP in `dist/` and build the unsigned IPA as described above. Packaging checks versions, embedded workspace files and IPA device support. Set `VIBE_REQUIRE_EMBEDDED_WORKSPACE=1` on the signing machine to reject missing mobile workspaces. Use `--mac-android` only for a separate two-client test.

Prepare both build environments on a Mac. Keep the Android signing directory private and start with fresh output paths. The Mac app uses an ad hoc signature. For optional Developer ID signing and notarization, see the [Mac release guide](../../mac/RELEASE.en.md).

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

On the signing host, set `VIBE_ANDROID_WORKSPACE_KEY` to the signing key path for a bundled APK. To bundle the same workspace in the IPA, first build the Linux package, keep `VIBE_REMOTE_OUTPUT` set, and set `VIBE_IOS_WORKSPACE_KEY` to the same key path before running the IPA packaging script above. Keep the key on the signing host. Apps without the bundle download it from GitHub.

Test Wi-Fi and cellular transitions, screen locks of 10 seconds, 5 minutes, and 30 minutes, and multiple sessions overnight. On Mac, check sleep and wake, VPN switches, and multiple preview windows. Record recovery time, tunnel rebuilds, page reloads, and whether drafts and terminals return to their original tabs.

## Signing and publishing

Build all four clients from the same clean, reviewed commit. Use OpenSSL 3, Python 3.12 and the Android SDK. Copy the [Windows ZIP](../../windows/README.en.md) into `dist/clients-<version>/`. Both desktop packages must embed identical Linux files. The signed `update.json` covers the repository, version, build numbers, sizes and SHA-256 digests for Mac, Windows, Android and the Linux workspace ZIP. Signing checks that the ZIP contains the same installer and server bundle as the Mac client.

Independent distributors should replace the repository and public key before building. Generate your own key once with `(umask 077 && mkdir -p .signing && test ! -e .signing/ota-ed25519.pem && openssl genpkey -algorithm ED25519 -out .signing/ota-ed25519.pem)`. Store the private key in `.signing/ota-ed25519.pem` with mode `0600`. Set `publicKey` to the Base64 encoding of the raw 32-byte Ed25519 public key. Back up this key pair and the Android signing directory offline. Reuse the signing keys and increment each build number for every update.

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

After testing, draft a GitHub Release at the reviewed commit using `v` followed by the tested version. Attach the four tested clients, Linux ZIP, source ZIP, `update.json` and `SHA256SUMS` from the same folder. Verify the assets before publishing.

#!/usr/bin/env bash
# Bundle local test builds. For notarized distribution use mac/package-release.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
app=${1:?Provide the built .app}
remote=${2:?Provide the verified remote bundle directory}
tool="${ANDROID_SDK_ROOT:?}/build-tools/35.0.1"
plist="$app/Contents/Info.plist"
version=$(plutil -extract VibeClientVersion raw "$plist")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$ ]]
[[ $(plutil -extract CFBundleIdentifier raw "$plist") == app.vibeanywhere.standalone.mac ]]
codesign --verify --strict --all-architectures "$app"
# Some Xcode versions parse a second architecture as another input file.
for arch in arm64 x86_64; do
    xcrun lipo "$app/Contents/MacOS/VibeAnywhere" -verify_arch "$arch"
done
(cd "$remote" && shasum -a 256 -c SHA256SUMS)
service_version=$(tar -xOzf "$remote/server.tar.gz" manifest.json | plutil -extract version raw -)
embedded_version=$(plutil -extract version raw "$app/Contents/Resources/remote/manifest.json")
if [[ "$service_version" != "$version" || "$embedded_version" != "$version" ]]; then
    echo "Version mismatch: Mac $version, embedded manifest $embedded_version, server $service_version" >&2
    exit 1
fi
for file in bootstrap.py server.tar.gz; do
    cmp "$remote/$file" "$app/Contents/Resources/remote/$file"
done
apk="android/dist/Vibe-Anywhere-$version.apk"
"$tool/zipalign" -c -p 4 "$apk"
"$tool/apksigner" verify "$apk"
package=$("$tool/aapt2" dump badging "$apk" | sed -n '1p')
[[ "$package" == "package: name='app.vibeanywhere.android' "*"versionName='$version'"* ]]
printf '%s\n' "$package"
out="dist/clients-$version"
if [[ -e "$out" ]]; then
    echo "Release already exists at $out" >&2
    exit 1
fi
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/.beta.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/beta"
zip="vibe-anywhere-$version-macos-universal.zip"
ditto --norsrc --noextattr --noacl -c -k --keepParent "$app" "$stage/beta/$zip"
ditto -x -k "$stage/beta/$zip" "$stage/check"
codesign --verify --strict --all-architectures "$stage/check/Vibe Anywhere.app"
install -m 644 "$apk" "$stage/beta/vibe-anywhere-$version-android.apk"
(cd "$stage/beta" && shasum -a 256 *.apk *.zip > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
mv "$stage/beta" "$out"
printf '%s\n' "$PWD/$out"

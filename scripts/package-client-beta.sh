#!/usr/bin/env bash
# Bundle local test builds. For notarized distribution use mac/package-release.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
app=${1:?Provide the built .app}
remote=${2:?Provide the verified remote bundle directory}
mode=${3:---all}
case "$mode" in
    --all|--mac-android) ;;
    *) echo "Expected --all or --mac-android" >&2; exit 1 ;;
esac
tool="${ANDROID_SDK_ROOT:?}/build-tools/35.0.1"
plist="$app/Contents/Info.plist"
version=$(plutil -extract VibeClientVersion raw "$plist")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-(beta|rc)\.[1-9][0-9]{0,8})?$ ]]
[[ "$version" == "$(node -p "require('./packaging/package.json').version")" ]] || {
    echo "Mac version differs from packaging/package.json" >&2; exit 1
}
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
if [[ "$mode" == --all ]]; then
    win="vibe-anywhere-$version-windows-x64.zip"
    ipa="vibe-anywhere-ios-$version-unsigned.ipa"
    install -m 644 "dist/$win" "dist/ios-v$version/$ipa" "$stage/beta"
    python3 - "$stage/beta" "$remote" "$version" "$win" "$ipa" <<'PY'
from pathlib import Path
import hashlib
import io
import os
import plistlib
import re
import sys
import tarfile
from zipfile import ZipFile

dest, remote = map(Path, sys.argv[1:3])
version, win, ipa = sys.argv[3:]
with ZipFile(dest / ipa) as app:
    plist, = [name for name in app.namelist() if re.fullmatch(r"Payload/[^/]+\.app/Info.plist", name)]
    info = plistlib.loads(app.read(plist))
    if info["VibeClientVersion"] != version or sorted(info["UIDeviceFamily"]) != [1, 2]:
        sys.exit("Expected a matching iPhone and iPad build")
for filename, root in [(ipa, plist.removesuffix("Info.plist")), (f"vibe-anywhere-{version}-android.apk", "assets/")]:
    with ZipFile(dest / filename) as app:
        if not {root + "workspace.zip", root + "workspace.json"}.intersection(app.namelist()):
            if os.environ.get("VIBE_REQUIRE_EMBEDDED_WORKSPACE") == "1":
                sys.exit(f"{filename} is missing its embedded workspace")
            continue
        app.getinfo(root + "workspace.json")
        with ZipFile(io.BytesIO(app.read(root + "workspace.zip"))) as embedded:
            for name in ("server.tar.gz", "bootstrap.py", "SHA256SUMS"):
                if embedded.read(f"remote-{version}/{name}") != (remote / name).read_bytes():
                    sys.exit(f"{filename} and Linux differ at {name}")
with ZipFile(dest / win) as desktop:
    # Compress-Archive may use backslashes in archive member names.
    members = {name.replace("\\", "/"): name for name in desktop.namelist()}
    if len(members) != len(desktop.namelist()):
        sys.exit("Duplicate Windows archive entry")
    def read_windows(name):
        return desktop.read(members[name])
    # Bundle.cs embeds the version and both digests as .NET string constants.
    # Catch a stale executable even if someone replaced its remote/ directory.
    exe = read_windows("windows/VibeAnywhere.exe")
    if version.encode("utf-16le") not in exe:
        sys.exit("Windows executable does not contain the expected version")
    for name in ("server.tar.gz", "bootstrap.py", "SHA256SUMS"):
        data = (remote / name).read_bytes()
        if read_windows("windows/remote/" + name) != data:
            sys.exit(f"Windows and Mac bundles differ at {name}")
        if name != "SHA256SUMS" and hashlib.sha256(data).hexdigest().encode("utf-16le") not in exe:
            sys.exit(f"Windows executable expects a different {name}")
    with tarfile.open(remote / "server.tar.gz") as service:
        for member in service:
            if member.isfile() and member.name.startswith("static/") and not member.name.endswith(".gz"):
                if read_windows("windows/" + member.name) != service.extractfile(member).read():
                    sys.exit(f"Windows and Linux differ at {member.name}")
    index = read_windows("windows/static/index.html").decode()
    for asset in re.findall(r'(?:src|href)="/static/([^"]+)"', index):
        desktop.getinfo(members["windows/static/" + asset])
with ZipFile(dest / f"vibe-anywhere-{version}-remote.zip", "x") as bundle:
    for name in ("server.tar.gz", "bootstrap.py", "SHA256SUMS"):
        bundle.write(remote / name, f"remote-{version}/{name}")
PY
fi
(cd "$stage/beta" && shasum -a 256 * > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
mv "$stage/beta" "$out"
printf '%s\n' "$PWD/$out"

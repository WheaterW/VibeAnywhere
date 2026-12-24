#!/usr/bin/env bash
# Only package existing, signed builds. Submission and stapling are explicit steps.
set -euo pipefail

if [[ $# != 3 || ( ${1:-} != --prepare && ${1:-} != --release ) ]]; then
    printf 'Usage: bash mac/package-release.sh --prepare|--release "/path/to/Vibe Anywhere.app" /path/to/output\n' >&2
    exit 2
fi
mode=$1
app=$(cd "$2" && pwd -P)
output=$3
if [[ ${app##*/} != 'Vibe Anywhere.app' || -z "$output" ]]; then
    printf 'Expected Vibe Anywhere.app and a separate output directory.\n' >&2
    exit 2
fi

verify_signature() {
    local bundle=$1 arch details
    # Developer ID Application certificate extension, as documented in Apple TN3127.
    local requirement='anchor apple generic and identifier "app.vibeanywhere.standalone.mac" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists'
    if ! /usr/bin/codesign --verify --strict --all-architectures -R="$requirement" "$bundle"; then
        printf 'A valid Vibe Anywhere Developer ID Application signature is required.\n' >&2
        exit 1
    fi
    for arch in arm64 x86_64; do
        details=$(/usr/bin/codesign --display --verbose=4 --architecture "$arch" "$bundle" 2>&1)
        if ! grep -Eq '^CodeDirectory .*flags=.*runtime' <<< "$details" ||
           ! grep -q '^Timestamp=' <<< "$details"; then
            printf 'Missing hardened runtime or secure timestamp for %s.\n' "$arch" >&2
            exit 1
        fi
    done
}

verify_signature "$app"
remote="$app/Contents/Resources/remote"
version=$(/usr/bin/plutil -extract VibeClientVersion raw "$app/Contents/Info.plist")
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]] ||
   [[ $(shasum -a 256 "$remote/server.tar.gz" | cut -d ' ' -f 1) != "$(cat "$remote/server.sha256")" ]] ||
   ! tar -xOzf "$remote/server.tar.gz" manifest.json | cmp - "$remote/manifest.json"; then
    printf 'The embedded remote bundle failed its version or integrity check.\n' >&2
    exit 1
fi

name="vibe-anywhere-$version-macos-universal"
if [[ "$mode" == --prepare ]]; then
    name="$name-for-notarization"
fi
zip="$name.zip"
mkdir -p "$output"
output=$(cd "$output" && pwd -P)
if [[ "$output" == "$app" || "$output" == "$app/"* ]]; then
    printf 'The output directory must be outside Vibe Anywhere.app.\n' >&2
    exit 2
fi
if [[ -e "$output/$zip" || -e "$output/$zip.sha256" ]]; then
    printf 'Refusing to replace an existing package in %s.\n' "$output" >&2
    exit 1
fi
scratch=$(mktemp -d "$output/.package.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT
ditto -c -k --sequesterRsrc --keepParent "$app" "$scratch/$zip"
ditto -x -k "$scratch/$zip" "$scratch/check"
unpacked="$scratch/check/Vibe Anywhere.app"
verify_signature "$unpacked"
if [[ "$mode" == --release ]]; then
    xcrun stapler validate "$unpacked"
    /usr/sbin/spctl --assess --type execute --verbose=4 "$unpacked"
fi
(cd "$scratch" && shasum -a 256 "$zip" > "$zip.sha256" && shasum -a 256 -c "$zip.sha256")
mv "$scratch/$zip" "$scratch/$zip.sha256" "$output/"
printf '%s\n' "$output/$zip"

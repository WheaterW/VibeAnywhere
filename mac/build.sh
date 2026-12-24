#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
remote_dir=../dist/remote
identity=
test_ssh_config=false
usage() {
    printf 'Usage: bash mac/build.sh [--remote-dir /path/to/remote] [--developer-id CERT_SHA1]\n       bash mac/build.sh --test-ssh-config\n'
}
if [[ ${1:-} == --test-ssh-config && $# == 1 ]]; then
    test_ssh_config=true
    shift
fi
while [[ $# -gt 0 ]]; do
    case "$1" in
        --help) usage; exit 0 ;;
        --remote-dir)
            [[ -n ${2:-} ]] || { usage >&2; exit 2; }
            remote_dir=$2
            ;;
        --developer-id)
            if [[ -n "$identity" || ! ${2:-} =~ ^[[:xdigit:]]{40}$ ]]; then
                printf 'Provide the 40-digit SHA-1 fingerprint of one Developer ID Application identity.\n' >&2
                exit 2
            fi
            identity=$(printf '%s' "$2" | tr '[:lower:]' '[:upper:]')
            ;;
        *) usage >&2; exit 2 ;;
    esac
    shift 2
done
if [[ -n "$identity" ]]; then
    # Require an exact valid identity. Never fall back to ad hoc signing.
    if ! /usr/bin/security find-identity -v -p codesigning |
        awk -v fingerprint="$identity" '$2 == fingerprint && /"Developer ID Application: / { found = 1 } END { exit !found }'
    then
        printf 'No valid Developer ID Application identity with that fingerprint in the keychain.\n' >&2
        exit 1
    fi
fi
if ! $test_ssh_config && [[ ! -s "$remote_dir/bootstrap.py" || ! -s "$remote_dir/server.tar.gz" ]]; then
    printf 'Build the remote bundle first. Missing files in %s\n' "$remote_dir" >&2
    exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
app="$scratch/Vibe Anywhere.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/remote"
clang_options=()
swift_headers="$(dirname "$(dirname "$(xcrun --find swiftc)")")/include/swift"
if rg -q '^module SwiftBridging' "$swift_headers/module.modulemap" 2>/dev/null &&
   rg -q '^module SwiftBridging' "$swift_headers/bridging.modulemap" 2>/dev/null; then
    : > "$scratch/empty.modulemap"
    cat > "$scratch/overlay.json" <<EOF
{"version":0,"use-external-names":false,"roots":[{"type":"file","name":"$swift_headers/module.modulemap","external-contents":"$scratch/empty.modulemap"}]}
EOF
    clang_options=(-vfsoverlay "$scratch/overlay.json" -Xcc -ivfsoverlay -Xcc "$scratch/overlay.json")
fi
if $test_ssh_config; then
    xcrun swiftc -swift-version 5 \
      ${clang_options[@]+"${clang_options[@]}"} -module-cache-path "$scratch/test-cache" \
      AppLanguage.swift ReleaseFeed.swift SSH.swift Recovery.swift SSHConfig.swift WorkspacePreferences.swift PhoneConfiguration.swift PhonePairing.swift tests/main.swift -o "$scratch/test-ssh-config"
    "$scratch/test-ssh-config" -vibeUILanguage zh-CN
    if [[ -n ${VIBE_TEST_SSH_HOST:-} ]]; then
        xcrun swiftc -swift-version 5 \
          ${clang_options[@]+"${clang_options[@]}"} -module-cache-path "$scratch/test-cache" \
          AppLanguage.swift SSH.swift tests/TunnelSmoke.swift -o "$scratch/test-tunnel"
        "$scratch/test-tunnel" "$VIBE_TEST_SSH_HOST" "${VIBE_TEST_SSH_PORT:-18765}"
    fi
    exit
fi
build_arch() {
    local arch="$1"
    xcrun swiftc -swift-version 5 -O -target "$arch-apple-macosx14.0" \
      ${clang_options[@]+"${clang_options[@]}"} -module-cache-path "$scratch/cache-$arch" \
      main.swift ClientUpdates.swift InteractivePreview.swift AppLanguage.swift ReleaseFeed.swift SSH.swift Recovery.swift SSHConfig.swift WorkspacePreferences.swift PhoneConfiguration.swift PhonePairing.swift PhoneEnrollment.swift -o "$scratch/$arch"
}
for arch in arm64 x86_64; do
    build_arch "$arch"
    rm -rf "$scratch/cache-$arch"
done
xcrun lipo -create "$scratch/arm64" "$scratch/x86_64" -output "$app/Contents/MacOS/VibeAnywhere"
install -m 644 Info.plist "$app/Contents/Info.plist"
for lang in en zh-Hans; do
    mkdir -p "$app/Contents/Resources/$lang.lproj"
    install -m 644 "Resources/$lang.lproj/InfoPlist.strings" "$app/Contents/Resources/$lang.lproj/"
done
install -m 644 ../packaging/update.json "$app/Contents/Resources/"
install -m 644 ../LICENSE ../NOTICE ../THIRD-PARTY-NOTICES.md "$app/Contents/Resources/"
install -m 644 Resources/VibeAnywhere.icns "$app/Contents/Resources/VibeAnywhere.icns"
install -m 644 "$remote_dir/bootstrap.py" "$remote_dir/server.tar.gz" "$app/Contents/Resources/remote/"
tar -xOzf "$app/Contents/Resources/remote/server.tar.gz" manifest.json \
  > "$app/Contents/Resources/remote/manifest.json"
shasum -a 256 "$app/Contents/Resources/remote/server.tar.gz" | cut -d ' ' -f 1 \
  > "$app/Contents/Resources/remote/server.sha256"
if [[ -n "$identity" ]]; then
    /usr/bin/codesign --force --options runtime --timestamp --sign "$identity" "$app"
else
    /usr/bin/codesign --force --sign - "$app"
fi
/usr/bin/codesign --verify --strict --all-architectures "$app"
xcrun lipo -archs "$app/Contents/MacOS/VibeAnywhere"
output_dir=${VIBE_ANYWHERE_MAC_OUTPUT:-../dist/mac}
mkdir -p "$output_dir"
destination="$output_dir/Vibe Anywhere.app"
if [[ -e "$destination" ]]; then
    printf 'Keeping the previous build. Move it out of %s before rebuilding.\n' "$destination" >&2
    exit 1
fi
mv "$app" "$destination"
printf '%s\n' "$(cd "$output_dir" && pwd -P)/Vibe Anywhere.app"

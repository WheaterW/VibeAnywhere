#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
: "${ANDROID_SDK_ROOT:?设置 ANDROID_SDK_ROOT 为 Android SDK 目录}"
tool="$ANDROID_SDK_ROOT/build-tools/35.0.1"
platform="$ANDROID_SDK_ROOT/platforms/android-35/android.jar"
signing_dir="${APK_SIGNING_DIR:-$PWD/.signing}"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
bash ssh-libraries.sh "$scratch"
bash qr-library.sh "$scratch"
mkdir -p "$scratch/classes" "$scratch/dex" "$scratch/assets" "$scratch/generated" "$signing_dir" dist

install -m 644 ../packaging/update.json "$scratch/assets/"
# Only the release builder has the offline key. Ordinary source builds use GitHub.
if [[ -n ${VIBE_ANDROID_WORKSPACE_KEY:-} ]]; then
    : "${VIBE_REMOTE_OUTPUT:?Provide the verified remote build directory}"
    (cd "$VIBE_REMOTE_OUTPUT" && shasum -a 256 -c SHA256SUMS)
    "${VIBE_BUILD_PYTHON:-python3}" ../scripts/sign-update.py "$scratch/assets" \
        --workspace-from "$VIBE_REMOTE_OUTPUT" --key "$VIBE_ANDROID_WORKSPACE_KEY"
fi
install -m 644 ../LICENSE ../NOTICE ../THIRD-PARTY-NOTICES.md "$scratch/assets/"
"$tool/aapt2" compile --dir app/src/main/res -o "$scratch/resources.zip"
"$tool/aapt2" link -I "$platform" --manifest app/src/main/AndroidManifest.xml \
    --java "$scratch/generated" -A "$scratch/assets" -o "$scratch/base.apk" "$scratch/resources.zip"
mapfile_compatible() {
    find app/src/main/java "$scratch/generated" -name '*.java' | sort
}
while IFS= read -r file; do sources+=("$file"); done < <(mapfile_compatible)
javac --release 8 -encoding UTF-8 -classpath "$platform:$scratch/ssh-android.jar:$scratch/zxing.jar" \
    -d "$scratch/classes" "${sources[@]}"
jar cf "$scratch/app.jar" -C "$scratch/classes" .
"$tool/d8" --release --min-api 28 --lib "$platform" --output "$scratch/dex" \
    "$scratch/app.jar" "$scratch/ssh-android.jar" "$scratch/zxing.jar"
cd "$scratch/dex"
zip -q -j "$scratch/base.apk" classes*.dex
cd - >/dev/null
(cd "$scratch/credits" && zip -qr "$scratch/base.apk" assets)
"$tool/zipalign" -p -f 4 "$scratch/base.apk" "$scratch/aligned.apk"

password="$signing_dir/password"
key="$signing_dir/workspace-signing.p12"
version=$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' app/src/main/AndroidManifest.xml)
test -n "$version"
apk="$scratch/Vibe-Anywhere-$version.apk"
if [[ ! -f "$key" ]]; then
    if [[ ! -f "$password" ]]; then openssl rand -hex 32 > "$password"; fi
    keytool -genkeypair -storetype PKCS12 -keystore "$key" -storepass:file "$password" \
        -alias workspace -keyalg EC -groupname secp256r1 -validity 10000 \
        -dname 'CN=Vibe Anywhere Beta'
fi
"$tool/apksigner" sign --ks "$key" --ks-pass "file:$password" --ks-key-alias workspace \
    --out "$apk" "$scratch/aligned.apk"
"$tool/apksigner" verify --print-certs "$apk"
# Both labels are used by Android launchers and package installers.
badging=$("$tool/aapt2" dump badging "$apk")
grep -Fqx "application-label:'Anywhere'" <<< "$badging" || { echo "Unexpected Android app label" >&2; exit 1; }
grep -Eq "^launchable-activity: .*label='Anywhere'" <<< "$badging" || { echo "Unexpected launcher label" >&2; exit 1; }
install -m 644 "$apk" dist/

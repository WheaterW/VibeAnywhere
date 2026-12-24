#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${ANDROID_SDK_ROOT:?请设置 ANDROID_SDK_ROOT}"
tool="$ANDROID_SDK_ROOT/build-tools/35.0.1"
target=${1:?请提供 SSH 主机别名}
if [[ ! "$target" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$ ]]; then
    printf '%s\n' "SSH 主机别名无效" >&2
    exit 2
fi
version=$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' app/src/main/AndroidManifest.xml)
apk=${2:-"dist/Vibe-Anywhere-$version.apk"}
apk_signer=$("$tool/apksigner" verify --print-certs "$apk" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')
signing_dir="$PWD/.signing"
if [[ -n "${APK_SIGNING_DIR:-}" ]]; then signing_dir="$APK_SIGNING_DIR"; fi
expected=$(keytool -exportcert -storetype PKCS12 -keystore "$signing_dir/workspace-signing.p12" \
    -storepass:file "$signing_dir/password" -alias workspace | shasum -a 256 | cut -d ' ' -f 1)
if [[ -z "$apk_signer" || "$apk_signer" != "$expected" ]]; then
    printf '%s\n' "APK 与 Vibe Anywhere 的发布签名不匹配" >&2
    exit 1
fi
info=$("$tool/aapt2" dump badging "$apk" | sed -n '1p')
manifest=$(python3 - "$apk" "$info" <<'PY'
import hashlib
import json
import re
import sys
from pathlib import Path

match = re.match(r"""package: name='(app\.vibeanywhere\.android)' versionCode='([1-9][0-9]{0,9})' versionName='([0-9]+(?:\.[0-9]+){1,3}(?:-[a-z0-9.]+)?)'""", sys.argv[2])
if not match:
    raise SystemExit("APK 包名或版本无效")
package, code, version = match.groups()
path = Path(sys.argv[1])
size = path.stat().st_size
if not 0 < size <= 64 * 1024 * 1024:
    raise SystemExit("APK 大小无效")
print(json.dumps({"packageName": package, "versionCode": int(code), "versionName": version,
                  "size": size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}, separators=(",", ":")))
PY
)
ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 -- "$target" \
    "\"\$HOME/.vibe-anywhere/current/.venv/bin/python\" \"\$HOME/.vibe-anywhere/current/android_release.py\" '$manifest'" < "$apk"
printf '%s\n' "$manifest"

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
bash qr-library.sh "$scratch"
javac --release 8 -encoding UTF-8 -classpath "$scratch/zxing.jar" -d "$scratch/classes" \
    app/src/main/java/app/vibeanywhere/android/QrDecoder.java tests/QrDecoderTest.java
java -cp "$scratch/classes:$scratch/zxing.jar" app.vibeanywhere.android.QrDecoderTest

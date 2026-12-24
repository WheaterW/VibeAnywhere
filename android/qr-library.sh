#!/usr/bin/env bash
set -euo pipefail
scratch=${1:?missing temporary build directory}
if [[ -n ${ZXING_JAR:-} ]]; then
    cp "$ZXING_JAR" "$scratch/zxing.jar"
else
    curl --fail --silent --show-error --max-time 90 --retry 2 -o "$scratch/zxing.jar" \
        https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar
fi
printf '%s  %s\n' 8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82 \
    "$scratch/zxing.jar" | shasum -a 256 -c -
mkdir -p "$scratch/credits/assets/third-party"
install -m 644 licenses/LICENSE.zxing "$scratch/credits/assets/third-party/LICENSE.zxing"

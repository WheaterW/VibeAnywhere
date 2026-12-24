#!/usr/bin/env bash
# Build and test the same Java 8 class set. JSch uses BC for Ed25519 on this path.
set -euo pipefail
scratch=${1:?missing temporary build directory}
: "${JSCH_JAR:?设置 JSCH_JAR 为 Maven Central 的 com.github.mwiede:jsch:2.28.8}"
bc=${BCPROV_JAR:-"$(dirname "$JSCH_JAR")/bcprov-jdk18on-1.87.jar"}
if [[ -z "${BCPROV_JAR:-}" && ! -f "$bc" ]]; then
    bc="$scratch/bcprov-jdk18on-1.87.jar"
    curl --fail --silent --show-error --max-time 90 --retry 2 -o "$bc" \
        https://repo.maven.apache.org/maven2/org/bouncycastle/bcprov-jdk18on/1.87/bcprov-jdk18on-1.87.jar
fi
printf '%s  %s\n' \
    2afca1357d816028f2ac33f22407d2488a68406682973949cebb1b8ea6688a8b "$JSCH_JAR" \
    12d2d3dd82a9ec15e92ec7c7943ee64f6097c6dc12c07e984f1693b77565b9aa "$bc" | shasum -a 256 -c -
mkdir -p "$scratch/library" "$scratch/credits/assets/third-party"
unzip -q "$JSCH_JAR" 'com/*' -d "$scratch/library"
unzip -q "$bc" 'org/*' -d "$scratch/library"
jar cf "$scratch/ssh-android.jar" -C "$scratch/library" .
unzip -qj "$JSCH_JAR" 'META-INF/LICENSE*' -d "$scratch/credits/assets/third-party"
unzip -p "$bc" META-INF/LICENSE.md > "$scratch/credits/assets/third-party/LICENSE.bcprov.md"

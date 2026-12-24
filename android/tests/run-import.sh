#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
bash ssh-libraries.sh "$scratch"
bash qr-library.sh "$scratch"
# The SDK's org.json is a stub. Only the JVM test needs this implementation.
json=${ANDROID_JSON_JAR:-"$scratch/android-json.jar"}
if [[ -z ${ANDROID_JSON_JAR:-} ]]; then
    curl --fail --silent --show-error --max-time 60 --retry 2 -o "$json" \
        https://repo.maven.apache.org/maven2/com/vaadin/external/google/android-json/0.0.20131108.vaadin1/android-json-0.0.20131108.vaadin1.jar
fi
printf '%s  %s\n' dfb7bae2f404cfe0b72b4d23944698cb716b7665171812a0a4d0f5926c0fac79 "$json" | shasum -a 256 -c -
classpath="$json:$scratch/ssh-android.jar:$scratch/zxing.jar:${ANDROID_SDK_ROOT:?}/platforms/android-35/android.jar"
src=app/src/main/java/app/vibeanywhere/android
javac --release 8 -encoding UTF-8 -classpath "$classpath" -d "$scratch/classes" \
    "$src"/{Ui,QrDecoder,MacPairing,ConnectionImport,WorkspaceCookie,WorkspaceConnection,ConnectionProfiles,DeviceKey,ConnectionFailure}.java tests/ImportTest.java
java -Djava.awt.headless=true -cp "$scratch/classes:$classpath" app.vibeanywhere.android.ImportTest "$@"
javac --release 8 -encoding UTF-8 -classpath "$scratch/classes:$classpath" -d "$scratch/classes" \
    "$src/ReleaseFeed.java" tests/ReleaseFeedTest.java
java -cp "$scratch/classes:$classpath" app.vibeanywhere.android.ReleaseFeedTest

#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
bash ssh-libraries.sh "$scratch"
javac --release 8 -encoding UTF-8 -classpath "$scratch/ssh-android.jar" -d "$scratch/classes" \
    app/src/main/java/app/vibeanywhere/android/{Ui,ConnectionFailure,ConnectionRecovery}.java tests/ConnectionTest.java
java -cp "$scratch/classes:$scratch/ssh-android.jar" app.vibeanywhere.android.ConnectionTest
javac --release 8 -encoding UTF-8 -d "$scratch/classes" \
    app/src/main/java/app/vibeanywhere/android/WorkspaceFileDownload.java tests/DownloadTest.java
java -cp "$scratch/classes" app.vibeanywhere.android.DownloadTest
javac --release 8 -encoding UTF-8 -d "$scratch/classes" \
    app/src/main/java/app/vibeanywhere/android/WorkspaceCookie.java tests/CookieTest.java
java -cp "$scratch/classes" app.vibeanywhere.android.CookieTest
javac --release 8 -encoding UTF-8 -d "$scratch/classes" \
    app/src/main/java/app/vibeanywhere/android/BrowserReport.java tests/BrowserReportTest.java
java -cp "$scratch/classes" app.vibeanywhere.android.BrowserReportTest

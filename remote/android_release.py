import fcntl
import hashlib
import json
import os
import re
import shutil
import stat
import sys
import tempfile
from pathlib import Path


PACKAGE = "app.vibeanywhere.android"
DIRECTORY = Path.home() / ".vibe-anywhere/state/android-updates"
MAX_BYTES = 64 * 1024 * 1024
APK_NAME = re.compile(r"[1-9][0-9]{0,9}-[0-9a-f]{64}\.apk")
FIELDS = {"packageName", "versionCode", "versionName", "size", "sha256"}
UPDATE_INFO = "vibe-anywhere-update-info"
UPDATE_APK_PREFIX = "vibe-anywhere-update-apk:"


def validate(release):
    if (not isinstance(release, dict) or set(release) != FIELDS or release.get("packageName") != PACKAGE or
            type(release.get("versionCode")) is not int or not 1 <= release["versionCode"] <= 2100000000 or
            not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}(?:-[a-z0-9.]+)?", str(release.get("versionName", ""))) or
            type(release.get("size")) is not int or not 1 <= release["size"] <= MAX_BYTES or
            not re.fullmatch(r"[0-9a-f]{64}", str(release.get("sha256", "")))):
        raise ValueError("无效的安卓更新信息")
    return release


def filename(release):
    return f"{release['versionCode']}-{release['sha256']}.apk"


def open_regular(path):
    handle = os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb")
    if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
        handle.close()
        raise ValueError("安卓更新需要使用普通文件")
    return handle


def latest(directory):
    try:
        with open_regular(directory / "latest.json") as file:
            value = json.loads(file.read(8192))
    except FileNotFoundError:
        return None
    if not isinstance(value, dict):
        raise ValueError("无效的安卓更新信息")
    return validate(value)


def lock(directory, mode):
    handle = (directory / ".publish.lock").open("a+b")
    try:
        fcntl.flock(handle, mode)
    except BaseException:
        handle.close()
        raise
    return handle


def publish(directory, release, stream):
    validate(release)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    if directory.is_symlink():
        raise ValueError("安卓更新目录不能使用符号链接")
    with lock(directory, fcntl.LOCK_EX):
        previous = latest(directory)
        if previous and (previous["versionCode"] > release["versionCode"] or
                         (previous["versionCode"] == release["versionCode"] and previous != release)):
            raise ValueError("发布更新需要更高的 Android versionCode")
        with tempfile.TemporaryDirectory(prefix=".upload-", dir=directory) as temp:
            temp = Path(temp)
            holding = temp / "update.apk"
            digest, count = hashlib.sha256(), 0
            with holding.open("wb") as output:
                while chunk := stream.read(65536):
                    count += len(chunk)
                    if count > release["size"]:
                        raise ValueError("APK 大小与更新信息不一致")
                    digest.update(chunk)
                    output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
            if count != release["size"] or digest.hexdigest() != release["sha256"]:
                raise ValueError("APK 校验失败")
            manifest = temp / "latest.json"
            manifest.write_text(json.dumps(release, separators=(",", ":")) + "\n")
            target = directory / filename(release)
            os.replace(holding, target)
            os.replace(manifest, directory / "latest.json")
        for existing in directory.iterdir():
            if existing != target and APK_NAME.fullmatch(existing.name):
                existing.unlink()


def serve(command, directory=DIRECTORY):
    if directory.is_symlink():
        raise ValueError("安卓更新目录不能使用符号链接")
    if not directory.is_dir():
        if command == UPDATE_INFO:
            print("{}")
            return
        raise ValueError("没有可下载的安卓版本")
    with lock(directory, fcntl.LOCK_SH):
        release = latest(directory)
        if command == UPDATE_INFO:
            print(json.dumps(release or {}, separators=(",", ":")))
            return
        if not release or command != UPDATE_APK_PREFIX + filename(release):
            raise ValueError("更新版本已变化，请重新检查")
        # Keep an open descriptor so publishing a new version can unlink this file during a download.
        handle = open_regular(directory / filename(release))
    with handle:
        shutil.copyfileobj(handle, sys.stdout.buffer, 65536)


if __name__ == "__main__":
    os.umask(0o077)
    publish(DIRECTORY, json.loads(sys.argv[1]), sys.stdin.buffer)

#!/usr/bin/env python3
"""Manage constrained SSH device keys for Vibe Anywhere."""

import argparse
import base64
import binascii
import contextlib
import fcntl
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time


ROOT = Path.home() / ".vibe-anywhere"
STATE = ROOT / "state"
ALGORITHM = "ecdsa-sha2-nistp256"
DEVICE_ID = re.compile(r"[a-f0-9]{32}")
SESSION_AGE = 8 * 60 * 60
UPDATE_APK = re.compile(r"vibe-anywhere-update-apk:[1-9][0-9]{0,9}-[a-f0-9]{64}\.apk")


def active_record(device):
    return STATE / "devices" / f"{device}.json"


def atomic_write(path, data, before_replace=None):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        stage = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
            if before_replace is not None:
                before_replace()
            os.replace(stage, path)
        finally:
            stage.unlink(missing_ok=True)


def key_list():
    return Path.home() / ".ssh/authorized_keys"


@contextlib.contextmanager
def device_lock():
    if not STATE.is_dir() or STATE.is_symlink():
        raise ValueError("请先安装 Vibe Anywhere 远端服务")
    fd = os.open(STATE / ".devices.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        for name in ("devices", "revoked-devices"):
            directory = STATE / name
            directory.mkdir(exist_ok=True, mode=0o700)
            if directory.is_symlink():
                raise ValueError("设备授权目录不能使用符号链接")
        yield
    finally:
        os.close(fd)


def key_from_input():
    fields = sys.stdin.readline(4097).split()
    if len(fields) < 2 or fields[0] != ALGORITHM or not re.fullmatch(r"[a-zA-Z0-9+/=]{100,240}", fields[1]):
        raise ValueError("请输入 Vibe Anywhere 移动端显示的 ECDSA 公钥")
    blob = fields[1]
    if base64.b64encode(base64.b64decode(blob, validate=True)).decode() != blob:
        raise ValueError("公钥的 Base64 编码无效")
    line = f"{ALGORITHM} {blob}\n"
    result = subprocess.run(
        ["ssh-keygen", "-E", "sha256", "-lf", "-"], input=line,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5, text=True,
    )
    fingerprint = result.stdout.split()
    if result.returncode or len(fingerprint) < 2 or not fingerprint[1].startswith("SHA256:"):
        raise ValueError("SSH 公钥无效")
    return blob, fingerprint[1]


def read_authorized_keys(target):
    try:
        fd = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return b""
    with os.fdopen(fd, "rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            raise ValueError("authorized_keys 不是普通文件")
        old = handle.read(4 * 1024**2 + 1)
    if len(old) > 4 * 1024**2:
        raise ValueError("authorized_keys 过大，请由管理员完成设备授权")
    return old


def replace_authorized_keys(target, snapshot, data):
    def verify():
        if read_authorized_keys(target) != snapshot:
            raise ValueError("authorized_keys 同时被修改，请重试")
    atomic_write(target, data, verify)


def encoded_line(device, key):
    command = shlex.join(
        [str(ROOT / "current/.venv/bin/python"), str(ROOT / "current/device.py"), "command", device]
    )
    command = command.replace("\\", "\\\\").replace('"', '\\"')
    return f'restrict,command="{command}" {ALGORITHM} {key} vibe-anywhere:{device}'.encode()


def active_devices():
    path = STATE / "devices"
    return [json.loads(item.read_text()) for item in path.glob("*.json")
            if not item.is_symlink() and DEVICE_ID.fullmatch(item.stem)]


def publish_device(record):
    return {field: record[field] for field in ("id", "fingerprint", "name", "created")}


def add(name, blob, fingerprint):
    if len(name) > 80 or re.search(r"[\x00-\x1f\x7f-\x9f]", name):
        raise ValueError("请输入最多 80 个字符的设备名称")
    target = key_list()
    with device_lock():
        target.parent.mkdir(exist_ok=True, mode=0o700)
        snapshot = read_authorized_keys(target)
        existing = next((item for item in active_devices() if item["key"] == blob), None)
        # sshd uses the first matching key. An ordinary grant can shadow our forced command.
        blob_bytes = blob.encode()
        grants = [line for line in snapshot.splitlines()
                  if not line.lstrip().startswith(b"#") and blob_bytes in line.split()]
        if existing and grants == [encoded_line(existing["id"], blob)]:
            return publish_device(existing)
        if grants:
            raise ValueError("该公钥已经在其他 SSH 授权规则中，请检查目标主机 authorized_keys，确保手机公钥仅有一条 Vibe 专用授权")
        row = existing or {
            "id": secrets.token_hex(16), "key": blob, "fingerprint": fingerprint,
            "name": name.strip(), "created": int(time.time()),
        }
        point = active_record(row["id"])
        entry = encoded_line(row["id"], blob)
        if not existing:
            # Retry revocation using the exact entry bytes even if a later version changes the wrapper.
            row["entry"] = entry.decode()
            atomic_write(point, json.dumps(row, ensure_ascii=True).encode())
        elif row["entry"].encode() != entry:
            raise ValueError("设备授权入口已改变，请撤销后重新配对")
        try:
            updated = snapshot + (b"\n" if snapshot and not snapshot.endswith(b"\n") else b"") + entry + b"\n"
            replace_authorized_keys(target, snapshot, updated)
        except (OSError, ValueError):
            if not existing:
                point.unlink()
            raise
        return publish_device(row)


def revoke(device):
    if not DEVICE_ID.fullmatch(device):
        raise ValueError("无效的设备标识")
    with device_lock():
        point = active_record(device)
        denied = STATE / "revoked-devices" / point.name
        if point.exists():
            os.replace(point, denied)
        elif not denied.exists():
            raise ValueError("找不到该设备")
        record = json.loads(denied.read_text())
        target = key_list()
        before = read_authorized_keys(target)
        entry = record["entry"].encode()
        after = b"".join(line for line in before.splitlines(keepends=True) if line.rstrip(b"\r\n") != entry)
        if after != before:
            replace_authorized_keys(target, before, after)
        return {"revoked": device}


def load_access():
    key = STATE / "access-key"
    info = key.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise ValueError("工作台访问密钥权限无效")
    secret = key.read_text().strip().encode()
    if len(secret) < 32:
        raise ValueError("工作台访问密钥无效")
    return secret


def sign(secret, payload):
    return hmac.new(secret, payload.encode("ascii"), hashlib.sha256).hexdigest()


def server_port(secret):
    install = json.loads((ROOT / "installation.json").read_text())["current"]
    port, version = install["port"], install["version"]
    if type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError("工作台端口无效")
    challenge = secrets.token_hex(16)
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
    try:
        connection.request("GET", "/api/status?challenge=" + challenge)
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("工作台未就绪")
        status = json.loads(response.read(8192))
        expected = sign(secret, "vibe-anywhere:" + challenge)
        if (
            status.get("service") != "vibe-anywhere" or status.get("version") != version
            or status.get("protocol") != 1 or not isinstance(status.get("proof"), str)
            or not hmac.compare_digest(status["proof"], expected)
        ):
            raise ValueError("无法确认回环端口上的工作台身份")
    finally:
        connection.close()
    return port


def relay(port, authorized):
    with socket.create_connection(("127.0.0.1", port), timeout=3) as upstream:
        upstream.settimeout(None)
        finished = threading.Event()

        def upload():
            try:
                while data := os.read(0, 65536):
                    upstream.sendall(data)
                upstream.shutdown(socket.SHUT_WR)
            except OSError:
                finished.set()

        def download():
            try:
                while data := upstream.recv(65536):
                    remaining = memoryview(data)
                    while remaining:
                        remaining = remaining[os.write(1, remaining):]
            except OSError:
                pass
            finally:
                finished.set()

        # Use raw FDs so a peer stalled on an SSH window cannot hold a Python I/O lock at exit.
        threading.Thread(target=upload, daemon=True).start()
        threading.Thread(target=download, daemon=True).start()
        while authorized():
            if finished.wait(0.25):
                break
        with contextlib.suppress(OSError):
            upstream.shutdown(socket.SHUT_RDWR)


def device_command(device):
    if not DEVICE_ID.fullmatch(device):
        raise ValueError("无效的设备标识")
    record = active_record(device)

    def authorized():
        try:
            return not STATE.is_symlink() and not record.parent.is_symlink() and stat.S_ISREG(record.lstat().st_mode)
        except FileNotFoundError:
            return False

    if not authorized():
        raise ValueError("该设备已撤销或尚未授权")
    command = os.environ.get("SSH_ORIGINAL_COMMAND", "")
    if command == "vibe-anywhere-update-info" or UPDATE_APK.fullmatch(command):
        import android_release

        android_release.serve(command, directory=STATE / "android-updates")
        return
    if command.startswith("vibe-anywhere-workspace-"):
        import workspace_update

        if workspace_update.COMMAND.fullmatch(command):
            workspace_update.serve(command, authorized)
            return
    if command not in ("vibe-anywhere-open", "vibe-anywhere-http"):
        raise ValueError("此密钥仅供 Vibe Anywhere 设备连接")
    secret = load_access()
    port = server_port(secret)
    if not authorized():
        raise ValueError("该设备已撤销")
    if command == "vibe-anywhere-open":
        payload = f"d.{device}.{int(time.time()) + SESSION_AGE}"
        print("VIBE-ANYWHERE-WEB " + payload + "." + sign(secret, payload), flush=True)
    else:
        relay(port, authorized)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    pair = commands.add_parser("add")
    pair.add_argument("--name", default="Android")
    commands.add_parser("list")
    remove = commands.add_parser("revoke")
    remove.add_argument("id")
    restricted = commands.add_parser("command", help=argparse.SUPPRESS)
    restricted.add_argument("id")
    args = parser.parse_args()
    try:
        if args.action == "command":
            device_command(args.id)
            return 0
        if args.action == "add":
            result = add(args.name, *key_from_input())
        elif args.action == "revoke":
            result = revoke(args.id)
        else:
            result = {"devices": [publish_device(row) for row in
                                  sorted(active_devices(), key=lambda row: (row["created"], row["id"]))]}
        print("VIBE-ANYWHERE " + json.dumps(result, ensure_ascii=True))
        return 0
    except (OSError, ValueError, KeyError, AttributeError, binascii.Error, subprocess.SubprocessError,
            http.client.HTTPException) as error:
        print(error, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

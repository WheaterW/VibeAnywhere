#!/usr/bin/env python3
"""Install, check, and authenticate the Vibe Anywhere service over SSH."""

import argparse
import contextlib
import fcntl
import hashlib
import hmac
import http.client
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import platform
import posixpath
import re
import shutil
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request


ROOT = Path.home() / ".vibe-anywhere"
UNIT = "vibe-anywhere.service"
PROTOCOL = 1
PORT = 18765
COOKIE_AGE = 8 * 60 * 60
ARCHIVE_LIMIT = 128 * 1024**2
EXTRACT_LIMIT = 512 * 1024**2
SIGNAL = "VIBE-ANYWHERE "
VERSION_RE = re.compile(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:-[a-z0-9.]{1,32})?")
DIGEST_RE = re.compile(r"[a-f0-9]{64}")
# Pinned python-build-standalone CPython 3.12 (glibc 2.17+) for hosts without a usable Python.
# User authorized this source: github.com/astral-sh/python-build-standalone release 20261215.
PYTHON_RELEASE = {
    "x86_64": (
        "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/"
        "cpython-3.12.16%2B20261215-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz",
        "482ab7e324d42b0701f9ae88a8a86e9591b84a9a89d69e91d760796474609aad",
    ),
    "aarch64": (
        "https://github.com/astral-sh/python-build-standalone/releases/download/20261215/"
        "cpython-3.12.16%2B20261215-aarch64-unknown-linux-gnu-install_only_stripped.tar.gz",
        "377068f63325422b75679c9c1b3f9a73d5630ea545b289cfe4bc6b969dfd1c20",
    ),
}
PYTHON_LIMIT = 64 * 1024**2
PYTHON_MINORS = (12, 14, 13, 11, 10)
PYTHON_REQUIREMENT = "远端需要 CPython 3.10–3.14。"
PYTHON_MODULES = ("venv", "sqlite3", "ssl", "zlib")
PYTHON_CHECK = (f"import sys, {', '.join(PYTHON_MODULES)}; "
                f"sys.exit(sys.version_info[0] != 3 or sys.version_info[1] not in {PYTHON_MINORS} "
                "or sys.implementation.name != 'cpython')")



class InstallError(RuntimeError):
    pass


def systemctl(*args, check=True):
    result = subprocess.run(
        ["systemctl", "--user", *args],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        timeout=20, text=True,
    )
    if check and result.returncode:
        detail = result.stderr.strip() or result.stdout.strip()
        raise InstallError(f"systemctl {' '.join(args)}: {detail[-300:]}")
    return result


def python_suitable(python):
    if not python:
        return False
    try:
        result = subprocess.run(
            [python, "-I", "-c", PYTHON_CHECK], stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0


def managed_python():
    """The CPython 3.12 installed by bootstrap itself, when it still works."""
    python = ROOT / "python" / "bin" / "python3.12"
    if python.is_file() and os.access(python, os.X_OK) and python_suitable(str(python)):
        return str(python)
    return None


def python_candidates():
    yield sys.executable
    yield str(ROOT / "python/bin/python3.12")
    for name in ["python3"] + [f"python3.{minor}" for minor in PYTHON_MINORS]:
        yield shutil.which(name)
        for folder in (Path("/usr/bin"), Path("/usr/local/bin"), Path.home() / ".local/bin"):
            yield str(folder / name)


def suitable_python():
    seen = set()
    for candidate in python_candidates():
        if not candidate or not os.access(candidate, os.X_OK):
            continue
        path = os.path.realpath(candidate)
        if path not in seen and python_suitable(candidate):
            return candidate
        seen.add(path)
    return None


def python_issues(python):
    probe = ("import importlib, sys\n"
             "print(sys.version_info[0], sys.version_info[1], sys.implementation.name)\n"
             f"for name in {PYTHON_MODULES}:\n"
             "    try: importlib.import_module(name)\n"
             "    except Exception: print(name)")
    try:
        result = subprocess.run(
            [python, "-I", "-c", probe], stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=15, text=True)
        lines = result.stdout.splitlines() if result.returncode == 0 else []
    except (OSError, subprocess.TimeoutExpired):
        lines = []
    if not lines:
        return [PYTHON_REQUIREMENT]
    issues = []
    if lines[0] not in {f"3 {minor} cpython" for minor in PYTHON_MINORS}:
        issues.append(PYTHON_REQUIREMENT)
    issues.extend(f"远端 Python 缺少 {module} 模块。" for module in lines[1:] if module in PYTHON_MODULES)
    return issues


def python_download_available():
    return platform.system() == "Linux" and platform.machine() in PYTHON_RELEASE


def download_archive(url, destination, expected):
    checksum = hashlib.sha256()
    total = 0
    try:
        request = urllib.request.Request(url, headers={"User-Agent": "vibe-anywhere-bootstrap"})
        with urllib.request.urlopen(request, timeout=30) as incoming, destination.open("xb") as output:
            while chunk := incoming.read(256 * 1024):
                total += len(chunk)
                if total > PYTHON_LIMIT:
                    raise InstallError("Python 发行包超过大小限制。")
                checksum.update(chunk)
                output.write(chunk)
    except InstallError:
        raise
    except (OSError, ValueError, urllib.error.URLError) as exc:
        raise InstallError("下载 Python 3.12 失败：" + str(exc)[-300:]) from exc
    if not hmac.compare_digest(checksum.hexdigest(), expected):
        raise InstallError("Python 3.12 发行包 SHA-256 校验失败。")


def extract_python(archive, destination):
    seen = set()
    size = 0
    with tarfile.open(archive, mode="r:gz") as package:
        for member in package:
            relative = PurePosixPath(member.name)
            if (relative.is_absolute() or ".." in relative.parts or len(relative.parts) > 32
                    or len(member.name) > 1024 or not relative.parts):
                raise InstallError("Python 发行包含有不受支持的文件路径。")
            if relative in seen:
                raise InstallError("Python 发行包内有重复文件名。")
            seen.add(relative)
            target = destination.joinpath(*relative.parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif member.isreg():
                size += member.size
                if len(seen) > 25000 or size > EXTRACT_LIMIT:
                    raise InstallError("Python 发行包解压后超过大小限制。")
                target.parent.mkdir(parents=True, exist_ok=True)
                with package.extractfile(member) as data, target.open("xb") as output:
                    shutil.copyfileobj(data, output)
                os.chmod(target, 0o700 if member.mode & 0o111 else 0o600)
            elif member.issym():
                link = PurePosixPath(member.linkname)
                resolved = PurePosixPath(posixpath.normpath(
                    posixpath.join(str(relative.parent), member.linkname)))
                if link.is_absolute() or not link.parts or resolved.parts[:1] == ("..",):
                    raise InstallError("Python 发行包含有不安全的链接。")
                target.parent.mkdir(parents=True, exist_ok=True)
                os.symlink(member.linkname, target)
            else:
                raise InstallError("Python 发行包含有不受支持的文件类型。")


def provision_python():
    """Download the pinned standalone CPython 3.12 into ~/.vibe-anywhere/python."""
    entry = PYTHON_RELEASE.get(platform.machine()) if platform.system() == "Linux" else None
    if entry is None:
        raise InstallError("当前平台不支持自动安装，请准备带 venv 和 sqlite3 的 CPython 3.10–3.14。")
    create_private_directory(ROOT)
    lock = ROOT / "python.lock"
    fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        existing = managed_python()
        if existing:
            return existing
        url, expected = entry
        with tempfile.TemporaryDirectory(prefix=".python-", dir=ROOT) as directory:
            temporary = Path(directory)
            archive = temporary / "python.tar.gz"
            download_archive(url, archive, expected)
            unpacked = temporary / "unpacked"
            unpacked.mkdir(mode=0o700)
            extract_python(archive, unpacked)
            candidate = unpacked / "python/bin/python3.12"
            if not candidate.is_file() or not python_suitable(str(candidate)):
                raise InstallError("下载的 Python 3.12 无法运行。")
            target = ROOT / "python"
            if target.is_symlink() or (target.exists() and not target.is_dir()):
                raise InstallError("Python 安装目录被其他文件占用。")
            if target.is_dir():
                shutil.rmtree(target)
            os.replace(unpacked / "python", target)
        installed = managed_python()
        if not installed:
            raise InstallError("自动安装的 Python 3.12 未通过检查。")
        return installed


def prerequisite_issues():
    issues = []
    if platform.system() != "Linux":
        issues.append("远端需要 Linux。")
    if platform.machine() not in ("x86_64", "aarch64"):
        issues.append("内测包支持 Linux x86_64 和 aarch64。")
    libc, version = platform.libc_ver()
    try:
        libc_version = tuple(int(part) for part in version.split(".")[:2])
    except ValueError:
        libc_version = ()
    if libc != "glibc" or libc_version < (2, 28):
        issues.append("内测包需要 glibc 2.28 或更高版本。")
    if suitable_python() is None:
        issues.extend(python_issues(sys.executable) or [PYTHON_REQUIREMENT])
    for name in ("bash", "tmux", "systemctl"):
        if not shutil.which(name):
            issues.append(f"远端缺少 {name}。")
    if shutil.which("systemctl"):
        try:
            if systemctl("show-environment", check=False).returncode:
                issues.append("无法连接当前账号的 systemd 用户管理器。")
        except subprocess.TimeoutExpired:
            issues.append("连接 systemd 用户管理器超时。")
    return issues


def unit_path():
    config = Path(os.environ.get("XDG_CONFIG_HOME", ""))
    if not config.is_absolute():
        config = Path.home() / ".config"
    return config / "systemd/user" / UNIT


def atomic_write(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        staged = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), mode)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
            os.replace(staged, path)
        finally:
            staged.unlink(missing_ok=True)


def create_private_directory(path):
    path.mkdir(mode=0o700, exist_ok=True)
    mode = path.lstat().st_mode
    if not stat.S_ISDIR(mode) or mode & 0o077 or path.stat().st_uid != os.getuid():
        raise InstallError(f"安装目录不是当前账号的私有目录：{path.name}")


def record_path():
    return ROOT / "installation.json"


def read_record():
    path = record_path()
    if not path.exists():
        return None
    try:
        record = json.loads(path.read_text())
        if not isinstance(record, dict):
            raise ValueError("invalid installation record")
        current = record["current"]
        previous = record.get("previous")
        entries = [current] if previous is None else [current, previous]
        for item in entries:
            if not (
                isinstance(item["version"], str) and VERSION_RE.fullmatch(item["version"])
                and isinstance(item["digest"], str) and DIGEST_RE.fullmatch(item["digest"])
                and type(item["port"]) is int and 1024 <= item["port"] <= 65535
                and type(item["protocol"]) is int and item["protocol"] == PROTOCOL
            ):
                raise ValueError("invalid release entry")
        return {"current": current, "previous": previous}
    except (KeyError, TypeError, ValueError) as exc:
        raise InstallError("本机安装记录损坏，需要检查远端安装目录。") from exc


def release_name(entry):
    return f'{entry["version"]}-{entry["digest"][:16]}'


def secret_at(state):
    secret_file = state / "access-key"
    info = secret_file.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise InstallError("访问密钥权限不正确。")
    secret = secret_file.read_text().strip().encode()
    if not 32 <= len(secret) <= 256:
        raise InstallError("访问密钥格式不正确。")
    return secret


def digest(secret, value):
    return hmac.new(secret, value.encode("ascii"), hashlib.sha256).hexdigest()


def prove(secret, challenge):
    return digest(secret, "vibe-anywhere:" + challenge)


def verify_endpoint(entry, state):
    try:
        secret = secret_at(state)
        challenge = os.urandom(16).hex()
        conn = http.client.HTTPConnection("127.0.0.1", entry["port"], timeout=0.8)
        try:
            conn.request("GET", "/api/status?challenge=" + challenge)
            response = conn.getresponse()
            if response.status != 200:
                return False
            status = json.loads(response.read(8192))
        finally:
            conn.close()
        return (
            status.get("service") == "vibe-anywhere"
            and status.get("version") == entry["version"]
            and status.get("protocol") == entry["protocol"]
            and isinstance(status.get("proof"), str)
            and hmac.compare_digest(status["proof"], prove(secret, challenge))
        )
    except (OSError, TypeError, ValueError, AttributeError, http.client.HTTPException, InstallError):
        return False


def status(record, issues=None):
    entry = record["current"] if record else None
    healthy = bool(entry and verify_endpoint(entry, ROOT / "state"))
    if issues is None:
        issues = prerequisite_issues()
    can_install = not issues
    if entry and not healthy:
        issues.append("已安装的远端工作台没有通过回环健康检查。")
    return {
        "installed": entry is not None,
        "healthy": healthy,
        "version": entry["version"] if entry else None,
        "protocol": entry["protocol"] if entry else PROTOCOL,
        "port": entry["port"] if entry else None,
        "canInstall": can_install,
        "canProvidePython": python_download_available() and any(
            issue.startswith((PYTHON_REQUIREMENT, "远端 Python 缺少 ")) for issue in issues),
        "issues": issues,
        "platform": {"os": platform.system(), "arch": platform.machine(), "python": platform.python_version()},
    }


def session(challenge):
    if not re.fullmatch(r"(?:[a-f0-9]{32}|[a-f0-9]{64})", challenge):
        raise InstallError("无效的登录挑战。")
    record = read_record()
    if not record or not verify_endpoint(record["current"], ROOT / "state"):
        raise InstallError("远端工作台不可用。")
    entry = record["current"]
    secret = secret_at(ROOT / "state")
    expiry = str(int(time.time()) + COOKIE_AGE)
    return {
        "port": entry["port"],
        "version": entry["version"],
        "protocol": entry["protocol"],
        "proof": prove(secret, challenge),
        "cookie": {
            "name": "vibe_anywhere_auth",
            "value": expiry + "." + digest(secret, expiry),
            "maxAge": COOKIE_AGE,
        },
    }


def receive(source, target, expected):
    checksum = hashlib.sha256()
    total = 0
    stream = contextlib.nullcontext(sys.stdin.buffer) if source == "-" else open(source, "rb")
    with stream as incoming, target.open("xb") as output:
        while chunk := incoming.read(1024 * 1024):
            total += len(chunk)
            if total > ARCHIVE_LIMIT:
                raise InstallError("远端发行包超过大小限制。")
            checksum.update(chunk)
            output.write(chunk)
    if not hmac.compare_digest(checksum.hexdigest(), expected):
        raise InstallError("远端发行包的 SHA-256 校验失败。")


def extract(archive, destination):
    seen = set()
    size = 0
    with tarfile.open(archive, mode="r:gz") as package:
        for member in package:
            relative = PurePosixPath(member.name)
            if (
                relative.is_absolute() or ".." in relative.parts
                or len(relative.parts) > 32 or len(member.name) > 1024
                or not (member.isdir() or member.isreg())
            ):
                raise InstallError("远端发行包含有不受支持的文件路径或类型。")
            if not relative.parts and member.isdir():
                continue
            if not relative.parts or relative in seen:
                raise InstallError("远端发行包内有重复或空文件名。")
            seen.add(relative)
            size += member.size
            if len(seen) > 25000 or size > EXTRACT_LIMIT:
                raise InstallError("远端发行包解压后超过大小限制。")
            target = destination.joinpath(*relative.parts)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with package.extractfile(member) as data, target.open("xb") as output:
                    shutil.copyfileobj(data, output)


def package_manifest(directory):
    try:
        manifest = json.loads((directory / "manifest.json").read_text())
        version = manifest["version"]
        if not isinstance(version, str) or not VERSION_RE.fullmatch(version) or manifest.get("protocol") != PROTOCOL:
            raise ValueError("unknown version or protocol")
    except (OSError, KeyError, TypeError, ValueError) as exc:
        raise InstallError("远端发行包缺少有效版本清单。") from exc
    required = (
        "server.py", "worker.py", "conversation.py", "requirements.lock",
        "static/index.html", "static/app.js", "static/style.css",
        "node_modules/@xterm/xterm/lib/xterm.js", "node_modules/@xterm/addon-fit/lib/addon-fit.js",
        "node_modules/marked/lib/marked.umd.js", "node_modules/dompurify/dist/purify.min.js",
        "node_modules/katex/dist/katex.min.js", "mermaid-12.4.1.min.js.gz",
    )
    for name in required:
        if not (directory / name).is_file():
            raise InstallError(f"远端发行包缺少 {name}。")
    if not (directory / "wheelhouse").is_dir():
        raise InstallError("远端发行包缺少离线依赖目录。")
    return manifest


def run_build(command, failure, cwd):
    result = subprocess.run(
        command, cwd=cwd,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        timeout=120, text=True,
    )
    if result.returncode:
        raise InstallError(f"{failure}\n{result.stdout.strip()[-600:]}")


def stable_interpreter(release):
    """A cached venv must still be executable after 'current' changes."""
    exe = release / ".venv/bin/python"
    seen = set()
    while exe.is_symlink():
        if exe in seen or len(seen) >= 40:
            return False
        seen.add(exe)
        exe = Path(os.path.abspath(exe.parent / exe.readlink()))
        if exe.is_relative_to(ROOT / "current"):
            return False
    return exe.is_file()


def install_dependencies(release):
    python = suitable_python()
    if not python:
        raise InstallError(PYTHON_REQUIREMENT)
    # Distro Python often ships venv without ensurepip. Use our verified pip
    # wheel directly, without touching the user's site packages or system pip.
    wheels = list((release / "wheelhouse").glob("pip-*-py3-none-any.whl"))
    if len(wheels) != 1 or not (release / "installer.lock").is_file():
        raise InstallError("远端发行包缺少离线安装程序。")
    digest = hashlib.sha256(wheels[0].read_bytes()).hexdigest()
    if "--hash=sha256:" + digest not in (release / "installer.lock").read_text().split():
        raise InstallError("离线安装程序 SHA-256 校验失败。")
    # Python 3.10 can use the invocation path as the new venv's symlink target.
    # Resolve it while the previous release is still active.
    run_build([os.path.realpath(python), "-I", "-m", "venv", "--without-pip", ".venv"], "创建远端 Python 虚拟环境失败。", release)
    if not stable_interpreter(release):
        raise InstallError("新版 Python 解释器链接无效，已停止切换。")
    # Choose the lock using the destination interpreter, not the bootstrap host.
    installer = (
        "import runpy, sys; sys.path.insert(0, sys.argv.pop(1)); "
        "sys.argv.append('requirements-310.lock' if sys.version_info[:2] == (3, 10) else 'requirements.lock'); "
        "runpy.run_module('pip', run_name='__main__')"
    )
    run_build(
        [
            str(release / ".venv/bin/python"), "-I", "-c", installer, str(wheels[0].resolve()),
            "--isolated", "install", "--no-cache-dir", "--disable-pip-version-check", "--no-index",
            "--find-links", "wheelhouse", "--only-binary=:all:", "--require-hashes", "-r",
        ],
        "安装离线依赖失败。", release,
    )


def available_port(preferred=0):
    # Do not stop an existing listener to claim a port.
    with socket.socket() as listener:
        try:
            listener.bind(("127.0.0.1", preferred))
        except OSError:
            if not preferred:
                raise
            listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def wait_healthy(entry, state, process=None):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if process is not None and process.poll() is not None:
            break
        if verify_endpoint(entry, state):
            return
        time.sleep(0.2)
    raise InstallError("工作台启动后没有通过回环健康检查。请检查远端用户服务日志。")


def smoke_test(entry, release, temporary):
    trial = {**entry, "port": available_port()}
    state = temporary / "test-state"
    log_file = temporary / "test.log"
    with log_file.open("wb") as log:
        process = subprocess.Popen(
            [str(release / ".venv/bin/python"), "server.py"], cwd=release,
            env={**os.environ, "VIBE_ANYWHERE_STATE": str(state),
                 "VIBE_ANYWHERE_PORT": str(trial["port"]), "VIBE_ANYWHERE_VERSION": entry["version"]},
            stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
        )
        try:
            wait_healthy(trial, state, process)
            connection = http.client.HTTPConnection("127.0.0.1", trial["port"], timeout=2)
            try:
                connection.request("GET", "/")
                response = connection.getresponse()
                if response.status != 200 or not response.read(1):
                    raise InstallError("工作台首页没有通过启动检查。")
            finally:
                connection.close()
        except InstallError as exc:
            detail = log_file.read_bytes()[-1000:].decode(errors="replace").strip()
            raise InstallError(f"{exc}\n{detail}" if detail else str(exc)) from exc
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def unit_contents(entry):
    return f"""[Unit]
Description=Vibe Anywhere workspace

[Service]
Type=simple
WorkingDirectory=%h/.vibe-anywhere/current
ExecStart=%h/.vibe-anywhere/current/.venv/bin/python %h/.vibe-anywhere/current/server.py
Environment=VIBE_ANYWHERE_STATE=%h/.vibe-anywhere/state
Environment=VIBE_ANYWHERE_PORT={entry["port"]}
Environment=VIBE_ANYWHERE_VERSION={entry["version"]}
Environment=PYTHONUNBUFFERED=1
UMask=0077
Restart=on-failure
RestartSec=2
KillMode=process

[Install]
WantedBy=default.target
""".encode()


def set_current(target):
    with tempfile.TemporaryDirectory(prefix=".switch-", dir=ROOT) as directory:
        link = Path(directory) / "current"
        link.symlink_to(target)
        os.replace(link, ROOT / "current")


def switch(record, previous):
    path = unit_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    link = ROOT / "current"
    if previous:
        old_current = "releases/" + release_name(previous["current"])
        old_unit = unit_contents(previous["current"])
        if not link.is_symlink() or os.readlink(link) != old_current or path.is_symlink() or (
            not path.is_file() or path.read_bytes() != old_unit
        ):
            raise InstallError("当前安装指针或服务文件已被外部修改，停止切换。")
    else:
        old_unit = None
        loaded = systemctl("show", "--property=FragmentPath", "--value", UNIT, check=False)
        if loaded.stdout.strip() or path.exists() or path.is_symlink() or link.exists() or link.is_symlink():
            raise InstallError("检测到同名服务或目录。安装不会覆盖已有文件。")
    was_active = bool(previous and systemctl("is-active", UNIT, check=False).returncode == 0)
    was_enabled = bool(previous and systemctl("is-enabled", UNIT, check=False).returncode == 0)
    entry = record["current"]
    try:
        set_current("releases/" + release_name(entry))
        atomic_write(path, unit_contents(entry))
        systemctl("daemon-reload")
        systemctl("enable", UNIT)
        systemctl("restart", UNIT)
        wait_healthy(entry, ROOT / "state")
        atomic_write(record_path(), json.dumps(record, indent=2).encode() + b"\n")
    except (OSError, RuntimeError, subprocess.TimeoutExpired) as failure:
        try:
            systemctl("stop", UNIT, check=False)
            if not was_enabled:
                systemctl("disable", UNIT, check=False)
            if old_unit is not None:
                set_current(old_current)
                atomic_write(path, old_unit)
            else:
                link.unlink(missing_ok=True)
                path.unlink(missing_ok=True)
            systemctl("daemon-reload")
            if was_active:
                systemctl("start", UNIT)
                wait_healthy(previous["current"], ROOT / "state")
        except (OSError, RuntimeError, subprocess.TimeoutExpired) as recovery:
            raise InstallError(f"切换失败。恢复旧版时需要人工检查：{recovery}\n原始错误：{failure}") from failure
        raise


@contextlib.contextmanager
def installation_lock():
    create_private_directory(ROOT)
    lock = ROOT / "install.lock"
    fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise InstallError("另一个设备正在安装或回退，请稍后重试。") from exc
        yield


def install(source, expected, bootstrap_source=None, *, guard=None, target=None):
    if not DIGEST_RE.fullmatch(expected):
        raise InstallError("无效的发行包 SHA-256。")
    if suitable_python() is None and python_download_available():
        provision_python()
    issues = prerequisite_issues()
    if issues:
        raise InstallError("\n".join(issues))
    with installation_lock():
        old = read_record()
        if guard:
            guard(old)
        current = old["current"] if old else None
        for location in ("bin", "releases", "state"):
            create_private_directory(ROOT / location)
        script = ROOT / "bin/bootstrap.py"
        command = ROOT / "bin/vibe-anywhere"
        if script.is_symlink() or (script.exists() and (not old or not script.is_file())):
            raise InstallError("已有同名程序入口，停止安装。")
        if command.is_symlink():
            if os.readlink(command) != script.name:
                raise InstallError("已有同名命令链接，停止安装。")
        elif command.exists():
            raise InstallError("已有同名命令，停止安装。")
        with tempfile.TemporaryDirectory(prefix=".install-", dir=ROOT) as directory:
            temporary = Path(directory)
            archive = temporary / "bundle.tar.gz"
            receive(source, archive, expected)
            if (
                current and current["digest"] == expected
                and script.is_file() and command.is_symlink()
                and verify_endpoint(current, ROOT / "state")
            ):
                return status(old, [])
            unpacked = temporary / "release"
            unpacked.mkdir()
            extract(archive, unpacked)
            manifest = package_manifest(unpacked)
            if target and manifest["version"] != target:
                raise InstallError("服务端版本与已签名的目标版本不符。")
            entry = {
                "version": manifest["version"], "protocol": PROTOCOL, "digest": expected,
                "port": current["port"] if current else available_port(PORT),
            }
            release = ROOT / "releases" / release_name(entry)
            ready_marker = release / ".ready"
            prepared = (
                release.is_dir() and not release.is_symlink()
                and ready_marker.is_file() and not ready_marker.is_symlink()
                and ready_marker.read_text().strip() == expected
                and stable_interpreter(release)
            )
            if not prepared:
                entries = [item for item in (old or {}).values() if item]
                if release.is_symlink() or any(release_name(item) == release.name for item in entries):
                    raise InstallError("已登记的版本目录内容不一致，停止安装。")
                if release.is_dir():
                    shutil.rmtree(release)
                os.replace(unpacked, release)
                try:
                    install_dependencies(release)
                    smoke_test(entry, release, temporary)
                    atomic_write(ready_marker, (expected + "\n").encode())
                except (OSError, RuntimeError, http.client.HTTPException, subprocess.TimeoutExpired):
                    shutil.rmtree(release)
                    raise
            if bootstrap_source is None:
                bootstrap_source = Path(__file__).read_bytes()
            previous = old.get("previous") if current and current["digest"] == expected else current
            record = {"current": entry, "previous": previous}
            old_source = script.read_bytes() if script.is_file() else None
            created_command = False
            atomic_write(script, bootstrap_source, mode=0o700)
            try:
                if not command.is_symlink():
                    command.symlink_to(script.name)
                    created_command = True
                switch(record, old)
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                if created_command:
                    command.unlink()
                if old_source is None:
                    script.unlink()
                else:
                    atomic_write(script, old_source, mode=0o700)
                raise
            return status(record, [])


def rollback(*, guard=None):
    with installation_lock():
        old = read_record()
        if guard:
            guard(old)
        if not old or not old.get("previous"):
            raise InstallError("没有可回退的发行版本。")
        previous = old["previous"]
        if not (ROOT / "releases" / release_name(previous) / ".venv/bin/python").is_file():
            raise InstallError("可回退版本的虚拟环境缺失。")
        record = {"current": previous, "previous": old["current"]}
        switch(record, old)
        return status(record, [])


def main(bootstrap_source=None):
    os.umask(0o077)
    parser = argparse.ArgumentParser(prog="vibe-anywhere")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("status")
    commands.add_parser("doctor")
    commands.add_parser("rollback")
    installer = commands.add_parser("install")
    installer.add_argument("bundle")
    installer.add_argument("sha256")
    login = commands.add_parser("session")
    login.add_argument("challenge")
    args = parser.parse_args()
    try:
        if args.command == "install":
            result = install(args.bundle, args.sha256, bootstrap_source)
        elif args.command == "session":
            result = session(args.challenge)
        elif args.command == "rollback":
            result = rollback()
        else:
            result = status(read_record())
    except (OSError, RuntimeError, http.client.HTTPException, tarfile.TarError, subprocess.TimeoutExpired) as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(SIGNAL + json.dumps(result, ensure_ascii=True, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main(globals().get("BOOTSTRAP_SOURCE")))

import asyncio
import contextlib
import fcntl
import hashlib
import hmac
import json
import logging
import os
import posixpath
import re
import secrets
import shutil
import struct
import subprocess
import sys
import termios
import tempfile
import time
from collections import OrderedDict, deque
from pathlib import Path
from urllib.parse import quote, urlsplit

from aiohttp import WSMsgType, web

import agent_settings

BASE = Path(__file__).resolve().parent
STATE = Path(os.environ.get("VIBE_ANYWHERE_STATE") or Path.home() / ".vibe-anywhere/state")
PORT = int(os.environ.get("VIBE_ANYWHERE_PORT", "18765"))
VERSION = os.environ.get("VIBE_ANYWHERE_VERSION", "0.1.0-beta.1")
LOCAL = "local"
WORKER = BASE / "worker.py"
TOKEN = re.compile(r"(?:w_[0-9a-f]{32}|t\.\d+\.\d+\.\d+)")
MANAGED_TOKEN = re.compile(r"w_[0-9a-f]{32}")
SESSION_ID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
COOKIE = "vibe_anywhere_auth"
COOKIE_VALUE = re.compile(r"(?:(?:d\.([0-9a-f]{32})\.)?([0-9]{1,12}))\.([0-9a-f]{64})")
AUTH_AGE = 7 * 24 * 3600
CACHED: dict = {}
CATALOG_DETAILS: dict = {}
CATALOG_TASKS: dict = {}
DETAIL_TASKS: dict = {}
CATALOG_LOCKS: dict = {}
GOAL_CHANNELS: dict = {}
CATALOG_CHANNELS: dict = {}
USAGE_CHANNELS: dict = {}
DIRECTORY_CHANNELS: dict = {}
HISTORY_CHANNELS: dict = {}
HISTORY_PREVIEW_CHANNELS: dict = {}
CODEX_HISTORY_CHANNELS: dict = {}
RESUME_CHANNELS: dict = {}
LAUNCH_CHANNELS: dict = {}
HISTORY_DETAIL_CHANNELS: dict = {}
ATTEMPTS: deque = deque()
LOG = logging.getLogger(__name__)
COMMAND_GENERATION = 0


def load_secret():
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = STATE / "access-key"
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return path.read_text().strip()
    with os.fdopen(fd, "w") as handle:
        key = secrets.token_urlsafe(32)
        print(key, file=handle)
        return key


def signature(value):
    return hmac.new(SECRET.encode(), value.encode(), hashlib.sha256).hexdigest()


def session_valid(value):
    parsed = COOKIE_VALUE.fullmatch(value or "")
    if parsed is None:
        return False
    device, expiry, mac = parsed.groups()
    payload = f"d.{device}.{expiry}" if device else expiry
    if int(expiry) <= time.time() or not hmac.compare_digest(mac, signature(payload)):
        return False
    return not device or (STATE / "devices" / f"{device}.json").is_file()


def authenticated(req):
    # Android relays several hosts through 127.0.0.1 on different ports; cookies
    # are scoped by name, not port, so each profile gets its own auth cookie name.
    for name, value in req.cookies.items():
        if (name == COOKIE or name.startswith(COOKIE + "_")) and session_valid(value):
            return True
    return False


def valid_origin(req):
    origin = req.headers.get("Origin")
    if not origin:
        return req.method == "GET" and not req.headers.get("Upgrade")
    try:
        parsed = urlsplit(origin)
        return (parsed.netloc.lower() == req.host.lower() and parsed.scheme == req.scheme
                and not parsed.path and not parsed.query and not parsed.fragment)
    except ValueError:
        return False


@web.middleware
async def security(req, handler):
    if not re.fullmatch(r"127\.0\.0\.1(?::[0-9]{1,5})?", req.host):
        raise web.HTTPForbidden(text="请通过本机 SSH 转发地址访问")
    if (req.method == "POST" or req.headers.get("Upgrade")) and not valid_origin(req):
        raise web.HTTPForbidden(text="来源校验失败")
    if req.path.startswith("/api/") and req.path not in ("/api/login", "/api/status") and not authenticated(req):
        raise web.HTTPUnauthorized(text="请先登录")
    res = await handler(req)
    if not res.prepared:
        ws_scheme = "wss" if req.secure else "ws"
        ws_origin = f" {ws_scheme}://{req.host}" if re.fullmatch(r"[A-Za-z0-9_.:\[\]-]+", req.host) else ""
        res.headers.update({
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy": f"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'{ws_origin}; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        })
    return res


def reply(data):
    return web.json_response(data, dumps=lambda obj: json.dumps(obj, ensure_ascii=False))


async def parse_body(req):
    try:
        value = await req.json()
    except (ValueError, UnicodeError):
        raise web.HTTPBadRequest(text="请求格式无效")
    if not isinstance(value, dict):
        raise web.HTTPBadRequest(text="请求格式无效")
    return value


async def login(req):
    now = time.monotonic()
    while ATTEMPTS and ATTEMPTS[0] < now - 60:
        ATTEMPTS.popleft()
    if len(ATTEMPTS) >= 18:
        raise web.HTTPTooManyRequests(text="尝试过多，请一分钟后重试")
    key = (await parse_body(req)).get("key")
    if not isinstance(key, str) or not hmac.compare_digest(key.strip().encode(), SECRET.encode()):
        ATTEMPTS.append(now)
        raise web.HTTPUnauthorized(text="访问密钥不正确")
    expiry = str(int(time.time()) + AUTH_AGE)
    response = reply({"ok": True})
    response.set_cookie(COOKIE, expiry + "." + signature(expiry), httponly=True,
                        samesite="Strict", secure=req.secure, max_age=AUTH_AGE)
    return response


async def logout(req):
    response = reply({"ok": True})
    response.del_cookie(COOKIE)
    return response


async def capture(cmd, data=None, timeout=30):
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdin=asyncio.subprocess.PIPE if data is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    try:
        out, err = await asyncio.wait_for(proc.communicate(data), timeout)
        return out, err, proc.returncode
    except (TimeoutError, asyncio.TimeoutError, asyncio.CancelledError):
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        await proc.communicate()
        raise


def get_host(req):
    if req.query.get("host", LOCAL) != LOCAL:
        raise web.HTTPForbidden(text="当前连接仅访问此 SSH 主机")
    return LOCAL


def worker_command(operation, args):
    command = [sys.executable, str(WORKER), operation, json.dumps(args, ensure_ascii=True)]
    if operation in ("directories", "directory-stream", "file-preview", "file-download",
                     "file-write", "file-actions", "folder-upload", "folder-create", "terminal-history",
                     "terminal-delete", "terminal-exited", "resolve-path") or (
        operation == "launch" and args.get("kind") == "shell"
    ):
        return command
    if operation == "attach" and args["token"].startswith("w_") and shutil.which("tmux"):
        return command
    # Pass names as positional parameters, never as Bash source.
    overrides = agent_settings.read(STATE)["commands"]
    return ["bash", "-ic", """
export PATH="$PATH:$HOME/.local/bin:$HOME/bin"
export VIBE_ANYWHERE_CODEX="${1:-${VIBE_ANYWHERE_CODEX:-codex}}"
export VIBE_ANYWHERE_CLAUDE="${2:-${VIBE_ANYWHERE_CLAUDE:-claude}}"
export VIBE_ANYWHERE_AGY="${3:-${VIBE_ANYWHERE_AGY:-agy}}"
shift 3
export VIBE_ANYWHERE_CLI_CODEX=$(type -t -- "$VIBE_ANYWHERE_CODEX")
export VIBE_ANYWHERE_CLI_CLAUDE=$(type -t -- "$VIBE_ANYWHERE_CLAUDE")
export VIBE_ANYWHERE_CLI_AGY=$(type -t -- "$VIBE_ANYWHERE_AGY")
exec "$@"
""", "vibe-anywhere-worker", *(overrides.get(k, "") for k in agent_settings.KINDS), *command]


class ReadChannel:
    def __init__(self, host, stream):
        self.host = host
        self.stream = stream
        self.lock = asyncio.Lock()
        self.proc = None
        self.command_generation = COMMAND_GENERATION
        self.idle_timer = None
        self.warming = None
        self.history = stream in ("history", "history-preview")
        self.starts_terminal = stream in ("launch", "resume")
        self.complete = stream == "history-detail"

    def close(self):
        if self.idle_timer:
            self.idle_timer.cancel()
            self.idle_timer = None
        proc, self.proc = self.proc, None
        if proc:
            proc.stdin.close()
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    proc.terminate()

    async def exchange(self, args):
        # Only recycle an idle worker under its request lock, never a running CLI.
        if self.command_generation != COMMAND_GENERATION and self.stream != "directory":
            self.close()
            self.command_generation = COMMAND_GENERATION
        if self.proc is None:
            operation = "history-stream" if self.stream in ("history-detail", "history-preview") else self.stream + "-stream"
            self.proc = await asyncio.create_subprocess_exec(
                *worker_command(operation, {}),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL)
            marker = {"catalog": "BRIDGE-CATALOG", "usage": "BRIDGE-USAGE",
                      "goal": "BRIDGE-GOAL", "directory": "BRIDGE-DIRECTORIES", "launch": "BRIDGE-LAUNCH",
                      "resume": "BRIDGE-RESUME"}.get(self.stream, "BRIDGE-HISTORY")
            await self.proc.stdout.readuntil(marker.encode() + b"\n")
        if args is None:
            return
        self.proc.stdin.write(json.dumps(args, ensure_ascii=True).encode() + b"\n")
        await self.proc.stdin.drain()
        header = await self.proc.stdout.readexactly(4)
        size, = struct.unpack("!I", header)
        return json.loads(await self.proc.stdout.readexactly(size))

    async def request(self, args):
        async with self.lock:
            if self.proc is not None and self.proc.returncode is not None:
                self.close()
            if self.idle_timer:
                self.idle_timer.cancel()
                self.idle_timer = None
            try:
                # A launch can already have created a terminal when its reply is lost.
                attempts = 1 if self.starts_terminal and args is not None else 2
                codex_full = args and args.get("kind") == "codex" and args.get("complete") == "1"
                for attempt in range(attempts):
                    try:
                        if codex_full:
                            timeout = 240
                        elif self.starts_terminal or (args and args.get("file")):
                            timeout = 30
                        elif self.stream == "goal":
                            timeout = 30
                        elif self.history:
                            timeout = 20 if attempt else 8
                        else:
                            timeout = 20 if self.complete else 15
                        return await asyncio.wait_for(
                            self.exchange(args),
                            timeout=timeout)
                    except asyncio.TimeoutError:
                        self.close()
                        if not self.history or codex_full or attempt or args is None:
                            raise
                    except (OSError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, ValueError):
                        self.close()
                        if attempt + 1 == attempts:
                            if self.starts_terminal:
                                raise ValueError(f"{self.host} 的启动连接中断，请刷新会话列表确认终端状态")
                            raise ValueError(f"{self.host} 的读取连接中断，请重试")
            except (asyncio.TimeoutError, asyncio.CancelledError):
                self.close()
                raise
            finally:
                if self.proc:
                    self.idle_timer = asyncio.get_running_loop().call_later(900, self.close)

    def prewarm(self):
        if self.proc is not None and self.proc.returncode is None:
            return
        if self.warming is None or self.warming.done():
            self.warming = asyncio.create_task(self.warm())

    async def warm(self):
        with contextlib.suppress(OSError, ValueError, asyncio.TimeoutError):
            await self.request(None)


async def work(host, operation, args):
    try:
        if operation in ("file-preview", "terminal-history"):
            channel = DIRECTORY_CHANNELS.get(host)
            if channel is None:
                channel = DIRECTORY_CHANNELS[host] = ReadChannel(host, "directory")
            if operation == "file-preview":
                args = {**args, "file": True}
            elif operation == "terminal-history":
                args = {**args, "terminal_history": True}
            result = await channel.request(args)
        elif operation in ("catalog", "capabilities"):
            result = await reader(CATALOG_CHANNELS, host, "catalog").request({"operation": operation})
        elif operation == "agent-info" and args.get("refresh") and args.get("kind") == "codex":
            # Keep network-bound quota RPCs away from history, goals and launches.
            result = await reader(USAGE_CHANNELS, host, "usage").request(
                {"id": args["id"], "live_only": bool(args.get("live_only"))})
        elif operation == "codex-goal" and args.get("action") == "get":
            # Only reads can be retried. Keep slow CLI fallbacks off history streams.
            result = await goal_channel(host).request({"id": args["id"]})
        elif operation == "agent-info" and not args.get("refresh"):
            # Reuse the session's history process, including its CLI home.
            # Never hold the streaming reader while waiting on a live RPC.
            result = await history_channel(host, args).request({**args, "agent_info": True})
        elif operation == "history":
            result = await history_channel(host, args).request(args)
        elif operation == "launch" and args.get("kind") == "codex" and args.get("mode") in ("new", "resume"):
            result = await session_launch_channel(host, args["mode"]).request(args)
        else:
            timeout = 30
            if operation == "catalog-details":
                timeout = 180
            elif operation == "launch" and args.get("kind") == "codex" and args.get("mode") == "fork":
                timeout = 100
            if operation in ("file-actions", "collaboration"):
                timeout = 180 if args.get("action") == "archive" else 30
                if operation == "collaboration" and args.get("action") == "begin" and args.get("fork"):
                    timeout = 100
                out, err, code = await capture(worker_command(operation, {}),
                                               json.dumps(args, ensure_ascii=False).encode(), timeout=timeout)
            else:
                out, err, code = await capture(worker_command(operation, args), timeout=timeout)
            data = next((line[7:] for line in reversed(out.splitlines()) if line.startswith(b"BRIDGE:")), None)
            if data is None:
                raise ValueError(err.decode(errors="replace").strip() or f"会话助手退出，状态 {code}")
            result = json.loads(data)
        if "error" in result:
            raise ValueError(result["error"])
        return result["result"]
    except (TimeoutError, asyncio.TimeoutError):
        raise web.HTTPGatewayTimeout(text=f"{host} 响应超时")
    except (OSError, ValueError) as exc:
        raise web.HTTPBadRequest(text=str(exc)[-1800:])


def reader(channels, host, stream):
    if host not in channels:
        channels[host] = ReadChannel(host, stream)
    return channels[host]


def goal_channel(host):
    return reader(GOAL_CHANNELS, host, "goal")


def warm_codex_readers(host):
    goal_channel(host).prewarm()
    reader(USAGE_CHANNELS, host, "usage").prewarm()
    reader(HISTORY_PREVIEW_CHANNELS, host, "history-preview").prewarm()


def history_channel(host, args):
    kind = args.get("kind")
    if kind == "codex":
        if args.get("tail") == "1" or (args.get("preview") == "1" and not args.get("revision")):
            channels, stream, key = HISTORY_PREVIEW_CHANNELS, "history-preview", host
        else:
            # Warm a session's own history worker without blocking other tabs.
            channels, stream = CODEX_HISTORY_CHANNELS, "history"
            key = (host, args.get("id") or args.get("token"))
            if key not in channels and len(channels) >= 4:
                idle = next((key for key, channel in channels.items() if not channel.lock.locked()), None)
                if idle is None:
                    return next(iter(channels.values()))
                channels.pop(idle).close()
    elif kind == "agy" and args.get("complete") == "1":
        channels, stream, key = HISTORY_DETAIL_CHANNELS, "history-detail", host
    else:
        channels, stream, key = HISTORY_CHANNELS, "history", host
    channel = channels.pop(key, None)
    channels[key] = channel or ReadChannel(host, stream)
    return channels[key]


async def status(req):
    result = dict(authenticated=authenticated(req), service="vibe-anywhere", protocol=1, version=VERSION)
    if result["authenticated"]:
        result.update(local=LOCAL, hosts=[LOCAL], serverTime=int(time.time() * 1000))
    challenge = req.query.get("challenge")
    if challenge is not None:
        if not re.fullmatch(r"(?:[0-9a-f]{32}|[0-9a-f]{64})", challenge):
            raise web.HTTPBadRequest(text="验证参数无效")
        result["proof"] = signature("vibe-anywhere:" + challenge)
    return reply(result)


async def capabilities(req):
    host = get_host(req)
    return reply({
        "protocol": {"min": 1, "max": 1},
        "serviceVersion": VERSION,
        "mode": "local",
        "agents": await work(host, "capabilities", {}),
        "limits": {"uploadBytes": 256 * 1024**2, "markdownBytes": 2 * 1024**2, "batchFiles": 200},
    })


async def hosts(req):
    get_host(req)
    return reply(dict(local=LOCAL, hosts=[LOCAL]))


def favorite_entry(host, path, descendants):
    ident = hashlib.sha256((host + "\0" + path).encode()).hexdigest()[:24]
    return {"id": ident, "host": host, "path": path, "descendants": descendants}


def write_state_json(name, items):
    with tempfile.NamedTemporaryFile("w", dir=STATE, delete=False, encoding="utf-8") as handle:
        staged = Path(handle.name)
        try:
            json.dump(items, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
            staged.replace(STATE / name)
        finally:
            staged.unlink(missing_ok=True)


DISPLAY_SIZES = {
    "base": range(12, 25), "chat": range(12, 27), "composer": range(12, 27), "preview": range(12, 27),
    "chat-width": range(300, 16385), "sidebar-width": range(248, 4097),
    "table-column": (72, 88, 112, 144, 180, 220, 280),
    "terminal": range(10, 25), "sessions": range(12, 25), "files": range(12, 25),
    "pdf": (75, 90, 100, 110, 125, 150, 175, 200),
    "error-notice": (2, 3, 8, 10, 15, 30),
}


async def check_launchers(commands):
    if not commands:
        return
    # Inspect definitions in the same interactive Bash environment as launch.
    # Never run a user-specified command as part of validation.
    script = """
export PATH="$PATH:$HOME/.local/bin:$HOME/bin"
for name in "$@"; do
    case "$(type -t -- "$name")" in
        file|function) printf '\\nVIBE-FOUND:%s\\n' "$name" ;;
    esac
done
"""
    try:
        out, _, code = await capture(["bash", "-ic", script, "vibe-check", *commands.values()], timeout=8)
    except asyncio.TimeoutError as exc:
        raise web.HTTPGatewayTimeout(text="检查服务器启动命令超时，请重试") from exc
    if code:
        raise ValueError("无法检查服务器的 Bash 环境")
    lines = out.splitlines()
    for name in commands.values():
        if b"VIBE-FOUND:" + name.encode() not in lines:
            raise ValueError(f"服务器上找不到 {name}，请确认交互式 Bash 中已定义该函数或安装了该命令")


async def configure_agents(req):
    global COMMAND_GENERATION
    host = get_host(req)
    data = await parse_body(req) if req.method == "POST" else None
    try:
        if data is not None:
            clean = agent_settings.validate(data)
            await check_launchers(clean["commands"])
        # Compare and replace after the last await, including slow CLI checks.
        current = agent_settings.read(STATE)
        if data is not None:
            if data.get("revision") != current["revision"]:
                raise web.HTTPConflict(text="其他设备已修改 Agent 设置，请重新读取")
            changed = clean["commands"] != current["commands"]
            current = dict(clean, revision=secrets.token_hex(16))
            write_state_json(agent_settings.FILENAME, current)
            if changed:
                COMMAND_GENERATION += 1
                mark_catalog_stale(host)
    except ValueError as exc:
        raise web.HTTPBadRequest(text=str(exc)) from exc
    except OSError as exc:
        raise web.HTTPInternalServerError(text="无法读写服务器上的 Agent 设置") from exc
    return reply(current)


async def display_settings(req):
    client = req.query.get("client")
    if client not in ("android", "ios", "mac", "windows"):
        raise web.HTTPBadRequest(text="客户端类型无效")
    args = await parse_body(req) if req.method == "POST" else None
    state_file = "display-settings.json"
    try:
        settings = json.loads((STATE / state_file).read_text(encoding="utf-8"))
    except FileNotFoundError:
        settings = {}
    sizes = settings.setdefault(client, {})
    if args is not None:
        module, size = args.get("module"), args.get("size")
        choices = DISPLAY_SIZES.get(module) if isinstance(module, str) else None
        if choices is None or "size" not in args:
            raise web.HTTPBadRequest(text="显示设置无效")
        if size is None:
            sizes.pop(module, None)
        else:
            full_width = module == "chat-width" and size == 0
            if type(size) is not int or not (full_width or size in choices):
                raise web.HTTPBadRequest(text="显示设置无效")
            sizes[module] = size
        write_state_json(state_file, settings)
    return reply({"sizes": sizes})


PINNED_LIMIT = 40
PINNED_KINDS = ("codex", "claude", "agy", "shell")


async def pinned_tabs(req):
    client = req.query.get("client")
    if client not in ("android", "ios", "mac", "windows"):
        raise web.HTTPBadRequest(text="客户端类型无效")
    args = await parse_body(req) if req.method == "POST" else None
    state_file = "pinned-tabs.json"
    try:
        settings = json.loads((STATE / state_file).read_text(encoding="utf-8"))
    except FileNotFoundError:
        settings = {}
    pins = settings.setdefault(client, [])
    if args is not None:
        tabs = args.get("tabs")
        if not isinstance(tabs, list) or len(tabs) > PINNED_LIMIT:
            raise web.HTTPBadRequest(text="固定标签数量无效")
        clean, seen = [], set()
        for item in tabs:
            if not isinstance(item, dict):
                raise web.HTTPBadRequest(text="固定标签无效")
            kind = item.get("kind")
            ident, token = item.get("id"), item.get("token")
            title, cwd = item.get("title"), item.get("cwd")
            attached, stamp = item.get("attached"), item.get("pinnedAt")
            ident = ident if isinstance(ident, str) and 0 < len(ident) <= 260 else None
            token = token if isinstance(token, str) and TOKEN.fullmatch(token) else None
            if (kind not in PINNED_KINDS or not (ident or token)
                    or (title is not None and (not isinstance(title, str) or len(title) > 200))
                    or (cwd is not None and (not isinstance(cwd, str) or len(cwd) > 4096 or "\0" in cwd))
                    or (attached is not None and type(attached) is not bool)
                    or (stamp is not None and (type(stamp) not in (int, float) or not 0 <= stamp < 10**16))):
                raise web.HTTPBadRequest(text="固定标签无效")
            key = (kind, ident or "", token or "")
            if key in seen:
                continue
            seen.add(key)
            clean.append({"kind": kind, "id": ident, "token": token, "title": (title or "")[:200],
                          "cwd": cwd or "", "attached": bool(attached), "pinnedAt": int(stamp or 0)})
        settings[client] = clean
        write_state_json(state_file, settings)
        pins = clean
    return reply({"tabs": pins})


def load_favorites():
    try:
        return json.loads((STATE / "favorites.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []


async def favorites(req):
    return reply({"favorites": load_favorites()})


async def change_favorites(req):
    args = await parse_body(req)
    action = args.get("action")
    items = load_favorites()
    if action == "add":
        host, path = args.get("host"), args.get("path")
        descendants = args.get("descendants", True)
        if (host != LOCAL
                or not isinstance(path, str) or not path.startswith("/") or "\0" in path
                or len(path) > 4096 or type(descendants) is not bool):
            raise web.HTTPBadRequest(text="收藏需要有效的主机和绝对目录")
        item = favorite_entry(host, posixpath.normpath("/" + path.lstrip("/")), descendants)
        if not any(current["id"] == item["id"] for current in items):
            items.append(item)
    elif action == "remove":
        ident = args.get("id")
        if not isinstance(ident, str) or not re.fullmatch(r"[0-9a-f]{24}", ident):
            raise web.HTTPBadRequest(text="收藏标识无效")
        items = [item for item in items if item["id"] != ident]
    else:
        raise web.HTTPBadRequest(text="收藏操作无效")
    write_state_json("favorites.json", items)
    return reply({"favorites": items})


def load_file_favorites():
    try:
        return json.loads((STATE / "file-favorites.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []


async def file_favorites(req):
    if req.method == "GET":
        return reply({"favorites": load_file_favorites()})
    args = await parse_body(req)
    action, host, path = args.get("action"), args.get("host"), args.get("path")
    if (action not in ("add", "remove") or host != LOCAL
            or not isinstance(path, str) or not path.startswith("/") or len(path) > 4096
            or "\0" in path):
        raise web.HTTPBadRequest(text="收藏需要有效的主机和文件绝对路径")
    path = posixpath.normpath("/" + path.lstrip("/"))
    if path == "/":
        raise web.HTTPBadRequest(text="请选择文件")
    items = load_file_favorites()
    exists = any(item["host"] == host and item["path"] == path for item in items)
    if action == "add" and not exists:
        items.insert(0, {"host": host, "path": path})
        write_state_json("file-favorites.json", items)
    elif action == "remove" and exists:
        items = [item for item in items if (item["host"], item["path"]) != (host, path)]
        write_state_json("file-favorites.json", items)
    return reply({"favorites": items})


def load_trash():
    try:
        return json.loads((STATE / "session-trash.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []


def trashed_sessions(host):
    return {(item["kind"], item["id"]) for item in load_trash() if item["host"] == host}


def session_titles():
    try:
        return json.loads((STATE / "session-titles.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def title_key(host, kind, sid):
    return f"{host}:{kind}:{sid}"


INPUT_FAVORITES = "input-favorites.json"


def load_input_favorites():
    try:
        return json.loads((STATE / INPUT_FAVORITES).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def fork_snapshot(saved, host, kind, sid):
    key = title_key(host, kind, sid)
    return saved.get(key, []), saved.get("annotations:" + key, {}).get("notes", {})


def remember_fork(saved, host, kind, child, parent, after, ids, notes):
    key = title_key(host, kind, child)
    # The CLI may not have written the child log yet. Freeze the selection now,
    # then translate it to real child IDs on the first read (or the next fork).
    if ids or notes:
        saved["fork:" + key] = {"parent": parent, "after": after, "ids": ids, "notes": notes}
    else:
        saved[key] = []


async def resolve_favorites(host, kind, sid, trail=()):
    key = title_key(host, kind, sid)
    saved = load_input_favorites()
    pending = "fork:" + key
    if key not in saved and pending not in saved and sid not in trail and len(trail) < 20:
        # Native /fork (AGY) and pre-upgrade branches have no launch snapshot.
        # Use only a parent reported by this host's catalog, never a client-supplied ID.
        sessions = CACHED.get(host, (0, {}))[1].get("sessions", [])
        details = CATALOG_DETAILS.get(host, (0, []))[1]
        parent = next((row["parent"] for rows in (sessions, details) for row in rows
                       if row.get("kind") == kind and row.get("id") == sid and row.get("parent")), None)
        if isinstance(parent, str) and SESSION_ID.fullmatch(parent) and parent != sid:
            saved = await resolve_favorites(host, kind, parent, (*trail, sid))
            if key not in saved and pending not in saved:
                remember_fork(saved, host, kind, sid, parent, None, *fork_snapshot(saved, host, kind, parent))
                write_state_json(INPUT_FAVORITES, saved)
    fork = saved.get(pending)
    if fork:
        # Match annotated inputs even when they have no star. Keep note text out of the worker.
        notes = fork.get("notes", {})
        query = {"parent": fork["parent"], "after": fork.get("after"), "map_ids": True,
                 "ids": list(dict.fromkeys([*fork["ids"], *notes]))}
        mapping = await work(host, "history", {"kind": kind, "id": sid, "favorite_fork": query})
        # A concurrent read may already have resolved the branch. Prefer any child edits.
        saved = load_input_favorites()
        if isinstance(mapping, dict) and saved.get(pending) == fork:
            saved.pop(pending)
            stars = set(fork["ids"])
            ids = [child for old, child in mapping.items() if old in stars]
            saved[key] = list(dict.fromkeys([*ids, *saved.get(key, [])]))
            for old, child in mapping.items():
                if old in notes and child not in fork.get("edited", {}):
                    details = saved.setdefault("annotations:" + key, {})
                    details.setdefault("notes", {}).setdefault(child, notes[old])
            write_state_json(INPUT_FAVORITES, saved)
    return saved


def valid_favorite_id(value):
    return (isinstance(value, str) and 1 <= len(value) <= 260
            and not re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", value))


def update_star(ids, value, add):
    if add:
        return ids if value in ids else [*ids, value]
    return [item for item in ids if item != value]


async def input_favorites(req):
    host = get_host(req)
    args = req.query if req.method == "GET" else await parse_body(req)
    kind, sid = args.get("kind"), args.get("id")
    if kind not in ("codex", "claude", "agy") or not isinstance(sid, str) or not SESSION_ID.fullmatch(sid):
        raise web.HTTPBadRequest(text="会话标识无效")
    if (kind, sid) in trashed_sessions(host):
        raise web.HTTPConflict(text="请先从回收站恢复此会话")
    saved = await resolve_favorites(host, kind, sid)
    key = title_key(host, kind, sid)
    ids = saved.get(key, [])
    # Older clients and fork snapshots store just a list of input IDs.
    # Keep per-session annotations separate so those clients can still edit it.
    details_key = "annotations:" + key
    details = saved.get(details_key, {})
    outputs, notes = details.get("outputs", {}), details.get("notes", {})
    if req.method == "POST":
        action, anchor = args.get("action"), args.get("anchor")
        if not valid_favorite_id(anchor):
            raise web.HTTPBadRequest(text="输入收藏标识无效")
        if action in ("add", "remove"):
            # An empty selection is deliberate. Never reimport a removed star.
            ids = update_star(ids, anchor, action == "add")
            saved[key] = ids
        elif action in ("add-output", "remove-output"):
            output = args.get("output")
            if not valid_favorite_id(output) or output == anchor:
                raise web.HTTPBadRequest(text="回复收藏标识无效")
            stars = update_star(outputs.get(anchor, []), output, action == "add-output")
            if stars:
                outputs[anchor] = stars
            else:
                outputs.pop(anchor, None)
        elif action == "note":
            note = args.get("note")
            if not isinstance(note, str) or len(note) > 2000 or re.search(r"[\x00\ud800-\udfff]", note):
                raise web.HTTPBadRequest(text="批注内容无效")
            if "previous" in args and args["previous"] != notes.get(anchor, ""):
                raise web.HTTPConflict(text="批注已在其他设备修改，请复制草稿并重新打开我的输入。")
            # An explicit edit during delayed log creation supersedes the snapshot,
            # even when the child note is subsequently deleted before matching.
            pending = saved.get("fork:" + key)
            if pending and pending.get("notes"):
                pending.setdefault("edited", {})[anchor] = True
            if note.strip():
                notes[anchor] = note.strip()
            else:
                notes.pop(anchor, None)
        else:
            raise web.HTTPBadRequest(text="输入收藏操作无效")
        if outputs or notes:
            saved[details_key] = {"outputs": outputs, "notes": notes}
        else:
            saved.pop(details_key, None)
        write_state_json(INPUT_FAVORITES, saved)
    return reply({"favorites": ids, "outputs": outputs, "notes": notes, "pending": "fork:" + key in saved})


def with_session_title(host, row, titles):
    kind = row["kind"]
    identifier = row.get("token" if kind == "shell" else "id")
    title = titles.get(title_key(host, kind, identifier))
    return {**row, "title": title} if title else row


async def rename_session(req):
    host = get_host(req)
    args = await parse_body(req)
    kind, title = args.get("kind"), args.get("title")
    shell = kind == "shell"
    identifier = args.get("token" if shell else "id")
    pattern = MANAGED_TOKEN if shell else SESSION_ID
    if kind not in ("codex", "claude", "agy", "shell") or not isinstance(identifier, str) or not pattern.fullmatch(identifier):
        raise web.HTTPBadRequest(text="会话标识无效")
    title = title.strip() if isinstance(title, str) else ""
    if not 1 <= len(title) <= 160 or re.search(r"[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]", title):
        raise web.HTTPBadRequest(text="请输入 1 至 160 个字符的单行名称")
    if shell:
        metadata = STATE / "terminals" / f"{identifier}.json"
        try:
            terminal = json.loads(metadata.read_bytes())
        except (FileNotFoundError, ValueError):
            raise web.HTTPNotFound(text="找不到该终端")
        if not isinstance(terminal, dict) or terminal.get("kind") != "shell":
            raise web.HTTPBadRequest(text="请选择由 Vibe Anywhere 创建的普通终端")
    elif (kind, identifier) in trashed_sessions(host):
        raise web.HTTPConflict(text="请先从回收站恢复此会话")
    titles = session_titles()
    titles[title_key(host, kind, identifier)] = title
    write_state_json("session-titles.json", titles)
    return reply({"title": title})


async def session_trash(req):
    host = get_host(req)
    if req.method == "GET":
        items = load_trash()
        return reply({"items": [item for item in reversed(items) if item["host"] == host]})

    args = await parse_body(req)
    kind, sid, action = (args.get(key) for key in ("kind", "id", "action"))
    if kind not in ("codex", "claude", "agy") or not isinstance(sid, str) or not SESSION_ID.fullmatch(sid):
        raise web.HTTPBadRequest(text="会话标识无效")
    items = load_trash()
    entry = next((item for item in items if (item["host"], item["kind"], item["id"]) == (host, kind, sid)), None)
    if action == "restore":
        if entry:
            items.remove(entry)
            write_state_json("session-trash.json", items)
    elif action == "trash":
        if args.get("confirmed") is not True:
            raise web.HTTPBadRequest(text="请确认移入回收站")
        if not entry:
            if host not in CACHED:
                restore_catalog(host)
            cached = CACHED.get(host)
            if not cached:
                raise web.HTTPConflict(text="请刷新会话列表后重试")
            data = merge_catalog(cached[1], CATALOG_DETAILS.get(host, (0, []))[1], False)
            row = next((item for item in (*data["sessions"], *data["live"])
                        if (item["kind"], item.get("id")) == (kind, sid)), None)
            if not row:
                raise web.HTTPNotFound(text="找不到该会话")
            row = with_session_title(host, row, session_titles())
            items.append({"host": host, "kind": kind, "id": sid,
                          "title": row.get("title") or sid, "cwd": row.get("cwd") or "",
                          "deleted": int(time.time())})
            write_state_json("session-trash.json", items)
    else:
        raise web.HTTPBadRequest(text="会话操作无效")
    return reply({"ok": True})


def catalog_path(host):
    return STATE / "catalogs" / (hashlib.sha256(host.encode()).hexdigest() + ".json")


def restore_catalog(host):
    try:
        saved = json.loads(catalog_path(host).read_text(encoding="utf-8"))
        CACHED[host] = (0, saved["index"])
        if saved["details"]:
            CATALOG_DETAILS[host] = (0, saved["details"])
    except (OSError, ValueError, KeyError):
        pass


def save_catalog(host):
    if host not in CACHED:
        return
    path = catalog_path(host)
    try:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        index = CACHED[host][1]
        sessions = [{k: v for k, v in row.items() if k not in ("live", "blocked", "daemon_available")}
                    for row in index["sessions"]]
        saved = {"index": {**index, "sessions": sessions, "live": []},
                 "details": CATALOG_DETAILS.get(host, (0, []))[1]}
        staged = path.with_suffix(".tmp")
        staged.write_text(json.dumps(saved, ensure_ascii=False), encoding="utf-8")
        staged.replace(path)
    except OSError:
        pass


async def update_catalog(host, detailed=False):
    store = CATALOG_DETAILS if detailed else CACHED
    previous = store.get(host)
    # A failed refresh continues serving the last usable snapshot.
    try:
        result = await work(host, "catalog-details" if detailed else "catalog", {})
    except web.HTTPException:
        if previous:
            store[host] = (time.monotonic(), previous[1])
            return
        if not detailed:
            raise
        store[host] = (time.monotonic(), [])
        return
    store[host] = (time.monotonic(), result)
    save_catalog(host)


def merge_catalog(index, details, refreshing):
    sessions = {(item["kind"], item["id"]): dict(item) for item in index["sessions"]}
    # Detailed previews may be cached from before a side chat was filtered.
    hidden = set(index.get("hidden_side_chats", ()))
    for item in details:
        key = item["kind"], item["id"]
        if key[0] == "codex" and key[1] in hidden:
            continue
        if key not in sessions:
            sessions[key] = item
            continue
        current = sessions[key]
        for field in ("parent", "last_input", "resolved_cwd", "background"):
            if field in item:
                current[field] = item[field]
        if item.get("title") and (item["kind"] == "claude" or not current.get("title")):
            current["title"] = item["title"]
    live = []
    for active in index["live"]:
        session = sessions.get((active["kind"], active.get("id")))
        if session:
            session.setdefault("live", active["token"])
            session.setdefault("blocked", active.get("blocked", False))
            active = {**active, "title": session["title"] or active["title"]}
        live.append(active)
    result = {**index, "sessions": sorted(sessions.values(), key=lambda s: s["updated"], reverse=True),
              "live": live, "refreshing": refreshing}
    result.pop("hidden_side_chats", None)
    return result


def observe_task(task):
    if not task.cancelled():
        task.exception()


def session_launch_channel(host, mode):
    channels, stream = (LAUNCH_CHANNELS, "launch") if mode == "new" else (RESUME_CHANNELS, "resume")
    if host not in channels:
        channels[host] = ReadChannel(host, stream)
    return channels[host]


async def catalog(req):
    host = get_host(req)
    if host not in HISTORY_CHANNELS:
        HISTORY_CHANNELS[host] = ReadChannel(host, "history")
    HISTORY_CHANNELS[host].prewarm()
    async with CATALOG_LOCKS.setdefault(host, asyncio.Lock()):
        if host not in CACHED and host not in CATALOG_TASKS:
            restore_catalog(host)
        cached = CACHED.get(host)
        now = time.monotonic()
        task = CATALOG_TASKS.get(host)
        if (task is None or task.done()) and (not cached or now - cached[0] > 12 or req.query.get("refresh") == "1"):
            task = CATALOG_TASKS[host] = asyncio.create_task(update_catalog(host))
            task.add_done_callback(observe_task)
        if not cached:
            await asyncio.shield(task)
        details = CATALOG_DETAILS.get(host)
        job = DETAIL_TASKS.get(host)
        if (job is None or job.done()) and (not details or now - details[0] > 180):
            job = DETAIL_TASKS[host] = asyncio.create_task(update_catalog(host, detailed=True))
            job.add_done_callback(observe_task)
        result = merge_catalog(CACHED[host][1], (details or (0, []))[1], task is not None and not task.done())
        removed = trashed_sessions(host)
        titles = session_titles()
        for key in ("sessions", "live"):
            result[key] = [with_session_title(host, item, titles) for item in result[key]
                           if (item["kind"], item.get("id")) not in removed]
        if result.get("agents", {}).get("codex", {}).get("available"):
            session_launch_channel(host, "new").prewarm()
        if any(item["kind"] == "codex" for item in result["sessions"]):
            session_launch_channel(host, "resume").prewarm()
            warm_codex_readers(host)
        response = reply(result)
        if len(response.body) >= 8192:
            response.enable_compression()
        return response


def mark_catalog_stale(host):
    if host in CACHED:
        CACHED[host] = (0, CACHED[host][1])


async def directories(req):
    path = req.query.get("path")
    if path and (len(path) > 4096 or "\0" in path):
        raise web.HTTPBadRequest(text="目录路径无效")
    return reply(await work(get_host(req), "directories", {
        "path": path, "hidden": req.query.get("hidden") == "1",
        "include_files": req.query.get("files") == "1"}))


async def resolve_path(req):
    path, cwd, directory = (req.query.get(key) for key in ("path", "cwd", "directory"))
    if not isinstance(path, str) or not path.strip():
        raise web.HTTPBadRequest(text="请输入文件路径")
    if any(isinstance(value, str) and (len(value) > 4096 or "\0" in value)
           for value in (path, cwd, directory)):
        raise web.HTTPBadRequest(text="文件路径无效")
    return reply(await work(get_host(req), "resolve-path",
                            {"path": path, "cwd": cwd, "directory": directory}))


async def search(req):
    query = req.query.get("q", "").strip()
    if not 2 <= len(query) <= 2000:
        raise web.HTTPBadRequest(text="搜索内容需为 2 至 2000 个字符")
    host = get_host(req)
    matches = await work(host, "search", {"query": query})
    removed = trashed_sessions(host)
    return reply({"matches": [item for item in matches if ("codex", item["id"]) not in removed]})


async def codex_goal(req):
    host = get_host(req)
    args = await parse_body(req)
    sid, action, objective = args.get("id"), args.get("action"), args.get("objective")
    if not isinstance(sid, str) or not SESSION_ID.fullmatch(sid):
        raise web.HTTPBadRequest(text="会话 ID 无效")
    if action not in ("get", "set", "edit", "pause", "resume", "clear"):
        raise web.HTTPBadRequest(text="目标操作无效")
    if objective is not None and (not isinstance(objective, str) or len(objective) > 4000):
        raise web.HTTPBadRequest(text="目标内容无效")
    data = {"id": sid, "action": action}
    if "expected" in args:
        expected = args["expected"]
        if not isinstance(expected, str) or not re.fullmatch(r"none|[a-f0-9]{64}", expected):
            raise web.HTTPBadRequest(text="目标版本无效")
        data["expected"] = expected
    if objective is not None:
        data["objective"] = objective
    return reply(await work(host, "codex-goal", data))


async def collaborate(req):
    host = get_host(req)
    data = await parse_body(req.clone(client_max_size=128 * 1024))
    if data.get("action", "get") == "get":
        # Polling a visible panel should not start an interactive shell on every tick.
        import collaboration
        try:
            return reply(await asyncio.to_thread(collaboration.handle, data))
        except (OSError, ValueError) as exc:
            raise web.HTTPBadRequest(text=str(exc)) from exc
    if data.get("mode") == "existing" and isinstance(data.get("target"), str) and (
            str(data.get("provider")), data["target"]) in trashed_sessions(host):
        raise web.HTTPConflict(text="请先从回收站恢复此会话")
    return reply(await work(host, "collaboration", data))


async def launch(req):
    host = get_host(req)
    args = await parse_body(req)
    kind, sid = args.get("kind"), args.get("id")
    if isinstance(kind, str) and isinstance(sid, str) and (kind, sid) in trashed_sessions(host):
        raise web.HTTPConflict(text="请先从回收站恢复此会话")
    fork = (args.get("mode") == "fork" and kind in ("codex", "claude")
            and isinstance(sid, str) and SESSION_ID.fullmatch(sid) is not None)
    if fork:
        snapshot = fork_snapshot(await resolve_favorites(host, kind, sid), host, kind, sid)
    if kind == "codex" and args.get("mode") == "new":
        started = time.monotonic()
        LOG.info("New Codex launch requested")
        try:
            data = await work(host, "launch", args)
        except web.HTTPException as exc:
            LOG.warning("New Codex launch failed with HTTP %d after %.2fs", exc.status, time.monotonic() - started)
            raise
        LOG.info("New Codex launch returned a terminal in %.2fs", time.monotonic() - started)
    else:
        data = await work(host, "launch", args)
    if fork and data.get("id") and data["id"] != sid:
        try:
            saved = load_input_favorites()
            remember_fork(saved, host, kind, data["id"], sid, args.get("after"), *snapshot)
            write_state_json(INPUT_FAVORITES, saved)
        except (OSError, ValueError):
            # Reporting launch failure here could cause a duplicate terminal.
            LOG.exception("Could not save input favorites for a new fork")
    mark_catalog_stale(host)
    return reply(with_session_title(host, data, session_titles()))


async def agent_info(req):
    host = get_host(req)
    kind, sid = req.query.get("kind"), req.query.get("id", "")
    if kind not in ("codex", "claude", "agy") or not (SESSION_ID.fullmatch(sid) or kind == "agy" and not sid):
        raise web.HTTPBadRequest(text="会话参数无效")
    if (kind, sid) in trashed_sessions(host):
        raise web.HTTPNotFound(text="该会话已移入回收站")
    return reply(await work(host, "agent-info", {"kind": kind, "id": sid,
                                                 "live_only": req.query.get("live_only") == "1",
                                                 "refresh": req.query.get("refresh") == "1"}))


async def history(req):
    keys = ("kind", "id", "token", "anchor", "before", "after", "revision", "input", "preview", "complete", "tail")
    args = {key: req.query.get(key) for key in keys}
    if any(value and len(value) > 260 for value in args.values()):
        raise web.HTTPBadRequest(text="会话参数无效")
    if any(args[key] is not None and not re.fullmatch(r"[0-9]{1,9}", args[key])
           for key in ("before", "after")):
        raise web.HTTPBadRequest(text="历史页码无效")
    host = get_host(req)
    if (args["kind"], args["id"]) in trashed_sessions(host):
        raise web.HTTPNotFound(text="该会话已移入回收站")
    if args["kind"] == "codex" and args["tail"] == "1":
        # Rewarm after idle expiry when a long-running thread resumes output.
        warm_codex_readers(host)
    response = reply(await work(host, "history", args))
    if len(response.body) >= 8192:
        response.enable_compression()
    return response


def file_arguments(req):
    path, cwd = req.query.get("path"), req.query.get("cwd")
    if not path or any(value and (len(value) > 4096 or "\0" in value) for value in (path, cwd)):
        raise web.HTTPBadRequest(text="文件路径无效")
    return {"path": path, "cwd": cwd}


async def file_write(req):
    host, args = get_host(req), file_arguments(req)
    name = req.query.get("name")
    subdir = req.query.get("subdir", "")
    revision = req.query.get("revision")
    size = req.content_length
    if (name is None) == (revision is None) or (
        revision is not None and not re.fullmatch(r"[0-9a-f]{64}", revision)
    ):
        raise web.HTTPBadRequest(text="文件写入参数无效")
    if name is not None and (not name or len(name) > 255 or name in (".", "..") or any(
        invalid in name for invalid in ("/", "\\", "\0")
    )):
        raise web.HTTPBadRequest(text="上传文件名无效")
    if len(subdir) > 4096 or (subdir and name is None):
        raise web.HTTPBadRequest(text="上传文件夹层级无效")
    if size is None:
        raise web.HTTPLengthRequired(text="缺少文件大小")
    limit = (256 if name is not None else 2) * 1024 * 1024
    if size > limit:
        raise web.HTTPRequestEntityTooLarge(max_size=limit, actual_size=size, text="文件超过大小限制")
    try:
        proc = await asyncio.create_subprocess_exec(
            *worker_command("file-write", {**args, "name": name, "subdir": subdir,
                                           "revision": revision, "size": size}),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        try:
            try:
                async for chunk in req.content.iter_chunked(128 * 1024):
                    proc.stdin.write(chunk)
                    await asyncio.wait_for(proc.stdin.drain(), 45)
            except (BrokenPipeError, ConnectionResetError):
                if not req.content.at_eof():
                    raise
            finally:
                proc.stdin.close()
            output = await asyncio.wait_for(proc.stdout.read(), 45)
            await asyncio.wait_for(proc.wait(), 5)
            line = next((line[7:] for line in reversed(output.splitlines()) if line.startswith(b"BRIDGE:")), None)
            if line is None:
                raise OSError("文件写入进程未返回结果")
            result = json.loads(line)
        finally:
            if proc.returncode is None:
                # Give the worker a chance to remove its temporary file after a truncated upload.
                try:
                    await asyncio.wait_for(proc.wait(), 2)
                except asyncio.TimeoutError:
                    with contextlib.suppress(ProcessLookupError):
                        proc.kill()
                    await proc.wait()
        if result.get("error"):
            raise web.HTTPBadRequest(text=result["error"])
        data = result["result"]
        if data.get("conflict"):
            raise web.HTTPConflict(text="该目录已有同名文件" if name is not None else "文件已被外部修改，草稿还在。")
        return reply(data)
    except (TimeoutError, asyncio.TimeoutError):
        raise web.HTTPGatewayTimeout(text=f"{host} 文件写入超时")
    except (OSError, ValueError) as exc:
        raise web.HTTPBadRequest(text=str(exc)[-1000:])


async def folder_upload(req):
    host, args = get_host(req), file_arguments(req)
    subdir = (await parse_body(req)).get("subdir")
    if not isinstance(subdir, str) or not 1 <= len(subdir) <= 4096:
        raise web.HTTPBadRequest(text="上传文件夹层级无效")
    return reply(await work(host, "folder-upload", {"path": args["path"], "subdir": subdir}))


async def folder_create(req):
    host, args = get_host(req), file_arguments(req)
    name = (await parse_body(req)).get("name")
    result = await work(host, "folder-create", {"path": args["path"], "name": name})
    if result.get("conflict"):
        raise web.HTTPConflict(text="该目录已有同名文件或文件夹")
    return reply(result)


async def file_actions(req):
    host = get_host(req)
    args = await parse_body(req.clone(client_max_size=128 * 1024))
    action, paths = args.get("action"), args.get("paths")
    if action not in ("archive", "rename", "delete", "move") or not isinstance(paths, list) or not 1 <= len(paths) <= 200:
        raise web.HTTPBadRequest(text="请选择 1–200 个文件")
    if any(not isinstance(path, str) or not path.startswith("/") or "\0" in path or
           len(path) > 4096 or posixpath.normpath(path) in ("/", "//") for path in paths):
        raise web.HTTPBadRequest(text="文件路径无效")
    folder = args.get("folder", False)
    if not isinstance(folder, bool) or (folder and (
            action not in ("rename", "delete") or len(paths) != 1 or
            paths[0] != posixpath.normpath("/" + paths[0].lstrip("/")))):
        raise web.HTTPBadRequest(text="无法修改此文件夹")
    paths = list(dict.fromkeys(posixpath.normpath("/" + path.lstrip("/")) for path in paths))
    name = args.get("name")
    if action == "rename" and (len(paths) != 1 or not isinstance(name, str) or not name.strip() or
                               len(name.encode("utf-8")) > 255 or name in (".", "..") or
                               any(c in name for c in ("/", "\\", "\0"))):
        raise web.HTTPBadRequest(text="请输入有效的新文件名")
    if action == "delete" and args.get("confirmed") is not True:
        raise web.HTTPBadRequest(text="请确认删除")
    operation = {"action": action, "paths": paths, "name": name}
    if folder:
        operation.update(folder=True, confirmed=args.get("confirmed") is True)
    if action == "move":
        destination = args.get("destination")
        if (not isinstance(destination, str) or not destination.startswith("/") or
                "\0" in destination or len(destination) > 4096):
            raise web.HTTPBadRequest(text="目标文件夹路径无效")
        operation["destination"] = posixpath.normpath("/" + destination.lstrip("/"))
    result = await work(host, "file-actions", operation)
    if action in ("delete", "rename", "move"):
        changes = {path: None for path in result.get("deleted", [])}
        if action == "rename":
            changes[paths[0]] = result["path"]
        changes.update({item["source"]: item["path"] for item in result.get("moved", [])})
        if changes:
            try:
                favorites = load_file_favorites()
                updated = []
                seen = set()
                for item in favorites:
                    path = changes.get(item["path"], item["path"]) if item["host"] == host else item["path"]
                    if folder and item["host"] == host and item["path"].startswith(paths[0] + "/"):
                        parent = changes[paths[0]]
                        path = parent + item["path"][len(paths[0]):] if parent else None
                    key = (item["host"], path)
                    if path is not None and key not in seen:
                        updated.append({**item, "path": path})
                        seen.add(key)
                if updated != favorites:
                    write_state_json("file-favorites.json", updated)
                result["favorites"] = updated
            except (OSError, ValueError):
                LOG.warning("Could not update file favorites after %s", action)
    return reply(result)


async def file_preview(req):
    args = file_arguments(req)
    page, first = req.query.get("page"), req.query.get("first")
    if any(value is not None and not re.fullmatch(r"[1-9][0-9]{0,5}", value) for value in (page, first)):
        raise web.HTTPBadRequest(text="PDF 页码无效")
    detail = req.query.get("detail", "0")
    if detail not in ("0", "1") or (detail == "1" and (not page or first)):
        raise web.HTTPBadRequest(text="高清预览需要指定单个 PDF 页码")
    response = reply(await work(get_host(req), "file-preview",
                                {**args, "stream_html": req.query.get("htmlStream") == "1",
                                 "page": int(page) if page else None,
                                 "first": int(first) if first else None, "detail": detail == "1"}))
    if len(response.body) >= 8192:
        response.enable_compression()
    return response


@contextlib.asynccontextmanager
async def file_source(args):
    proc = await asyncio.create_subprocess_exec(
        *worker_command("file-download", args),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL)
    try:
        async def metadata():
            line = await proc.stdout.readline()
            if line.startswith(b"BRIDGE-FILE:"):
                return json.loads(line[len(b"BRIDGE-FILE:"):])
            raise OSError("文件读取进程未返回元数据")

        yield proc, await asyncio.wait_for(metadata(), 18)
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
        await proc.communicate()


def download_range(req, size, tag):
    if (req.method != "GET" or "Range" not in req.headers
            or req.headers.get("If-Range", tag) != tag):
        return 0, size, False
    match = re.fullmatch(r"bytes=([0-9]{0,19})-([0-9]{0,19})", req.headers["Range"], re.IGNORECASE)
    if match and any(match.groups()):
        first, last = match.groups()
        if first:
            start, end = int(first), min(int(last) + 1, size) if last else size
        else:
            start, end = max(size - int(last), 0), size
        if start < end:
            return start, end, True
    raise web.HTTPRequestRangeNotSatisfiable(headers={"Content-Range": f"bytes */{size}"})


IMAGE_TYPES = {
    ".avif": "image/avif", ".bmp": "image/bmp", ".gif": "image/gif", ".ico": "image/x-icon",
    ".jpe": "image/jpeg", ".jpeg": "image/jpeg", ".jfif": "image/jpeg", ".jpg": "image/jpeg",
    ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp",
}


async def file_image(req):
    return await file_download(req, image=True)


async def file_download(req, *, image=False):
    host, args = get_host(req), file_arguments(req)
    response = revision = None
    offset = end = 0
    for attempt in range(4):
        try:
            async with file_source(args) as (proc, info):
                if response is None:
                    if info.get("unavailable"):
                        raise web.HTTPNotFound(text="文件不存在或无法读取")
                    size, revision = info["size"], info["revision"]
                    content_type = "application/octet-stream"
                    if image:
                        content_type = IMAGE_TYPES.get(Path(info["name"]).suffix.casefold())
                        if not content_type:
                            raise web.HTTPUnsupportedMediaType(text="该图片格式暂不支持预览")
                    tag = f'"{revision}"'
                    offset, end, partial = download_range(req, size, tag)
                    headers = {
                        "Content-Type": content_type,
                        "Content-Length": str(end - offset),
                        "Accept-Ranges": "bytes",
                        "ETag": tag,
                        "Cache-Control": "no-store",
                        "X-Content-Type-Options": "nosniff",
                        "Referrer-Policy": "no-referrer",
                    }
                    if image:
                        headers["Content-Security-Policy"] = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
                    else:
                        headers["Content-Disposition"] = "attachment; filename*=UTF-8''" + quote(info["name"], safe="")
                    if partial:
                        headers["Content-Range"] = f"bytes {offset}-{end - 1}/{size}"
                    response = web.StreamResponse(status=206 if partial else 200, headers=headers)
                    await response.prepare(req)
                elif info.get("revision") != revision:
                    LOG.warning("Download source changed during transfer from %s", host)
                    break
                if req.method == "HEAD" or offset == end:
                    return response
                proc.stdin.write(json.dumps([offset, end]).encode("ascii") + b"\n")
                await proc.stdin.drain()
                proc.stdin.close()
                while offset < end:
                    data = await asyncio.wait_for(proc.stdout.read(min(end - offset, 128 * 1024)), 35)
                    if not data:
                        raise OSError("文件传输提前结束")
                    await response.write(data)
                    offset += len(data)
                return response
        except (OSError, ValueError, KeyError, asyncio.TimeoutError) as exc:
            if req.transport is None or req.transport.is_closing():
                break
            LOG.warning("Download from %s interrupted at byte %d (attempt %d): %s",
                        host, offset, attempt + 1, type(exc).__name__)
            if attempt < 3:
                await asyncio.sleep(.5 * (2 ** attempt))
    if response is None or not response.prepared:
        raise web.HTTPBadGateway(text="暂时无法从文件主机下载，请重试")
    # Keep the declared length so clients detect an incomplete response and can resume.
    if req.transport is not None:
        req.transport.close()
    return response


async def terminal_history(req):
    token = req.query.get("token", "")
    if not TOKEN.fullmatch(token):
        raise web.HTTPBadRequest(text="终端标识无效")
    result = await work(get_host(req), "terminal-history", {"token": token})
    response = web.Response(text=json.dumps(result, ensure_ascii=False), content_type="application/json",
                            zlib_executor_size=128 * 1024)
    if len(response.body) >= 8192:
        response.enable_compression()
    return response


async def terminal_delete(req):
    host = get_host(req)
    args = await parse_body(req)
    token = args.get("token")
    if not isinstance(token, str) or not MANAGED_TOKEN.fullmatch(token):
        raise web.HTTPBadRequest(text="终端标识无效")
    if args.get("confirmed") is not True:
        raise web.HTTPBadRequest(text="请确认结束并删除终端")
    await work(host, "terminal-delete", {"token": token})
    titles = session_titles()
    if titles.pop(title_key(host, "shell", token), None) is not None:
        write_state_json("session-titles.json", titles)
    # Let older in-flight snapshots finish before removing the closed terminal.
    running = CATALOG_TASKS.get(host)
    if running is not None and not running.done():
        with contextlib.suppress(web.HTTPException):
            await asyncio.shield(running)
    if cached := CACHED.get(host):
        index = cached[1]
        CACHED[host] = (0, {**index, "live": [item for item in index["live"] if item["token"] != token]})
    return reply({"ok": True})


def resize(fd, cols, rows):
    if type(cols) is int and type(rows) is int and 2 <= cols <= 400 and 2 <= rows <= 200:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


async def ready(fd, write=False):
    loop = asyncio.get_running_loop()
    fut = loop.create_future()

    def wake():
        if not fut.done():
            fut.set_result(None)

    if write:
        loop.add_writer(fd, wake)
    else:
        loop.add_reader(fd, wake)
    try:
        await fut
    finally:
        if write:
            loop.remove_writer(fd)
        else:
            loop.remove_reader(fd)


async def pipe_to_web(socket, fd):
    while True:
        try:
            data = os.read(fd, 65536)
        except BlockingIOError:
            await ready(fd)
            continue
        except OSError:
            return
        if not data:
            return
        await socket.send_bytes(data)


# One event loop per Linux account. Reserve before the first await and keep
# only identifiers, phases and times. An ambiguous write must never be replayed.
SUBMISSIONS = OrderedDict()
SUBMISSION_TTL = 15 * 60
SUBMISSION_LIMIT = 8192


async def write_terminal(fd, data):
    pending = memoryview(data)
    while pending:
        try:
            count = os.write(fd, pending)
            if not count:
                raise OSError("PTY closed")
            pending = pending[count:]
        except BlockingIOError:
            await ready(fd, write=True)


async def submit_frame(socket, fd, token, owner, msg):
    ident = msg.get("id")
    if not isinstance(ident, str) or not re.fullmatch("[0-9a-f]{32}", ident):
        return
    key = (token, ident)
    now = time.monotonic()
    while SUBMISSIONS and now - next(iter(SUBMISSIONS.values()))["start"] >= SUBMISSION_TTL:
        SUBMISSIONS.popitem(last=False)
    item = SUBMISSIONS.get(key)

    async def ack(stage):
        await socket.send_json({"type": "receipt", "id": ident, "stage": stage,
                                "elapsed": round((time.monotonic() - now) * 1000),
                                **({"enteredAt": item["enteredAt"]} if stage == "written" else {})})

    phase = msg.get("phase")
    if phase == "check":
        return await ack(item["stage"] if item else "unknown")
    if phase == "paste":
        if item:
            return await ack("duplicate")
        value = msg.get("value")
        if not isinstance(value, str) or not value or len(SUBMISSIONS) >= SUBMISSION_LIMIT:
            return await ack("rejected")
        try:
            data = value.encode()
        except UnicodeError:
            return await ack("rejected")
        # Do not let concurrent clients interleave two managed submissions.
        if any(t == token and entry["stage"] in ("received", "pasted", "entering")
               and now - entry["start"] < 12 for (t, _), entry in reversed(SUBMISSIONS.items())):
            return await ack("busy")
        item = SUBMISSIONS[key] = {"owner": owner, "stage": "received", "start": now}
        await ack("received")
        final = "pasted"
    elif phase == "enter":
        if not item or item["owner"] is not owner or item["stage"] != "pasted" or now - item["start"] >= 12:
            return await ack("duplicate" if item else "unknown")
        item["stage"] = "entering"
        item["enteredAt"] = int(time.time() * 1000)
        data, final = b"\r", "written"
    else:
        return
    try:
        await write_terminal(fd, data)
    except (OSError, asyncio.CancelledError):
        item["stage"] = "unknown"
        raise
    item["stage"] = final
    await ack(final)


async def pipe_to_terminal(socket, fd, token):
    owner = object()
    async for event in socket:
        if event.type == WSMsgType.BINARY:
            await write_terminal(fd, event.data)
        elif event.type == WSMsgType.TEXT:
            try:
                msg = json.loads(event.data)
                if isinstance(msg, dict) and msg.get("type") == "resize":
                    resize(fd, msg.get("cols"), msg.get("rows"))
                elif isinstance(msg, dict) and msg.get("type") == "submit":
                    await submit_frame(socket, fd, token, owner, msg)
                elif isinstance(msg, dict) and msg.get("type") == "ping":
                    await socket.send_json({"type": "pong"})
            except (ValueError, OSError):
                continue
        elif event.type == WSMsgType.ERROR:
            return


async def terminal(req):
    host, token = get_host(req), req.match_info["token"]
    if not TOKEN.fullmatch(token):
        raise web.HTTPBadRequest(text="终端标识无效")
    socket = web.WebSocketResponse(heartbeat=25, max_msg_size=512 * 1024, compress=False)
    await socket.prepare(req)
    master, slave = os.openpty()
    os.set_blocking(master, False)
    proc = None
    pipes = []
    close_code = 1001
    close_message = b"Terminal connection closed"
    try:
        try:
            resize(slave, int(req.query.get("cols", 100)), int(req.query.get("rows", 32)))
        except ValueError:
            resize(slave, 100, 32)
        cmd = worker_command("attach", {"token": token})
        proc = await asyncio.create_subprocess_exec(
            sys.executable, str(WORKER), "tty-exec", *cmd, stdin=slave, stdout=slave,
            stderr=slave, start_new_session=True, env={**os.environ, "TERM": "xterm-256color"})
        os.close(slave)
        slave = None
        pipes = [asyncio.create_task(pipe_to_web(socket, master)),
                 asyncio.create_task(pipe_to_terminal(socket, master, token))]
        done = set()
        while not done and authenticated(req):
            done, _ = await asyncio.wait(pipes, timeout=2, return_when=asyncio.FIRST_COMPLETED)
        if not authenticated(req):
            close_code, close_message = 1008, b"Session expired or revoked"
        elif pipes[0] in done:
            mark_catalog_stale(host)
            # A PTY client can exit after a detach while its tmux pane keeps running.
            with contextlib.suppress(web.HTTPException):
                if (await work(host, "terminal-exited", {"token": token}))["exited"]:
                    close_code, close_message = 4004, b"Terminal exited"
    finally:
        for task in pipes:
            task.cancel()
        await asyncio.gather(*pipes, return_exceptions=True)
        os.close(master)
        if slave is not None:
            os.close(slave)
        if proc and proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), 2)
            except (TimeoutError, asyncio.TimeoutError):
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
        await socket.close(code=close_code, message=close_message)
    return socket


VENDOR = {
    "xterm.js": "@xterm/xterm/lib/xterm.js",
    "xterm.css": "@xterm/xterm/css/xterm.css",
    "addon-fit.js": "@xterm/addon-fit/lib/addon-fit.js",
    "marked.js": "marked/lib/marked.umd.js",
    "purify.js": "dompurify/dist/purify.min.js",
    "katex.js": "katex/dist/katex.min.js",
    "katex.css": "katex/dist/katex.min.css",
}


async def assets(req):
    name = req.match_info.get("name", "index.html")
    if name == "mermaid.js":
        return web.FileResponse(BASE / "mermaid-12.4.1.min.js.gz",
                                headers={"Content-Type": "text/javascript", "Content-Encoding": "gzip"})
    if name in VENDOR:
        return web.FileResponse(BASE / "node_modules" / VENDOR[name])
    if name in ("index.html", "i18n.js", "app.js", "delivery.js", "agent-controls.js", "conversation.js", "preview.js", "pdf-reader.js", "files.js", "approval.js",
                "terminal-history.js", "collaboration.js", "side-chat.js", "trash.js", "style.css", "markdown-editor.js", "file-actions.js", "va.png"):
        return web.FileResponse(BASE / "static" / name)
    raise web.HTTPNotFound()


async def math_font(req):
    name = req.match_info["name"]
    return web.FileResponse(BASE / "node_modules" / "katex/dist/fonts" / name,
                            headers={"Content-Type": "font/" + name.rsplit(".", 1)[-1]})


async def serve(app):
    runner = web.AppRunner(app, access_log=None, shutdown_timeout=5, handle_signals=True)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", PORT).start()
        print(f"Vibe Anywhere listening on 127.0.0.1:{PORT}", flush=True)
        await asyncio.Event().wait()
    finally:
        for channels in (DIRECTORY_CHANNELS, GOAL_CHANNELS, CATALOG_CHANNELS, USAGE_CHANNELS,
                         HISTORY_CHANNELS, HISTORY_PREVIEW_CHANNELS, CODEX_HISTORY_CHANNELS,
                         LAUNCH_CHANNELS, RESUME_CHANNELS, HISTORY_DETAIL_CHANNELS):
            for channel in channels.values():
                channel.close()
        await runner.cleanup()


if __name__ == "__main__":
    os.umask(0o077)
    logging.basicConfig(level=logging.INFO)
    SECRET = load_secret()
    if len(SECRET) < 32:
        raise SystemExit("access-key 文件无效")
    app = web.Application(middlewares=[security], client_max_size=16 * 1024)
    app.add_routes([
        web.get("/", assets), web.get("/static/{name}", assets),
        web.get(r"/static/fonts/{name:KaTeX_[A-Za-z0-9-]+\.(?:woff2?|ttf)}", math_font),
        web.get("/api/status", status), web.get("/api/capabilities", capabilities),
        web.post("/api/login", login),
        web.post("/api/logout", logout), web.get("/api/hosts", hosts),
        web.get("/api/catalog", catalog), web.get("/api/directories", directories), web.get("/api/search", search),
        web.get("/api/resolve-path", resolve_path),
        web.get("/api/favorites", favorites), web.post("/api/favorites", change_favorites),
        web.get("/api/file-favorites", file_favorites), web.post("/api/file-favorites", file_favorites),
        web.get("/api/input-favorites", input_favorites), web.post("/api/input-favorites", input_favorites),
        web.get("/api/display-settings", display_settings), web.post("/api/display-settings", display_settings),
        web.get("/api/agent-settings", configure_agents), web.post("/api/agent-settings", configure_agents),
        web.get("/api/pinned-tabs", pinned_tabs), web.post("/api/pinned-tabs", pinned_tabs),
        web.post("/api/session-title", rename_session),
        web.get("/api/session-trash", session_trash), web.post("/api/session-trash", session_trash),
        web.post("/api/collaboration", collaborate),
        web.post("/api/launch", launch), web.post("/api/codex-goal", codex_goal),
        web.get("/api/agent-info", agent_info),
        web.get("/api/history", history), web.get("/api/terminal-history", terminal_history),
        web.post("/api/terminal-delete", terminal_delete),
        web.get("/api/file-preview", file_preview), web.get("/api/file-download", file_download), web.get("/api/file-image", file_image),
        web.post("/api/file-write", file_write),
        web.post("/api/folder-upload", folder_upload),
        web.post("/api/folder-create", folder_create),
        web.post("/api/file-actions", file_actions),
        web.get("/api/pty/{token}", terminal),
    ])
    try:
        asyncio.run(serve(app))
    except (KeyboardInterrupt, web.GracefulExit):
        pass

import base64
import fcntl
import hashlib
import json
import os
import pwd
import queue
import shutil
import re
import resource
import shlex
import signal
import socket
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import unicodedata
import uuid
import zipfile
from collections import OrderedDict
from contextlib import ExitStack, contextmanager, nullcontext, suppress
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from urllib.parse import unquote, urlsplit

import agent_settings
import conversation

HOME = Path.home()
STATE = Path(os.environ.get("VIBE_ANYWHERE_STATE") or HOME / ".vibe-anywhere/state")
CODEX_CLI = os.environ.get("VIBE_ANYWHERE_CODEX") or "codex"
CLAUDE_CLI = os.environ.get("VIBE_ANYWHERE_CLAUDE") or "claude"
AGY_CLI = os.environ.get("VIBE_ANYWHERE_AGY") or "agy"
CODEX = Path(os.environ.get("CODEX_HOME") or HOME / ".codex").expanduser()
CLAUDE = Path(os.environ.get("CLAUDE_CONFIG_DIR") or HOME / ".claude").expanduser()
AGY = HOME / ".gemini/antigravity-cli"
KINDS = ("codex", "claude", "agy")
# Account-specific state also gives isolated developer instances separate tmux servers.
TMUX = ["tmux", "-L", "vibe-anywhere-" + hashlib.sha256(os.fsencode(STATE.resolve())).hexdigest()[:12], "-f", str(STATE / "tmux.conf")]
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
CLIENT = re.compile(r"(?:w_[0-9a-f]{32}|t\.\d+\.\d+\.\d+)")
CONFIG = """set -g status off
set -g mouse on
set -g history-limit 20000
set -g default-terminal tmux-256color
set -g window-size latest
"""


def run(args, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, timeout=8, **kwargs)


def rows(path, limit=None):
    try:
        with path.open("rb") as handle:
            if limit is not None and limit < 0:
                handle.seek(max(0, path.stat().st_size + limit))
                if handle.tell():
                    handle.readline()
            for line in handle:
                if limit and limit > 0 and handle.tell() > limit:
                    break
                try:
                    value = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if isinstance(value, dict):
                    yield value
    except OSError:
        return


def label(value):
    if isinstance(value, list):
        value = " ".join(x.get("text", "") for x in value
                         if isinstance(x, dict) and isinstance(x.get("text"), str))
    return " ".join(value.split())[:220] if isinstance(value, str) else ""


def record(kind, sid, cwd, title, updated, **extra):
    if isinstance(title, str) and title.startswith("你是圆桌成员。"):
        try:
            title = "圆桌 · " + json.loads(title.split("\n\n", 1)[1])["question"]
        except (IndexError, ValueError, KeyError, TypeError):
            title = "圆桌讨论"
    title = label(title)
    if title.startswith("你是本轮独立顾问。"):
        import collaboration
        title = "协作 · " + title.removeprefix(collaboration.PREFACE.strip()).removeprefix(collaboration.LEGACY_PREFACE.strip()).strip()
    title = title.partition(" [vibe-consult:")[0]
    return dict(kind=kind, id=sid, cwd=cwd, title=title,
                updated=int(updated or 0), **extra)


def agy_sessions(**_):
    db = AGY / "conversation_summaries.db"
    if not db.is_file():
        return []
    sessions = []
    try:
        with conversation.readonly(db) as conn:
            for sid, title, preview, stamp, workspaces, parent in conn.execute(
                    "SELECT conversation_id, title, preview, last_modified_time, "
                    "workspace_uris, parent_conversation_id FROM conversation_summaries "
                    "WHERE COALESCE(nesting_depth, 0) = 0"):
                if not isinstance(sid, str) or not re.fullmatch(UUID, sid):
                    continue
                path = AGY / "conversations" / f"{sid}.db"
                if not path.is_file():
                    continue
                try:
                    paths = [urlsplit(uri) for uri in json.loads(workspaces or "[]") if isinstance(uri, str)]
                    cwd = next((unquote(uri.path) for uri in paths if uri.scheme == "file"
                                and uri.netloc in ("", "localhost") and uri.path.startswith("/")), str(HOME))
                except (ValueError, TypeError):
                    cwd = str(HOME)
                try:
                    iso = re.sub(r"(\.\d{6})\d+", r"\1", stamp)
                    updated = datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
                except (ValueError, TypeError):
                    if not (file_stamp := conversation.stat_key(path)):
                        continue
                    updated = file_stamp[2] / 1_000_000_000
                sessions.append(record("agy", sid, cwd, title or preview, updated,
                                       parent=parent if isinstance(parent, str) and re.fullmatch(UUID, parent) else None))
    except (OSError, sqlite3.Error):
        return []
    return sessions


def agy_status(token):
    if not re.fullmatch(r"w_[0-9a-f]{32}", token or ""):
        return
    try:
        state = json.load(sys.stdin)
        sid = state.get("conversation_id") or ""
        if sid and not re.fullmatch(UUID, sid):
            return
        path = STATE / "terminals" / f"{token}.agy"
        previous = path.read_text() if path.exists() else None
        if previous != sid:
            staged = path.with_name(f".{token}.agy.{os.getpid()}")
            staged.write_text(sid)
            staged.replace(path)
    except (OSError, ValueError, AttributeError, TypeError):
        return


def agy_current_id(token, fallback=None, pane_pid=""):
    try:
        sid = (STATE / "terminals" / f"{token}.agy").read_text()
    except OSError:
        sid = None
    if sid and re.fullmatch(UUID, sid):
        return sid
    return agy_pane_id(pane_pid) or (fallback if sid is None else None)


def codex_subagent(source):
    if isinstance(source, str):
        try:
            source = json.loads(source)
        except ValueError:
            return source == "subagent"
    return isinstance(source, dict) and "subagent" in source


def codex_side_chat_metadata(row):
    return row.get("thread_source") == "tui_side_chat" or bool(row.get("attached_thread_parent_id"))


def codex_sessions(with_previews=False, scan_rollouts=True):
    found = {}
    for db in sorted(CODEX.glob("state_*.sqlite"), reverse=True):
        try:
            with sqlite3.connect(db.as_uri() + "?mode=ro", uri=True, timeout=1) as conn:
                conn.row_factory = sqlite3.Row
                for row in conn.execute("SELECT * FROM threads"):
                    d = dict(row)
                    sid = d["id"]
                    if sid in found or not d["cwd"] or not re.fullmatch(UUID, sid):
                        continue
                    title = d.get("name") or d.get("title") or d.get("first_user_message")
                    found[sid] = record("codex", sid, d["cwd"], title,
                                        d.get("updated_at"), archived=bool(d.get("archived")),
                                        rollout=d.get("rollout_path"), created=d.get("created_at") or 0,
                                        subagent=codex_subagent(d.get("source")))
                    if codex_side_chat_metadata(d):
                        found[sid]["side_chat"] = True
        except (sqlite3.Error, OSError):
            continue
    paths = {}
    if scan_rollouts or not found:
        current = list((CODEX / "sessions").rglob("rollout-*.jsonl"))
        archived = list((CODEX / "archived_sessions").rglob("rollout-*.jsonl"))
        paths = dict.fromkeys([*current, *archived, *(Path(s["rollout"]) for s in found.values() if s["rollout"])])
    names = {r.get("id"): r.get("thread_name") for r in rows(CODEX / "session_index.jsonl")}
    for path in paths:
        meta = next((r["payload"] for r in rows(path, 1024 * 1024)
                     if r.get("type") == "session_meta" and isinstance(r.get("payload"), dict)), {})
        sid, cwd = meta.get("id"), meta.get("cwd")
        if not isinstance(sid, str) or not re.fullmatch(UUID, sid) or not cwd:
            continue
        try:
            stamp = path.stat().st_mtime
        except OSError:
            continue
        if sid not in found:
            title = names.get(sid)
            if not title:
                title = next((label(r["payload"].get("message")) for r in rows(path, 4 * 1024 * 1024)
                              if r.get("type") == "event_msg" and isinstance(r.get("payload"), dict)
                              and r["payload"].get("type") == "user_message"), "")
            found[sid] = record("codex", sid, cwd, title, stamp,
                                archived="archived_sessions" in path.parts, rollout=str(path))
        if codex_subagent(meta.get("source")):
            found[sid]["subagent"] = True
        if codex_side_chat_metadata(meta):
            found[sid]["side_chat"] = True
        base = meta.get("history_base")
        base = base if isinstance(base, dict) else {}
        parent = (meta.get("forked_from_id") or base.get("thread_id") or
                  base.get("parent_thread_id") or base.get("source_thread_id"))
        if isinstance(parent, str) and re.fullmatch(UUID, parent) and parent != sid:
            found[sid]["parent"] = parent
    if with_previews:
        heads = {sid: conversation.rollout_storage_id(data.get("rollout"), sid)
                 for sid, data in found.items() if not (data.get("subagent") or data.get("side_chat"))}
        for sid, preview in conversation.recent_codex_inputs(CODEX, heads):
            found[sid].setdefault("last_input", preview)
    for sid, data in found.items():
        data.pop("rollout", None)
        data["title"] = label(names.get(sid)) or data["title"]
    return list(found.values())


def claude_saved(projects):
    saved = {}
    for index in projects.glob("*/sessions-index.json"):
        try:
            index_data = json.loads(index.read_bytes())
            for entry in index_data.get("entries", []):
                saved[entry.get("sessionId")] = entry
        except (OSError, ValueError):
            continue
    return saved


def claude_sessions(scan_rollouts=True):
    sessions = []
    projects = CLAUDE / "projects"
    saved = claude_saved(projects)
    logs = list(projects.glob("*/*.jsonl"))
    if not scan_rollouts:
        recorded = {}
        for entry in rows(CLAUDE / "history.jsonl", -4 * 1024 * 1024):
            sid = entry.get("sessionId")
            if not isinstance(sid, str) or not re.fullmatch(UUID, sid) or not entry.get("project"):
                continue
            if type(entry.get("timestamp")) in (int, float):
                recorded[sid] = entry
        for log in logs:
            sid = log.stem
            old, recent = saved.get(sid, {}), recorded.get(sid, {})
            cwd = old.get("projectPath") or recent.get("project")
            if isinstance(cwd, str) and cwd.startswith("/"):
                stamp = recent.get("timestamp", 0) / 1000
                sessions.append(record("claude", sid, cwd,
                                       old.get("summary") or old.get("firstPrompt") or recent.get("display"), stamp))
        return sessions
    for log in logs:
        sid = log.stem
        if not re.fullmatch(UUID, sid):
            continue
        old = saved.get(sid, {})
        cwd, first, title, parent = old.get("projectPath"), "", "", ""
        for item in rows(log, 4 * 1024 * 1024):
            if item.get("isSidechain"):
                continue
            cwd = cwd or item.get("cwd")
            origin = item.get("forkedFrom") or item.get("forkedFromSessionId")
            if isinstance(origin, dict):
                origin = origin.get("sessionId")
            if isinstance(origin, str) and re.fullmatch(UUID, origin) and origin != sid:
                parent = origin
            msg = item.get("message")
            if not first and item.get("type") == "user" and isinstance(msg, dict):
                candidate = label(msg.get("content"))
                if not candidate.startswith(("<local-command", "<command-name", "<system-reminder")):
                    first = candidate
            if cwd and first:
                break
        if not cwd:
            continue
        for item in rows(log, -768 * 1024):
            title = item.get("customTitle") or item.get("aiTitle") or title
        try:
            sessions.append(record("claude", sid, cwd, title or old.get("summary") or first or old.get("firstPrompt"),
                                   log.stat().st_mtime, parent=parent))
        except OSError:
            continue
    return sessions


def claude_agents():
    try:
        # Background catalog refreshes must not run a user launch hook.
        result = run(["claude", "agents", "--json"])
        agents = json.loads(result.stdout)
        return agents if isinstance(agents, list) else []
    except (ValueError, OSError, subprocess.TimeoutExpired):
        return []


def agent_info(agent):
    sid = agent.get("sessionId") or agent.get("id")
    short = agent.get("jobId") or agent.get("shortId") or agent.get("id")
    kind = agent.get("kind") or agent.get("type")
    return sid, short, kind


def tmux_activity(value, fallback=0):
    """Last tmux activity in epoch seconds, falling back to the recorded start time."""
    try:
        stamp = int(value)
    except (TypeError, ValueError):
        stamp = 0
    if stamp > 0:
        return stamp
    try:
        return max(0, int(fallback or 0))
    except (TypeError, ValueError):
        return 0


def tmux_list():
    live = []
    if not shutil.which("tmux"):
        return live
    result = run(TMUX + ["list-sessions", "-F",
                         "#{session_name}\t#{@bridge_cli_done}\t#{pane_pid}\t#{@bridge}\t#{session_activity}"])
    for line in result.stdout.splitlines():
        token, _, rest = line.partition("\t")
        ended, _, rest = rest.partition("\t")
        pane_pid, _, rest = rest.partition("\t")
        meta, _, activity = rest.partition("\t")
        if not CLIENT.fullmatch(token) or ended == "1":
            continue
        details = managed_details(token, meta)
        if details:
            if details["kind"] == "codex":
                screen = run(TMUX + ["capture-pane", "-p", "-t", token]).stdout
                details["blocked"] = codex_blocked(screen)
                if details.get("status_id"):
                    details["id"] = codex_persisted_screen_id(screen, details.get("id"))
            elif details["kind"] == "agy":
                details["id"] = agy_current_id(token, details.get("id"), pane_pid)
                screen = run(TMUX + ["capture-pane", "-p", "-t", token]).stdout
                if details["id"] and agy_warning(screen):
                    own = set()
                    for pid in run(TMUX + ["list-panes", "-t", token, "-F", "#{pane_pid}"]).stdout.split():
                        if pid.isdigit():
                            own.update(int(x) for x in pane_pids(pid) if x.isdigit())
                    others = agy_conflict(details["id"], own)
                    details["blocked"] = bool(others)
                    details["stale_warning"] = not others
            details["updated"] = tmux_activity(activity, details.get("started"))
            live.append(dict(details, token=token, managed=True))
    fmt = ("#{session_id}\t#{window_id}\t#{pane_id}\t#{pane_current_command}\t#{pane_current_path}"
           "\t#{pane_pid}\t#{pane_dead}\t#{session_activity}")
    result = run(["tmux", "list-panes", "-a", "-F", fmt])
    for line in result.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) != 8:
            continue
        ses, window, pane, command, cwd, pid, dead, activity = parts
        if dead == "1" or not (ses[1:].isdigit() and window[1:].isdigit() and pane[1:].isdigit()):
            continue
        kind = pane_kind(command, pid)
        if kind:
            sid = None
            blocked = False
            stale = False
            if kind == "codex":
                screen = run(["tmux", "capture-pane", "-p", "-t", pane]).stdout
                sid = codex_persisted_screen_id(screen, codex_resume_id(pid))
                blocked = codex_blocked(screen)
            elif kind == "agy":
                sid = agy_pane_id(pid)
                screen = run(["tmux", "capture-pane", "-p", "-t", pane]).stdout
                if sid and agy_warning(screen):
                    own = {int(x) for x in pane_pids(pid) if x.isdigit()}
                    others = agy_conflict(sid, own)
                    blocked = bool(others)
                    stale = not others
            live.append(dict(kind=kind, cwd=cwd, title="tmux " + ses + " / " + window + " / " + pane,
                             token=f"t.{ses[1:]}.{window[1:]}.{pane[1:]}", managed=False,
                             id=sid, blocked=blocked, stale_warning=stale,
                             updated=tmux_activity(activity)))
    return sorted(live, key=lambda item: item.get("blocked", False))


def codex_blocked(screen):
    footer = " ".join(screen.strip().splitlines()[-14:]).lower()
    footer = " ".join(footer.split())
    return "conversation is open in another app" in footer and ("retry" in footer or "continue here" in footer)


def codex_writer_daemon(sid, *, require_cli=True):
    proc = Path("/proc")
    try:
        lock = (CODEX / "thread-writer-locks" / f"{sid}.lock").stat()
        locks = (proc / "locks").read_text().splitlines()
    except OSError:
        return None
    device = (os.major(lock.st_dev), os.minor(lock.st_dev), lock.st_ino)
    pid = None
    for line in locks:
        fields = line.split()
        if len(fields) < 6 or fields[1:4] != ["FLOCK", "ADVISORY", "WRITE"] or not fields[4].isdigit():
            continue
        major, minor, inode = fields[5].split(":")
        if (int(major, 16), int(minor, 16), int(inode)) == device:
            pid = fields[4]
            break
    if not pid:
        return None
    return codex_daemon_endpoint(pid, require_cli=require_cli)


@lru_cache(maxsize=1)
def codex_supports_remote():
    try:
        options = run(["bash", "-ic", shlex.join([CODEX_CLI, "--help"])]).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False
    return re.search(r"(?m)^\s+--remote\s", options) is not None


@lru_cache(maxsize=4)
def codex_supports_no_daemon(command):
    try:
        options = run(["bash", "-ic", shlex.join([command, "--help"])]).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False
    return re.search(r"(?m)^\s+--no-daemon\s", options) is not None


def codex_control_endpoint():
    control = CODEX / "app-server-control" / "app-server-control.sock"
    try:
        if control.is_socket():
            return "unix://" + str(control.resolve())
    except OSError:
        pass
    return None


def codex_daemon_endpoint(writer=None, *, require_cli=True):
    if writer is None:
        control = codex_control_endpoint()
        if control:
            return control if not require_cli or codex_supports_remote() else None
    path_pattern = rf"/tmp/codex-daemon-{os.getuid()}/[0-9a-f]{{64}}"
    endpoints = []
    try:
        listeners = run(["ss", "-xlpH"]).stdout.splitlines()
    except (OSError, subprocess.TimeoutExpired):
        return None
    for line in listeners:
        pid = re.search(r'"codex",pid=(\d+)', line)
        match = re.search(path_pattern + r"(?=\s|$)", line)
        if not pid or not match or (writer and writer != pid[1]):
            continue
        try:
            process = Path("/proc") / pid[1]
            args = (process / "cmdline").read_bytes().split(b"\0")
            if process.stat().st_uid != os.getuid() or b"app-server" not in args:
                continue
            if not writer:
                env = (process / "environ").read_bytes().split(b"\0")
                configured = next((v[11:] for v in env if v.startswith(b"CODEX_HOME=")), os.fsencode(HOME / ".codex"))
                if Path(os.fsdecode(configured)).resolve() != CODEX.resolve():
                    continue
            socket_path = Path(match[0])
            if socket_path.is_socket() and socket_path.stat().st_uid == os.getuid():
                endpoints.append("unix://" + match[0])
        except OSError:
            continue
    return endpoints[0] if len(endpoints) == 1 and (not require_cli or codex_supports_remote()) else None


def codex_screen_id(screen):
    footer = screen.rstrip().splitlines()[-12:]
    if re.search(r"\bside(?:\s+\d+/\d+)?\s+from\s+(?:the\s+)?(?:main|parent)\b|\bside starting\.\.\.",
                 " ".join(footer), re.I):
        return None
    for line in reversed(footer):
        match = re.match(r"^\s*(?:(?:session|thread)(?: id)?:\s*)?(" + UUID
                         + r")(?:\s*(?:[·•|]|$))", line, flags=re.I)
        if match:
            return match[1].lower()
    return None


def codex_persisted_screen_id(screen, prior=None):
    ident = codex_screen_id(screen)
    if ident and ident != prior and (conversation.codex_log(CODEX, ident) or conversation.codex_goal(CODEX, ident)):
        return ident
    return prior


def codex_resume_id(pid):
    for child in pane_pids(pid):
        try:
            args = (Path("/proc") / child / "cmdline").read_bytes().split(b"\x00")
        except OSError:
            continue
        if not args or b"codex" not in args[0].rsplit(b"/", 1)[-1]:
            continue
        for command, value in zip(args, args[1:]):
            if command == b"resume" and re.fullmatch(UUID.encode(), value):
                return value.decode()
    return None


def managed_details(token, old=""):
    try:
        return json.loads((STATE / "terminals" / f"{token}.json").read_bytes())
    except (OSError, ValueError):
        try:
            return json.loads(old)
        except ValueError:
            return {}


def save_details(token, data):
    root = STATE / "terminals"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    staged = root / f".{token}.{os.getpid()}"
    staged.write_text(json.dumps(data, ensure_ascii=False))
    staged.replace(root / f"{token}.json")


def pane_pids(pid):
    stack = [pid] if pid.isdigit() else []
    for _ in range(40):
        if not stack:
            break
        child = stack.pop()
        yield child
        try:
            stack.extend((Path("/proc") / child / "task" / child / "children").read_text().split())
        except OSError:
            continue


def pane_kind(command, pid):
    names = {CODEX_CLI: "codex", CLAUDE_CLI: "claude", AGY_CLI: "agy",
             **{kind: kind for kind in KINDS}}
    if command in names:
        return names[command]
    for child in pane_pids(pid):
        try:
            args = (Path("/proc") / child / "cmdline").read_bytes().split(b"\x00")[:4]
            for arg in args:
                command = os.path.basename(os.fsdecode(arg))
                if command in names:
                    return names[command]
                if command.startswith(("codex-", "claude-")) and command.endswith((".js", "-linux-x64", "-linux-arm64")):
                    return command.split("-")[0]
        except OSError:
            continue
    return None


def agy_pane_id(pid):
    presence, databases = set(), set()
    for child in pane_pids(pid):
        fd = Path("/proc") / child / "fd"
        try:
            entries = list(fd.iterdir())
        except OSError:
            continue
        for entry in entries:
            try:
                path = Path(os.readlink(entry))
            except OSError:
                continue
            if not re.fullmatch(UUID, path.stem):
                continue
            if path.parent == AGY / "presence" and path.suffix == ".lock":
                presence.add(path.stem)
            elif path.parent == AGY / "conversations" and path.suffix == ".db":
                databases.add(path.stem)
    ids = presence or databases
    return next(iter(ids)) if len(ids) == 1 else None


def agy_warning(screen):
    return "Conversation already open" in screen


def agy_open_pids(sid):
    """PIDs of AGY CLI instances that currently have this conversation open."""
    presence = AGY / "presence" / f"{sid}.lock"
    try:
        lock = presence.stat()
        locks = Path("/proc/locks").read_text().splitlines()
    except OSError:
        pass
    else:
        key = (os.major(lock.st_dev), os.minor(lock.st_dev), lock.st_ino)
        for line in locks:
            fields = line.split()
            if len(fields) < 6 or fields[1:4] != ["FLOCK", "ADVISORY", "WRITE"] or not fields[4].isdigit():
                continue
            major, minor, inode = fields[5].split(":")
            if (int(major, 16), int(minor, 16), int(inode)) == key:
                return {int(fields[4])}
        return set()
    target = str(AGY / "conversations" / f"{sid}.db")
    pids = set()
    for entry in Path("/proc").iterdir():
        if not entry.name.isdigit():
            continue
        try:
            args = [os.fsdecode(arg) for arg in (entry / "cmdline").read_bytes().split(b"\0") if arg]
        except OSError:
            continue
        if not args:
            continue
        is_agy = os.path.basename(args[0]) in ("agy", AGY_CLI)
        if not is_agy:
            try:
                is_agy = os.path.basename(os.readlink(entry / "exe")) in ("agy", AGY_CLI)
            except OSError:
                continue
        if not is_agy or args[1:2] == ["acp"]:
            continue
        found = any(arg in ("--conversation", "--resume", "-r")
                    and next(iter(args[i + 1:i + 2]), None) == sid for i, arg in enumerate(args))
        if not found:
            try:
                fds = list((entry / "fd").iterdir())
            except OSError:
                fds = []
            for fd in fds:
                try:
                    if os.readlink(fd) == target:
                        found = True
                        break
                except OSError:
                    continue
        if found:
            pids.add(int(entry.name))
    return pids


def agy_conflict(sid, own):
    others = agy_open_pids(sid) - set(own)
    return others


def agy_owned_by_legacy_workbench(pid):
    for _ in range(12):
        proc = Path("/proc") / str(pid)
        try:
            args = (proc / "cmdline").read_bytes().split(b"\0")
            if os.path.basename(args[0]) == b"tmux" and any(
                    args[i:i + 2] == [b"-L", b"agent-session-web"] for i in range(1, len(args))):
                return True
            parent = re.search(r"(?m)^PPid:\s+(\d+)", (proc / "status").read_text())
        except OSError:
            return False
        if not parent or int(parent[1]) <= 1:
            return False
        pid = int(parent[1])
    return False


def cli_available(kind, command):
    return bool(os.environ.get("VIBE_ANYWHERE_CLI_" + kind.upper()) or shutil.which(command))


def capabilities():
    shell = account_shell()
    commands = {
        "codex": (CODEX_CLI, cli_available("codex", CODEX_CLI)),
        "claude": (CLAUDE_CLI, cli_available("claude", CLAUDE_CLI)),
        "agy": (AGY_CLI, cli_available("agy", AGY_CLI)),
        "shell": (Path(shell).name if shell else "Shell", shell is not None),
    }
    has_tmux = shutil.which("tmux") is not None
    return {
        kind: {
            "command": command,
            "available": available and has_tmux,
            **({} if available and has_tmux else {"reason": "cli_missing" if not available else "tmux_missing"}),
        }
        for kind, (command, available) in commands.items()
    }


def catalog():
    codex = codex_sessions(scan_rollouts=False)
    sides = {session["id"] for session in codex if session.get("side_chat")}
    excluded = sides | {session["id"] for session in codex if session.get("subagent")}
    sessions = [session for session in codex if session["id"] not in excluded]
    sessions += claude_sessions(scan_rollouts=False) + agy_sessions()
    live = [item for item in tmux_list() if item["kind"] != "codex" or item.get("id") not in excluded]
    reachable = {item["id"] for item in live if item["kind"] == "codex" and item.get("blocked")
                 and item.get("id") and codex_writer_daemon(item["id"])}
    live = [item for item in live if not (item.get("blocked") and item.get("id") in reachable)]
    links = STATE / "forks.jsonl"
    parents = {(x.get("kind"), x.get("id")): x.get("parent") for x in rows(links)}
    sessions_by_id = {(x["kind"], x["id"]): x for x in sessions}
    match_forks(live, sessions)
    for item in live:
        expected = item.get("id")
        if expected and (item["kind"], expected) in sessions_by_id:
            session = sessions_by_id[item["kind"], expected]
            if not session.get("live"):
                session["live"] = item["token"]
                session["blocked"] = item.get("blocked", False)
                session["stale_warning"] = item.get("stale_warning", False)
            item["title"] = session["title"] or item["title"]
    for session in sessions:
        if session["kind"] == "codex" and session["id"] in reachable and not session.get("live"):
            session["daemon_available"] = True
        parent = parents.get((session["kind"], session["id"]))
        if parent:
            session["parent"] = parent
    return dict(home=str(HOME), sessions=sorted(sessions, key=lambda s: s["updated"], reverse=True), live=live,
                hidden_side_chats=sorted(sides), agents=capabilities())


def catalog_details():
    saved = [session for session in codex_sessions(with_previews=True)
             if not (session.get("subagent") or session.get("side_chat"))]
    saved.extend(claude_sessions() + agy_sessions())
    background = {sid: short for sid, short, kind in map(agent_info, claude_agents())
                  if kind in ("bg", "background", "worker") and sid and short}
    resolved = {}
    for session in saved:
        cwd = session["cwd"]
        if cwd not in resolved:
            try:
                resolved[cwd] = str(Path(cwd).resolve(strict=True))
            except (OSError, RuntimeError):
                resolved[cwd] = cwd
        if resolved[cwd] != cwd:
            session["resolved_cwd"] = resolved[cwd]
        if session["kind"] == "claude" and session["id"] in background:
            session["background"] = background[session["id"]]
    return saved


def match_forks(live, sessions):
    for item in live:
        if item.get("kind") != "codex" or item.get("mode") != "fork" or item.get("id"):
            continue
        def same_branch(other):
            return other.get("parent") == item["parent"] and other["cwd"] == item["cwd"]
        if sum(x.get("mode") == "fork" and same_branch(x) for x in live) != 1:
            continue
        candidates = [x["id"] for x in sessions if x["kind"] == "codex" and same_branch(x)
                      and x.get("created", 0) >= item["started"]]
        if len(candidates) == 1:
            item["id"] = candidates[0]


def folder(value):
    if not isinstance(value, str) or "\x00" in value:
        raise ValueError("工作目录无效")
    path = Path(value).expanduser()
    if not path.is_absolute():
        raise ValueError("请输入绝对路径或以 ~ 开头的路径")
    return path.resolve()


def directories(args):
    path = folder(args.get("path") or str(HOME))
    children = []
    files = []
    with os.scandir(path) as entries:
        for entry in entries:
            if not args.get("hidden") and entry.name.startswith("."):
                continue
            try:
                if entry.is_dir():
                    children.append(entry.name)
                elif args.get("include_files") and entry.is_file():
                    files.append(entry.name)
            except OSError:
                continue
    result = dict(path=str(path), parent=str(path.parent), home=str(HOME),
                  directories=sorted(children, key=str.casefold))
    if args.get("include_files"):
        result["files"] = sorted(files, key=str.casefold)
    return result


RESOLVE_MATCH_LIMIT = 30
RESOLVE_TIMEOUT = 1.5
RESOLVE_SKIP_DIRS = {"node_modules", "__pycache__", "site-packages", ".git", ".hg", ".svn",
                     ".venv", "venv", ".tox", ".mypy_cache", ".pytest_cache", ".cache"}


def resolve_segment_level(query, value):
    if value == query:
        return 0
    q, v = query.casefold(), value.casefold()
    if v == q:
        return 1
    if q in v:
        return 2
    iterator = iter(v)
    return 3 if all(char in iterator for char in q) else None


def resolve_segments(query, candidate):
    if len(candidate) < len(query):
        return None
    index = len(candidate) - 1
    levels = [0] * len(query)
    skipped = 0
    for position in range(len(query) - 1, -1, -1):
        while index >= 0:
            level = resolve_segment_level(query[position], candidate[index])
            index -= 1
            if level is not None:
                levels[position] = level
                break
            skipped += 1
        else:
            return None
    score = sum((100, 82, 55, 25)[level] for level in levels) - skipped * 12
    return score, levels, skipped


def resolve_path(args):
    raw = args.get("path")
    if not isinstance(raw, str):
        raise ValueError("请输入文件路径")
    query = raw.strip()
    if not query or len(query) > 4096 or "\x00" in query:
        raise ValueError("文件路径无效")
    if len(query) >= 2 and query[0] == query[-1] and query[0] in "\"'`":
        query = query[1:-1].strip()
    if query.startswith("file://"):
        parsed = urlsplit(query)
        if parsed.netloc in ("", "localhost"):
            query = unquote(parsed.path)
    if not query:
        raise ValueError("请输入文件路径")

    bases = []
    for value in (args.get("directory"), args.get("cwd"), "~"):
        if not isinstance(value, str) or not value or "\x00" in value:
            continue
        if value == "~":
            candidate = HOME
        elif value.startswith("~/"):
            candidate = HOME / value[2:]
        elif value.startswith("/"):
            candidate = Path(value)
        else:
            continue
        try:
            base = candidate.resolve()
        except (OSError, RuntimeError):
            continue
        if base.is_dir() and base not in bases:
            bases.append(base)

    if query == "~":
        expanded, absolute = HOME, True
    elif query.startswith("~/"):
        expanded, absolute = HOME / query[2:], True
    elif query.startswith("/"):
        expanded, absolute = Path(query), True
    else:
        expanded, absolute = None, False
    candidates = [(expanded, None)] if absolute else [(base / query, base) for base in bases]
    for candidate, base in candidates:
        try:
            resolved = candidate.resolve(strict=True)
        except (OSError, RuntimeError):
            continue
        if resolved.is_dir():
            return {"exact": True, "directory": str(resolved), "matches": [], "truncated": False}
        if resolved.is_file():
            relative = ""
            if base is not None:
                try:
                    relative = str(resolved.relative_to(base))
                except ValueError:
                    relative = ""
            return {"exact": True, "directory": None, "truncated": False,
                    "matches": [{"path": str(resolved), "name": resolved.name, "relative": relative}]}

    segments = [part for part in query.split("/") if part not in ("", ".", "..")]
    if not segments:
        return {"exact": False, "directory": None, "matches": [], "truncated": False}
    roots = []
    if absolute:
        ancestor = expanded if expanded.is_dir() else expanded.parent
        while not ancestor.is_dir():
            if ancestor.parent == ancestor:
                ancestor = None
                break
            ancestor = ancestor.parent
        if ancestor is not None and ancestor.parent != ancestor:
            roots.append((ancestor, True, None))
    else:
        roots.extend((base, False, base) for base in bases)

    hide_hidden = not any(part.startswith(".") for part in segments)
    last, last_lower = segments[-1], segments[-1].casefold()

    def skipped_dir(name):
        if name in RESOLVE_SKIP_DIRS:
            return True
        return hide_hidden and name.startswith(".")

    found = {}
    deadline = time.monotonic() + RESOLVE_TIMEOUT
    truncated = False

    def remember(path, label_base, score, skipped, depth):
        try:
            resolved = path.resolve(strict=True)
        except (OSError, RuntimeError):
            return False
        if not resolved.is_file():
            return False
        relative = ""
        if label_base is not None:
            try:
                relative = str(resolved.relative_to(label_base))
            except ValueError:
                relative = ""
        rank = (-score, skipped, depth, str(resolved))
        previous = found.get(str(resolved))
        if previous is None or rank < previous[0]:
            found[str(resolved)] = (rank, {"path": str(resolved), "name": resolved.name,
                                           "relative": relative})
        return True

    for root, absolute_segments, label_base in roots:
        confident_until = None
        for dirpath, dirnames, filenames in os.walk(root, topdown=True, onerror=lambda error: None):
            now = time.monotonic()
            if now > deadline or (confident_until is not None and now > confident_until):
                truncated = True
                break
            dirnames[:] = sorted(name for name in dirnames if not skipped_dir(name))
            directory = Path(dirpath)
            if absolute_segments:
                dir_parts = directory.parts
            else:
                relative_dir = directory.relative_to(root)
                dir_parts = () if relative_dir == Path(".") else relative_dir.parts
            for name in filenames:
                now = time.monotonic()
                if now > deadline or (confident_until is not None and now > confident_until):
                    truncated = True
                    break
                if hide_hidden and name.startswith("."):
                    continue
                name_lower = name.casefold()
                if name_lower != last_lower and last_lower not in name_lower:
                    iterator = iter(name_lower)
                    if not all(char in iterator for char in last_lower):
                        continue
                parts = dir_parts + (name,)
                matched = resolve_segments(segments, parts)
                if matched is None:
                    continue
                score, levels, skipped = matched
                if remember(directory / name, label_base, score, skipped, len(parts)):
                    # A multi-segment query matching a whole suffix exactly is unambiguous; keep
                    # looking only briefly for aliases before stopping this search.
                    if len(segments) > 1 and skipped == 0 and not any(levels) and confident_until is None:
                        confident_until = min(deadline, now + 0.15)
            if truncated:
                break
        if truncated or confident_until is not None:
            break

    entries = [entry for _, entry in sorted(found.values(), key=lambda item: item[0])]
    if len(entries) > RESOLVE_MATCH_LIMIT:
        entries = entries[:RESOLVE_MATCH_LIMIT]
        truncated = True
    return {"exact": False, "directory": None, "matches": entries, "truncated": truncated}


@contextmanager
def open_regular_file(args):
    value = args["path"]
    path = Path(value).expanduser()
    if not path.is_absolute():
        path = folder(args.get("cwd") or str(HOME)) / path
    path = path.resolve(strict=True)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("请选择普通文件")
        yield path, handle, info


def file_revision(info):
    return hashlib.sha256(str((info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns,
                               info.st_ctime_ns)).encode("ascii")).hexdigest()


def download_file(args):
    output = sys.stdout.buffer
    with ExitStack() as stack:
        try:
            path, handle, info = stack.enter_context(open_regular_file(args))
        except (FileNotFoundError, NotADirectoryError, PermissionError, ValueError, RuntimeError):
            print('BRIDGE-FILE:{"unavailable":true}', flush=True)
            return
        revision = file_revision(info)
        print("BRIDGE-FILE:" + json.dumps({"size": info.st_size, "name": path.name, "revision": revision}), flush=True)
        request = sys.stdin.buffer.readline(128)
        if not request:
            return
        start, end = json.loads(request)
        if not 0 <= start <= end <= info.st_size:
            raise ValueError("无效的下载范围")
        handle.seek(start)
        while start < end:
            chunk = handle.read(min(end - start, 128 * 1024))
            if not chunk or file_revision(os.fstat(handle.fileno())) != revision:
                raise OSError("文件在下载过程中发生变化")
            output.write(chunk)
            start += len(chunk)
        output.flush()


MARKDOWN_SUFFIXES = (".md", ".markdown", ".mdown", ".mdx")
IMAGE_SUFFIXES = (".avif", ".bmp", ".gif", ".ico", ".jpe", ".jpeg", ".jfif", ".jpg", ".png", ".svg", ".webp")


def upload_segments(path):
    if not isinstance(path, str) or len(path.encode("utf-8")) > 4096:
        raise ValueError("文件夹层级无效")
    parts = path.split("/")
    if any(part in ("", ".", "..") or "\\" in part or "\0" in part
           or len(part.encode("utf-8")) > 255 for part in parts):
        raise ValueError("文件夹层级无效")
    return parts


@contextmanager
def upload_directory(base, relative):
    parts = upload_segments(relative) if relative else []
    root = folder(base)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    fd = os.open(root, flags)
    try:
        for part in parts:
            try:
                os.mkdir(part, mode=0o700, dir_fd=fd)
            except FileExistsError:
                pass
            next_fd = os.open(part, flags, dir_fd=fd)
            os.close(fd)
            fd = next_fd
        yield fd, root.joinpath(*parts)
    finally:
        os.close(fd)


def create_upload_folder(args):
    upload_segments(args.get("subdir"))
    with upload_directory(args.get("path"), args["subdir"]) as (_, directory):
        return {"path": str(directory)}


def create_folder(args):
    name = args.get("name")
    if (not isinstance(name, str) or not name.strip() or any(ord(char) < 32 or ord(char) == 127 for char in name)
            or upload_segments(name) != [name]):
        raise ValueError("文件夹名无效")
    with upload_directory(args.get("path"), "") as (fd, directory):
        try:
            os.mkdir(name, mode=0o700, dir_fd=fd)
        except FileExistsError:
            return {"conflict": True}
        return {"path": str(directory / name)}


def receive_file(output, size):
    while size:
        chunk = sys.stdin.buffer.read(min(size, 128 * 1024))
        if not chunk:
            raise ValueError("传输中断，未保存文件")
        output.write(chunk)
        size -= len(chunk)
    if sys.stdin.buffer.read(1):
        raise ValueError("上传长度与声明不符")


def upload_file(base, relative, name, size):
    if upload_segments(name) != [name]:
        raise ValueError("上传文件名无效")
    with upload_directory(base, relative) as (directory_fd, directory):
        temporary = ".vibe-upload-" + uuid.uuid4().hex
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory_fd)
        try:
            with os.fdopen(fd, "wb") as staged:
                receive_file(staged, size)
                staged.flush()
                os.fsync(staged.fileno())
            try:
                os.link(temporary, name, src_dir_fd=directory_fd, dst_dir_fd=directory_fd,
                        follow_symlinks=False)
            except FileExistsError:
                return {"conflict": True}
        finally:
            os.unlink(temporary, dir_fd=directory_fd)
    return {"path": str(directory / name)}


def write_file(args):
    size, name, expected = args["size"], args.get("name"), args.get("revision")
    upload = name is not None
    limit = (256 if upload else 2) * 1024 * 1024
    if type(size) is not int or not 0 <= size <= limit:
        raise ValueError("文件大小无效")
    if upload:
        return upload_file(args["path"], args.get("subdir", ""), name, size)
    path = folder(args["path"])
    if path.suffix.casefold() not in MARKDOWN_SUFFIXES:
        raise ValueError("只能编辑 Markdown 文件")

    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w+b", prefix=".workspace-write-", dir=path.parent,
                                         delete=False) as staged:
            temporary = staged.name
            receive_file(staged, size)
            # Directory lock serializes workbench saves through different SSH connections.
            lock = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                fcntl.flock(lock, fcntl.LOCK_EX)
                with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as original:
                    info = os.fstat(original.fileno())
                    if not stat.S_ISREG(info.st_mode) or file_revision(info) != expected:
                        return {"conflict": True}
                    previous = original.read(limit + 1)
                staged.seek(0)
                contents = staged.read()
                if "\0" in contents.decode("utf-8"):
                    raise ValueError("Markdown 文本不能包含空字符")
                if b"\r\n" in previous and previous.count(b"\r\n") == previous.count(b"\n"):
                    contents = contents.replace(b"\n", b"\r\n")
                if previous.startswith(b"\xef\xbb\xbf"):
                    contents = b"\xef\xbb\xbf" + contents
                if len(contents) > limit:
                    raise ValueError("Markdown 文件不能超过 2 MiB")
                staged.seek(0)
                staged.write(contents)
                staged.truncate()
                staged.flush()
                staged_info = os.fstat(staged.fileno())
                if (staged_info.st_uid, staged_info.st_gid) != (info.st_uid, info.st_gid):
                    os.fchown(staged.fileno(), info.st_uid, info.st_gid)
                os.fchmod(staged.fileno(), stat.S_IMODE(info.st_mode))
                os.fsync(staged.fileno())
                # Also check write permissions and catch changes made by other editors.
                try:
                    fd = os.open(path, os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
                except FileNotFoundError:
                    return {"conflict": True}
                try:
                    if file_revision(os.fstat(fd)) != expected or file_revision(path.lstat()) != expected:
                        return {"conflict": True}
                    os.replace(temporary, path)
                    temporary = None
                finally:
                    os.close(fd)
                return {"path": str(path), "revision": file_revision(os.fstat(staged.fileno()))}
            finally:
                os.close(lock)
    finally:
        if temporary is not None:
            os.unlink(temporary)


def operation_file(value):
    path = Path(value)
    if not path.is_absolute() or not path.name or path.name in (".", "..") or "\0" in value:
        raise ValueError("请选择有效的文件路径")
    return folder(str(path.parent)) / path.name


@contextmanager
def lock_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield fd
    finally:
        os.close(fd)


def checked_file(path):
    metadata = path.lstat()
    if not (stat.S_ISREG(metadata.st_mode) or stat.S_ISLNK(metadata.st_mode)):
        raise ValueError("此操作仅支持文件")
    return metadata


def relocate_file(path, target):
    with ExitStack() as locks:
        for parent in sorted({path.parent, target.parent}):
            locks.enter_context(lock_directory(parent))
        original = checked_file(path)
        if target == path:
            return str(target)
        try:
            os.link(path, target, follow_symlinks=False)
        except FileExistsError as exc:
            raise ValueError("目录里已有同名文件") from exc
        try:
            if not os.path.samestat(original, path.lstat()):
                raise ValueError("文件在移动期间发生变化")
            path.unlink()
        except (OSError, ValueError):
            if os.path.samestat(original, target.lstat()):
                target.unlink()
            raise
    return str(target)


def archive_members(paths, common, cache, stats):
    """Traverse opened directories without following links out of the chosen tree."""
    count = 0

    def walk(parent, name, relative, depth):
        nonlocal count
        count += 1
        if count > 20000 or depth > 128:
            raise ValueError("目录超过 20,000 项或 128 层，请分批下载")
        if "\\" in relative or ":" in relative:
            raise ValueError(f"ZIP 路径不兼容，请先重命名：{relative}")
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if stat.S_ISDIR(info.st_mode):
            if os.path.samestat(info, cache):
                stats["skipped"] += 1
                return
            fd = os.open(name, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW, dir_fd=parent)
            try:
                if not os.path.samestat(info, os.fstat(fd)):
                    raise ValueError("打包期间目录发生变化，请重试")
                yield relative + "/", None, info
                with os.scandir(fd) as entries:
                    for entry in entries:
                        yield from walk(fd, entry.name, relative + "/" + entry.name, depth + 1)
            finally:
                os.close(fd)
        elif stat.S_ISREG(info.st_mode):
            fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
            with os.fdopen(fd, "rb") as stream:
                if file_revision(info) != file_revision(os.fstat(fd)):
                    raise ValueError(f"打包期间文件发生变化：{name}")
                yield relative, stream, info
        elif depth == 0:
            raise ValueError("请选择普通文件或真实文件夹，不能直接打包链接")
        else:
            stats["skipped"] += 1

    for path in paths:
        if any(other in path.parents for other in paths):
            continue
        yield from walk(None, str(path), path.relative_to(common).as_posix(), 0)


def file_archive(paths):
    # Keep the archive for resume requests without staging bytes in the web process.
    root = STATE / "file-archives"
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    capacity = 4 * 1024**3
    limit = 1024**3
    entry_name = "所选文件.zip"
    if len(paths) == 1 and paths[0].is_dir():
        if paths[0] == root.resolve() or root.resolve() in paths[0].parents:
            raise ValueError("不能打包下载缓存目录")
        entry_name = paths[0].name.encode()[:240].decode(errors="ignore") + ".zip"
    common = Path(os.path.commonpath([str(path.parent) for path in paths]))
    with lock_directory(root):
        used = 0
        for item in root.iterdir():
            if item.is_symlink() or not re.fullmatch(r"[0-9a-f]{32}", item.name) or not item.is_dir():
                continue
            expired = time.time() - item.stat().st_mtime > 3600
            for archive in item.glob("*.zip"):
                if archive.is_symlink() or not archive.is_file():
                    continue
                if expired:
                    archive.unlink(missing_ok=True)
                else:
                    used += archive.stat().st_size
            if expired and not any(item.iterdir()):
                item.rmdir()
        stage = root / uuid.uuid4().hex
        stage.mkdir(mode=0o700)
        archive = stage / entry_name
        stats = {"files": 0, "skipped": 0}
        try:
            with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_STORED, allowZip64=True) as output:
                total = 0
                for relative, stream, info in archive_members(paths, common, root.stat(), stats):
                    if stream is None:
                        output.mkdir(relative)
                        continue
                    total += info.st_size
                    stats["files"] += 1
                    if total > limit:
                        raise ValueError("打包大小超过 1 GiB，请选择较小的子目录")
                    if used + total > capacity:
                        raise ValueError("下载打包空间已满，请稍后重试")
                    modified = time.localtime(info.st_mtime)[:6]
                    entry = zipfile.ZipInfo(relative, modified if 1980 <= modified[0] <= 2107 else (1980, 1, 1, 0, 0, 0))
                    entry.file_size = info.st_size
                    entry.external_attr = (stat.S_IFREG | (info.st_mode & 0o777)) << 16
                    if Path(relative).suffix.lower() not in {".zip", ".gz", ".pdf", ".png", ".jpg", ".jpeg", ".mp4", ".webp"}:
                        entry.compress_type = zipfile.ZIP_DEFLATED
                    with output.open(entry, "w") as member:
                        remaining = info.st_size
                        while remaining:
                            data = stream.read(min(remaining, 128 * 1024))
                            if not data:
                                raise ValueError(f"打包期间文件发生变化：{relative}")
                            member.write(data)
                            remaining -= len(data)
                    if file_revision(os.fstat(stream.fileno())) != file_revision(info):
                        raise ValueError(f"打包期间文件发生变化：{relative}")
            if used + archive.stat().st_size > capacity:
                raise ValueError("下载打包空间已满，请稍后重试")
            os.utime(stage)
            return {"path": str(archive), **stats}
        except BaseException:
            archive.unlink(missing_ok=True)
            stage.rmdir()
            raise


def move_files(paths, destination):
    directory = folder(destination)
    if not directory.is_dir():
        raise ValueError("目标文件夹不存在")
    moved, failures = [], []
    for source in paths:
        try:
            path = operation_file(source)
            if path.parent == directory:
                continue
            target = relocate_file(path, directory / path.name)
            moved.append({"source": source, "path": target})
        except (OSError, ValueError) as exc:
            failures.append({"path": source, "error": str(exc)})
    return {"moved": moved, "failures": failures}


def mutate_folder(args):
    paths = args["paths"]
    action = args["action"]
    if len(paths) != 1 or action not in ("rename", "delete"):
        raise ValueError("无法修改此文件夹")
    path = Path(paths[0])
    if (not path.is_absolute() or len(path.parts) < 3 or path.anchor != "/" or
            str(path) != paths[0] or ".." in path.parts or "\0" in paths[0]):
        raise ValueError("无法修改此文件夹")
    state = STATE.resolve()
    if path in (HOME, state) or path in HOME.parents or path in state.parents or state in path.parents:
        raise ValueError("无法修改此文件夹")
    with lock_directory(path.parent) as parent:
        if path.resolve(strict=True) != path or not os.path.samestat(path.parent.stat(), os.fstat(parent)):
            raise ValueError("请直接选择文件夹，不能通过符号链接操作")
        info = os.stat(path.name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISDIR(info.st_mode) or os.path.ismount(path):
            raise ValueError("无法修改此文件夹")
        if action == "rename":
            name = args.get("name")
            if upload_segments(name) != [name] or not name.strip() or any(ord(c) < 32 for c in name):
                raise ValueError("请输入有效的新文件名")
            if name != path.name:
                try:
                    os.stat(name, dir_fd=parent, follow_symlinks=False)
                except FileNotFoundError:
                    os.rename(path.name, name, src_dir_fd=parent, dst_dir_fd=parent)
                else:
                    raise ValueError("该目录已有同名文件或文件夹")
            return {"path": str(path.with_name(name))}
        if args.get("confirmed") is not True:
            raise ValueError("请确认删除文件夹及其全部内容")
        if not shutil.rmtree.avoids_symlink_attacks:
            raise ValueError("无法修改此文件夹")
        # Do not recurse into a mounted tree, including Linux bind mounts.
        if sys.platform == "linux":
            with open("/proc/self/mountinfo", "rb") as mounts:
                for line in mounts:
                    mount = re.sub(rb"\\([0-7]{3})", lambda m: bytes([int(m[1], 8)]), line.split()[4])
                    if mount == os.fsencode(path) or mount.startswith(os.fsencode(path) + b"/"):
                        raise ValueError("无法修改此文件夹")
        if sys.version_info >= (3, 11):
            shutil.rmtree(path.name, dir_fd=parent)
        else:
            # Python 3.10 has no rmtree(dir_fd=...) on the Linux workspace.
            shutil.rmtree(f"/proc/self/fd/{parent}/{path.name}")
        return {"deleted": [str(path)], "failures": []}


def file_actions(args):
    if args.get("folder") is True:
        return mutate_folder(args)
    action = args["action"]
    if action == "move":
        return move_files(args["paths"], args["destination"])
    paths = list(dict.fromkeys(operation_file(path) for path in args["paths"]))
    if action == "archive":
        return file_archive(paths)
    if action == "rename":
        path = paths[0]
        return {"path": relocate_file(path, path.with_name(args["name"]))}
    deleted, failures = [], []
    for path in paths:
        try:
            with lock_directory(path.parent):
                checked_file(path)
                path.unlink()
            deleted.append(str(path))
        except (OSError, ValueError) as exc:
            failures.append({"path": str(path), "error": str(exc)})
    return {"deleted": deleted, "failures": failures}


def preview_file(args):
    with open_regular_file(args) as (path, handle, info):
        suffix = path.suffix.casefold()
        if suffix == ".pdf":
            page = args.get("page")
            revision = file_revision(info)
            try:
                result = cached_pdf_preview(path, handle.fileno(), info.st_size, revision, page,
                                            detail=args.get("detail", False))
                if not page and args.get("first"):
                    page = min(args["first"], result["pages"])
                    first = cached_pdf_preview(path, handle.fileno(), info.st_size, revision, page)
                    result = {**result, **first, "page": page}
            except (ValueError, subprocess.TimeoutExpired) as exc:
                if args.get("page"):
                    raise
                return dict(path=str(path), kind="unavailable", message=str(exc))
            return {**result, "revision": revision}
        if args.get("page"):
            raise ValueError("该文件没有分页")
        if suffix in IMAGE_SUFFIXES:
            return dict(path=str(path), kind="image", revision=file_revision(info), size=info.st_size)
        # Self-contained chart reports often embed several MiB of JavaScript.
        html = suffix in (".html", ".htm")
        mib = 32 if html else 8 if suffix in (".js", ".mjs") else 2
        limit = mib * 1024**2
        # Avoid serializing large reports as escaped JSON across both processes.
        if html and args.get("stream_html") and 8 * 1024**2 < info.st_size <= limit:
            return dict(path=str(path), kind="html", streamed=True, size=info.st_size,
                        revision=file_revision(info))
        data = handle.read(limit + 1) if info.st_size <= limit else None
        if data is None or len(data) > limit:
            if html:
                return dict(path=str(path), kind="unavailable", large_html=True,
                            message=f"HTML 文件超过 {mib} MiB，可下载原文件。")
            return dict(path=str(path), kind="unavailable", message=f"文本文件超过 {mib} MiB，可下载原文件。")
        try:
            content = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            content = None
        if content is None or "\0" in content:
            return dict(path=str(path), kind="unavailable", message="该格式暂不支持预览，可下载原文件。")
        kind = "markdown" if suffix in MARKDOWN_SUFFIXES else "text"
        if html:
            kind = "html"
        return dict(path=str(path), kind=kind, text=content,
                    revision=file_revision(info) if kind == "markdown" else None)


# A 2400 x 2400 RGB page needs at most 16.5 MiB before PNG framing.
PDF_OUTPUT_LIMIT = 18 * 1024**2
PDF_CACHE_LIMIT = 64 * 1024**2
pdf_cache = OrderedDict()
pdf_cache_bytes = 0


def cached_pdf_preview(path, fd, size, revision, page, detail=False):
    global pdf_cache_bytes
    key = (path, revision, page, detail)
    cached = pdf_cache.get(key)
    if cached is not None:
        pdf_cache.move_to_end(key)
        return cached[0]
    rendered = preview_pdf(path, fd, size, page, detail)
    if file_revision(os.fstat(fd)) != revision:
        raise ValueError("PDF 文件已更新，请刷新预览")
    cost = len(rendered.get("image", ""))
    if cost <= PDF_CACHE_LIMIT:
        pdf_cache[key] = (rendered, cost)
        pdf_cache_bytes += cost
        while pdf_cache_bytes > PDF_CACHE_LIMIT or len(pdf_cache) > 128:
            _, (_, oldest_cost) = pdf_cache.popitem(last=False)
            pdf_cache_bytes -= oldest_cost
    return rendered


def pdf_process_limits():
    # Applied only to Poppler, never to the persistent directory worker.
    for key, cap in ((resource.RLIMIT_AS, 768 * 1024**2), (resource.RLIMIT_FSIZE, PDF_OUTPUT_LIMIT)):
        soft, hard = resource.getrlimit(key)
        if soft == resource.RLIM_INFINITY or soft > cap:
            resource.setrlimit(key, (cap, hard))


def preview_pdf(path, fd, size, page, detail=False):
    if size > 80 * 1024 * 1024:
        raise ValueError("PDF 超过 80 MiB，无法预览")
    if detail and not page:
        raise ValueError("高清预览需要指定单个 PDF 页码")
    source = f"/proc/self/fd/{fd}" if sys.platform == "linux" else f"/dev/fd/{fd}"
    env = {**os.environ, "LC_ALL": "C"}
    edge = 2400 if detail else 1450
    command = (["pdftoppm", "-f", str(page), "-l", str(page), "-singlefile",
                "-scale-to", str(edge), "-png", source] if page else ["pdfinfo", source])
    try:
        # Check the size before reading and base64 encoding the image in memory.
        with tempfile.TemporaryFile() as output:
            result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.DEVNULL,
                                    timeout=15 if page else 10, env=env, pass_fds=(fd,),
                                    preexec_fn=pdf_process_limits if sys.platform == "linux" else None)
            if os.fstat(output.fileno()).st_size >= PDF_OUTPUT_LIMIT:
                raise ValueError("PDF 单页渲染结果过大，请下载原文件")
            output.seek(0)
            data = output.read()
    except FileNotFoundError as exc:
        raise ValueError("文件所在主机尚未安装 Poppler PDF 工具") from exc
    if not page:
        count = re.search(rb"(?m)^Pages:\s+(\d+)", data)
        if not count or result.returncode:
            raise ValueError("无法打开 PDF，文件可能已加密或损坏")
        return dict(path=str(path), kind="pdf", pages=int(count[1]))
    if result.returncode or len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("无法预览这一页 PDF")
    if max(struct.unpack_from(">II", data, 16)) > edge + 1:
        raise ValueError("PDF 预览尺寸超出限制")
    return dict(kind="pdf", image=base64.b64encode(data).decode("ascii"))


def terminal_history_snapshot(args):
    token = args["token"]
    if token.startswith("w_"):
        command, target = TMUX, token
        expected = None
    else:
        _, session, window, pane = token.split(".")
        command, target = ["tmux"], "%" + pane
        expected = f"${session}.@{window}.%{pane}"
    pane_info = run(command + ["display-message", "-p", "-t", target,
                              "#{session_id}.#{window_id}.#{pane_id} #{pane_width}"])
    info = pane_info.stdout.split()
    if pane_info.returncode or len(info) != 2 or (expected and info[0] != expected) or not info[1].isdigit():
        raise ValueError("该终端已经退出")
    result = run(command + ["capture-pane", "-p", "-e", "-N", "-S", "-20000", "-t", target], errors="replace")
    if result.returncode:
        raise ValueError("该终端已经退出")
    lines = result.stdout.removesuffix("\n").split("\n")
    size, offset = 0, len(lines)
    for line in reversed(lines):
        size += len(line.encode("utf-8")) + 1
        if size > 3 * 1024 * 1024:
            break
        offset -= 1
    controls = re.compile(r"\x1b\[[0-9:;]*m|[\x00-\x09\x0b-\x1f\x7f-\x9f]")
    ansi = controls.sub(lambda match: match[0] if match[0].startswith("\x1b[") else "",
                        "\n".join(lines[offset:]))
    cols = int(info[1])
    max_cols = cols
    plain = re.sub(r"\x1b\[[0-9:;]*m", "", ansi)
    for line in plain.split("\n"):
        if line.isascii():
            width = len(line)
        else:
            width = sum(0 if unicodedata.category(char) in ("Mn", "Me", "Cf") else
                        2 if unicodedata.east_asian_width(char) in ("F", "W") else 1 for char in line)
        max_cols = max(max_cols, width)
    return dict(ansi=ansi, cols=cols, maxCols=max_cols)


def read_stream(handler, marker):
    print(marker, flush=True)
    for line in sys.stdin:
        try:
            response = {"result": handler(json.loads(line))}
        except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
            response = {"error": str(exc)}
        data = json.dumps(response, ensure_ascii=True).encode()
        sys.stdout.buffer.write(struct.pack("!I", len(data)))
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
        del data, response  # Do not retain a large PDF page between requests.


def terminal_history(token, kind, sid, input_digest=None):
    if not CLIENT.fullmatch(token):
        raise ValueError("终端标识无效")
    managed = token.startswith("w_")
    command = TMUX if managed else ["tmux"]
    target = token if managed else "%" + token.rsplit(".", 1)[-1]
    fields = "#{@bridge}\t#{pane_pid}" if managed else "#{session_id}.#{window_id}.#{pane_id}\t#{pane_pid}\t#{pane_current_command}"
    details = run(command + ["display-message", "-p", "-t", target, fields])
    if details.returncode:
        return kind, sid
    parts = details.stdout.rstrip("\n").split("\t")
    if not managed:
        expected = ".".join(mark + n for mark, n in zip("$@%", token.split(".")[1:]))
        if len(parts) != 3 or parts[0] != expected:
            return kind, sid
        if kind == "claude":
            sid = claude_live_id(parts[1]) or sid
        elif kind == "codex":
            screen = run(command + ["capture-pane", "-p", "-t", target]).stdout
            sid = codex_persisted_screen_id(screen, sid or codex_resume_id(parts[1]))
        elif kind == "agy":
            sid = agy_pane_id(parts[1]) or sid
        return kind, sid
    if len(parts) != 2:
        return kind, sid
    meta = managed_details(token, parts[0])
    kind = meta.get("kind") or kind
    sid = sid or meta.get("id")
    if kind == "agy":
        return kind, agy_current_id(token, sid, parts[1])
    if kind == "claude":
        exact = claude_live_id(parts[1])
    else:
        exact = None
        if meta.get("status_id") or not meta:
            terminal = run(TMUX + ["capture-pane", "-p", "-t", target]).stdout
            exact = codex_persisted_screen_id(terminal, sid)
        if not exact and not sid and input_digest and meta.get("mode") == "new":
            exact = conversation.codex_match_input(
                CODEX, meta["cwd"], meta["started"], input_digest)
    if meta and exact and exact != meta.get("id"):
        meta["id"] = exact
        save_details(token, meta)
    return kind, exact or sid


def claude_live_id(pid):
    for child in pane_pids(pid):
        for info in rows(CLAUDE / "sessions" / f"{child}.json", 1024 * 1024):
            sid = info.get("sessionId")
            if isinstance(sid, str) and re.fullmatch(UUID, sid):
                return sid
    return None


def limit_windows(data):
    """Allowlist numeric quota fields only. Unknown is different from zero."""
    if not isinstance(data, dict):
        return []
    windows = []
    for key in ("primary", "secondary"):
        window = data.get(key)
        if not isinstance(window, dict):
            continue
        used = window.get("used_percent", window.get("usedPercent"))
        if type(used) not in (float, int) or not 0 <= used <= 100:
            continue
        minutes = window.get("window_minutes", window.get("windowDurationMins", window.get("window_duration_mins")))
        reset = window.get("resets_at", window.get("resetsAt"))
        windows.append({"remaining": round(100 - used, 2),
                        "minutes": minutes if type(minutes) is int and 0 < minutes < 10**7 else None,
                        "reset": reset if type(reset) is int and 0 < reset < 10**11 else None})
    return windows


def agy_limit_windows(reply):
    """Only expose quota fields, never account details or command output."""
    if not isinstance(reply, dict) or reply.get("status", "SUCCESS") != "SUCCESS":
        return []
    command = reply.get("command", reply)
    if not isinstance(command, dict) or command.get("name", "usage") != "usage":
        return []
    data = command.get("data", command)
    if not isinstance(data, dict) or not isinstance(data.get("groups"), list):
        return []
    windows = []
    for group in data["groups"][:24]:
        if not isinstance(group, dict) or not isinstance(group.get("buckets"), list):
            continue
        name = group.get("name")
        if not isinstance(name, str) or not name.isprintable() or not 0 < len(name) <= 100:
            continue
        for bucket in group["buckets"][:12]:
            if not isinstance(bucket, dict):
                continue
            window = bucket.get("window", "")
            if not isinstance(window, str) or not window.isprintable() or len(window) > 48:
                continue
            item = {"name": name, "window": window}
            fraction = bucket.get("remaining_fraction", bucket.get("remainingFraction"))
            count = bucket.get("remaining_count", bucket.get("remainingCount"))
            if type(fraction) in (float, int) and 0 <= fraction <= 1:
                item["remaining"] = round(fraction * 100, 2)
            elif type(count) is int and 0 <= count < 2**53:
                item["count"] = count
            else:
                continue
            reset = bucket.get("reset_time", bucket.get("resetTime"))
            if isinstance(reset, str):
                with suppress(ValueError, OverflowError, OSError):
                    date = datetime.fromisoformat(reset.replace("Z", "+00:00"))
                    if date.tzinfo:
                        item["reset"] = int(date.timestamp())
            windows.append(item)
    return windows


def agy_usage():
    if not cli_available("agy", AGY_CLI):
        return []
    command = agent_settings.shell_prefix(agent_settings.read(STATE)) + shlex.join([AGY_CLI, "usage", "--json"])
    # Use the configured shell and proxy without touching the session's PTY.
    with subprocess.Popen(["bash", "-ic", command], cwd=HOME, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True) as proc:
        try:
            output, _ = proc.communicate(timeout=8)
        except subprocess.TimeoutExpired:
            with suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            proc.communicate()
            raise
        return [] if proc.returncode else agy_limit_windows(json.loads(output))


def agent_session_info(args):
    sid, kind = args.get("id"), args.get("kind")
    if kind not in KINDS or not isinstance(sid, str) or not (re.fullmatch(UUID, sid) or kind == "agy" and not sid):
        raise ValueError("会话参数无效")
    result = {"id": sid, "kind": kind, "windows": []}
    if kind == "agy":
        if args.get("refresh"):
            with suppress(OSError, ValueError, subprocess.TimeoutExpired):
                windows = agy_usage()
                if windows:
                    result.update(windows=windows, updated=int(time.time()*1000), live=True)
        return result
    # New clients request the log snapshot separately from the live RPC.
    path = None
    if not (kind == "codex" and args.get("refresh") and args.get("live_only")):
        path = conversation.codex_log(CODEX, sid) if kind == "codex" else conversation.claude_log(CLAUDE, sid)
    def label(key, value):
        if isinstance(value, str) and 0 < len(value) <= 120 and value.isprintable():
            result[key] = value
    if path:
        for _, row in conversation.read_rows(path, tail_bytes=2*1024*1024):
            payload = row.get("payload")
            if kind == "claude":
                message = row.get("message")
                if row.get("type") == "assistant" and isinstance(message, dict) and message.get("model") != "<synthetic>":
                    label("model", message.get("model"))
                    label("modelAt", row.get("timestamp"))
                continue
            if not isinstance(payload, dict):
                continue
            if row.get("type") == "turn_context":
                label("model", payload.get("model"))
                label("effort", payload.get("effort"))
                label("modelAt", row.get("timestamp"))
            if row.get("type") != "event_msg" or payload.get("type") != "token_count":
                continue
            limits = limit_windows(payload.get("rate_limits"))
            if limits:
                result["windows"] = limits
                label("updated", row.get("timestamp"))
            info = payload.get("info")
            if isinstance(info, dict) and isinstance(info.get("last_token_usage"), dict):
                size = info.get("model_context_window")
                used = info["last_token_usage"].get("total_tokens")
                if type(size) is int and type(used) is int and 0 <= used <= size and size > 0:
                    result["context"] = {"tokens": used, "size": size}
    # Only contact the actual writer. A newly launched helper could be logged
    # into a different account or use a different wrapper and proxy.
    if kind == "codex" and args.get("refresh"):
        try:
            writer = codex_writer_daemon(sid, require_cli=False)
            if writer:
                response = codex_app_rpc(Path(writer.removeprefix("unix://")),
                                         "account/rateLimits/read", {}, timeout=4)
                windows = limit_windows(response.get("rateLimits")) if isinstance(response, dict) else []
                if not windows and isinstance(response, dict):
                    by_id = response.get("rateLimitsByLimitId")
                    if isinstance(by_id, dict):
                        windows = limit_windows(by_id.get("codex"))
                if windows:
                    result.update(windows=windows, updated=int(time.time()*1000), live=True)
        except (ValueError, OSError, RuntimeError, EOFError, subprocess.TimeoutExpired):
            pass
    return result


def history(args):
    kind, sid, token = (args.get(key) for key in ("kind", "id", "token"))
    if kind not in KINDS:
        raise ValueError("会话类型无效")
    if token:
        kind, sid = terminal_history(token, kind, sid, args.get("input"))
    if sid and not re.fullmatch(UUID, sid):
        raise ValueError("会话 ID 无效")
    fork = args.get("favorite_fork")
    if fork and sid and re.fullmatch(UUID, fork["parent"]):
        def inputs(ident):
            return conversation.history(CODEX, CLAUDE, kind, ident, {"fork_inputs": True},
                                        agy=AGY, agy_load=agy_history_from_acp)
        return conversation.inherited_favorites(inputs(fork["parent"]), inputs(sid),
                                                 fork["ids"], fork.get("after"),
                                                 return_mapping=fork.get("map_ids", False))
    page = conversation.history(CODEX, CLAUDE, kind, sid, args, agy=AGY, agy_load=agy_history_from_acp)
    if isinstance(page, dict) and page.get("messages") and sid:
        import collaboration
        collaboration.annotate(page, kind, sid)
    return page


@contextmanager
def agent_rpc(command, cwd, label, jsonrpc=False, timeout=22):
    replies = queue.Queue()
    command = agent_settings.shell_prefix(agent_settings.read(STATE)) + command
    with subprocess.Popen(["bash", "-ic", command],
                          cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True, start_new_session=True) as process:
        def read_replies():
            for line in process.stdout:
                try:
                    value = json.loads(line)
                except ValueError:
                    continue
                if isinstance(value, dict) and ("id" in value or jsonrpc):
                    replies.put(value)
            replies.put(None)

        threading.Thread(target=read_replies, daemon=True).start()
        deadline = time.monotonic() + timeout

        def send(method, params=None, request_id=None, update=None):
            command = {"method": method}
            if jsonrpc:
                command["jsonrpc"] = "2.0"
            if params is not None:
                command["params"] = params
            if request_id is not None:
                command["id"] = request_id
            print(json.dumps(command), file=process.stdin, flush=True)
            if request_id is None:
                return
            while True:
                try:
                    response = replies.get(timeout=max(0, deadline - time.monotonic()))
                except queue.Empty as exc:
                    raise ValueError(f"{label} 响应超时（{method}）") from exc
                if response is None:
                    raise ValueError(f"{label} 已退出")
                if "method" in response:
                    if update:
                        update(response)
                    if jsonrpc and "id" in response:
                        print(json.dumps({"jsonrpc": "2.0", "id": response["id"],
                                          "error": {"code": -32601, "message": "Read-only client"}}),
                              file=process.stdin, flush=True)
                    continue
                if response.get("id") == request_id:
                    if "error" in response:
                        raise ValueError(response["error"].get("message") or f"{label} 拒绝请求")
                    return response["result"]

        try:
            yield send
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


def initialize_codex_rpc(send):
    send("initialize", {
        "clientInfo": {"name": "vibe-anywhere", "version": "1"},
        "capabilities": {"experimentalApi": True},
    }, 1)
    send("initialized")


@contextmanager
def codex_daemon_rpc(endpoint, timeout=80):
    # The daemon control socket carries WebSocket frames, unlike stdio JSONL.
    import socket
    try:
        import websocket
    except ImportError as exc:
        raise OSError("缺少 Unix WebSocket 客户端") from exc

    with socket.socket(socket.AF_UNIX) as transport:
        transport.settimeout(5)
        transport.connect(endpoint.removeprefix("unix://"))
        try:
            ws = websocket.create_connection("ws://localhost/", socket=transport,
                                             timeout=5, suppress_origin=True)
        except websocket.WebSocketException as exc:
            raise OSError("无法连接 Codex 共享助手") from exc

        def send(method, params=None, request_id=None):
            request = {"method": method}
            if params is not None:
                request["params"] = params
            if request_id is not None:
                request["id"] = request_id
            ws.settimeout(timeout if method == "thread/fork" else 5)
            deadline = time.monotonic() + ws.gettimeout()
            try:
                ws.send(json.dumps(request))
                while request_id is not None and time.monotonic() < deadline:
                    ws.settimeout(max(.01, deadline - time.monotonic()))
                    response = json.loads(ws.recv())
                    if not isinstance(response, dict) or "method" in response or response.get("id") != request_id:
                        continue
                    if "error" in response:
                        raise ValueError(response["error"].get("message") or "Codex 共享助手拒绝请求")
                    return response["result"]
            except websocket.WebSocketTimeoutException as exc:
                raise ValueError(f"Codex 共享助手响应超时（{method}）") from exc
            except websocket.WebSocketException as exc:
                raise OSError(f"Codex 共享助手连接中断（{method}）") from exc
            if request_id is not None:
                raise ValueError(f"Codex 共享助手响应超时（{method}）")

        try:
            yield send
        finally:
            ws.close(timeout=.2)


def fork_codex_at(sid, turn, cwd, daemon=None):
    params = {"threadId": sid, "cwd": str(cwd), "excludeTurns": True}
    if turn:
        params["lastTurnId"] = turn
    with ExitStack() as stack:
        send = None
        if daemon:
            with ExitStack() as candidate:
                try:
                    shared = candidate.enter_context(codex_daemon_rpc(daemon))
                    initialize_codex_rpc(shared)
                except (OSError, ValueError):
                    pass
                else:
                    stack.enter_context(candidate.pop_all())
                    send = shared
        if send is None:
            send = stack.enter_context(agent_rpc(shlex.join([CODEX_CLI, "app-server", "--listen", "stdio://"]), cwd,
                                                 "Codex 分叉助手", timeout=80))
            initialize_codex_rpc(send)
        # Retrying after sending thread/fork can create a second branch.
        result = send("thread/fork", params, 2)
    ident = result["thread"]["id"]
    if ident == sid or not re.fullmatch(UUID, ident):
        raise ValueError("Codex 未返回新会话 ID")
    return ident


class UnixWebSocket:
    """Minimal text WebSocket client for Codex's local app-server unix sockets."""

    def __init__(self, path, timeout=6):
        self.deadline = time.monotonic() + timeout
        self.buffer = b""
        self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            self.socket.settimeout(timeout)
            self.socket.connect(str(path))
            key = base64.b64encode(os.urandom(16)).decode()
            self.socket.sendall((
                "GET / HTTP/1.1\r\n"
                "Host: localhost\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n").encode())
            head = b""
            while b"\r\n\r\n" not in head:
                chunk = self.socket.recv(4096)
                if not chunk:
                    raise OSError("Codex 本地接口已关闭")
                head += chunk
            head, self.buffer = head.split(b"\r\n\r\n", 1)
            accept = base64.b64encode(hashlib.sha1(
                (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
            if b" 101 " not in head.split(b"\r\n", 1)[0] + b" " or accept not in head:
                raise OSError("Codex 本地接口握手失败")
        except BaseException:
            self.socket.close()
            raise

    def close(self):
        try:
            self.socket.settimeout(0.2)
            self._frame(0x8)
        except OSError:
            pass
        self.socket.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _frame(self, opcode, payload=b""):
        mask = os.urandom(4)
        size = len(payload)
        head = bytes([0x80 | opcode])
        if size < 126:
            head += bytes([0x80 | size])
        elif size < 65536:
            head += bytes([0x80 | 126]) + struct.pack("!H", size)
        else:
            head += bytes([0x80 | 127]) + struct.pack("!Q", size)
        self.socket.sendall(head + mask + bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload)))

    def send(self, value):
        self._frame(0x1, json.dumps(value, ensure_ascii=False).encode())

    def _read(self, size):
        while len(self.buffer) < size:
            remaining = self.deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Codex 本地接口响应超时")
            self.socket.settimeout(remaining)
            chunk = self.socket.recv(max(4096, size - len(self.buffer)))
            if not chunk:
                raise OSError("Codex 本地接口已关闭")
            self.buffer += chunk
        value, self.buffer = self.buffer[:size], self.buffer[size:]
        return value

    def receive(self, timeout=6):
        self.deadline = time.monotonic() + timeout
        payload, started = b"", False
        while True:
            first, second = self._read(2)
            final, opcode, size = first & 0x80, first & 0x0F, second & 0x7F
            if size == 126:
                size, = struct.unpack("!H", self._read(2))
            elif size == 127:
                size, = struct.unpack("!Q", self._read(8))
            mask = self._read(4) if second & 0x80 else None
            data = self._read(size)
            if mask:
                data = bytes(byte ^ mask[i % 4] for i, byte in enumerate(data))
            if opcode == 0x9:
                self._frame(0xA, data)
                continue
            if opcode == 0xA:
                continue
            if opcode == 0x8:
                raise OSError("Codex 本地接口已关闭")
            if opcode in (0x1, 0x2):
                payload, started = data, True
            elif opcode == 0x0 and started:
                payload += data
            if final and started:
                return json.loads(payload.decode())


@contextmanager
def codex_app_connection(path, timeout=6):
    deadline = time.monotonic() + timeout
    with UnixWebSocket(path, timeout=timeout) as channel:
        def send(name, value=None, ident=None):
            message = {"method": name}
            if value is not None:
                message["params"] = value
            if ident is not None:
                message["id"] = ident
            channel.send(message)
            if ident is None:
                return
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("Codex 本地接口响应超时")
                reply = channel.receive(remaining)
                if reply.get("method"):
                    # Answer daemon-initiated requests so the connection never waits on us.
                    if "id" in reply:
                        channel.send({"id": reply["id"], "error": {"code": -32601, "message": "Unsupported"}})
                    continue
                if reply.get("id") == ident:
                    if "error" in reply:
                        error = reply["error"]
                        if isinstance(error, dict) and error.get("code") == -32601:
                            raise ValueError("当前 Codex 版本不支持 Goal 接口，请升级到 0.179 或更高版本。")
                        message = error.get("message") if isinstance(error, dict) else error
                        raise ValueError(message or "Codex 拒绝目标请求")
                    return reply.get("result") or {}

        initialize_codex_rpc(send)
        yield send


def codex_app_rpc(path, method, params, timeout=6):
    with codex_app_connection(path, timeout) as send:
        return send(method, params, 2)


def codex_goal_endpoints(sid):
    # Goal RPCs use the socket directly. Only CLI launches need --remote.
    seen = set()
    for discover in (lambda: codex_writer_daemon(sid, require_cli=False), codex_control_endpoint,
                     lambda: codex_daemon_endpoint(require_cli=False)):
        endpoint = discover()
        if not endpoint:
            continue
        try:
            path = Path(endpoint.removeprefix("unix://")).resolve()
            if not path.is_socket() or path in seen:
                continue
        except OSError:
            continue
        seen.add(path)
        yield path


def codex_goal_failure(message):
    lowered = message.lower()
    if "thread not found" in lowered:
        return "当前会话尚未写入 Codex 记录，请先发送一条消息后再设置目标。"
    if "active writer" in lowered:
        return "该会话的 Codex 终端未连接到共享服务，请在 Vibe Anywhere 中重新打开该会话后再设置目标。"
    if "no goal to clear" in lowered or "no goal exists" in lowered:
        return "当前会话没有可操作的目标。"
    return message


def goal_revision(goal):
    if goal is None:
        return "none"
    # Usage and updatedAt change during normal execution.
    fields = [goal.get(key) for key in ("threadId", "createdAt", "objective", "status")]
    return hashlib.sha256(json.dumps(fields).encode()).hexdigest()


def manage_codex_goal(send, sid, action, objective, expected):
    request = 1
    thread = {"threadId": sid}

    def call(name, **params):
        nonlocal request
        request += 1
        return send("thread/goal/" + name, {**thread, **params}, request)

    def read():
        result = call("get")
        if not isinstance(result, dict) or "goal" not in result:
            raise ValueError("无法核对当前目标，请刷新。")
        goal = result["goal"]
        if goal is not None and (not isinstance(goal, dict) or goal.get("threadId") != sid
                                 or not isinstance(goal.get("objective"), str)):
            raise ValueError("无法核对当前目标，请刷新。")
        return goal

    current = read()
    if action == "get":
        return {"goal": dict(current, revision=goal_revision(current)) if current else None}
    if expected is not None and expected != goal_revision(current):
        raise ValueError("目标已变更，请刷新后再操作。")
    replacing = action in ("set", "edit") and current is not None
    if current is None and action not in ("set", "edit"):
        raise ValueError("当前会话没有可操作的目标。")
    # Never retry mutations on another endpoint after a dropped connection.
    cleared = False
    try:
        if replacing or action == "clear":
            call("clear", origin="user")
            if read() is not None:
                raise ValueError("未确认目标已清除，操作已停止。")
            if action == "clear":
                return {"cleared": True}
            cleared = True
        status = "paused" if action == "pause" else "active"
        params = {"origin": "user", "status": status}
        if action in ("set", "edit"):
            params["objective"] = objective
        started = time.monotonic()
        call("set", **params)
        saved = read()
        wanted = objective if "objective" in params else current["objective"]
        if not saved or saved.get("status") != status or saved["objective"] != wanted:
            raise ValueError("未确认目标更新，请刷新核对。")
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        if cleared:
            raise ValueError("旧目标已清除，新目标尚未确认。请刷新核对后再提交。") from exc
        if isinstance(exc, ValueError):
            raise
        raise ValueError("未确认目标更新，请刷新核对。") from exc

    if replacing:
        # A freshly created goal can tick while the readback is in flight.
        used = saved.get("timeUsedSeconds")
        if type(used) is not int or not 0 <= used <= time.monotonic() - started + 1:
            raise ValueError("未确认新目标已重新计时，请刷新核对。")
    return {"goal": dict(saved, revision=goal_revision(saved)), "replaced": replacing}


def codex_goal(args):
    sid = args.get("id")
    if not isinstance(sid, str) or not re.fullmatch(UUID, sid):
        raise ValueError("会话 ID 无效")
    action = args.get("action")
    if action not in ("get", "clear", "pause", "resume", "set", "edit"):
        raise ValueError("目标操作无效")
    objective = None
    if action in ("set", "edit"):
        objective = args.get("objective")
        if not isinstance(objective, str) or not objective.strip():
            raise ValueError("请输入目标内容")
        objective = objective.strip()
        if len(objective) > 4000:
            raise ValueError("目标内容不能超过 4000 个字符")
        if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", objective):
            raise ValueError("目标含有控制字符，请检查粘贴内容")
    # Serialize workbench clients across worker processes for this thread only.
    with ExitStack() as stack:
        if action != "get":
            locks = STATE / "goal-locks"
            locks.mkdir(mode=0o700, parents=True, exist_ok=True)
            lock = stack.enter_context((locks / sid).open("a"))
            fcntl.flock(lock, fcntl.LOCK_EX)
        def run_goal(send):
            return manage_codex_goal(send, sid, action, objective, args.get("expected"))

        for path in codex_goal_endpoints(sid):
            try:
                with codex_app_connection(path, timeout=12) as send:
                    return run_goal(send)
            except ValueError as exc:
                raise ValueError(codex_goal_failure(str(exc))) from exc
            except OSError:
                continue
        # A short-lived app-server reads and writes the same local Codex state.
        try:
            with agent_rpc(shlex.join([CODEX_CLI, "app-server", "--listen", "stdio://"]), str(HOME),
                           "Codex 目标助手", timeout=12) as send:
                initialize_codex_rpc(send)
                return run_goal(send)
        except ValueError as exc:
            raise ValueError(codex_goal_failure(str(exc))) from exc


@lru_cache(maxsize=12)
def agy_history_from_acp(sid, signature):
    session = next((row for row in agy_sessions() if row["id"] == sid), None)
    if not session:
        return []
    cwd = session["cwd"] if Path(session["cwd"]).is_dir() else str(HOME)
    stamp = datetime.fromtimestamp(session["updated"]).astimezone().isoformat()
    updates = []

    def collect(response):
        params = response.get("params") or {}
        if response["method"] == "session/update" and params.get("sessionId") == sid:
            updates.append(params["update"])
    if not cli_available("agy", AGY_CLI):
        return []
    with agent_rpc(shlex.join([AGY_CLI, "acp"]), cwd, "AGY 会话读取", jsonrpc=True, timeout=12) as send:
        send("initialize", {"protocolVersion": 1, "clientCapabilities": {}}, 1)
        send("session/load", {"sessionId": sid, "cwd": cwd, "mcpServers": []}, 2, update=collect)
    entries = []
    for index, update in enumerate(updates):
        kind = update.get("sessionUpdate")
        if kind in ("user_message_chunk", "agent_message_chunk"):
            role = "user" if kind == "user_message_chunk" else "assistant"
            text = update.get("content", {}).get("text")
            if role == "user":
                text = conversation.agy_user_text(text)
        elif kind == "tool_call":
            role, text = "tool", update.get("title")
        else:
            continue
        entry = conversation.message(role, text, stamp, f"{sid}:acp:{index}", "调用工具" if role == "tool" else None)
        if entry:
            entries.append(entry)
    return entries


def reusable_codex_terminal(token, sid):
    if not isinstance(token, str) or not token.startswith("w_") or not CLIENT.fullmatch(token):
        return None
    fmt = "#{session_name}\t#{@bridge_cli_done}\t#{@bridge}"
    pane = run(TMUX + ["display-message", "-p", "-t", token, fmt])
    name, _, rest = pane.stdout.rstrip("\n").partition("\t")
    ended, _, previous = rest.partition("\t")
    if pane.returncode or name != token or ended == "1":
        return None
    details = managed_details(token, previous)
    if details.get("kind") != "codex":
        return None
    screen = run(TMUX + ["capture-pane", "-p", "-t", token])
    if screen.returncode or codex_blocked(screen.stdout):
        return None
    found = details.get("id")
    if details.get("status_id"):
        found = codex_persisted_screen_id(screen.stdout, found)
    if found not in (None, sid):
        return None
    return {**details, "id": sid, "token": token, "managed": True, "blocked": False}


def account_shell():
    try:
        shell = Path(pwd.getpwuid(os.getuid()).pw_shell or "/bin/bash")
    except KeyError:
        return None
    if (shell.is_absolute() and shell.name not in ("nologin", "false")
            and shell.is_file() and os.access(shell, os.X_OK)):
        return str(shell)
    return None


def launch(args):
    kind, mode, sid = (args.get(key) for key in ("kind", "mode", "id"))
    if kind not in (*KINDS, "shell") or mode not in ("new", "resume", "fork", "background"):
        raise ValueError("会话操作无效")
    if kind == "shell" and mode != "new":
        raise ValueError("普通终端只能新建，运行中的终端可从列表重新连接")
    if kind == "agy" and mode not in ("new", "resume"):
        raise ValueError("请在 AGY 终端中用 /fork 创建分支")
    if mode != "new" and (not isinstance(sid, str) or not re.fullmatch(UUID, sid)):
        raise ValueError("会话 ID 无效")
    after = args.get("after")
    if after is not None and (mode != "fork" or not isinstance(after, str) or not 1 <= len(after) <= 260):
        raise ValueError("分叉位置无效")
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    # A new terminal uses a unique token and can start while a resume or fork is busy.
    with (nullcontext() if mode == "new" else (STATE / "launch.lock").open("a")) as lock:
        if lock is not None:
            fcntl.flock(lock, fcntl.LOCK_EX)
        preferred = args.get("token")
        if mode == "resume" and kind == "codex" and not args.get("cwd"):
            item = reusable_codex_terminal(preferred, sid)
            if item:
                return item
        live = tmux_list() if mode in ("resume", "background") else []
        item = next((row for row in live if row["kind"] == kind and row["token"] == preferred
                     and row.get("id") in (None, sid) and not row.get("blocked")), None) if preferred else None
        if kind == "agy" and mode == "resume":
            item = item or next((row for row in live
                                 if row["kind"] == "agy" and row.get("id") == sid), None)
        if item:
            return {**item, "id": sid}
        availability = capabilities()[kind]
        if not availability["available"]:
            if availability["reason"] == "tmux_missing":
                raise ValueError("目标主机未安装 tmux")
            raise ValueError(f"在目标账号的命令环境中找不到 {availability['command']}")
        if kind == "agy" and mode == "resume":
            others = agy_open_pids(sid)
            if others:
                owner = ("旧版会话工作台" if any(agy_owned_by_legacy_workbench(pid) for pid in others)
                         else "另一个 AGY 终端")
                raise ValueError(
                    f"{owner}仍在运行此会话（PID {'、'.join(map(str, sorted(others)))}）。"
                    "请在原终端中退出 AGY，再回来点「恢复并继续」。关闭标签或断开连接会保留后台终端。")
        session, known = None, []
        if mode != "new":
            finder = {"codex": codex_sessions, "claude": claude_sessions, "agy": agy_sessions}[kind]
            known = finder(scan_rollouts=False)
            session = next((item for item in known if item["id"] == sid), None)
            if session is None:
                known = finder()
                session = next((item for item in known if item["id"] == sid), None)
            if session is None:
                raise ValueError("找不到此会话，请刷新列表")
            if session.get("subagent"):
                raise ValueError("这是子 Agent 的记录，请从父会话继续")
        cwd = folder(args.get("cwd") or (session["cwd"] if session else str(HOME)))
        if not cwd.is_dir():
            raise ValueError("原工作目录不存在，请在该主机选择现有目录后重试")
        if mode in ("resume", "background"):
            import collaboration
            with collaboration.reserve(collaboration.identity(kind, sid)):
                return launch_terminal(kind, mode, sid, cwd, session, known, live, after)
        return launch_terminal(kind, mode, sid, cwd, session, known, live, after,
                               dedicated=args.get("consultMcp") is True)


def launch_terminal(kind, mode, sid, cwd, session, known, live, after=None, dedicated=False):
    daemon = None
    if mode in ("resume", "background"):
        match_forks(live, known)
        matching = [item for item in live if item.get("id") == sid and item["kind"] == kind]
        ready = next((item for item in matching if not item.get("blocked")), None)
        if ready:
            return ready
        if kind == "codex":
            daemon = codex_writer_daemon(sid)
        if matching and not daemon:
            return matching[0]
    # A running session (including a Codex writer) keeps its original environment.
    # A fresh CLI must not delegate its requests to an unrelated, older daemon.
    settings = agent_settings.read(STATE) if kind != "shell" else None
    import collaboration
    ident = sid if mode in ("resume", "background") else None
    token = "w_" + uuid.uuid4().hex
    if kind == "shell":
        shell = account_shell()
        if not shell:
            raise ValueError("目标账号没有可用的交互式 Shell")
        # Multiple command arguments let tmux exec the account shell directly.
        command = [shell, "-i"]
    elif kind == "codex":
        cli = [CODEX_CLI]
        if mode == "resume":
            room = collaboration.load(collaboration.identity(kind, sid))
            dedicated = bool(room["remaining"] or room.get("dedicated"))
        allow_shared = not dedicated and settings["mode"] == "inherit" and "codex" not in settings["commands"]
        if mode == "fork":
            turn = conversation.codex_fork_turn(CODEX, sid, after) if after else None
            # A fork created by the shared server can remain locked to it even
            # after the terminal exits. Use a short-lived helper for MCP forks.
            daemon = (codex_writer_daemon(sid) or codex_daemon_endpoint()) if allow_shared else None
            ident = fork_codex_at(sid, turn, cwd, daemon)
            if dedicated:
                collaboration.fork_members(sid, ident)
            cli.extend(["resume", ident])
        elif mode != "new":
            cli.extend([mode, sid])
        if not daemon and allow_shared:
            daemon = codex_daemon_endpoint()
        if daemon:
            cli.extend(["--remote", daemon])
        else:
            if dedicated and codex_supports_no_daemon(CODEX_CLI):
                cli.append("--no-daemon")
            cli.extend(collaboration.cli_flags(kind, token))
        cli.extend(["--cd", str(cwd), "--no-alt-screen", "-c",
                    'tui.status_line=["session-id","model-with-reasoning","current-dir"]'])
    elif kind == "claude":
        cli = [CLAUDE_CLI]
        if mode == "background":
            short = next((s for id_, s, k in map(agent_info, claude_agents())
                          if id_ == sid and k in ("bg", "background", "worker")), None)
            if isinstance(short, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", short):
                cli.extend(["attach", short])
            else:
                mode = "resume"
        if mode == "resume":
            cli.extend(["--resume", sid])
        elif mode in ("new", "fork"):
            ident = str(uuid.uuid4())
            if after:
                conversation.fork_claude_at(CLAUDE, sid, after, ident)
                cli.extend(["--resume", ident])
            elif mode == "fork":
                cli.extend(["--resume", sid, "--fork-session"])
            if not after:
                cli.extend(["--session-id", ident])
        if mode != "background":
            cli.extend(collaboration.cli_flags(kind, token))
    else:
        status_cmd = shlex.join([sys.executable, str(Path(__file__).resolve()), "agy-status", token])
        cli = [AGY_CLI, "--settings", json.dumps({"statusLine": {"type": "command", "command": status_cmd,
                                                               "enabled": True, "stack_with_default": True}})]
        if ident:
            cli.extend(["--conversation", ident])
    with tempfile.NamedTemporaryFile(mode="w", dir=STATE, delete=False, encoding="utf-8") as config:
        staged = Path(config.name)
        try:
            config.write(CONFIG)
            config.flush()
            staged.replace(STATE / "tmux.conf")
        finally:
            staged.unlink(missing_ok=True)
    title = f"终端 · {cwd.name or cwd}" if kind == "shell" else (
        session["title"] if session and session["title"] else "新会话")
    details = dict(kind=kind, mode=mode, id=ident, cwd=str(cwd), managed=True,
                   parent=sid if mode == "fork" else None, started=int(time.time()),
                   status_id=kind == "codex", title=title)
    if kind == "codex":
        details["consultTransport"] = "shared" if daemon else "local"
    if kind != "shell":
        script = (f"cd -- {shlex.quote(str(cwd))} || exit; "
                  + agent_settings.shell_prefix(settings) + shlex.join(cli))
        script += ('; rc=$?; if (( rc != 0 )); then '
                   'tmux set-option -p -t "$TMUX_PANE" @bridge_cli_done 1 2>/dev/null; '
                   'printf "\\n退出状态 %s，按 Enter 关闭。\\n" "$rc"; read -r; fi; exit "$rc"')
        command = [shlex.join(["bash", "-ic", script])]
    save_details(token, details)
    result = run(TMUX + ["new-session", "-d", "-s", token, "-c", str(cwd),
                         "-x", "100", "-y", "32", *command])
    if result.returncode:
        (STATE / "terminals" / f"{token}.json").unlink(missing_ok=True)
        raise ValueError(result.stderr.strip() or "无法启动 tmux")
    if mode == "fork" and ident:
        with (STATE / "forks.jsonl").open("a") as log:
            print(json.dumps({"kind": kind, "id": ident, "parent": sid}), file=log)
    return dict(details, token=token)


def attach(token):
    if not CLIENT.fullmatch(token or ""):
        raise ValueError("终端标识无效")
    if token.startswith("w_"):
        args = TMUX + ["attach-session", "-t", "=" + token]
    else:
        if not any(item["token"] == token for item in tmux_list()):
            raise ValueError("该 tmux 会话已退出或程序已切换")
        _, ses, window, pane = token.split(".")
        args = ["tmux", "select-window", "-t", "@" + window, ";",
                "select-pane", "-t", "%" + pane, ";", "attach-session", "-t", "$" + ses]
    os.execvp(args[0], args)


def terminal_exited(args):
    token = args.get("token")
    if not CLIENT.fullmatch(token or ""):
        raise ValueError("终端标识无效")
    if token.startswith("w_"):
        command, target, expected = TMUX, token, token
        identity = "#{session_name}"
    else:
        _, session, window, pane = token.split(".")
        command, target = ["tmux"], "%" + pane
        expected, identity = f"${session}.@{window}.%{pane}", "#{session_id}.#{window_id}.#{pane_id}"
    result = run(command + ["display-message", "-p", "-t", target, identity + "\t#{pane_dead}"],
                 env={**os.environ, "LC_ALL": "C"})
    actual, sep, dead = result.stdout.rstrip("\n").partition("\t")
    if result.returncode == 0 and sep:
        return {"exited": actual != expected or dead == "1"}
    if result.returncode == 0 and token.startswith("w_"):
        # tmux can return an empty result for a missing display-message target.
        result = run(command + ["has-session", "-t", "=" + token],
                     env={**os.environ, "LC_ALL": "C"})
    if result.returncode:
        error = result.stderr.strip()
        missing = error.startswith(("can't find session:", "can't find pane:", "no server running on ")) or (
            error.startswith("error connecting to ") and error.endswith("(No such file or directory)")
        )
        return {"exited": missing}
    return {"exited": False}


def delete_shell(args):
    token = args.get("token")
    if not isinstance(token, str) or not re.fullmatch(r"w_[0-9a-f]{32}", token):
        raise ValueError("终端标识无效")
    metadata = STATE / "terminals" / f"{token}.json"
    try:
        details = json.loads(metadata.read_bytes())
    except FileNotFoundError:
        return {"ok": True}  # A previous request already removed it.
    if not isinstance(details, dict) or details.get("kind") != "shell":
        raise ValueError("只能删除由 Vibe Anywhere 创建的普通终端")
    result = run(TMUX + ["kill-session", "-t", "=" + token], env={**os.environ, "LC_ALL": "C"})
    error = result.stderr.strip()
    already_exited = error.startswith(("can't find session:", "no server running on ")) or (
        error.startswith("error connecting to ") and error.endswith("(No such file or directory)")
    )
    if result.returncode and not already_exited:
        raise ValueError(error or "无法结束终端")
    metadata.unlink(missing_ok=True)
    return {"ok": True}


def main():
    operation = sys.argv[1]
    if operation == "agy-status":
        agy_status(sys.argv[2] if len(sys.argv) > 2 else None)
        return
    if operation == "directory-stream":
        def read_files(args):
            if args.get("terminal_history"):
                return terminal_history_snapshot(args)
            return preview_file(args) if args.get("file") else directories(args)
        read_stream(read_files, "BRIDGE-DIRECTORIES")
        return
    if operation == "catalog-stream":
        def read_catalog(args):
            if args.get("operation") == "capabilities":
                return capabilities()
            if args.get("operation") == "catalog":
                return catalog()
            raise ValueError("无效的目录查询")
        read_stream(read_catalog, "BRIDGE-CATALOG")
        return
    if operation == "usage-stream":
        def read_usage(args):
            return agent_session_info({"kind": "codex", "id": args.get("id"),
                                       "refresh": True, "live_only": bool(args.get("live_only"))})
        read_stream(read_usage, "BRIDGE-USAGE")
        return
    if operation == "goal-stream":
        # The channel may replay a read after a broken pipe. Never accept writes.
        read_stream(lambda args: codex_goal({"id": args.get("id"), "action": "get"}), "BRIDGE-GOAL")
        return
    if operation == "history-stream":
        def read_history(args):
            if args.get("agent_info"):
                return agent_session_info({"kind": args["kind"], "id": args["id"]})
            return history(args)
        read_stream(read_history, "BRIDGE-HISTORY")
        return
    if operation == "launch-stream":
        read_stream(launch, "BRIDGE-LAUNCH")
        return
    if operation == "resume-stream":
        read_stream(launch, "BRIDGE-RESUME")
        return
    if operation == "tty-exec":
        fcntl.ioctl(0, termios.TIOCSCTTY, 0)
        os.execvpe(sys.argv[2], sys.argv[2:], os.environ)
    args = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    if operation == "file-download":
        try:
            download_file(args)
        except (OSError, ValueError) as exc:
            print(str(exc), file=sys.stderr)
            sys.exit(1)
        return
    try:
        if operation == "attach":
            attach(args.get("token"))
        import collaboration
        if operation in ("file-actions", "collaboration"):
            args = json.loads(sys.stdin.buffer.read(128 * 1024 + 1))
        functions = {"collaboration": collaboration.handle, "file-actions": file_actions, "catalog": lambda _: catalog(), "catalog-details": lambda _: catalog_details(),
                     "directories": directories,
                     "file-preview": preview_file, "file-write": write_file, "folder-upload": create_upload_folder,
                     "folder-create": create_folder,
                     "terminal-history": terminal_history_snapshot, "terminal-delete": delete_shell,
                     "terminal-exited": terminal_exited,
                     "search": lambda data: conversation.search_codex_inputs(CODEX, data["query"]),
                     "codex-goal": codex_goal, "agent-info": agent_session_info,
                     "resolve-path": resolve_path,
                     "launch": launch, "history": history, "capabilities": lambda _: capabilities()}
        data = functions[operation](args)
        print("BRIDGE:" + json.dumps({"result": data}, ensure_ascii=True), flush=True)
    except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as exc:
        print("BRIDGE:" + json.dumps({"error": str(exc)}, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    # Adapters imported lazily by this worker share its CLI paths and session state.
    sys.modules["worker"] = sys.modules[__name__]
    main()

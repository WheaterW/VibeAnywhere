import hashlib
import json
import os
import re
import sqlite3
import tempfile
import unicodedata
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from functools import lru_cache
from pathlib import Path

PAGE = 64
ITEMS = ('userMessage', 'agentMessage', 'commandExecution', 'fileChange', 'mcpToolCall', 'plan')
UUID = r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"


def read_rows(path, start=0, offset=0, *, contains=None, tail_bytes=0):
    try:
        with path.open("rb") as handle:
            index_start = 0
            if tail_bytes:
                end = handle.seek(0, os.SEEK_END)
                if end > tail_bytes:
                    handle.seek(end - tail_bytes - 1)
                    handle.readline()
                else:
                    handle.seek(0)
            elif offset > 0:
                handle.seek(offset - 1)
                if handle.read(1) == b"\n":
                    index_start = start
                else:
                    handle.seek(0)
            position = handle.tell()
            for index, line in enumerate(handle, index_start):
                if tail_bytes:
                    index, position = position, position + len(line)
                if contains is not None and contains not in line:
                    continue
                try:
                    record = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if isinstance(record, dict):
                    yield index, record
    except OSError:
        return


def first_meta(path):
    return next((r.get("payload") or {} for _, r in read_rows(path)
                 if r.get("type") == "session_meta"), {})


def readonly(path):
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1))


def codex_log(root, sid, segment=False):
    if not segment:
        for db in sorted(root.glob("state_*.sqlite"), reverse=True):
            try:
                with readonly(db) as conn:
                    row = conn.execute("SELECT rollout_path FROM threads WHERE id = ?", (sid,)).fetchone()
                if row and row[0]:
                    candidate = Path(row[0])
                    if candidate.is_file():
                        return candidate
            except (OSError, sqlite3.Error):
                continue
    for name in ("sessions", "archived_sessions"):
        for separator in ("-", "_"):
            path = next((root / name).rglob(f"rollout-*{separator}{sid}.jsonl"), None)
            if path:
                return path
    if not segment:
        candidates = [path for name in ("sessions", "archived_sessions")
                      for path in (root / name).rglob(f"rollout-*-{sid}_*.jsonl")
                      if first_meta(path).get("id") == sid]
        if len(candidates) == 1:
            return candidates[0]
    return None


def rollout_storage_id(path, sid):
    match = re.search(rf"_({UUID})\.jsonl$", Path(path).name) if path else None
    return match[1] if match else sid


def projection(root, sid):
    for db in sorted(root.glob("thread_history_*.sqlite"), reverse=True):
        try:
            with readonly(db) as conn:
                row = conn.execute(
                    "SELECT next_rollout_ordinal, next_rollout_byte_offset "
                    "FROM thread_history_projection_state WHERE thread_id = ?", (sid,)).fetchone()
                if row:
                    return db, tuple(row)
        except (OSError, sqlite3.Error):
            continue
    return None, None


def codex_match_input(root, cwd, started, digest):
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        return None
    matching = set()
    for db in sorted(root.glob("state_*.sqlite"), reverse=True):
        try:
            with readonly(db) as conn:
                query = """SELECT id, title, first_user_message FROM threads
                           WHERE cwd = ? AND created_at >= ? AND archived = 0"""
                for sid, title, initial in conn.execute(query, (cwd, started)):
                    if initial or title:
                        text = " ".join((initial or title).split())
                        if hashlib.sha256(text.encode()).hexdigest() == digest:
                            matching.add(sid)
        except (OSError, sqlite3.Error):
            continue
    return next(iter(matching)) if len(matching) == 1 else None


def stat_key(path):
    if not path:
        return None
    try:
        size = path.stat()
        return size.st_ino, size.st_size, size.st_mtime_ns
    except OSError:
        return None


def text_of(content, allowed):
    if isinstance(content, str):
        return content.strip()
    if not isinstance(content, list):
        return ""
    parts = []
    for block in content:
        if not isinstance(block, dict):
            continue
        if block.get("type") in allowed and isinstance(block.get("text"), str):
            parts.append(block["text"])
        elif block.get("type") in {"image", "localImage", "local_image", "input_image", "document"}:
            parts.append("[附件]")
    return "\n\n".join(parts).strip()


def message(role, text, stamp, key, label=None):
    if not isinstance(text, str) or not text.strip():
        return None
    entry = {"id": key, "role": role, "text": text.strip()[:60000], "time": stamp}
    if label:
        entry["label"] = label
    return entry


def codex_message(role, text, stamp, key):
    """Keep one native anchor per reply envelope, without exposing routing IDs."""
    tag = "send_user_message_question_reply"
    if role != "user" or not isinstance(text, str) or not text.strip().startswith(f"<{tag}>"):
        return message(role, text, stamp, key)
    raw = text.strip()
    closing = f"</{tag}>"
    if not raw.endswith(closing):
        return message(role, text, stamp, key)
    try:
        rows = json.loads(raw[len(tag) + 2:-len(closing)])
    except (ValueError, RecursionError):
        return message(role, text, stamp, key)
    if not isinstance(rows, list) or not rows:
        return message(role, text, stamp, key)
    pairs = []
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("question"), str):
            return message(role, text, stamp, key)
        answer = row.get("answer")
        if isinstance(answer, list) and all(isinstance(x, str) for x in answer):
            answer = "\n".join(answer)
        if not isinstance(answer, str) or not answer.strip():
            return message(role, text, stamp, key)
        pairs.append({"question": row["question"].strip()[:60000], "answer": answer.strip()[:60000]})
    entry = message(role, "\n\n".join(pair["answer"] for pair in pairs), stamp, key)
    entry["answers"] = pairs
    return entry


def codex_internal_context(text):
    # Codex 0.179 injects goal/continuation prompts as user-role messages.
    # They are model context, not something the user typed.
    return isinstance(text, str) and text.lstrip().startswith("<codex_internal_context")


def codex_goal(root, sid):
    for db in sorted(root.glob("goals_*.sqlite"), reverse=True):
        try:
            with readonly(db) as conn:
                row = conn.execute(
                    "SELECT goal_id, objective, status, created_at_ms FROM thread_goals WHERE thread_id = ?",
                    (sid,)).fetchone()
        except (OSError, sqlite3.Error):
            continue
        if not row:
            return None
        ident, objective, status, stamp = row
        entry = message("goal", objective, stamp, f"{sid}:goal:{ident}", "Goal")
        return {**entry, "status": status} if entry else None
    return None


GOAL_COMMAND = re.compile(r"^/goal(?=\s|$)")
GOAL_EVENTS = {}


@lru_cache(maxsize=3)
def codex_goal_commands(path, stamp):
    commands = {}
    if not stamp:
        return commands
    for ordinal, row in read_rows(path, contains=b"/goal"):
        sid, seconds, text = row.get("session_id"), row.get("ts"), row.get("text")
        if not isinstance(sid, str) or type(seconds) is not int or not isinstance(text, str):
            continue
        text = text.strip()
        if GOAL_COMMAND.match(text):
            entry = message("goal", text, seconds * 1000, f"{sid}:goal-input:{ordinal}", "你 · Goal")
            commands.setdefault(sid, []).append(entry)
    return commands


@lru_cache(maxsize=48)
def goal_segment_header(path, inode):
    if not path:
        return None, {}
    _, row = next(read_rows(path), (None, {}))
    meta = row.get("payload") if row.get("type") == "session_meta" else None
    return message_time_ms(row.get("timestamp")), meta if isinstance(meta, dict) else {}


@lru_cache(maxsize=48)
def goal_byte_boundary(path, inode, end_byte):
    try:
        with path.open("rb") as handle:
            start = max(0, end_byte - 128 * 1024)
            handle.seek(start)
            lines = handle.read(end_byte - start).splitlines()
            if start:
                lines = lines[1:]
            after = handle.readline()
    except OSError:
        return None, None

    def timestamp(line):
        try:
            row = json.loads(line)
            return message_time_ms(row.get("timestamp")) if isinstance(row, dict) else None
        except (ValueError, UnicodeError):
            return None

    before = next((time for line in reversed(lines) if (time := timestamp(line)) is not None), None)
    return before, timestamp(after)


@lru_cache(maxsize=48)
def goal_ordinal_boundary(source):
    stored, path, _, db, _, limit = source
    if db:
        try:
            with readonly(db) as conn:
                bounds = []
                for comparison, order in (("<", "DESC"), (">=", "ASC")):
                    row = conn.execute(
                        f"SELECT created_at_ms FROM thread_items WHERE thread_id = ? AND rollout_ordinal {comparison} ? "
                        f"AND created_at_ms IS NOT NULL ORDER BY rollout_ordinal {order} LIMIT 1",
                        (stored, limit)).fetchone()
                    bounds.append(message_time_ms(row[0]) if row else None)
                if bounds[0] is not None:
                    return tuple(bounds)
        except (OSError, sqlite3.Error):
            pass
    before = None
    if path:
        for index, row in read_rows(path):
            time = message_time_ms(row.get("timestamp"))
            if row.get("ordinal", index) >= limit:
                return before, time
            if time is not None:
                before = time
    return before, None


def codex_goal_inputs(sid, sources, by_thread):
    headers = [goal_segment_header(path, stamp[0] if stamp else None) for _, path, stamp, *_ in sources]
    commands = {}
    segments = []
    for i, (stored, path, stamp, _, _, limit) in enumerate(sources):
        start, meta = headers[i]
        logical = meta.get("id")
        owners = {stored}
        if isinstance(logical, str) and logical:
            owners.add(logical)
        if i == len(sources) - 1:
            owners.add(sid)
        segments.append((stored, path, stamp, limit, owners))
        candidates = [entry for owner in owners for entry in by_thread.get(owner, ())]
        if not candidates:
            continue

        end = None
        if limit is not None:
            child_base = headers[i + 1][1].get("history_base")
            # A child knows the exact byte boundary in the inherited rollout.
            end_byte = child_base.get("end_byte_offset") if isinstance(child_base, dict) and (
                child_base.get("thread_id") == stored and child_base.get("end_ordinal_exclusive") == limit) else None
            before, after = (goal_byte_boundary(path, stamp[0], end_byte)
                             if stamp and type(end_byte) is int and 0 < end_byte <= stamp[1] else (None, None))
            if before is None:
                before, after = goal_ordinal_boundary(sources[i])
            if before is None:
                continue
            # Native input is timestamped to the second. Exclude the first
            # discarded second if the command cannot be placed unambiguously.
            end = min(before, after // 1000 * 1000 - 1) if after is not None else before
        for entry in candidates:
            if start is not None and len(sources) > 1 and entry["time"] < start // 1000 * 1000:
                continue
            if end is None or entry["time"] <= end:
                commands[entry["id"]] = entry
    return segments, sorted(commands.values(), key=lambda entry: (entry["time"], entry["id"]))


def codex_goal_events(path, stamp):
    if not stamp:
        return ()
    previous, offset, ordinal, events = GOAL_EVENTS.pop(path, (None, 0, 0, []))
    if previous != stamp:
        # Rollouts are usually appended to. Only inspect newly written complete lines.
        if not previous or previous[0] != stamp[0] or stamp[1] < offset or stamp[1] <= previous[1]:
            offset, ordinal, events = 0, 0, []
        try:
            with path.open("rb") as handle:
                handle.seek(offset)
                # Skip whole blocks without Goal events. Finish a split line
                # before advancing the checkpoint, and retry partial EOF on append.
                while block := handle.read(1024 * 1024):
                    if not block.endswith(b"\n"):
                        block += handle.readline()
                    end = block.rfind(b"\n") + 1
                    if not end:
                        break
                    marker = b'"thread_goal_updated"'
                    cursor = 0
                    while (hit := block.find(marker, cursor, end)) >= 0:
                        start = max(cursor, block.rfind(b"\n", cursor, hit) + 1)
                        ordinal += block.count(b"\n", cursor, start)
                        cursor = block.index(b"\n", hit, end) + 1
                        index = ordinal
                        ordinal += 1
                        try:
                            row = json.loads(block[start:cursor])
                        except (ValueError, UnicodeError):
                            continue
                        payload = row.get("payload") if isinstance(row, dict) else None
                        if isinstance(payload, dict) and payload.get("type") == "thread_goal_updated":
                            goal = payload.get("goal")
                            if isinstance(goal, dict):
                                events.append((row.get("ordinal", index), offset + start,
                                               payload.get("threadId"), row.get("timestamp"), goal))
                    ordinal += block.count(b"\n", cursor, end)
                    offset += end
                    if end < len(block):
                        break
        except OSError:
            return events
    GOAL_EVENTS[path] = (stamp, offset, ordinal, events)
    if len(GOAL_EVENTS) > 16:
        del GOAL_EVENTS[next(iter(GOAL_EVENTS))]
    return events


def goal_command_objective(text):
    args = text[len("/goal"):].strip().split(maxsplit=1)
    if not args:
        return ""
    if args[0] in ("clear", "pause", "resume") and len(args) == 1:
        return ""
    if args[0] == "edit":
        return args[1] if len(args) == 2 else ""
    return text[len("/goal"):].strip()


def goal_command_status(text):
    args = text[len("/goal"):].strip().split(maxsplit=1)
    if len(args) == 1 and args[0] in ("pause", "resume", "clear"):
        return {"pause": "paused", "resume": "active", "clear": "cleared"}[args[0]]
    return None


def goal_clock_ms(value):
    return value * 1000 if type(value) is int and 0 < value < 10**11 else message_time_ms(value)


def codex_goal_history(segments, commands, current, entries):
    cli = [entry.copy() for entry in commands]
    for entry in cli:
        status = goal_command_status(entry["text"])
        if status:
            entry["status"] = status

    # Some older Codex versions also stored the slash command as a user message.
    native = {}
    for entry in entries:
        if entry["role"] == "user" and GOAL_COMMAND.match(entry["text"]):
            if (stamp_ms := message_time_ms(entry["time"])) is not None:
                key = " ".join(entry["text"].split())
                native.setdefault(key, []).append(stamp_ms)

    events = []
    for stored, path, stamp, limit, owners in segments:
        for ordinal, position, owner, timestamp, goal in codex_goal_events(path, stamp):
            if ((limit is not None and (type(ordinal) is not int or ordinal >= limit)) or
                    owner not in owners or not isinstance(goal.get("objective"), str)):
                continue
            created = goal_clock_ms(goal.get("createdAt"))
            changed = goal_clock_ms(goal.get("updatedAt")) or message_time_ms(timestamp)
            if not created and not changed:
                continue
            events.append((changed or created, created or changed, stored, position, goal))
    events.sort(key=lambda event: event[0])

    snapshots = {}
    first_objective = set()
    for changed, created, stored, position, goal in events:
        objective = " ".join(goal["objective"].split())
        key = (created, objective)
        entry = snapshots.get(key)
        if entry is None:
            # Codex keeps the original createdAt when an existing goal's
            # objective is edited. Place that new objective at the first
            # update that introduced it instead of back at the old creation.
            when = created if created not in first_objective else changed
            first_objective.add(created)
            entry = message("goal", goal["objective"], when, f"{stored}:goal-event:{position}", "Goal")
            if not entry:
                continue
            snapshots[key] = entry
        status = goal.get("status")
        if status == "active":
            entry.pop("status", None)
        elif status:
            entry["status"] = status

    if current:
        objective = " ".join(current["text"].split())
        matching = [key for key in snapshots if key[1] == objective]
        if matching:
            entry = max((snapshots[key] for key in matching), key=lambda item: item["time"])
            if current.get("status"):
                entry["status"] = current["status"]
        else:
            snapshots[(current["time"], objective)] = current.copy()

    additions = []
    for (stamp_ms, objective), entry in snapshots.items():
        stamp_ms = entry["time"]
        matches = [item for item in cli
                   if abs(item["time"] - stamp_ms) <= 5000 and
                   " ".join(goal_command_objective(item["text"]).split()) == objective]
        if matches:
            closest = min(matches, key=lambda item: abs(item["time"] - stamp_ms))
            if entry.get("status"):
                closest["status"] = entry["status"]
        elif not any(abs(time - stamp_ms) <= 5000 for time in native.get("/goal " + objective, ())):
            additions.append(entry)

    visible = additions + [entry for entry in cli if not any(
        abs(time - entry["time"]) <= 5000 for time in native.get(" ".join(entry["text"].split()), ()))]

    # Goal input is an overlay so pagination and fork anchors keep their native indices.
    visible.sort(key=lambda entry: entry["time"])
    times = [message_time_ms(entry["time"]) or 0 for entry in entries] if visible else []
    index = 0
    for entry in visible:
        while index < len(times) and times[index] < entry["time"]:
            index += 1
        entry["index"] = index
    return visible


def message_time_ms(value):
    if type(value) is int:
        return value
    if isinstance(value, str):
        try:
            return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
        except (ValueError, OSError, OverflowError):
            pass
    return None


def first_line(value, max_length=220):
    return " ".join(str(value or "").split())[:max_length]


def projected_message(item, stamp, key):
    kind = item.get("type")
    if kind == "userMessage":
        text = text_of(item.get("content"), {"text"})
        if codex_internal_context(text):
            return None
        return codex_message("user", text, stamp, key)
    if kind == "agentMessage":
        return message("assistant", item.get("text"), stamp, key)
    if kind == "plan":
        return message("assistant", item.get("text"), stamp, key, "计划")
    if kind == "commandExecution":
        command = first_line(item.get("command"), 2000)
        if command:
            return message("tool", command, stamp, key, "运行命令")
    if kind == "fileChange":
        paths = [first_line(change.get("path")) for change in item.get("changes", [])
                 if isinstance(change, dict) and change.get("path")]
        if paths:
            return message("tool", "\n".join(paths[:30]), stamp, key, "修改文件")
    if kind == "mcpToolCall":
        return message("tool", first_line(item.get("tool")), stamp, key, "调用工具")
    return None


def recent_codex_inputs(root, heads):
    for db in sorted(root.glob("thread_history_*.sqlite"), reverse=True):
        try:
            with readonly(db) as conn:
                for sid, stored in heads.items():
                    row = conn.execute(
                        "SELECT item_json FROM thread_items WHERE thread_id = ? AND item_type = 'userMessage' "
                        "AND item_json NOT LIKE '%<codex_internal_context%' "
                        "ORDER BY rollout_ordinal DESC LIMIT 1", (stored,)).fetchone()
                    if row:
                        try:
                            value = json.loads(row[0])
                        except ValueError:
                            continue
                        text = text_of(value.get("content"), {"text"}) if isinstance(value, dict) else ""
                        entry = codex_message("user", text, None, sid)
                        if entry:
                            yield sid, first_line(entry["text"], 260)
        except (OSError, sqlite3.Error):
            continue


def search_text(value):
    return "".join(unicodedata.normalize("NFKC", value).casefold().replace("*", "").split())


def search_codex_inputs(root, query):
    needle = search_text(query)
    if len(needle) < 2:
        return []
    # Select a literal run that remains searchable in the serialized item.
    words = re.findall(r"[^\W_]+", query, re.UNICODE)
    fragment = max(words, key=len, default="")
    files = {}
    for folder in ("sessions", "archived_sessions"):
        for path in (root / folder).rglob("rollout-*.jsonl"):
            match = re.search(rf"-({UUID})(?:_({UUID}))?\.jsonl$", path.name)
            if match:
                files[match[2] or match[1]] = (match[1], path)
    results = {}
    for db in sorted(root.glob("thread_history_*.sqlite"), reverse=True):
        try:
            with readonly(db) as conn:
                entries = conn.execute(
                    "SELECT thread_id, item_id, rollout_ordinal, created_at_ms, item_json "
                    "FROM thread_items WHERE item_type='userMessage' AND instr(lower(item_json), lower(?)) > 0 "
                    "ORDER BY created_at_ms DESC", (fragment,))
                for stored, ident, ordinal, stamp, raw in entries:
                    logical = files.get(stored, (stored, None))[0]
                    if logical in results:
                        continue
                    try:
                        entry = projected_message(json.loads(raw), stamp, f"{stored}:{ident or ordinal}")
                    except (ValueError, AttributeError):
                        continue
                    if entry and needle in search_text(entry["text"]):
                        results[logical] = {"id": logical, "anchor": entry["id"], "text": first_line(entry["text"], 340)}
                        if len(results) >= 60:
                            return list(results.values())
        except (OSError, sqlite3.Error):
            continue
    # Older CLI logs may never have been added to the SQLite projection.
    if fragment:
        try:
            import subprocess
            locations = [str(root / p) for p in ("sessions", "archived_sessions") if (root / p).is_dir()]
            if not locations:
                return list(results.values())
            matched = subprocess.run(["rg", "-il0", "-F", "-g", "rollout-*.jsonl", "--", fragment, *locations],
                                     capture_output=True, timeout=5).stdout.split(b"\0")
            for raw in matched:
                if not raw:
                    continue
                path = Path(raw.decode(errors="replace"))
                logical = first_meta(path).get("id")
                if not logical or logical in results:
                    continue
                stored = rollout_storage_id(path, logical)
                for entry in reversed(from_rollout(path, stored, None)):
                    if entry["role"] == "user" and needle in search_text(entry["text"]):
                        results[logical] = {"id": logical, "anchor": entry["id"], "text": first_line(entry["text"], 340)}
                        break
                if len(results) >= 60:
                    break
        except (OSError, subprocess.TimeoutExpired):
            pass
    return list(results.values())


def from_projection(db, sid, limit):
    # Only tool captions are displayed. Keep their large outputs inside SQLite.
    select = ("SELECT rollout_ordinal, item_id, created_at_ms, {payload}, turn_id "
              "FROM thread_items WHERE thread_id = ? AND item_type IN (?, ?, ?, ?, ?, ?)")
    payload = """CASE WHEN item_type IN ('commandExecution', 'mcpToolCall') AND json_valid(item_json) THEN
            CASE json_extract(item_json, '$.type')
                WHEN 'commandExecution' THEN json_object('type', 'commandExecution', 'command', json_extract(item_json, '$.command'))
                WHEN 'mcpToolCall' THEN json_object('type', 'mcpToolCall', 'tool', json_extract(item_json, '$.tool'))
                ELSE item_json
            END
        ELSE item_json END"""
    args = (sid, *ITEMS)
    if limit is not None:
        select += " AND rollout_ordinal < ?"
        args += (limit,)
    select += " ORDER BY rollout_ordinal"
    try:
        with readonly(db) as conn:
            try:
                rows = conn.execute(select.format(payload=payload), args)
            except sqlite3.OperationalError as exc:
                if "no such function" not in str(exc):
                    raise
                rows = conn.execute(select.format(payload="item_json"), args)
            for ordinal, ident, stamp, raw, turn in rows:
                try:
                    item = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(item, dict):
                    entry = projected_message(item, stamp, f"{sid}:{ident or ordinal}")
                    if entry:
                        if turn:
                            entry["turn"] = turn
                        if ident and item.get("type") == "agentMessage":
                            entry["item_id"] = entry["id"]
                        yield entry
    except (OSError, sqlite3.Error):
        return


def from_rollout(path, sid, limit, start=0, offset=0, *, tail_bytes=0):
    records = []
    mirrored = Counter()
    identified = Counter()
    turn = None
    for index, item in read_rows(path, start, offset, tail_bytes=tail_bytes):
        ordinal = item.get("ordinal", index)
        if limit is not None and ordinal >= limit:
            break
        if ordinal < start:
            continue
        payload = item.get("payload")
        if not isinstance(payload, dict):
            continue
        item_type, record_type = item.get("type"), payload.get("type")
        if isinstance(payload.get("turn_id"), str) and payload["turn_id"]:
            turn = payload["turn_id"]
        stamp, key = item.get("timestamp"), f"{sid}:{ordinal}"
        if item_type == "event_msg" and record_type in ("user_message", "agent_message"):
            role = "user" if record_type == "user_message" else "assistant"
            text = payload.get("message")
            if role == "user" and codex_internal_context(text):
                continue
            entry = codex_message(role, text, stamp, key)
            if entry:
                if turn:
                    entry["turn"] = turn
                mirrored[(role, turn, text if entry.get("answers") else entry["text"])] += 1
                records.append((entry, True, text if entry.get("answers") else entry["text"]))
        elif item_type == "response_item" and record_type == "message" and payload.get("role") in ("user", "assistant"):
            text = text_of(payload.get("content"), {"input_text", "output_text", "text"})
            if text.startswith(("<environment_context>", "<user_instructions>", "# AGENTS.md instructions")) \
                    or codex_internal_context(text):
                continue
            entry = codex_message(payload["role"], text, stamp, key)
            if entry:
                if turn:
                    entry["turn"] = turn
                ident = payload.get("id")
                if entry["role"] == "assistant" and isinstance(ident, str) and ident:
                    entry["item_id"] = f"{sid}:{ident}"
                    identified[(entry["role"], turn, entry["text"])] += 1
                records.append((entry, False, text if entry.get("answers") else entry["text"]))
    entries = []
    # Prefer copies with a native ID. Keep legacy user positions for anchors and forks.
    legacy_mirrors = mirrored - identified
    for entry, event, identity in records:
        key = (entry["role"], entry.get("turn"), identity)
        copies = identified if event else legacy_mirrors
        if "item_id" not in entry and copies[key]:
            copies[key] -= 1
        else:
            entries.append(entry)
    return entries


def codex_sources(root, sid, trail=(), limit=None, *, initial=None):
    path = initial[0] if initial else codex_log(root, sid, segment=bool(trail))
    seg = rollout_storage_id(path, sid)
    if seg in trail or len(trail) >= 20:
        return ()
    db, version = projection(root, seg)
    current = (seg, path, stat_key(path), db, version, limit)
    if not path:
        return (current,)
    base = (initial[1] if initial else first_meta(path)).get("history_base")
    if not isinstance(base, dict):
        return (current,)
    parent = base.get("thread_id")
    cutoff = base.get("end_ordinal_exclusive")
    if isinstance(parent, str) and re.fullmatch(UUID, parent) and type(cutoff) is int:
        return (*codex_sources(root, parent, (*trail, seg), min(cutoff, limit) if limit is not None else cutoff),
                current)
    return (current,)


def codex_fork_turn(root, sid, anchor):
    segment, _, item_id = anchor.partition(":")
    for stored, path, _, db, _, limit in codex_sources(root, sid):
        if stored != segment:
            continue
        if db:
            try:
                with readonly(db) as conn:
                    match = conn.execute(
                        "SELECT turn_id, rollout_ordinal FROM thread_items "
                        "WHERE thread_id = ? AND item_id = ? AND item_type = 'userMessage'",
                        (stored, item_id)).fetchone()
                if match and match[0] and (limit is None or match[1] < limit):
                    return match[0]
            except (OSError, sqlite3.Error):
                pass
        if path and re.fullmatch(r"[0-9]{1,12}", item_id):
            ordinal = int(item_id)
            if limit is not None and ordinal >= limit:
                break
            turn = None
            for index, row in read_rows(path):
                position = row.get("ordinal", index)
                if position > ordinal:
                    break
                data = row.get("payload")
                if not isinstance(data, dict):
                    continue
                turn = data.get("turn_id") or turn
                if position == ordinal and (data.get("type") == "user_message"
                        or data.get("type") == "message" and data.get("role") == "user"):
                    if isinstance(turn, str) and turn:
                        return turn
            break
    raise ValueError("找不到这一轮的 Codex 历史位置，请刷新对话后重试")


def claude_log(root, sid):
    matches = (root / "projects").glob(f"*/{sid}.jsonl")
    return max(matches, key=lambda path: (stat_key(path) or (0, 0, 0))[2], default=None)


def claude_message(row, index, sid):
    role = row.get("type")
    data = row.get("message")
    if row.get("isSidechain") or row.get("isMeta") or row.get("isCompactSummary") or not isinstance(data, dict):
        return []
    if role not in ("user", "assistant"):
        return []
    content = data.get("content")
    stamp, key = row.get("timestamp"), f"{sid}:{row.get('uuid') or index}"
    text = text_of(content, {"text"})
    if role == "user":
        slash = re.search(r"<command-name>\s*(/[^<]+)\s*</command-name>", text)
        if slash:
            args = re.search(r"<command-args>([^<]*)</command-args>", text)
            text = slash[1].strip() + (" " + args[1].strip() if args and args[1].strip() else "")
        elif text.startswith("<local-command-stdout>"):
            output = re.sub(r"</?local-command-stdout>", "", text).strip()
            return [entry] if (entry := message("tool", output, stamp, key, "命令输出")) else []
        elif text.startswith(("<system-reminder>", "<local-command-caveat>", "<task-notification>", "[Request interrupted")):
            return []
    entries = []
    if entry := message(role, text, stamp, key):
        entries.append(entry)
    if role == "assistant" and isinstance(content, list):
        for i, block in enumerate(content):
            if not isinstance(block, dict) or block.get("type") != "tool_use":
                continue
            args = block.get("input")
            args = args if isinstance(args, dict) else {}
            name = first_line(block.get("name")) or "调用工具"
            what = first_line(args.get("command") or args.get("file_path") or args.get("pattern") or args.get("query"), 2000)
            entries.append(message("tool", what or name, stamp, f"{key}:tool:{i}", name))
    return entries


def claude_goal_entries(sid, goal_rows, entries):
    """Turn Claude's goal_status attachments into the Goal cards used by the web UI."""
    goals, current = [], None
    for index, row in goal_rows:
        attachment = row.get("attachment")
        if (row.get("isSidechain") or not isinstance(attachment, dict)
                or attachment.get("type") != "goal_status"):
            continue
        condition = attachment.get("condition")
        if not isinstance(condition, str) or not condition.strip():
            continue
        stamp = message_time_ms(row.get("timestamp"))
        if stamp is None:
            continue
        met = attachment.get("met") is True
        failed = attachment.get("failed") is True
        sentinel = attachment.get("sentinel") is True
        if sentinel and not met and not failed:
            if current is not None and current.get("status") == "active":
                current["status"] = "replaced"
            goal = message("goal", condition, stamp, f"{sid}:goal-status:{row.get('uuid') or index}", "Goal")
            if not goal:
                continue
            goal["status"] = "active"
            goals.append(goal)
            current = goal
            continue
        target = current
        normal = " ".join(condition.split())
        if target is None or " ".join(target["text"].split()) != normal:
            target = next((goal for goal in reversed(goals)
                           if " ".join(goal["text"].split()) == normal), None)
        if target is None:
            target = message("goal", condition, stamp, f"{sid}:goal-status:{row.get('uuid') or index}", "Goal")
            if not target:
                continue
            goals.append(target)
        if failed:
            target["status"] = "failed"
            current = None
        elif met:
            target["status"] = "cleared" if sentinel else "complete"
            current = None
        else:
            target["status"] = "active"
            current = target

    times = [message_time_ms(entry["time"]) or 0 for entry in entries]
    position = 0
    for goal in sorted(goals, key=lambda item: item["time"]):
        while position < len(times) and times[position] < goal["time"]:
            position += 1
        goal["index"] = position
    return goals


def claude_fork_cutoff(path, sid, anchor):
    started = False
    cutoff = None
    for index, row in read_rows(path):
        if (row.get("type") not in ("user", "assistant") or row.get("isSidechain")
                or row.get("isMeta") or row.get("isCompactSummary")):
            continue
        if row["type"] == "user":
            user = next((entry for entry in claude_message(row, index, sid) if entry["role"] == "user"), None)
            if user:
                if started:
                    break
                started = user["id"] == anchor
                continue
        ident = row.get("uuid")
        if started and isinstance(ident, str) and re.fullmatch(UUID, ident):
            if row["type"] == "assistant" or cutoff:
                cutoff = ident
    if not cutoff:
        raise ValueError("该 Claude 轮次还没有可分叉的回复")
    return cutoff


def fork_claude_at(root, sid, anchor, ident):
    path = claude_log(root, sid)
    if not path:
        raise ValueError("找不到 Claude 会话记录")
    cutoff = claude_fork_cutoff(path, sid, anchor)
    branch = path.with_name(f"{ident}.jsonl")
    # Publish only after the complete prefix has been copied under the new session ID.
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8") as staged:
        for _, row in read_rows(path):
            if row.get("type") == "queue-operation":
                continue
            if row.get("sessionId") == sid:
                row["sessionId"] = ident
            print(json.dumps(row, ensure_ascii=True), file=staged)
            if row.get("uuid") == cutoff:
                staged.flush()
                os.link(staged.name, branch)
                return
    raise ValueError("会话记录已更新，请刷新后重试")


@lru_cache(maxsize=48)
def codex_segment_entries(sid, path, stamp, db, version, limit):
    # A checkpoint past EOF can belong to the previous rollout before a truncation.
    valid_projection = db and (not stamp or version[1] <= stamp[1])
    items = list(from_projection(db, sid, limit)) if valid_projection else []
    if not items and path:
        items = from_rollout(path, sid, limit)
    elif stamp and version and stamp[1] > version[1] and (limit is None or version[0] < limit):
        # The projection can include an item before its response line is written.
        indexed_ids = {item["item_id"] for item in items if "item_id" in item}
        items.extend(item for item in from_rollout(path, sid, limit, version[0], version[1])
                     if item.get("item_id") not in indexed_ids)
    return items


@lru_cache(maxsize=12)
def codex_entries(sources):
    if len(sources) > 1:
        # Fork segments are independent reads. Keep their display order while
        # overlapping reads from the host's filesystem.
        with ThreadPoolExecutor(max_workers=4) as pool:
            segments = list(pool.map(lambda segment: codex_segment_entries(*segment), sources))
    else:
        segments = [codex_segment_entries(*source) for source in sources]
    entries = []
    for items in segments:
        if items and entries:
            # Some versions materialize inherited messages in the child projection.
            previous = [(x.get("turn"), x["text"]) for x in entries if x["role"] == "user"]
            current = [(x.get("turn"), x["text"]) for x in items if x["role"] == "user"]
            if previous and all(turn for turn, _ in previous) and current[:len(previous)] == previous:
                entries = []
        entries.extend(items)
    return entries


@lru_cache(maxsize=12)
def claude_history(sid, path, _):
    if not path:
        return [], [], []
    entries, seen, queued, goal_rows, queued_prompts = [], set(), [], [], []
    # A queued_command may precede or follow its remove event. Bind it to one
    # enqueue, so a second identical prompt cannot hide the first one.
    tickets = {}
    for index, row in read_rows(path):
        if row.get("type") in ("attachment", "queue-operation") and (
                row.get("isSidechain") or row.get("sessionId", sid) != sid):
            continue
        if row.get("type") == "attachment":
            attachment = row.get("attachment")
            if isinstance(attachment, dict) and attachment.get("type") == "goal_status":
                goal_rows.append((index, row))
            elif isinstance(attachment, dict) and attachment.get("type") == "queued_command":
                origin = attachment.get("origin") or {}
                prompt = attachment.get("prompt")
                if (attachment.get("commandMode") == "prompt" and isinstance(origin, dict)
                        and origin.get("kind") == "human"
                        and isinstance(prompt, str) and prompt.strip()):
                    source = attachment.get("source_uuid")
                    key = f"{sid}:queued-command:{source or row.get('uuid') or index}"
                    if key not in seen:
                        seen.add(key)
                        stamp = attachment.get("timestamp") or row.get("timestamp")
                        entry = message("user", prompt, stamp, key)
                        if entry:
                            candidates = tickets.get(prompt.strip(), [])
                            ticket = next((t for t in candidates if t["time"] == stamp), None)
                            if ticket is None:
                                ticket = next((t for t in candidates if not t.get("withdrawn")), None)
                            if ticket:
                                candidates.remove(ticket)
                                entry["queue_id"] = ticket["id"]
                            queued_prompts.append((len(entries), entry, ticket, source))
            continue
        if row.get("type") == "queue-operation":
            operation, text = row.get("operation"), row.get("content")
            if operation == "enqueue" and isinstance(text, str) and text.strip():
                ticket = {"id": f"{sid}:queue:{index}", "text": text, "time": row.get("timestamp")}
                queued.append(ticket)
                tickets.setdefault(text.strip(), []).append(ticket)
            elif operation == "dequeue" and queued and not text:
                queued.pop(0)
            elif operation in ("remove", "dequeue"):
                for i, ticket in enumerate(queued):
                    if ticket["text"] == text:
                        del queued[i]
                        break
            elif operation == "popAll":
                for ticket in queued:
                    ticket["withdrawn"] = True
                queued.clear()
            continue
        for entry in claude_message(row, index, sid):
            if entry["id"] not in seen:
                entries.append(entry)
                seen.add(entry["id"])
    pending_ids = {ticket["id"] for ticket in queued}
    native = {entry["id"]: entry for entry in entries if entry["role"] == "user"}
    for position, entry, ticket, source in reversed(queued_prompts):
        mirror = native.get(f"{sid}:{source}") if source else None
        if mirror is not None:
            if ticket:
                mirror["queue_id"] = ticket["id"]
                pending_ids.discard(ticket["id"])
            continue
        if ticket and (ticket.get("withdrawn") or ticket["id"] in pending_ids):
            continue
        entries.insert(position, entry)
    pending = []
    for ticket in queued:
        text = ticket["text"]
        if ticket["id"] not in pending_ids or text.lstrip().startswith(("<task-notification>", "<system-reminder>")):
            continue
        entry = {**ticket, "text": first_line(text, 250)}
        body = text.strip()[:60000]
        if body != entry["text"]:
            entry["body"] = body
        pending.append(entry)
    return entries, pending, claude_goal_entries(sid, goal_rows, entries)


def agy_user_text(text):
    if not isinstance(text, str):
        return text
    opening = "<USER_REQUEST>"
    request, closing, trailer = text.strip().rpartition("</USER_REQUEST>")
    if closing and request.startswith(opening) and re.fullmatch(
            r"\s*<ADDITIONAL_METADATA>.*?</ADDITIONAL_METADATA>"
            r"(?:\s*<USER_SETTINGS_CHANGE>.*?</USER_SETTINGS_CHANGE>)*\s*",
            trailer, flags=re.DOTALL):
        return request[len(opening):].strip()
    return text


AGY_TRUNCATED = re.compile(r"<truncated \d+ bytes>")
_AGY_FULL_MISS = set()


def _agy_affix(text, part, start):
    if not part:
        return True
    probe = part[:160] if start else part[-160:]
    return text.startswith(probe) if start else text.endswith(probe)


def _pb_varint(data, index):
    value = shift = 0
    while index < len(data):
        byte = data[index]
        index += 1
        value |= (byte & 0x7F) << shift
        if not byte & 0x80:
            return value, index
        shift += 7
    raise ValueError("truncated varint")


def _pb_values(data):
    index = 0
    while index < len(data):
        key, index = _pb_varint(data, index)
        wire = key & 7
        if wire == 0:
            number, index = _pb_varint(data, index)
            yield key >> 3, number
        elif wire == 2:
            size, index = _pb_varint(data, index)
            if index + size > len(data):
                break
            yield key >> 3, data[index:index + size]
            index += size
        elif wire == 1:
            index += 8
        elif wire == 5:
            index += 4
        else:
            break


def _pb_field(data, *path):
    for tag in path:
        if not isinstance(data, bytes):
            return None
        data = next((value for field, value in _pb_values(data) if field == tag), None)
    return data


def _agy_texts(payload, depth=0):
    for _, chunk in _pb_values(payload):
        if not isinstance(chunk, bytes):
            continue
        try:
            yield chunk.decode("utf-8")
        except UnicodeDecodeError:
            pass
        if depth < 2:
            yield from _agy_texts(chunk, depth + 1)


def agy_step_text(conn, step, text):
    """Full step text from AGY's conversation DB when the transcript stored a cut copy."""
    match = AGY_TRUNCATED.search(text)
    if not match:
        return None
    head = " ".join(text[:match.start()].split())
    tail = " ".join(text[match.end():].split())
    row = conn.execute("SELECT step_payload FROM steps WHERE idx = ?", (step,)).fetchone()
    if not row or not isinstance(row[0], (bytes, bytearray)):
        return None
    for candidate in _agy_texts(bytes(row[0])):
        normalized = " ".join(candidate.split())
        if len(normalized) <= len(head) + len(tail):
            continue
        if _agy_affix(normalized, head, True) and _agy_affix(normalized, tail, False):
            return candidate
    return None


def agy_full_text(entries, full_entries):
    """Replace AGY transcript text cut with a ``truncated`` marker by ACP's full copy."""
    pool = [row for row in full_entries or () if row.get("role") in ("user", "assistant")]
    used = set()
    for entry in entries:
        match = AGY_TRUNCATED.search(entry.get("text") or "")
        if not match:
            continue
        head = " ".join(entry["text"][:match.start()].split())
        tail = " ".join(entry["text"][match.end():].split())
        if not head and not tail:
            continue
        for index, candidate in enumerate(pool):
            if index in used or candidate.get("role") != entry["role"]:
                continue
            text = " ".join(candidate.get("text", "").split())
            if len(text) <= len(head) + len(tail):
                continue
            if _agy_affix(text, head, True) and _agy_affix(text, tail, False):
                used.add(index)
                entry["text"] = candidate["text"]
                break
    return entries


def _agy_full(agy_load, sid, signature):
    key = (sid, signature)
    if key in _AGY_FULL_MISS:
        return []
    try:
        return agy_load(sid, signature) or []
    except Exception:
        if len(_AGY_FULL_MISS) > 64:
            _AGY_FULL_MISS.clear()
        _AGY_FULL_MISS.add(key)
        return []


def _agy_db_text(payload, *paths):
    for path in paths:
        value = _pb_field(payload, *path)
        if isinstance(value, bytes):
            try:
                return value.decode()
            except UnicodeDecodeError:
                continue
    return ""


@lru_cache(maxsize=12)
def agy_database_entries(sid, db, _, start=0):
    """Read message steps even before AGY has exported its JSONL transcript."""
    entries = []
    try:
        with readonly(db) as conn:
            rows = conn.execute("SELECT idx, step_type, metadata, step_payload FROM steps "
                                "WHERE idx >= ? AND step_type IN (14, 15) AND step_format = 0 ORDER BY idx", (start,))
            for index, kind, metadata, payload in rows:
                try:
                    if kind == 14:  # USER_INPUT
                        role = "user"
                        text = agy_user_text(_agy_db_text(payload, (19, 2), (19, 3, 1), (19, 3)))
                    else:  # PLANNER_RESPONSE
                        role = "assistant"
                        text = _agy_db_text(payload, (20, 8), (20, 1))
                    seconds = _pb_field(metadata, 1, 1)
                    nanos = _pb_field(metadata, 1, 2)
                except ValueError:
                    continue
                stamp = None
                if isinstance(seconds, int) and 0 < seconds <= 253402300799:
                    millis = nanos // 1_000_000 if isinstance(nanos, int) and 0 <= nanos < 1_000_000_000 else 0
                    stamp = seconds * 1000 + millis
                if entry := message(role, text, stamp, f"{sid}:db:{index}"):
                    entries.append(entry)
    except (OSError, sqlite3.Error):
        return None
    return entries


@lru_cache(maxsize=12)
def agy_entries(sid, path, _):
    entries = []
    for index, row in read_rows(path):
        kind, stamp = row.get("type"), row.get("created_at")
        # AGY can reuse a step index after resuming the same conversation.
        # Keep the step at the end for looking up full text in the native database.
        key = f"{sid}:{index}:{stamp or ''}:{row.get('step_index', index)}"
        role = {"USER_INPUT": "user", "PLANNER_RESPONSE": "assistant"}.get(kind)
        if not role:
            continue
        text = row.get("content")
        if entry := message(role, agy_user_text(text) if role == "user" else text, stamp, key):
            entries.append(entry)
        for i, tool in enumerate(row.get("tool_calls") or []):
            if not isinstance(tool, dict) or not tool.get("name"):
                continue
            label = str(tool["name"])
            args = tool.get("args")
            text = args if isinstance(args, str) else json.dumps(args, ensure_ascii=False) if args else label
            if entry := message("tool", text, stamp, f"{key}:tool:{i}", label):
                entries.append(entry)
    return entries


def agy_with_pending_steps(entries, sid, db, version):
    """Bridge the delay between AGY committing steps and exporting its transcript."""
    if not version[0]:
        return entries
    if not entries:
        return agy_database_entries(sid, db, version) or []
    last = next((item for item in reversed(entries) if item["role"] in ("user", "assistant")), None)
    if not last:
        return entries
    step = last["id"].rsplit(":", 1)[-1]
    if not step.isdecimal() or len(step) > 18:
        return entries
    recent = agy_database_entries(sid, db, version, int(step))
    # A resumed session may reuse old step numbers. Join only at a verified common step.
    timestamp = message_time_ms(last["time"])
    if (not recent or not timestamp or recent[0]["id"] != f"{sid}:db:{step}"
            or recent[0]["role"] != last["role"] or recent[0]["text"] != last["text"]
            or not recent[0]["time"] or abs(recent[0]["time"] - timestamp) >= 1000):
        return entries
    return entries + recent[1:]


def codex_preview(sid, revision, recent):
    receipts = [{"id": row["id"], "text": first_line(row["text"], 250), "time": row["time"]}
                for row in recent if row["role"] == "user" and not row.get("answers")]
    return {"id": sid, "revision": revision, "offset": 0, "end": len(recent), "total": len(recent),
            "messages": recent, "anchors": [], "receipts": receipts, "pending_full": True}


def inherited_favorites(source, branch, favorites, after=None, *, return_mapping=False):
    """Resolve a fork snapshot against its actual child log. None means the log isn't ready."""
    if not source or not branch:
        return None
    if after:
        cutoff = next((row["index"] for row in source if row["id"] == after), None)
        if cutoff is None:
            return None
        source = [row for row in source if row["index"] <= cutoff]
    wanted = set(favorites)
    matched = {}
    # Goal cards are overlays. Missing goal events must not shift ordinary inputs.
    for role in ("user", "goal"):
        old = [row for row in source if row["role"] == role]
        new = [row for row in branch if row["role"] == role]
        by_id = {row["id"]: row for row in new}
        by_suffix = {}
        for candidate in new:
            suffix = candidate["id"].partition(":")[2]
            if suffix and not suffix.rsplit(":", 1)[-1].isdigit():
                by_suffix[suffix] = candidate if suffix not in by_suffix else None
        for pos, row in enumerate(old):
            if row["id"] not in wanted:
                continue
            # Codex may share an ancestor segment unchanged, or copy the prefix.
            suffix = row["id"].partition(":")[2]
            item = by_id.get(row["id"]) or by_suffix.get(suffix)
            if item is None and pos < len(new):
                candidate = new[pos]
                # Claude namespaces UUIDs by session. Older logs use row numbers
                # which can change when queue bookkeeping is omitted from a fork.
                same_key = suffix and suffix == candidate["id"].partition(":")[2]
                same_turn = row.get("turn") and row["turn"] == candidate.get("turn")
                stamp, other = message_time_ms(row["time"]), message_time_ms(candidate["time"])
                if same_turn or (stamp is not None and stamp == other) or (same_key and stamp == other):
                    item = candidate
            if item and item["text"] == row["text"]:
                matched[row["id"]] = item["id"]
    return matched if return_mapping else list(dict.fromkeys(matched.values()))


def history(codex, claude, kind, sid, args, *, agy=None, agy_load=None):
    if not sid:
        return {"id": None, "offset": 0, "end": 0, "total": 0, "messages": [], "anchors": [], "revision": ""}
    goal = None
    queued = []
    claude_goals = []
    if kind == "codex":
        tail = args.get("tail") == "1"
        preview = args.get("preview") == "1" and not any(
            args.get(name) for name in ("revision", "anchor", "before", "after", "complete"))
        # The live path must never walk parent segments or wait for SQLite projections.
        initial = None
        if tail or preview:
            path = codex_log(codex, sid)
            stamp = stat_key(path)
            budget = 4 * 1024**2
            revision = hashlib.sha256(repr(("tail-v2", sid, path, stamp)).encode()).hexdigest()[:20]
            use_tail = tail or bool(stamp and stamp[1] > budget)
            if not use_tail and stamp:
                meta = first_meta(path)
                initial = (path, meta)
                use_tail = bool(meta.get("history_base"))
            if use_tail:
                if tail and revision == args.get("revision"):
                    return {"id": sid, "revision": revision, "unchanged": True}
                recent = from_rollout(path, rollout_storage_id(path, sid), None, tail_bytes=budget)[-PAGE:] if stamp else []
                if recent:
                    return codex_preview(sid, revision, recent)
                if tail:
                    return {"id": sid, "revision": revision, "unchanged": True}
        sources = codex_sources(codex, sid, initial=initial)
        if preview and len(sources) > 1:
            # A fork without local messages still needs its inherited last turn.
            for stored, path, stamp, _, _, limit in reversed(sources[:-1]):
                if stamp and (recent := from_rollout(path, stored, limit)[-PAGE:]):
                    return codex_preview(sid, revision, recent)
        goal = codex_goal(codex, sid)
        cli_history = codex / "history.jsonl"
        cli = codex_goal_commands(cli_history, stat_key(cli_history))
        goal_segments, commands = codex_goal_inputs(sid, sources, cli)
        signature = repr(("goal-input-v2", sources, goal, commands))
    elif kind == "claude":
        path = claude_log(claude, sid)
        stamp = stat_key(path)
        signature = repr(("claude-goal-v2", sid, path, stamp))
    else:
        path = agy / "brain" / sid / ".system_generated/logs/transcript.jsonl"
        stamp = stat_key(path)
        db = agy / "conversations" / f"{sid}.db"
        db_revision = stat_key(db), stat_key(db.with_name(db.name + "-wal"))
        signature = repr(("agy-user-v7", sid, stamp, db_revision))
    revision = hashlib.sha256(signature.encode()).hexdigest()[:20]
    before = args.get("before")
    after = args.get("after")
    anchor = args.get("anchor")
    if not anchor and before is None and after is None and revision == args.get("revision"):
        return {"id": sid, "revision": revision, "unchanged": True}
    if kind == "codex":
        entries = codex_entries(sources)
    elif kind == "claude":
        entries, queued, claude_goals = claude_history(sid, path, stamp)
    elif stamp:
        entries = agy_with_pending_steps(agy_entries(sid, path, stamp), sid, db, db_revision)
        clipped = [i for i, row in enumerate(entries) if row["role"] in ("user", "assistant")
                   and AGY_TRUNCATED.search(row["text"])]
        if clipped:
            # Keep the cached transcript untouched by SQLite/ACP enrichment.
            entries = [row.copy() for row in entries]
        truncated = [entries[i] for i in clipped]
        if truncated:
            try:
                with readonly(db) as conn:
                    for row in truncated:
                        step = row["id"].rsplit(":", 1)[-1]
                        if step.isdigit():
                            full = agy_step_text(conn, int(step), row["text"])
                            if full:
                                row["text"] = full
            except (OSError, sqlite3.Error):
                pass
    else:
        entries = agy_database_entries(sid, db, db_revision) if db_revision[0] else []
        if entries is None:
            if args.get("preview") == "1" and agy_load:
                return {"id": sid, "revision": revision, "deferred": True}
            entries = _agy_full(agy_load, sid, db_revision) if agy_load else []
    total = len(entries)
    goals = (codex_goal_history(goal_segments, commands, goal, entries)
             if kind == "codex" else claude_goals)
    if args.get("fork_inputs"):
        # Internal worker read only. Match the full text, not a truncated list preview.
        return [dict(row, index=i) for i, row in enumerate(entries) if row["role"] == "user"] + goals
    if kind == "claude" and not goal:
        goal = next((row.copy() for row in reversed(goals) if row.get("status") == "active"), None)
    if goal:
        # Keep native message indices stable as the goal is replaced or cleared.
        matching = next((row for row in reversed(goals)
                         if " ".join(row["text"].split()) == " ".join(goal["text"].split())), None)
        if matching:
            goal["time"] = matching["time"]
        goal["index"] = next((i for i, row in enumerate(entries)
                              if (message_time_ms(row["time"]) or 0) >= goal["time"]), total)
    if anchor:
        goal_anchor = next((row for row in goals if row["id"] == anchor), None)
        if goal_anchor is None and goal and goal["id"] == anchor:
            goal_anchor = goal
        at = goal_anchor["index"] if goal_anchor else next(
            (i for i, row in enumerate(entries) if row["id"] == anchor), None)
        if at is None:
            raise ValueError("找不到该条输入，可能已经从当前会话移除")
        start = max(0, at - 7)
        end = min(total, start + PAGE)
    elif before is not None:
        end = max(0, min(total, int(before)))
        start = max(0, end - PAGE, min(end, int(after)) if after is not None else 0)
    elif after is not None:
        start = max(0, min(total, int(after)))
        end = min(total, start + PAGE)
    else:
        end, start = total, max(0, total - PAGE)
    pending_full = False
    if kind == "agy" and stamp and agy_load and any(
            start <= i < end and AGY_TRUNCATED.search(entries[i]["text"]) for i in clipped):
        if args.get("preview") == "1":
            pending_full = True
        else:
            entries = agy_full_text(entries, _agy_full(agy_load, sid, db_revision))
    anchors = [{"id": x["id"], "index": i, "text": first_line(x["text"], 250), "time": x["time"],
                "turn": x.get("turn"), **({"question_reply": True} if x.get("answers") else {}),
                **({"queue_id": x["queue_id"]} if "queue_id" in x else {})}
               for i, x in enumerate(entries) if x["role"] == "user"]
    return {"id": sid, "revision": revision, "offset": start, "end": end, "total": total,
            "messages": entries[start:end], "anchors": anchors, "queued": queued, "goal": goal, "goals": goals,
            "pending_full": pending_full}

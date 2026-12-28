"""Restricted SSH service maintenance. No paths, URLs or shell fragments from the client."""
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile
import zipfile

import bootstrap

LIMIT = 32 * 1024**2
VERSION = r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:-(?:beta|rc)\.[1-9][0-9]{0,8})?"
# Older mobile clients still send info:<target> and expect a comparison.
COMMAND = re.compile(
    rf"vibe-anywhere-workspace-(?:(info)(?::({VERSION}))?|(upgrade|rollback):({VERSION}):([a-f0-9]{{64}}))"
)


def order(version):
    if not re.fullmatch(VERSION, version):
        raise ValueError("version")
    core, _, suffix = version.partition("-")
    channel, _, sequence = suffix.partition(".")
    return (*map(int, core.split(".")), {"beta": 0, "rc": 1, "": 2}[channel], int(sequence or 0))


def snapshot(record):
    # Bind confirmation to both installed bundles, including same-version rebuilds.
    return hashlib.sha256(json.dumps(record, sort_keys=True).encode()).hexdigest()


def status(record, target):
    current = record["current"]["version"]
    previous = (record.get("previous") or {}).get("version", "")
    result = dict(current=current, previous=previous, token=snapshot(record))
    if target is not None:
        result["newer"] = order(target) > order(current)
    return result


def verify(envelope, target, directory):
    config = json.loads(Path(__file__).with_name("update.json").read_bytes())
    payload = base64.b64decode(envelope["payload"], validate=True)
    key = directory / "key.der"
    message = directory / "message"
    signature = directory / "signature"
    key.write_bytes(bytes.fromhex("302a300506032b6570032100") + base64.b64decode(config["publicKey"], validate=True))
    message.write_bytes(payload)
    signature.write_bytes(base64.b64decode(envelope["signature"], validate=True))
    subprocess.run(["openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-keyform", "DER",
                    "-inkey", key, "-in", message, "-sigfile", signature], timeout=10,
                   stdin=subprocess.DEVNULL, capture_output=True, check=True)
    metadata = json.loads(payload)
    asset = metadata["remote"]
    if (metadata["schema"] != 1 or metadata["repository"] != config["repository"]
            or metadata["version"] != target or type(asset["size"]) is not int
            or not 0 < asset["size"] <= LIMIT or not bootstrap.DIGEST_RE.fullmatch(asset["sha256"])):
        raise ValueError("metadata")
    return asset


def upgrade(stream, target, guard):
    line = stream.readline(16385)
    if len(line) > 16384 or not line.endswith(b"\n"):
        raise ValueError("header")
    with tempfile.TemporaryDirectory(dir=bootstrap.ROOT) as temp:
        directory = Path(temp)
        asset = verify(json.loads(line), target, directory)
        data = stream.read(asset["size"])
        if len(data) != asset["size"] or hashlib.sha256(data).hexdigest() != asset["sha256"]:
            raise ValueError("archive")
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            for name in ("bootstrap.py", "server.tar.gz"):
                item = archive.getinfo(f"remote-{target}/{name}")
                if item.file_size > LIMIT:
                    raise ValueError("size")
                (directory / name).write_bytes(archive.read(item))
        bundle = directory / "server.tar.gz"
        digest = hashlib.sha256(bundle.read_bytes()).hexdigest()
        installer = runpy.run_path(str(directory / "bootstrap.py"))
        installer["install"](str(bundle), digest, guard=guard, target=target)


def execute(command, authorized, stream):
    match = COMMAND.fullmatch(command)
    if not match or not authorized():
        raise ValueError("command")
    info, legacy_target, action, target, token = match.groups()
    record = bootstrap.read_record()
    if info:
        return status(record, legacy_target)

    def guard(installed):
        if not authorized() or snapshot(installed) != token:
            raise ValueError("stale")

    guard(record)
    if action == "upgrade" and order(target) > order(record["current"]["version"]):
        upgrade(stream, target, guard)
    elif action == "rollback" and (record.get("previous") or {}).get("version") == target:
        bootstrap.rollback(guard=guard)
    else:
        raise ValueError("target")
    return {"ok": True}


def serve(command, authorized):
    try:
        result = execute(command, authorized, sys.stdin.buffer)
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError, zipfile.BadZipFile):
        result = {"ok": False}
    print(json.dumps(result, separators=(",", ":")), flush=True)

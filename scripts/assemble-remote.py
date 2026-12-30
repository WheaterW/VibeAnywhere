"""Assemble the remote bundle from locked dependencies and selected sources."""

import gzip
import json
from pathlib import Path
import shutil
import sys
import tarfile


WEB_FILES = (
    "server.py", "worker.py", "collaboration.py", "static/collaboration.js", "conversation.py", "agent_settings.py", "static/index.html", "static/style.css",
    "static/i18n.js", "static/delivery.js", "static/agent-controls.js", "static/side-chat.js", "static/app.js", "static/approval.js", "static/conversation.js", "static/file-actions.js",
    "static/files.js", "static/markdown-editor.js", "static/preview.js", "static/pdf-reader.js",
    "static/terminal-history.js", "static/trash.js", "static/va.png",
)
REMOTE_FILES = ("device.py", "android_release.py", "workspace_update.py", "bootstrap.py")
VENDOR_FILES = (
    "@xterm/xterm/lib/xterm.js", "@xterm/xterm/css/xterm.css",
    "@xterm/addon-fit/lib/addon-fit.js", "marked/lib/marked.umd.js",
    "dompurify/dist/purify.min.js", "katex/dist/katex.min.js", "katex/dist/katex.min.css",
)
DEPENDENCIES = Path("packaging/node_modules")


def copy_file(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)


def add_notices(destination):
    for meta in sorted(DEPENDENCIES.rglob("package.json")):
        relative = meta.parent.relative_to(DEPENDENCIES)
        # Only installed packages. Skip fixtures and examples shipped within them.
        parts = [part for part in relative.parts if not part.startswith("@")]
        if not parts or any(part != "node_modules" for part in parts[1::2]) or len(parts) % 2 != 1:
            continue
        package = json.loads(meta.read_text())
        notices = destination / relative
        notices.mkdir(parents=True, exist_ok=True)
        (notices / "package.json").write_text(
            json.dumps({key: package.get(key) for key in ("name", "version", "license")}, indent=2) + "\n"
        )
        for candidate in sorted(meta.parent.iterdir()):
            if candidate.is_file() and candidate.name.lower().startswith(("license", "licence", "notice", "copying")):
                copy_file(candidate, notices / candidate.name)


def archive_file_metadata(info):
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mtime = 0
    info.mode = 0o755 if info.isdir() else 0o644
    return info


def assemble(stage, version):
    bundle = stage / "bundle"
    for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"):
        copy_file(Path(name), bundle / name)
    for name in WEB_FILES:
        copy_file(Path("web") / name, bundle / name)
    copy_file(Path("packaging/update.json"), bundle / "update.json")
    for name in REMOTE_FILES:
        copy_file(Path("remote") / name, bundle / name)
    for name in VENDOR_FILES:
        copy_file(DEPENDENCIES / name, bundle / "node_modules" / name)
    fonts = DEPENDENCIES / "katex/dist/fonts"
    for source in sorted(fonts.glob("KaTeX_*")):
        if source.suffix in (".woff", ".woff2", ".ttf"):
            copy_file(source, bundle / "node_modules/katex/dist/fonts" / source.name)
    mermaid = (DEPENDENCIES / "mermaid/dist/mermaid.min.js").read_bytes()
    (bundle / "mermaid-12.4.1.min.js.gz").write_bytes(gzip.compress(mermaid, mtime=0))
    # aiohttp FileResponse negotiates .gz siblings without a runtime compression cost.
    assets = [bundle / name for name in WEB_FILES]
    assets.extend(bundle / "node_modules" / name for name in VENDOR_FILES)
    for asset in assets:
        if asset.suffix in (".html", ".css", ".js"):
            asset.with_name(asset.name + ".gz").write_bytes(gzip.compress(asset.read_bytes(), mtime=0))
    add_notices(bundle / "third-party/npm")
    for arch in ("aarch64", "x86_64", "portable"):
        wheels = sorted((stage / arch).glob("*.whl"))
        if not wheels:
            raise RuntimeError(f"Missing {arch} wheels")
        for wheel in wheels:
            destination = bundle / "wheelhouse" / wheel.name
            if destination.exists() and destination.read_bytes() != wheel.read_bytes():
                raise RuntimeError(f"Conflicting wheels named {wheel.name}")
            copy_file(wheel, destination)
    for lock in ("requirements.lock", "requirements-shared.lock", "requirements-310.lock", "installer.lock"):
        copy_file(Path("packaging") / lock, bundle / lock)
    manifest = {"version": version, "protocol": 1, "python": ">=3.10,<3.15", "architectures": ["aarch64", "x86_64"]}
    (bundle / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    with (stage / "server.tar.gz").open("wb") as output:
        with gzip.GzipFile(fileobj=output, filename="", mode="wb", mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w") as archive:
                for path in sorted(bundle.iterdir()):
                    archive.add(path, arcname=path.name, filter=archive_file_metadata)


if __name__ == "__main__":
    assemble(Path(sys.argv[1]), sys.argv[2])

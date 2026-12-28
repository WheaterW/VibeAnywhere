"""Create the offline-signed GitHub Releases update.json without publishing anything."""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import plistlib
import re
import subprocess
import tarfile
import tempfile
import xml.etree.ElementTree as ET
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "packaging/update.json"


def package(path, build):
    size = path.stat().st_size
    if not 0 < size <= (64 if path.suffix == ".apk" else 128) * 1024 * 1024:
        raise SystemExit(f"Unexpected release size: {path.name}")
    return {"build": int(build), "size": size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}


def workspace_assets(directory, folder):
    """Sign the Linux package separately before building the containing mobile apps."""
    version = json.loads((ROOT / "packaging/package.json").read_bytes())["version"]
    config = json.loads(CONFIG.read_bytes())
    if (directory / "bootstrap.py").read_bytes() != (ROOT / "remote/bootstrap.py").read_bytes():
        raise SystemExit("Unexpected workspace installer")
    with tarfile.open(directory / "server.tar.gz") as service:
        if json.load(service.extractfile("manifest.json"))["version"] != version:
            raise SystemExit("Workspace version mismatch")
    archive = folder / "workspace.zip"
    with zipfile.ZipFile(archive, "x") as bundle:
        for name in ("server.tar.gz", "bootstrap.py", "SHA256SUMS"):
            bundle.write(directory / name, f"remote-{version}/{name}")
    info = package(archive, plistlib.loads((ROOT / "mac/Info.plist").read_bytes())["CFBundleVersion"])
    if info["size"] > 32 * 1024**2:
        raise SystemExit("Workspace too large")
    payload = {"schema": 1, "repository": config["repository"], "version": version, "remote": info}
    return config, json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()


def read_metadata(folder):
    version = json.loads((ROOT / "packaging/package.json").read_bytes())["version"]
    if not re.fullmatch(r"\d{1,4}\.\d{1,4}\.\d{1,4}(-(?:beta|rc)\.[1-9]\d{0,8})?", version, flags=re.ASCII):
        raise SystemExit("Expected X.Y.Z, X.Y.Z-beta.N or X.Y.Z-rc.N")
    prefix = f"vibe-anywhere-{version}"
    mac = folder / f"{prefix}-macos-universal.zip"
    apk = folder / f"{prefix}-android.apk"
    config = CONFIG.read_bytes()
    with zipfile.ZipFile(mac) as app, zipfile.ZipFile(apk) as android:
        plist = plistlib.loads(app.read("Vibe Anywhere.app/Contents/Info.plist"))
        if (app.read("Vibe Anywhere.app/Contents/Resources/update.json") != config
                or android.read("assets/update.json") != config):
            raise SystemExit("Rebuild both clients with the same update settings")
        if plist["VibeClientVersion"] != version or plist["CFBundleIdentifier"] != "app.vibeanywhere.standalone.mac":
            raise SystemExit("Mac identity mismatch")
    tools = Path(os.environ["ANDROID_SDK_ROOT"]) / "build-tools/35.0.1"
    subprocess.run([tools / "apksigner", "verify", apk], check=True)
    info = subprocess.check_output([tools / "aapt2", "dump", "badging", apk], text=True).splitlines()[0]
    manifest = ET.parse(ROOT / "android/app/src/main/AndroidManifest.xml").getroot()
    code = manifest.get("{http://schemas.android.com/apk/res/android}versionCode")
    if not info.startswith(f"package: name='app.vibeanywhere.android' versionCode='{code}' versionName='{version}'"):
        raise SystemExit("Android identity mismatch")
    config = json.loads(config)
    payload = {"schema": 1, "repository": config["repository"], "version": version,
               "macos": package(mac, plist["CFBundleVersion"]), "android": package(apk, code)}
    remote = folder / f"{prefix}-remote.zip"
    with zipfile.ZipFile(remote) as service, zipfile.ZipFile(mac) as app:
        for name in ("bootstrap.py", "server.tar.gz"):
            if service.read(f"remote-{version}/{name}") != app.read(f"Vibe Anywhere.app/Contents/Resources/remote/{name}"):
                raise SystemExit(f"Remote and macOS bundle different {name}")
    payload["remote"] = package(remote, plist["CFBundleVersion"])
    if payload["remote"]["size"] > 32 * 1024**2:
        raise SystemExit("Remote package exceeds the mobile transfer limit")
    ipa = folder / f"vibe-anywhere-ios-{version}-unsigned.ipa"
    for app, root in [(apk, "assets/"), (ipa, "Payload/VibeAnywhere.app/")]:
        if app == ipa and not ipa.exists():
            continue
        with zipfile.ZipFile(app) as mobile:
            if not {root + "workspace.zip", root + "workspace.json"}.intersection(mobile.namelist()):
                continue
            # ZIP metadata can differ across build hosts. Compare the actual service files.
            with zipfile.ZipFile(io.BytesIO(mobile.read(root + "workspace.zip"))) as embedded, zipfile.ZipFile(remote) as service:
                for name in ("server.tar.gz", "bootstrap.py", "SHA256SUMS"):
                    path = f"remote-{version}/{name}"
                    if embedded.read(path) != service.read(path):
                        raise SystemExit(f"{app.name} and standalone workspace differ at {name}")
            mobile.getinfo(root + "workspace.json")
    windows = folder / f"{prefix}-windows-x64.zip"
    if windows.exists() or "-beta." not in version:
        source = (ROOT / "windows/ClientUpdates.cs").read_text(encoding="utf-8")
        build = re.search(r"const int Build\s*=\s*([1-9][0-9]*);", source)
        if not build or f'Key="{config["publicKey"]}"' not in source or f'Repo="{config["repository"]}"' not in source:
            raise SystemExit("Check Windows build number and update settings")
        with zipfile.ZipFile(windows) as win, zipfile.ZipFile(mac) as app:
            # Windows PowerShell Compress-Archive can use backslashes.
            entries = {name.replace("\\", "/"): name for name in win.namelist()}
            if len(entries) != len(win.namelist()):
                raise SystemExit("Ambiguous Windows archive paths")
            exe = win.read(entries["windows/VibeAnywhere.exe"])
            if not exe.startswith(b"MZ") or (version + "\0").encode("utf-16-le") not in exe:
                raise SystemExit("Windows identity mismatch")
            for name in ("bootstrap.py", "server.tar.gz"):
                if win.read(entries[f"windows/remote/{name}"]) != app.read(f"Vibe Anywhere.app/Contents/Resources/remote/{name}"):
                    raise SystemExit(f"Windows and macOS bundle different {name}")
        payload["windows"] = package(windows, build[1])
    return config, json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--key", type=Path, default=ROOT / ".signing/ota-ed25519.pem")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--verify", action="store_true", help="Verify against the pinned public key only")
    mode.add_argument("--workspace-from", type=Path, help="Prepare signed mobile assets from a verified Linux build")
    args = parser.parse_args()
    if args.workspace_from:
        config, payload = workspace_assets(args.workspace_from, args.folder)
        target = args.folder / "workspace.json"
    else:
        config, payload = read_metadata(args.folder)
        target = args.folder / "update.json"
    key = base64.b64decode(config["publicKey"], validate=True)
    if len(key) != 32:
        raise SystemExit("Invalid public key")
    with tempfile.TemporaryDirectory() as temp:
        msg, sig, pub = [Path(temp) / n for n in ("release", "signature", "public.der")]
        pub.write_bytes(bytes.fromhex("302a300506032b6570032100") + key)
        msg.write_bytes(payload)
        if args.verify:
            envelope = json.loads(target.read_bytes())
            if base64.b64decode(envelope["payload"], validate=True) != payload:
                raise SystemExit("Release files do not match update.json")
            sig.write_bytes(base64.b64decode(envelope["signature"], validate=True))
        else:
            if args.key.stat().st_mode & 0o077:
                raise SystemExit("Use private permissions (0600) for the release signing key")
            subprocess.run(["openssl", "pkeyutl", "-sign", "-rawin", "-inkey", args.key,
                            "-in", msg, "-out", sig], check=True)
        subprocess.run(["openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-keyform", "DER",
                        "-inkey", pub, "-in", msg, "-sigfile", sig], check=True)
        if not args.verify:
            envelope = {"payload": base64.b64encode(payload).decode(),
                        "signature": base64.b64encode(sig.read_bytes()).decode()}
            target.write_text(json.dumps(envelope, separators=(",", ":")) + "\n", encoding="ascii")
    print(target)


if __name__ == "__main__":
    main()

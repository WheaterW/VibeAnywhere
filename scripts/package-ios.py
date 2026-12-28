"""Build a device-only IPA for local signing. This never uploads or signs a build."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
PROJECT = ROOT / "ios/VibeAnywhere.xcodeproj"
APP = "VibeAnywhere.app"


def require(valid, message):
    if not valid:
        raise SystemExit(message)


def pins():
    lock = json.loads((ROOT / "ios/Package.resolved").read_text())["pins"]
    workspace = PROJECT / "project.xcworkspace/xcshareddata/swiftpm/Package.resolved"
    require(lock == json.loads(workspace.read_text())["pins"], "Swift package locks disagree")
    return lock


def build(derived):
    subprocess.run([
        "xcodebuild", "-project", str(PROJECT), "-scheme", "VibeAnywhere",
        "-configuration", "Release", "-sdk", "iphoneos", "-destination", "generic/platform=iOS",
        "-derivedDataPath", str(derived), "-jobs", "2", "-quiet", "-skipPackageUpdates",
        "-onlyUsePackageVersionsFromResolvedFile", "CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO",
        "DEVELOPMENT_TEAM=", "CODE_SIGN_IDENTITY=", "ARCHS=arm64", "ONLY_ACTIVE_ARCH=NO",
        "COMPILER_INDEX_STORE_ENABLE=NO", "DEBUG_INFORMATION_FORMAT=", "GCC_GENERATE_DEBUGGING_SYMBOLS=NO",
        "SWIFT_SERIALIZE_DEBUGGING_OPTIONS=NO", "ENABLE_DEBUG_DYLIB=NO",
        "SWIFT_COMPILATION_MODE=wholemodule", "SWIFT_OPTIMIZATION_LEVEL=-Osize", "build",
    ], cwd=ROOT, check=True)
    return derived / "Build/Products/Release-iphoneos" / APP


def licenses(derived, app, packages):
    legal = app / "Legal"
    legal.mkdir()
    for name in ("LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"):
        shutil.copyfile(ROOT / name, legal / name)
    shutil.copyfile(ROOT / "ios/Package.resolved", legal / "Package.resolved")
    for pin in packages:
        name = pin["identity"]
        require(re.fullmatch(r"swift-[a-z0-9-]+", name), "Unexpected Swift package name")
        checkout = derived / "SourcePackages/checkouts" / name
        revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=checkout, text=True).strip()
        require(revision == pin["state"]["revision"], f"Unexpected checkout for {name}")
        require((checkout / "LICENSE.txt").is_file(), f"No license for {name}")
        for src in checkout.rglob("*"):
            if src.is_file() and src.name.lower().startswith(("license", "notice", "copying")):
                require(not src.is_symlink(), f"Unexpected symlink: {src}")
                dest = legal / name / src.relative_to(checkout)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, dest)


def check_app(app):
    info = plistlib.loads((app / "Info.plist").read_bytes())
    require(info.get("CFBundleDisplayName") == "Anywhere", "Unexpected iOS display name")
    require(info["CFBundleIdentifier"] == "app.vibeanywhere.ios", "Unexpected bundle identifier")
    require(info["CFBundleSupportedPlatforms"] == ["iPhoneOS"] and sorted(info["UIDeviceFamily"]) == [1, 2],
            "Expected an iPhone and iPad device build")
    require(info["MinimumOSVersion"] == "17.0", "Review minimum OS and update the guides")
    require(info.get("NSCameraUsageDescription") and info.get("NSLocalNetworkUsageDescription"),
            "Missing pairing permission descriptions")
    for name in ("Assets.car", "WorkspaceBridge.js", "zh-Hans.lproj/Localizable.strings", "VAMark.png"):
        require((app / name).is_file(), f"Missing resource: {name}")
    exe = app / info["CFBundleExecutable"]
    subprocess.run(["xcrun", "lipo", str(exe), "-verify_arch", "arm64"], check=True)
    metadata = subprocess.check_output(["xcrun", "vtool", "-show-build", str(exe)], text=True)
    require(re.search(r"platform\s+IOS\b", metadata), "Expected iOS device executable")
    commands = subprocess.check_output(["xcrun", "otool", "-l", str(exe)], text=True)
    require("LC_CODE_SIGNATURE" not in commands, "Expected unsigned executable")
    version, build_number = info["CFBundleShortVersionString"], info["CFBundleVersion"]
    require(re.fullmatch(r"\d+\.\d+\.\d+", version) and re.fullmatch(r"[1-9]\d*", build_number),
            "Expected a numeric version and positive build number")
    workspace = json.loads((ROOT / "packaging/package.json").read_bytes())["version"]
    require(re.fullmatch(re.escape(version) + r"(-(?:beta|rc)\.[1-9][0-9]{0,8})?", workspace), "iOS and workspace versions disagree")
    return f"ios-v{workspace}"


def write_ipa(app, dest):
    with zipfile.ZipFile(dest, "x", zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for file in sorted(app.rglob("*")):
            require(not file.is_symlink(), f"Unexpected symlink: {file}")
            if not file.is_file():
                continue
            path = file.relative_to(app)
            require(not {"_CodeSignature", "SC_Info", "xcuserdata", ".DS_Store", ".git"} & set(path.parts)
                    and file.suffix not in (".mobileprovision", ".p12", ".key", ".pem", ".p8", ".xcuserstate"),
                    f"Unexpected release file: {path}")
            data = file.read_bytes()
            require(not re.search(rb"/Users/[^/]+/|-----BEGIN [A-Z ]*PRIVATE KEY-----", data),
                    f"Check private material in {path}")
            bundle.write(file, f"Payload/{APP}/{path}")
    with zipfile.ZipFile(dest) as bundle:
        require(bundle.testzip() is None, "IPA integrity check failed")
        main = bundle.getinfo(f"Payload/{APP}/VibeAnywhere")
        require((main.external_attr >> 16) & 0o111, "Lost executable permissions")


def package(derived, scratch):
    packages = pins()
    app = build(derived)
    tag = check_app(app)
    if os.environ.get("GITHUB_REF_TYPE") == "tag":
        require(os.environ.get("GITHUB_REF_NAME") in (tag, tag.removeprefix("ios-")), f"Expected tag {tag}")
    output = ROOT / "dist" / tag
    require(not output.exists(), f"{output} already exists. Move it aside or increment the build number.")
    stage = scratch / "artifacts"
    stage.mkdir()
    copy = shutil.copytree(app, scratch / APP, symlinks=True)
    # Keep Apple's numeric marketing version and show the exact prerelease in About.
    plist = copy / "Info.plist"
    info = plistlib.loads(plist.read_bytes())
    info["VibeClientVersion"] = tag.removeprefix("ios-v")
    for resource in ("package.json", "update.json"):
        require((copy / resource).read_bytes() == (ROOT / "packaging" / resource).read_bytes(),
                f"Unexpected mobile update configuration in {resource}")
    plist.write_bytes(plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
    licenses(derived, copy, packages)
    if key := os.environ.get("VIBE_IOS_WORKSPACE_KEY"):
        remote = Path(os.environ["VIBE_REMOTE_OUTPUT"]).resolve()
        subprocess.run(["shasum", "-a", "256", "-c", "SHA256SUMS"], cwd=remote, check=True)
        subprocess.run([sys.executable, str(ROOT / "scripts/sign-update.py"), str(copy),
                        "--workspace-from", str(remote), "--key", key], check=True)
    ipa = stage / f"vibe-anywhere-{tag.replace('ios-v', 'ios-')}-unsigned.ipa"
    write_ipa(copy, ipa)
    digest = hashlib.sha256(ipa.read_bytes()).hexdigest()
    (stage / "SHA256SUMS").write_text(f"{digest}  {ipa.name}\n", encoding="utf-8")
    stage.rename(output)
    print(f"Local unsigned IPA for {tag}: {output / ipa.name}\nSHA-256: {digest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--derived-data", type=Path, help="Reuse a dedicated Xcode build directory")
    args = parser.parse_args()
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".ipa-", dir=dist) as work:
        scratch = Path(work)
        package(args.derived_data.resolve() if args.derived_data else scratch / "DD", scratch)

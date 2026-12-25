"""Check documentation offline and optionally export a version's GitHub release notes."""
import argparse
import json
import plistlib
import re
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return (ROOT / path).read_text(encoding="utf-8")


def anchors(text):
    names = set(re.findall(r'<a (?:name|id)="([^"]+)"', text))
    for heading in re.findall(r"^#{1,6} (.+)$", text, re.M):
        names.add(re.sub(r"[^\w -]", "", heading.lower()).replace(" ", "-"))
    return names


def local_links(path, text):
    for link in re.findall(r"\]\(([^()\s]*)\)", text):
        if link.startswith(("https://", "http://", "mailto:")):
            continue
        name, _, fragment = link.partition("#")
        target = (ROOT / path).parent / name if name else ROOT / path
        target = target.resolve()
        if not target.is_relative_to(ROOT) or not target.exists():
            raise SystemExit(f"{path}: missing local target {link}")
        if fragment and fragment not in anchors(read(target)):
            raise SystemExit(f"{path}: missing section {link}")
        yield target


def check_versions():
    expected = json.loads(read("packaging/package.json"))["version"]
    lock = json.loads(read("packaging/package-lock.json"))
    android = ET.fromstring(read("android/app/src/main/AndroidManifest.xml"))
    heading = re.search(r"^#{2,3} (\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)(?:\s|$)", read("CHANGELOG.md"), re.M)
    versions = {
        "package-lock.json": lock["version"],
        "package-lock.json root package": lock["packages"][""]["version"],
        "mac/Info.plist": plistlib.loads((ROOT / "mac/Info.plist").read_bytes())["VibeClientVersion"],
        "AndroidManifest.xml": android.get("{http://schemas.android.com/apk/res/android}versionName"),
        "latest CHANGELOG.md version": heading[1] if heading else None,
    }
    for path, actual in versions.items():
        if actual != expected:
            raise SystemExit(f"{path}: expected {expected} from packaging/package.json, got {actual!r}")


def changelog_entries():
    sections = re.split(r"^## (.+)$", read("CHANGELOG.md"), flags=re.M)
    entries = {}
    for heading, body in zip(sections[1::2], sections[2::2]):
        version = heading.split()[0]
        if not version[0].isdigit() or "(local development)" in heading:
            continue
        if version in entries or not body.strip():
            raise SystemExit(f"CHANGELOG.md: duplicate or empty entry for {version}")
        entries[version] = body.strip()
    return entries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-notes", metavar="VERSION", help="print one public version as Markdown")
    args = parser.parse_args()
    check_versions()
    entries = changelog_entries()
    pairs = [(f"{name}.md", f"{name}.en.md") for name in (
        "README", "mac/RELEASE", "windows/README", "ios/README",
    )]
    names = {p.name for language in ("en", "zh-CN") for p in (ROOT / "docs" / language).glob("*.md")}
    pairs.extend((f"docs/zh-CN/{name}", f"docs/en/{name}") for name in sorted(names))
    english = ["CONTRIBUTING.md", "SECURITY.md", "THIRD-PARTY-NOTICES.md", "CHANGELOG.md"]
    english.extend(str(p.relative_to(ROOT)) for p in sorted((ROOT / ".github").rglob("*.md")))
    links = 0
    for path in english:
        text = read(path)
        if re.search(r"[\u3400-\u9fff]", text):
            raise SystemExit(f"{path}: project policies and templates should be in English")
        links += len(list(local_links(path, text)))
    for zh, en in pairs:
        snippets = []
        for path, other in ((zh, en), (en, zh)):
            text = read(path)
            snippets.append(re.findall(r"^ *```bash\n(.*?)^ *```", text, re.M | re.S))
            targets = list(local_links(path, text))
            links += len(targets)
            if ROOT / other not in targets:
                raise SystemExit(f"{path}: no language switch to {other}")
        if snippets[0] != snippets[1]:
            raise SystemExit(f"Shell examples differ between {zh} and {en}")
    if args.release_notes is not None:
        version = args.release_notes.removeprefix("v")
        if version not in entries:
            raise SystemExit(f"CHANGELOG.md: missing public release notes for {version}")
        repository = json.loads(read("packaging/update.json"))["repository"]
        base = f"https://github.com/{repository}/blob/v{version}/"
        # Relative guide links in the repository need a tag-specific URL on the Releases page.
        print(re.sub(r"\]\((?![a-zA-Z]+:|/|#)", "](" + base, entries[version]))
    else:
        print(f"Verified {len(pairs)} guide pairs, {len(english)} English files, and {links} local links.")


if __name__ == "__main__":
    main()

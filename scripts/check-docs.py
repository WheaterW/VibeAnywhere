"""Check bilingual guides, English project files, and local Markdown links offline."""
import re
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


def main():
    pairs = [(f"{name}.md", f"{name}.en.md") for name in (
        "README", "mac/RELEASE", "windows/README",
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
    print(f"Verified {len(pairs)} guide pairs, {len(english)} English files, and {links} local links.")


if __name__ == "__main__":
    main()

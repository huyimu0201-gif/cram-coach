"""Read only the release surface. Never include matched values in diagnostics."""

import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
IMAGES = (
    "cover-cs cover-humanities cover-sprint cover-stem hero-dark hero-light "
    "mascot-alert mascot-cheer mascot-focus mascot-thinking mascot-welcome"
).split()
EXTRA_WEBP = re.compile(r"(?:lens|badge|cover|onboarding|empty|ambient)-[\w-]+\.webp")
RULES = {
    "personal_path": re.compile(
        rb"(?i)(?:[a-z]:[/\\]+(?:users|documents and settings)[/\\]+|/(?:home|Users)/)[^/\\\s<>$\"']+[/\\]"
    ),
    "private_identifier": re.compile(
        r"(?i)(?:\b(?:student[_ -]?id|private[_ -]?id|学号)\s*[:=]\s*[\"']?[a-z]*\d{6,}|[\w.+-]+@(?:qq|163|126|gmail|outlook|hotmail)\.com\b)".encode()
    ),
    "suspected_key": re.compile(
        rb"(?:\bsk-(?:proj-)?[a-zA-Z0-9_-]{20,}|AIza[\w-]{35}|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[\w]{40,}|AKIA[A-Z0-9]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|(?i:api[_-]?key|access[_-]?token)\s*[\"']?\s*[:=]\s*[\"'][\w.-]{24,}[\"'])"
    ),
    "external_cdn": re.compile(
        rb"""(?ix)(?:https?:)?//(?:[\w.-]*\bcdn[\w.-]*|unpkg\.com|esm\.sh|fonts\.googleapis\.com|fonts\.gstatic\.com|ajax\.googleapis\.com|use\.fontawesome\.com|[\w.-]*\.jsdelivr\.net)/|(?:<(?:script|link|img)\b[^>]{0,500}?\b(?:src|href)\s*=\s*|(?:url\(|@import)\s*)["']?(?:https?:)?//"""
    ),
}


def _reject_constant(_):
    raise ValueError("Invalid JSON number")


def _check_manifests(root, issues):
    public = root / "web/public"
    index = public / "assets/asset-manifest.json"
    if index.exists():
        try:
            json.loads(index.read_text("utf8"), parse_constant=_reject_constant)
        except (ValueError, OSError):
            issues.append(("web/public/assets/asset-manifest.json", "invalid JSON"))
    try:
        manifest = json.loads(
            (public / "manifest.webmanifest").read_text("utf8"),
            parse_constant=_reject_constant,
        )
        icons = {icon["src"] for icon in manifest["icons"]}
        if (
            manifest["display"] != "standalone"
            or manifest["theme_color"] != "#090b10"
            or manifest["background_color"] != "#090b10"
            or "/favicon.ico" not in icons
            or not any(
                f"/assets/{name}.webp" in icons
                for name in IMAGES
                if name.startswith("mascot-")
            )
        ):
            raise ValueError
    except (KeyError, TypeError, ValueError, OSError):
        issues.append(
            ("web/public/manifest.webmanifest", "missing or invalid PWA manifest")
        )
    if not (public / "sw.js").is_file() or not (public / "sw.js").stat().st_size:
        issues.append(("web/public/sw.js", "missing service worker"))
    html = root / "web/index.html"
    if not html.is_file() or not re.search(
        r"""<link\b(?=[^>]*\brel=["']manifest["'])(?=[^>]*\bhref=["']/manifest\.webmanifest["'])""",
        html.read_text("utf8"),
        re.I,
    ):
        issues.append(("web/index.html", "missing manifest link"))


def audit(root=ROOT):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=root)

    tracked = {Path(s.decode()) for s in git("ls-files", "-z").split(b"\0") if s}
    paths = tracked.copy()
    for directory in (
        "docs",
        "cram_coach/static",
        "cram_coach",
        "tests",
        "skills/cram-coach",
        "web/public",
        "web/src",
        "scripts",
        "packaging",
    ):
        for path in (root / directory).rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts:
                paths.add(path.relative_to(root))
    for name in ("API_V5_CONTRACT.md", "web/index.html"):
        if (root / name).is_file():
            paths.add(Path(name))
    issues = []
    for rel in sorted(paths):
        path = root / rel
        if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
            issues.append((str(rel), "unsafe link"))
            continue
        raw = path.read_bytes() if path.is_file() else git("show", ":" + rel.as_posix())
        for label, rule in RULES.items():
            if rule.search(raw):
                issues.append((rel.as_posix(), label))
    public = root / "web/public"
    assets = public / "assets"
    expected = {f"{name}.webp" for name in IMAGES}
    actual = {p.name for p in assets.glob("*.webp")}
    for name in sorted(actual - expected):
        if not EXTRA_WEBP.fullmatch(name):
            issues.append((f"web/public/assets/{name}", "unexpected WebP name"))
    _check_manifests(root, issues)
    for path in [assets / f for f in sorted(expected | actual)] + [
        root / "docs/assets/github-hero.webp",
        public / "favicon.ico",
    ]:
        raw = path.read_bytes() if path.is_file() else b""
        valid = (
            raw.startswith(b"RIFF")
            and raw[8:12] == b"WEBP"
            and int.from_bytes(raw[4:8], "little") + 8 == len(raw)
            and len(raw) > 20
        )
        if path.suffix == ".ico":
            valid = (
                raw.startswith(b"\0\0\1\0")
                and len(raw) > 22
                and int.from_bytes(raw[4:6], "little") > 0
            )
        if not valid:
            issues.append(
                (path.relative_to(root).as_posix(), "missing or invalid asset")
            )
    chunks = list((root / "cram_coach/static/assets").glob("*.js"))
    if not chunks:
        issues.append(("static/assets", "missing JS chunks"))
    largest = max(chunks, key=lambda p: p.stat().st_size, default=None)
    if largest and largest.stat().st_size >= 450_000:
        issues.append((largest.name, "JS chunk must be smaller than 450 KB"))
    return dict(
        scanned=len(paths),
        tracked=len(tracked),
        webp=len(actual),
        issues=issues,
        largest_js=largest.name if largest else None,
        bytes=largest.stat().st_size if largest else 0,
    )


def test_release_chunks():
    report = audit()
    assert not report["issues"], report
    assert report["largest_js"] and report["bytes"] < 450_000, report


if __name__ == "__main__":
    report = audit()
    print(json.dumps(report, indent=2))
    sys.exit(int(bool(report["issues"])))

import json
from hashlib import sha256
from pathlib import Path
from runpy import run_path

from PIL import Image
import pytest

from audit_release import IMAGES, audit


def _image(path, size=(32, 32)):
    Image.new("RGBA", size, (34, 67, 120, 160)).save(path, "WEBP")
    return path.read_bytes()


def test_optimize_assets(tmp_path):
    optimize = run_path(
        str(Path(__file__).parents[1] / "scripts/optimize_web_assets.py")
    )["optimize"]
    assets = tmp_path / "web/public/assets"
    assets.mkdir(parents=True)
    masters = tmp_path / "build/assets-2k-masters"
    docs = tmp_path / "docs/assets/github-hero.webp"
    docs.parent.mkdir(parents=True)
    original = _image(docs, (2048, 1024))
    targets = {
        "lens-atlas": (512, 512),
        "badge-atlas": (512, 512),
        "cover-atlas": (1280, 640),
        "onboarding-atlas": (1280, 640),
        "empty-atlas": (1280, 640),
    }
    untouched = ["hero-dark", "ambient-aurora-mesh", "mascot-focus"]
    for stem in [*targets, *untouched]:
        (assets / f"{stem}.webp").write_bytes(original)
    small = _image(assets / "cover-small.webp")
    entries = optimize(tmp_path)
    assert len(entries) == 9
    for stem, size in targets.items():
        name = f"{stem}.webp"
        with Image.open(assets / name) as image:
            assert image.size == size and image.format == "WEBP"
            assert image.mode == "RGBA"
        data = (assets / name).read_bytes()
        assert (masters / name).read_bytes() == original
        assert entries[name] == dict(
            width=size[0],
            height=size[1],
            bytes=len(data),
            sha256=sha256(data).hexdigest(),
        )
    assert len(list(masters.iterdir())) == len(targets)
    assert all((assets / f"{stem}.webp").read_bytes() == original for stem in untouched)
    assert docs.read_bytes() == original
    assert (assets / "cover-small.webp").read_bytes() == small
    manifest = assets / "asset-manifest.json"
    assert json.loads(manifest.read_bytes()) == entries
    before = {p.name: p.stat().st_mtime_ns for p in assets.iterdir()}
    assert optimize(tmp_path) == entries
    assert before == {p.name: p.stat().st_mtime_ns for p in assets.iterdir()}
    replacement = _image(assets / "cover-atlas.webp", (1024, 2048))
    optimize(tmp_path)
    assert json.loads(manifest.read_bytes())["cover-atlas.webp"]["height"] == 1280
    assert (masters / "cover-atlas.webp").read_bytes() == original
    assert next(masters.glob("cover-atlas-*.webp")).read_bytes() == replacement


@pytest.fixture
def release(tmp_path, monkeypatch):
    monkeypatch.setattr("audit_release.subprocess.check_output", lambda *a, **kw: b"")
    public = tmp_path / "web/public"
    assets = public / "assets"
    assets.mkdir(parents=True)
    docs = tmp_path / "docs/assets"
    docs.mkdir(parents=True)
    _image(docs / "github-hero.webp")
    for stem in IMAGES:
        _image(assets / f"{stem}.webp")
    for prefix in ("lens", "badge", "cover", "onboarding", "empty", "ambient"):
        _image(assets / f"{prefix}-atlas.webp")
    (assets / "asset-manifest.json").write_text("{}")
    Image.new("RGB", (32, 32)).save(public / "favicon.ico")
    (public / "manifest.webmanifest").write_text(
        json.dumps(
            {
                "theme_color": "#090b10",
                "background_color": "#090b10",
                "display": "standalone",
                "icons": [
                    {"src": "/favicon.ico"},
                    {"src": "/assets/mascot-focus.webp"},
                ],
            }
        )
    )
    (public / "sw.js").write_text("// Atlas")
    (public.parent / "index.html").write_text(
        '<link rel="manifest" href="/manifest.webmanifest">'
    )
    chunks = tmp_path / "cram_coach/static/assets"
    chunks.mkdir(parents=True)
    (chunks / "atlas.js").write_bytes(b" " * 449999)
    return tmp_path


def test_release_inventory(release):
    report = audit(release)
    assert report["webp"] == 17 and report["issues"] == []
    assets = release / "web/public/assets"
    (assets / "asset-manifest.json").unlink()
    assert not audit(release)["issues"]
    (assets / "hero-dark.webp").unlink()
    _image(assets / "unlisted.webp")
    (assets / "lens-atlas.webp").write_bytes(b"RIFF" + bytes(4) + b"WEBP" + bytes(20))
    (assets / "asset-manifest.json").write_text("[NaN]")
    (assets.parent / "manifest.webmanifest").write_text("{}")
    (release / "cram_coach/static/assets/atlas.js").write_bytes(b" " * 450000)
    (assets.parent / "sw.js").write_bytes(b"student_id=" + b"12345678")
    assert {name for name, issue in audit(release)["issues"]} == {
        "web/public/assets/hero-dark.webp",
        "web/public/assets/unlisted.webp",
        "web/public/assets/lens-atlas.webp",
        "web/public/assets/asset-manifest.json",
        "web/public/manifest.webmanifest",
        "atlas.js",
        "web/public/sw.js",
    }

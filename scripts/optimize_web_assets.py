"""Resize public WebPs in place after backing up their original encoded bytes."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]


def _publish(path: Path, data: bytes) -> None:
    stream = NamedTemporaryFile(dir=path.parent, delete=False)
    temp = Path(stream.name)
    try:
        with stream:
            stream.write(data)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _resize(name: str, image: Image.Image) -> Image.Image | None:
    if name.startswith(("lens-", "badge-")) and image.size != (512, 512):
        return ImageOps.pad(
            image.convert("RGBA"),
            (512, 512),
            method=Image.Resampling.LANCZOS,
            color=(0, 0, 0, 0),
        )
    if name.startswith(("cover-", "onboarding-", "empty-")) and max(image.size) > 1280:
        return ImageOps.contain(image, (1280, 1280), Image.Resampling.LANCZOS)
    return None


def optimize(root: Path = ROOT) -> dict:
    assets = root / "web/public/assets"
    masters = root / "build/assets-2k-masters"
    entries = {}
    for path in sorted(assets.glob("*.webp")):
        if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()):
            raise ValueError("Refusing linked asset")
        data = path.read_bytes()
        with Image.open(BytesIO(data), formats=["WEBP"]) as image:
            width, height = image.size
            resized = _resize(path.name, image)
            if resized is not None:
                if image.is_animated:
                    raise ValueError(f"Cannot resize animated WebP: {path.name}")
                encoded = BytesIO()
                resized.save(encoded, "WEBP", quality=90, method=6)
                masters.mkdir(parents=True, exist_ok=True)
                master = masters / path.name
                if master.exists() and master.read_bytes() != data:
                    master = masters / f"{path.stem}-{sha256(data).hexdigest()}.webp"
                if not master.exists():
                    _publish(master, data)
                if master.read_bytes() != data or path.read_bytes() != data:
                    raise RuntimeError(f"Source or backup changed: {path.name}")
                data = encoded.getvalue()
                width, height = resized.size
                _publish(path, data)
        entries[path.name] = {
            "width": width,
            "height": height,
            "bytes": len(data),
            "sha256": sha256(data).hexdigest(),
        }
    manifest = assets / "asset-manifest.json"
    payload = (json.dumps(entries, indent=2) + "\n").encode()
    if not manifest.exists() or manifest.read_bytes() != payload:
        _publish(manifest, payload)
    return entries


if __name__ == "__main__":
    print(f"Indexed {len(optimize())} WebP assets")

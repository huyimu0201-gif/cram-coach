"""Local asset allowlist and demonstration lesson."""

from threading import Thread
from urllib.request import urlopen
from urllib.error import HTTPError
from pathlib import Path
import re

import pytest
from cram_coach.web import server, STATIC
from cram_coach.service import handle


def test_katex_assets(tmp_path):
    with server(tmp_path, 0) as app:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        base = f"http://127.0.0.1:{app.server_port}/"
        prefix = "vendor/katex/"
        try:
            with urlopen(base) as home:
                csp = home.headers["Content-Security-Policy"]
                assert "default-src 'self'" in csp and "unsafe-" not in csp
                html = home.read().decode()
                assert "https://" not in html
                for item in re.findall(r'(?:href|src)="(/[^"]+)"', html):
                    with urlopen(base + item[1:]) as asset:
                        assert asset.read()
            with urlopen(base + prefix + "katex.min.css") as css:
                fonts = set(re.findall(r"url\(([^)]+)\)", css.read().decode()))
            assert len(fonts) == 20
            for f in fonts:
                assert f.endswith(".woff2")
                with urlopen(base + prefix + f) as font:
                    assert font.headers.get_content_type() == "font/woff2"
                    assert font.read(4) == b"wOF2"
            for name in (
                "../db.py",
                "vendor/katex/../../app.js",
                "vendor/katex/LICENSE",
                "vendor/katex/%2e%2e/app.js",
                "vendor/katex/fonts/../../db.py",
                r"vendor\katex\katex.min.js",
            ):
                with pytest.raises(HTTPError) as ex:
                    urlopen(base + name)
                assert ex.value.code == 404
        finally:
            app.shutdown()
            worker.join()
    md = (Path(STATIC) / "markdown.js").read_text("utf8")
    assert re.search(r"trust:\s*false", md) and "innerHTML" not in md


def test_demo_lesson(tmp_path):
    handle(tmp_path, "demo")
    lessons = handle(tmp_path, "outline", "Orbit")["concepts"]
    lesson = next(x for x in lessons if x["has_card"])
    data = handle(tmp_path, "concept", "Orbit", id=lesson["id"])
    assert data["card"]["checks"][0]["hint"]
    assert "(questions.md p.5)" in data["card"]["definition"]
    assert "$$" in data["card"]["reasoning"]

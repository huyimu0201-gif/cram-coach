from cram_coach.service import handle
from cram_coach.providers import fence
from pathlib import Path


def test_demo(tmp_path):
    out = handle(tmp_path, "demo")
    assert out["Orbit"]["questions"] == 3
    assert out["Harbor"]["questions"] == 0
    assert out["Harbor"]["ocr"] >= 1
    assert out["ledger"]["duplicates"] == 1
    assert {"fragment", "encrypted", "damaged", "oversize", "blocked"} <= handle(
        tmp_path, "info", "Orbit"
    )["issues"].keys()
    assert handle(tmp_path, "next", "Orbit")["stem"] == "3 × 4 = ?"
    h = handle(tmp_path, "next", "Harbor")
    assert h["sprint"] and h["label"] == "⚠️ AI-generated"
    assert handle(tmp_path, "demo")["Orbit"]["existing"]
    assert fence(
        {
            "note": (
                Path(__file__).parents[1] / "cram_coach/demo/Harbor/margin.md"
            ).read_text("utf8")
        }
    )[1]

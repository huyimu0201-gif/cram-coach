from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from .ingest import ingest


def demo(db):
    base = Path(__file__).parent / "demo"
    result = {}
    for name, template, days in [
        ("Orbit", "stem_formula", 7),
        ("Harbor", "domain_anchor", 1),
    ]:
        added = db.execute(
            "INSERT OR IGNORE INTO courses(name,template,exam,mode,weights) VALUES (?,?,?,?,?)",
            (
                name,
                template,
                (date.today() + timedelta(days=days)).isoformat(),
                "closed" if days > 1 else "open",
                "70%",
            ),
        ).rowcount
        if not added:
            result[name] = {"existing": True}
            continue
        result[name] = ingest(db, base / name, name)
    if not result["Orbit"].get("existing"):
        with TemporaryDirectory() as folder:
            temp = Path(folder)
            (temp / "copy.md").write_bytes(
                (base / "Orbit" / "questions.md").read_bytes()
            )
            (temp / "tiny.log").write_text("short", encoding="utf8")
            (temp / "locked.pdf").write_bytes(b"%PDF-1.7 /Encrypt")
            (temp / "broken.pdf").write_bytes(b"%PDF-1.7")
            (temp / "skip.iso").touch()
            with (temp / "large.dat").open("wb") as f:
                f.truncate(51 * 1024**2)
            result["ledger"] = ingest(db, temp, "Orbit")
    return result

"""The semester preview and the actual reader share the same metadata policy."""

from contextlib import closing
from pathlib import Path

import pytest

from cram_coach import db, documents, ingest, service


def _fixture(tmp_path):
    root = tmp_path / "semester"
    course = root / "Cirrus"
    course.mkdir(parents=True)
    return root, course, tmp_path / "study"


def test_preview_is_metadata_only_and_skips_noise_before_progress(
    tmp_path, monkeypatch
):
    root, course, data = _fixture(tmp_path)
    for folder in ("_ops", "备份", ".hidden"):
        (root / folder).mkdir()
        (root / folder / "leaf.md").write_text("Sample")
    roles = {
        "讲义": "lecture",
        "题库": "question_bank",
        "复习资料": "review",
        "实训案例/Unit1": "lab",
    }
    for number, folder in enumerate(roles):
        (course / folder).mkdir(parents=True)
        (course / folder / f"unit{number}.md").write_text(f"Unit {number}")
    noise = "VMDK vmem vmsn E01 e02 apk dex smali so exe DLL pyc class".split()
    for ext in noise:
        (course / f"sample.{ext}").touch()
    ignored = ["node_modules", ".git", ".venv", "__pycache__", "smali_classes2"]
    for folder in ignored:
        (course / folder).mkdir()
        (course / folder / "ignored.md").write_text("Not study material")
    with (course / "package.vmem").open("wb") as stream:
        stream.truncate(64 * 1024**2)
    expected = len(noise) + len(ignored) + 1
    scan = ingest.os.scandir

    def checked_scan(path):
        assert Path(path).name not in ignored
        return scan(path)

    with monkeypatch.context() as patch:
        patch.setattr(ingest.os, "scandir", checked_scan)
        patch.setattr(Path, "open", lambda *a, **kw: pytest.fail("Opened a document"))
        preview = service.handle(data, "ingest_preview", path=str(root))
    assert not data.exists() and str(tmp_path) not in str(preview)
    assert preview["skipped_noise"] == expected
    assert preview["oversize"] == 0
    assert preview["documents"] == len(roles) + 3
    selected = [item for item in preview["courses"] if item["selected"]]
    assert len(selected) == 1 and selected[0]["course"] == course.name
    assert {r["name"]: r["role"] for r in selected[0]["roles"]} == roles
    assert all(r["documents"] == 1 for r in selected[0]["roles"])
    assert ingest.ingest_preview(data, root, safe=True)["documents"] == 1
    assert ingest.ingest_preview(data, course / "node_modules")["skipped_noise"] == 1
    progress = []
    with closing(db.connect(data)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES('Cirrus')")
        stats = ingest.ingest(
            conn, course, "Cirrus", progress=lambda *args: progress.append(args[-1])
        )
        assert stats["files"] == len(roles)
        assert stats["skipped_noise"] == stats["blocked"] == expected
        assert sorted(progress) == [f"unit{i}.md" for i in range(len(roles))]
        assert ingest.ingest(conn, course, "Cirrus")["unchanged"] == len(roles)
        assert (
            conn.execute(
                "SELECT count(*) FROM issues WHERE reason='blocked'"
            ).fetchone()[0]
            == expected
        )


def test_snippets_are_literal_not_question_banks_or_programs(tmp_path, monkeypatch):
    root, course, data = _fixture(tmp_path)
    bank = course / "questions"
    bank.mkdir()
    samples = {
        "sample.http": "GET /guide HTTP/1.1\nHost: example.invalid",
        "sample.log": "INFO response=200",
        "sample.sql": "SELECT 'Q: example';",
        "sample.sh": "printf 'sample output'",
        "sample.py": "    print('sample')\n# Q: Example\n# Answer: literal",
        "sample.c": "int main(void) { return 0; }",
    }
    for name, text in samples.items():
        (bank / name).write_text(text, encoding="utf-8")
    assert ingest.ingest_preview(data, root, safe=True)["documents"] == 0
    monkeypatch.setattr(
        documents.subprocess, "run", lambda *a, **kw: pytest.fail("Ran a snippet")
    )
    with closing(db.connect(data)) as conn, conn:
        conn.execute(
            "INSERT INTO courses(name,template) VALUES('Cirrus','cybersec_ops')"
        )
        stats = ingest.ingest(conn, course, "Cirrus")
        assert stats["questions"] == 0 and stats["files"] == len(samples)
        assert dict(conn.execute("SELECT filename, body FROM pages")) == samples


def test_fenced_code_preserves_layout_and_never_creates_hidden_answers(tmp_path):
    _, course, data = _fixture(tmp_path)
    sample = (
        "```http\nGET /guide HTTP/1.1\nHost: example.invalid\n\n```\n"
        "```python\nif ready:\n    value = 2 ** 3\n```\n"
        "~~~text\nQ: literal\nAnswer: literal\n| Question | Answer |\n| p | q |\n~~~"
    )
    (course / "questions.md").write_text(
        f"Q: Read the text.\n{sample}\nAnswer: hidden answer\nAnalysis: hidden hint\n"
        "Q: Incomplete block.\n```log\nINFO marker\nAnswer: hidden key",
        encoding="utf-8",
    )
    with closing(db.connect(data)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES('Cirrus')")
        assert ingest.ingest(conn, course, "Cirrus")["questions"] == 2
        first, second = conn.execute("SELECT stem,answer FROM questions ORDER BY id")
        stem, answer = first
        assert stem == "Read the text.\n" + sample and answer == "hidden answer"
        assert second["answer"] == "hidden key"
        body = conn.execute("SELECT body FROM pages").fetchone()[0]
        assert sample in body and "hidden" not in body


def test_large_source_snippets_split_between_lines_without_executing():
    contents = "    value = 2 ** 3\n" * 470
    pages = ingest.decode(contents.encode("utf-8"), ".py")
    assert len(pages) > 1 and "".join(pages) == contents
    assert all(part.endswith("\n") and len(part) <= 6000 for part in pages)


@pytest.mark.parametrize("ext,tool", [(".doc", "antiword"), (".ppt", "catppt")])
def test_legacy_converter_is_optional_and_reads_a_copy(
    tmp_path, monkeypatch, ext, tool
):
    _, course, data = _fixture(tmp_path)
    blob = ingest.OLE + b"sample"
    original = course / ("old" + ext)
    original.write_bytes(blob)
    trusted = tmp_path / "tools" / (tool + ".exe")
    monkeypatch.setattr(documents.shutil, "which", lambda name: None)
    with closing(db.connect(data)) as conn, conn:
        conn.execute("INSERT INTO courses(name) VALUES('Cirrus')")
        result = ingest.ingest(conn, course, "Cirrus")
        assert result["files"] == 0 and result["missing_adapter"] == 1
        assert (
            conn.execute("SELECT reason FROM issues").fetchone()[0] == "missing_adapter"
        )

        def convert(command, **options):
            assert command[0] == str(trusted)
            assert not options["shell"] and 0 < options["timeout"] <= 30
            assert str(course) not in str(command)
            copy = Path(options["cwd"]) / command[-1]
            assert copy != original and copy.read_bytes() == blob
            options["stdout"].write(b"First page\fSecond page")

        monkeypatch.setattr(documents.subprocess, "run", convert)
        monkeypatch.setattr(
            documents.shutil, "which", lambda name: str(course / "fake.exe")
        )
        assert ingest.ingest(conn, course, "Cirrus")["missing_adapter"] == 1
        monkeypatch.setattr(documents.shutil, "which", lambda name: str(trusted))
        assert ingest.ingest(conn, course, "Cirrus")["pages"] == 2
        assert original.read_bytes() == blob
        assert [r[0] for r in conn.execute("SELECT body FROM pages ORDER BY num")] == [
            "First page",
            "Second page",
        ]


def test_preview_excludes_data_and_linked_sources(tmp_path):
    root, course, data = _fixture(tmp_path)
    with pytest.raises(ValueError):
        ingest.ingest_preview(course / "db", root)
    with pytest.raises(ValueError):
        ingest.ingest_preview(tmp_path, root)
    with pytest.raises(ValueError):
        ingest.ingest_preview(data, root, safe=1)
    try:
        (root / "Alias").symlink_to(course, target_is_directory=True)
    except OSError:
        return  # User mode on Windows may not allow symlink creation.
    preview = ingest.ingest_preview(data, root)
    assert preview["skipped_noise"] == 1 and len(preview["courses"]) == 1
    with pytest.raises(ValueError):
        ingest.ingest_preview(data, root / "Alias")

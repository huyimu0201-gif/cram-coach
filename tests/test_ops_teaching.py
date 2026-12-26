"""Exercise public lessons, server-owned weighted grades and demo provenance."""

from contextlib import closing
import json

import pytest

from cram_coach import mock_exam, rubric, service, sprint
from cram_coach.db import connect


@pytest.fixture
def sentinel(tmp_path):
    def call(action, **params):
        return service.handle(tmp_path, action, "Sentinel", **params)

    loaded = call("demo")
    assert set(loaded) == {"Sentinel"}
    call.sample = loaded["Sentinel"]["sample"]
    return call


def reach_variant(sentinel, sid):
    for answer, phase in (
        ("我会先读请求行", "setup"),
        ("方法和请求路径在第一行", "solve"),
        ("GET\n/guide\nbulletin.example", "variant"),
    ):
        reply = sentinel("tutor_reply", session_id=sid, message=answer)
        assert reply["phase"] == phase
    return reply


def test_sentinel_is_scoped_idempotent_and_clearable(sentinel, tmp_path):
    assert sentinel("demo") == {"Sentinel": {"existing": True}}
    courses = service.handle(tmp_path, "courses")["courses"]
    assert [(c["name"], c["template"]) for c in courses] == [
        ("Sentinel", "cybersec_ops")
    ]
    assert len(sentinel("graph")["edges"]) == 2
    service.handle(tmp_path, "demo", "Atlas")
    assert sentinel("demo_clear") == {"ok": True, "course": "Sentinel"}
    assert [c["name"] for c in service.handle(tmp_path, "courses")["courses"]] == [
        "Atlas"
    ]
    sentinel("setup")
    assert sentinel("demo")["Sentinel"]["existing"] is True
    with pytest.raises(ValueError):
        sentinel("demo_clear")


def test_sentinel_import_revokes_deletion(sentinel, tmp_path):
    folder = tmp_path.parent / (tmp_path.name + "-notes")
    folder.mkdir()
    (folder / "readme.md").write_text("课堂笔记", encoding="utf8")
    sentinel("ingest", path=folder)
    with pytest.raises(ValueError):
        sentinel("demo_clear")


@pytest.mark.parametrize(
    "message,score,marks",
    [("TARGET /guide2", 0, "✗✗"), ("GET", 40, "✓✗"), ("GET\n/guide", 100, "✓✓")],
)
def test_problem_first_weighted_checks_and_replay(sentinel, message, score, marks):
    first = sentinel("lesson_start", id=sentinel.sample["concept_id"])
    assert first["template"] == "cybersec_ops"
    assert first["flow"] == "problem_first"
    snippet = first["problem"]["snippet"]
    assert (
        snippet["language"] == "http"
        and snippet["page_id"] == sentinel.sample["page_id"]
    )
    assert "GET /guide HTTP/1.1\nHost: bulletin.example" in snippet["text"]
    assert snippet["text"].endswith("Accept: text/plain\n\n")
    assert first["blocks"] == [] and "权重" not in str(first)
    assert "（2分）" not in str(first)
    assert "passed" not in first
    sid = first["session"]["id"]
    reply = reach_variant(sentinel, sid)
    assert "answer" not in reply["variant"] and reply["variant"]["verified"] is True
    matrix = reply["blocks"][0]
    assert matrix["columns"] == ["原理", "特征", "防护"]
    assert "私密字段" in matrix["rows"][0]["cells"][2]
    steps = sentinel("tutor_state", session_id=sid, visual="steps")["blocks"][0]
    assert steps["steps"][0] == {"number": 1, "text": "读请求行"}
    result = sentinel("tutor_reply", session_id=sid, message=message)
    grade = result["grading"]
    assert grade["score"] == score
    assert grade["passed"] is result["passed"] is (score == 100)
    assert result["turns"][-1]["meta"]["passed"] is (score == 100)
    assert "".join(r["mark"] for r in grade["rubric"]) == marks
    assert [row["weight"] for row in grade["rubric"]] == [2, 3]
    assert all(row["evidence"] in message for row in grade["rubric"])
    assert sentinel("tutor_state", session_id=sid)["grading"] == grade
    assert sentinel("graph")["nodes"][0]["tutor_completed"] is (score == 100)


def test_case_and_evidence_templates(sentinel):
    nodes = sentinel("graph")["nodes"]
    for node, lang, expected in zip(
        nodes[1:], ["log", "python"], ["校验副本", "无权查看原始记录"]
    ):
        first = sentinel("lesson_start", id=node["id"])
        assert first["problem"]["snippet"]["language"] == lang
        sid = first["session"]["id"]
        for message in (
            [
                "登记来源",
                "材料有接收和移交记录",
                "登记来源；只读保全；校验副本；记录交接",
            ]
            if lang == "log"
            else [
                "核对权限",
                "只有受理组可以查看原始记录",
                "无权查看原始记录；仅分享经批准的汇总数；留存分享记录",
            ]
        ):
            step = sentinel("tutor_reply", session_id=sid, message=message)
        assert step["phase"] == "variant"
        result = sentinel("tutor_reveal", session_id=sid)
        assert result["passed"] is False and result["grading"]["score"] == 0
        assert expected in [r["reference"] for r in result["grading"]["rubric"]]


def test_template_override_and_matrix_stage(sentinel):
    cid = sentinel.sample["concept_id"]
    sentinel("setup", template="domain_anchor")
    with pytest.raises(ValueError):
        sentinel("lesson_start", id=cid, template="unknown")
    first = sentinel("lesson_start", id=cid, template="cybersec_ops")
    sid = first["session"]["id"]
    assert "snippet" in first["problem"]
    assert sentinel("tutor_state", session_id=sid, visual="matrix")["blocks"] == []
    assert "snippet" not in sentinel("lesson_start", id=cid)["problem"]


def test_log_without_questions_is_not_taught_as_an_equation(tmp_path):
    root, data = tmp_path / "notes", tmp_path / "data"
    root.mkdir()
    (root / "record.log").write_text(
        "state=archived\nobject=workbook\nkind=summary\nstatus=checked\n",
        encoding="utf8",
    )
    service.handle(
        data,
        "ingest",
        "Lab",
        path=root,
        template="cybersec_ops",
        index_mode="directory",
    )
    cid = service.handle(data, "outline", "Lab")["concepts"][0]["id"]
    first = service.handle(data, "lesson_start", "Lab", id=cid)
    assert first["flow"] == "concept" and first["template"] == "cybersec_ops"
    result = service.handle(
        data,
        "tutor_reply",
        "Lab",
        session_id=first["session"]["id"],
        message="先看状态",
    )
    assert result["blocks"][0]["columns"] == ["原理", "特征", "防护"]
    assert any("```log\nstate=archived" in turn["content"] for turn in result["turns"])
    assert "百分之几" not in str(result)


def test_linked_source_is_revealed_after_prediction_only(tmp_path):
    with closing(connect(tmp_path)) as db, db:
        db.execute("INSERT INTO courses(name,template) VALUES('Lab','cybersec_ops')")
        db.execute(
            "INSERT INTO concepts(id,course,chapter,title,stars) VALUES(1,'Lab','Checks','Verify',3)"
        )
        db.executemany(
            "INSERT INTO pages(id,course,filename,num,title,anchor,body) VALUES(?,'Lab',?,1,'Checks','Verify',?)",
            [
                (
                    1,
                    "question.md",
                    "流程：收集 → 核对\n原理：逐项比对\n特征：保留编号\n防护：仅用副本\n应如何复核？",
                ),
                (2, "evidence.log", "object=sample state=preserved"),
            ],
        )
        db.executemany("INSERT INTO concept_pages VALUES(1,?,?)", [(1, 1), (2, 2)])
        db.execute("""INSERT INTO questions(course,page_id,stem,answer,analysis)
            VALUES('Lab',1,'应如何复核？','核对编号（1.5分）；保留副本（0.5分）','报文：未公开解析')""")
    first = service.handle(tmp_path, "lesson_start", "Lab", id=1)
    assert "preserved" not in str(first) and "未公开解析" not in str(first)
    sid = first["session"]["id"]
    for message in ("核对编号", "复核时仅使用副本"):
        service.handle(tmp_path, "tutor_reply", "Lab", session_id=sid, message=message)
    next_step = service.handle(
        tmp_path, "tutor_reply", "Lab", session_id=sid, message="核对编号；保留副本"
    )
    assert next_step["blocks"][0]["rows"][0]["cells"] == [
        "逐项比对",
        "保留编号",
        "仅用副本",
    ]
    cited = next(t for t in next_step["turns"] if "object=sample" in t["content"])
    assert cited["meta"]["page_id"] == 2
    grade = service.handle(
        tmp_path, "tutor_reply", "Lab", session_id=sid, message="核对编号"
    )
    assert grade["passed"] is False and grade["grading"]["score"] == 75


def test_stale_success_flag_cannot_override_a_zero_grade(sentinel, tmp_path):
    first = sentinel("lesson_start", id=sentinel.sample["concept_id"])
    sid = first["session"]["id"]
    reach_variant(sentinel, sid)
    sentinel("tutor_reveal", session_id=sid)
    with closing(connect(tmp_path)) as db, db:
        db.execute(
            """UPDATE tutor_sessions SET lesson_json=json_set(lesson_json,'$.grading.passed',json('true'))
               WHERE id=?""",
            (sid,),
        )
        db.execute(
            """UPDATE tutor_turns SET meta_json=json_set(meta_json,'$.passed',json('true'))
               WHERE session_id=? AND json_extract(meta_json,'$.phase')='grading'""",
            (sid,),
        )
    restored = sentinel("tutor_state", session_id=sid)
    assert restored["passed"] is restored["grading"]["passed"] is False
    assert restored["turns"][-1]["meta"]["passed"] is False


def test_practice_replays_weighted_details(sentinel):
    for _ in range(3):
        sentinel("next")
    sentinel("submit-intuition", intuition="先核对主机")
    result = sentinel("grade", answer="bulletin.example（100分）")
    assert result["graded_score"] == 50 and result["passed"] is False
    assert [row["weight"] for row in result["rubric"]] == [2, 3, 5]
    assert sentinel("status")["rubric"] == result["rubric"]


def test_closed_mock_weighted_points_and_zero_score(sentinel):
    paper = sentinel("mock_create", mode="closed", count=1, total_points=7)
    exam_id = paper["exam_id"]
    assert "passed" not in paper and "rubric" not in paper["items"][0]
    assert "（2分）" not in str(paper)
    with pytest.raises(sprint.ExamLocked):
        sentinel("demo_clear")
    with pytest.raises(sprint.ExamLocked):
        sentinel("lesson_start", id=sentinel.sample["concept_id"])
    sentinel(
        "mock_save",
        exam_id=exam_id,
        item_id=paper["items"][0]["item_id"],
        student_answer="GET，/guide",
    )
    result = sentinel("mock_submit", exam_id=exam_id)
    item = result["items"][0]
    assert result["score"] == 3.5
    assert result["passed"] is item["passed"] is False
    assert [r["points"] for r in item["rubric"]] == [1.4, 2.1, 3.5]
    assert sentinel("mock_get", exam_id=exam_id) == result
    empty = sentinel("mock_create", count=1)
    missed = sentinel("mock_submit", exam_id=empty["exam_id"])
    assert missed["score"] == 0 and missed["passed"] is False
    assert missed["items"][0]["passed"] is False


def test_model_cannot_change_weights_or_supply_missing_evidence(sentinel, tmp_path):
    paper = sentinel("mock_create", count=1, total_points=10)
    eid = paper["exam_id"]
    sentinel(
        "mock_save",
        exam_id=eid,
        item_id=paper["items"][0]["item_id"],
        student_answer="GET",
    )
    evidence = "invented"

    def model(task, material, instruction):
        item = material["items"][0]
        assert [c["weight"] for c in item["criteria"]] == [2, 3, 5]
        return json.dumps(
            dict(
                items=[
                    dict(
                        item_id=item["item_id"],
                        rubric=[
                            dict(
                                number=i,
                                hit=i == 1,
                                weight=100,
                                feedback="checked",
                                evidence=evidence if i == 1 else "",
                            )
                            for i in range(1, 4)
                        ],
                    )
                ]
            )
        )

    with closing(connect(tmp_path)) as db, db:
        with pytest.raises(ValueError):
            mock_exam.dispatch(db, "Sentinel", "mock_submit", dict(exam_id=eid), model)
        evidence = "GET"
        out = mock_exam.dispatch(
            db, "Sentinel", "mock_submit", dict(exam_id=eid), model
        )
        assert out["score"] == 2 and out["passed"] is False


def test_negative_and_rounded_partial_marks_are_never_mastery():
    items = ["核对资料（9999分）", "记录交接（1分）"]
    negative = rubric.checkpoints(items, "无需核对资料；不要再记录交接", "source")
    assert negative["score"] == 0 and negative["passed"] is False
    partial = rubric.checkpoints(items, "核对资料", "source")
    assert partial["score"] < 100 and partial["passed"] is False
    full = rubric.checkpoints(items, "核对资料；记录交接", "source")
    assert full["score"] == 100 and full["passed"] is True

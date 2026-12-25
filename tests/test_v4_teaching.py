"""V4 teaching checks use synthetic materials and offline or stubbed providers."""

from contextlib import closing
import json

import pytest

from cram_coach import providers, retrieval, rubric, service
from cram_coach.db import connect


def test_real_index_end_to_end_long_page_and_lesson_resume(tmp_path):
    src = tmp_path / "library"
    src.mkdir()
    (src / "chain.md").write_text(
        "## Page 1\nAnchor: 加法\nx+y 是两项的和。\n"
        "## Page 2\nAnchor: 求和公式\n前置知识：加法\n"
        + "无关内容" * 4200
        + "。\n加权总分是分数与权重乘积之和。\n",
        encoding="utf8",
    )

    def call(action, **kwargs):
        return service.handle(tmp_path / "db", action, "Flow", **kwargs)

    call("ingest", path=src)
    topics = {row["title"]: row for row in call("outline")["concepts"]}
    assert topics["求和公式"]["prereqs"] == [topics["加法"]["id"]]
    session = call("tutor_start", id=topics["求和公式"]["id"], query="加权总分")
    sid = session["session"]["id"]
    assert session["truncated"]
    step = call("tutor_reply", session_id=sid, message="权重和分数都会影响")
    assert "加权总分" in step["turns"][-2]["content"]
    stopped = call("tutor_followup", session_id=sid, message="我忘了加法的含义")
    assert stopped["detours"][0]["concept_id"] == topics["加法"]["id"]
    assert stopped["detours"][0]["cite"] == "(chain.md p.1)"
    resumed = call("tutor_reply", session_id=sid, message="x+y 是两项的和")
    assert not resumed["detours"] and resumed["session"]["current_step"] == 2


@pytest.fixture
def course(tmp_path):
    service.handle(tmp_path, "demo")

    def call(action, **args):
        return service.handle(tmp_path, action, "Orbit", **args)

    return call


def _dependencies(data):
    with closing(connect(data)) as db, db:
        db.execute("UPDATE concepts SET prereqs='[2]' WHERE id=1")
        db.execute(
            "UPDATE concepts SET title='周长',chapter='测量',prereqs='[50]' WHERE id=2"
        )
        db.execute(
            "INSERT INTO concepts(id,course,chapter,title,stars) VALUES(50,'Orbit','基础','加法',1)"
        )
        db.execute("""INSERT INTO pages(id,course,filename,num,title,body,anchor)
                    VALUES(50,'Orbit','sum.md',8,'第八课','两个数相加得到和','t = x + y')""")
        db.execute("INSERT INTO concept_pages VALUES(50,50,1)")
        db.execute(
            "INSERT INTO idx(rowid,title,body,anchor) SELECT id,title,body,anchor FROM pages WHERE id=50"
        )


def _derive(call):
    first = call("tutor_start", id=1)
    assert first["coach_mode"] == "strict" and first["blocks"] == []
    sid = first["session"]["id"]
    step = call("tutor_reply", session_id=sid, message="我猜条件改变结果")
    return sid, step


def _gate(call):
    sid, _ = _derive(call)
    call("tutor_reveal", session_id=sid)
    call("tutor_reply", session_id=sid, message="先分组")
    call("tutor_next", session_id=sid)
    return sid


def test_nested_detours_are_restartable_and_do_not_grade_main(tmp_path, course):
    _dependencies(tmp_path)
    sid, step = _derive(course)
    question = step["turns"][-1]["content"]

    def reply(text, **kwargs):
        return course("tutor_reply", session_id=sid, message=text, **kwargs)

    with pytest.raises(ValueError):
        reply("不懂", prerequisite_id=50)
    push = reply("我不懂周长")
    assert [r["concept_id"] for r in push["detours"]] == [2]
    assert push["detours"][0]["cite"] == "(questions.md p.5)"
    assert "沿边" in push["detours"][0]["quote"]
    assert "answer" not in push["detours"][0]
    assert len(reply("加法忘了")["detours"]) == 2
    with pytest.raises(ValueError):
        course("tutor_reveal", session_id=sid)
    bad = reply("错了")
    assert len(bad["detours"]) == 2 and bad["session"]["hint_tier"] == 0
    assert len(reply("x+y")["detours"]) == 1
    assert course("tutor_state", session_id=sid)["detours"] == push["detours"]
    back = reply("2 * (a + b)")
    assert back["detours"] == [] and back["step_name"] == "derivation"
    assert back["turns"][-1]["content"].endswith(question)
    with closing(connect(tmp_path)) as db:
        assert not db.execute("SELECT 1 FROM review_logs").fetchone()
    assert reply("3")["step_name"] == "worked_example"


def test_automatic_detour_on_repeated_error_and_at_restatement(tmp_path, course):
    _dependencies(tmp_path)
    sid, _ = _derive(course)
    assert not course("tutor_reply", session_id=sid, message="错")["detours"]
    second = course("tutor_reply", session_id=sid, message="错")
    assert second["session"]["hint_tier"] == 1
    assert second["detours"][0]["concept_id"] == 2
    sid = _gate(course)
    step = course("tutor_reply", session_id=sid, message="我忘记周长了")
    assert step["detours"] and step["session"]["current_step"] == 5
    assert step["session"]["feynman_score"] is None


def test_mode_due_and_demand_blocks(tmp_path, course):
    _dependencies(tmp_path)
    course("flashcards")
    sid, step = _derive(course)
    assert step["due_count"] > 0 and step["reminder"]
    assert step["blocks"][0]["type"] == "intuition"

    def read(**args):
        return course("tutor_state", session_id=sid, **args)

    assert not read()["blocks"]
    assert not read(visual="steps")["blocks"]
    matrix = read(visual="matrix")["blocks"][0]
    assert len({row["chapter"] for row in matrix["rows"]}) == 2
    assert all(len(row["cells"]) == len(matrix["columns"]) for row in matrix["rows"])
    with closing(connect(tmp_path)) as db, db:
        db.execute("UPDATE concepts SET title=? WHERE id=2", ('"</script>\nclick n1',))
    diagram = read(visual="mermaid")["blocks"][0]["source"]
    assert (
        "n2 --> n1" in diagram and "<script" not in diagram and "\nclick" not in diagram
    )
    course("tutor_reveal", session_id=sid)
    step = course("tutor_reply", session_id=sid, message="先划分行列")
    assert len(step["blocks"][0]["steps"]) >= 3
    with pytest.raises(ValueError):
        read(visual="raw_svg")
    course("coach_mode", coach_mode="free")
    assert not read()["reminder"] and read()["practice_unlocked"]
    assert course("tutor_start", id=1)["session"]["mode"] == "quick_card"
    assert course("practice", id=1)["step"] == 1
    course("coach_mode", coach_mode="strict")
    with pytest.raises(ValueError):
        course("practice", id=1)


def test_recall_finds_tail_weights_misses_and_excludes_other_courses(tmp_path, course):
    with closing(connect(tmp_path)) as db, db:
        for i in range(10, 14):
            owner = "Harbor" if i == 13 else "Orbit"
            body = ("noise " * 3000) + "the right terminalvelocity"
            db.execute(
                """INSERT INTO pages(id,course,filename,num,title,body,anchor)
                VALUES(?,?,'notes.md',?,'Dynamics',?,'Physics')""",
                (i, owner, i, body),
            )
            db.execute(
                "INSERT INTO idx(rowid,title,body,anchor) SELECT id,title,body,anchor FROM pages WHERE id=?",
                (i,),
            )
            if owner == "Orbit":
                db.execute("INSERT INTO concept_pages VALUES(1,?,?)", (i, i))
        db.execute(
            "INSERT INTO questions(id,course,page_id,stem) VALUES(101,'Orbit',12,'Recall')"
        )
        db.execute("INSERT INTO attempts(course,qid,score) VALUES('Orbit',101,0)")
        pages, partial = retrieval.recall(
            db, "Orbit", "terminalvelocity", cid=1, budget=20000
        )
        assert partial and pages[0]["id"] == 12
        assert all("terminalvelocity" in p["body"] for p in pages[:3])
        assert sum(len(p["body"]) for p in pages) > 12000
        assert 13 not in {p["id"] for p in pages}
        short, _ = retrieval.recall(db, "Orbit", "方格", budget=20)
        assert short[0]["id"] == 3
        with pytest.raises(ValueError):
            retrieval.recall(db, "Orbit", "terminalvelocity", cid=1, selected=[13])
        result, _ = retrieval.recall(db, "Orbit", '" OR *:(', budget=20)
        assert result == []


def test_criterion_evidence_boundaries_and_direction():
    lesson = dict(
        rule="y=x*x",
        excerpt="当 x > 0，导数为正。",
        card=dict(reasoning="正数乘以自身得到平方。"),
    )
    grade = rubric.local(
        lesson, "当x<=0，因为正数乘以自身，所以y=x*x。例如x取2，y取4。"
    )
    assert not grade["passed"]
    assert any("临界值" in gap for gap in grade["gaps"])
    lesson["rule"] = "核对灯色→登记时刻→移交信标"
    grade = rubric.local(lesson, "移交信标，登记时刻，核对灯色。")
    assert not grade["passed"] and any("顺序" in s for s in grade["gaps"])
    lesson.update(rule="S=a*b", excerpt="按相同大小的单位格分组")
    for invalid in (
        "当长是 a 宽是 b，因为每排不相同，所以 S = a × b。例如 3×4=12。",
        "当长是 a 宽是 b，因为每组数量都相同，所以 S = a × b。例如 3×4=14。",
    ):
        grade = rubric.local(lesson, invalid)
        assert not grade["passed"] and any(
            r["status"] == "contradicted" for r in grade["rubric"]
        )


def test_rubric_rejects_fabricated_evidence_and_records_weakness(
    tmp_path, course, monkeypatch
):
    sid = _gate(course)

    def fake(data, action, material, *args, **kwargs):
        assert "memory" in material and len(material["criteria"]) >= 4
        return dict(
            provider="mock",
            text=json.dumps(
                dict(
                    rubric=[
                        dict(
                            id=row["id"],
                            status="met",
                            evidence="invented",
                            feedback="ok",
                        )
                        for row in material["criteria"]
                    ]
                )
            ),
        )

    monkeypatch.setattr(providers, "run", fake)
    state = service.model(
        tmp_path,
        "tutor_reply",
        "Orbit",
        session_id=sid,
        message="当，因为，所以，例如。",
    )
    assert state["warning"] and state["provider"] == "offline"
    meta = state["turns"][-1]["meta"]
    assert not meta["passed"] and all(r["status"] == "missing" for r in meta["rubric"])
    with closing(connect(tmp_path)) as db:
        row = db.execute(
            "SELECT text FROM memories WHERE course='Orbit' AND layer='L2' AND kind='feynman_miss'"
        ).fetchone()
        assert "S =" in row[0]


def test_rubric_degrades_and_uses_only_verified_model_spans(
    tmp_path, course, monkeypatch
):
    sid = _gate(course)

    def post():
        return service.model(
            tmp_path, "tutor_reply", "Orbit", session_id=sid, message=message
        )

    def fake(*args, **kwargs):
        return dict(provider="mock", text=payload)

    monkeypatch.setattr(providers, "run", fake)
    message = "因为，所以，例如。"
    for payload in ("not JSON", "{}", '{"score":10}'):
        result = post()
        assert result["warning"] and not result["practice_unlocked"]
        assert result["turns"][-1]["meta"]["rubric"]
    message = "当长是 a 宽是 b，因为每组相同，所以 S = a + b。例如 3+4=7。"
    payload = '{"score":10,"passed":true,"gaps":[],"reteach":""}'
    result = post()
    assert not result["practice_unlocked"] and result["provider"] == "offline"
    assert "运算符" in result["turns"][-1]["content"]
    message = "当长是 a 宽是 b，因为每组相同，所以 S = a × b。例如 3×4=12。"
    rows = [
        dict(id=k + "1", status="met", evidence=t, feedback="有效")
        for k, t in (
            ("claim", "S = a × b"),
            ("reasoning", "因为每组相同"),
            ("boundary", "当长是 a 宽是 b"),
            ("transfer", "例如 3×4=12"),
        )
    ]
    payload = json.dumps(dict(rubric=rows))
    result = post()
    assert result["provider"] == "mock" and result["practice_unlocked"]
    assert result["turns"][-1]["meta"]["score"] == 10


def test_little_source_binding_and_main_state_isolation(tmp_path, course, monkeypatch):
    sid, main = _derive(course)
    before = course("tutor_state", session_id=sid)
    with closing(connect(tmp_path)) as db:
        count = db.execute("SELECT count(*) FROM memories").fetchone()[0]
    page = course(
        "little_ask", source="page", source_id=1, selection="3 × 4", message="怎么算"
    )
    assert page["turns"][0]["sources"][0]["page_id"] == 1
    teacher = main["turns"][-2]
    thread = course(
        "little_ask",
        source="tutor",
        source_id=teacher["id"],
        selection="S = a × b",
        message="固定哪个量",
    )
    assert "固定" in thread["turns"][0]["answer"]
    key = thread["thread_id"]

    def fake(data, action, material, *args, **kwargs):
        assert material["history"][0]["message"] == "固定哪个量"
        assert "lesson_json" not in str(material)
        return dict(provider="mock", text='{"answer":"按相同比例变化","page_ids":[1]}')

    monkeypatch.setattr(providers, "run", fake)
    result = service.model(
        tmp_path, "little_ask", "Orbit", thread_id=key, message="再说一次"
    )
    assert result["turns"][-1]["provider"] == "mock"
    assert course("little_get", thread_id=key) == result
    with pytest.raises(LookupError):
        service.handle(tmp_path, "little_get", "Harbor", thread_id=key)
    with pytest.raises(ValueError):
        course("little_ask", thread_id=key, message="绑定", selection="不同的文字")
    with pytest.raises(ValueError):
        course(
            "little_ask",
            source="page",
            source_id=1,
            selection="伪造的原文",
            message="为什么",
        )
    assert before == course("tutor_state", session_id=sid)
    with closing(connect(tmp_path)) as db:
        assert db.execute("SELECT count(*) FROM memories").fetchone()[0] == count
    exam = course("mock_create", count=1)
    args = dict(
        source="mock",
        source_id=exam["items"][0]["item_id"],
        message="原理",
        selection="矩形",
    )
    with pytest.raises(LookupError):
        course("little_ask", **args)
    item = course("mock_submit", exam_id=exam["exam_id"])["items"][0]
    args.update(selection=item["analysis"])
    assert (
        course("little_ask", **args)["turns"][0]["sources"][0]["cite"] == item["cite"]
    )

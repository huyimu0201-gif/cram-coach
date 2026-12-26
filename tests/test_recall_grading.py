"""Formula formatting must not erase mathematically significant changes."""

import pytest

from cram_coach import engine, rubric


@pytest.mark.parametrize(
    ("expected", "given"),
    [
        ("F=m*a", "F=ma"),
        ("F=ma", "Ｆ ＝ ｍ × ａ"),
        ("F = m a", r"\(F=m \cdot a\)"),
        ("E=mc²", "$E=m*c^{2}$"),
        ("v=s/t", r"v = \frac{s}{t}"),
        ("x₁=a+b", "x_{1} = a + b"),
        ("重力加速度", "重力 加 速 度"),
        ("ma", "m*a"),
    ],
)
def test_typography_is_not_an_error(expected, given):
    question = dict(
        stem="Recall",
        answer=expected,
        options="",
        label="",
        filename="lesson.md",
        num=1,
        anchor=expected,
    )
    marked = engine.mark_lines(question, given)
    assert marked["score"] == 100 and marked["passed"]
    assert marked["lines"][0]["mark"] == "✓"


@pytest.mark.parametrize(
    "answer", ["F=m/a", "f=ma", "F=m+a", "F=-ma", "F=Ma", "F=ma+1", "不是F=ma"]
)
def test_formula_changes_are_not_awarded(answer):
    assert rubric.checkpoints(["F=m*a"], answer, "")["score"] == 0


def test_numeric_boundaries_and_evidence_preserved():
    for ref, response in [("2*3", "23"), ("E=mc²", "E=mc2"), ("x=12", "x=1 2")]:
        assert rubric.checkpoints([ref], response, "")["score"] == 0
    assert rubric._claim("F=m*a", ["因此 F=ma"])[0] == "met"
    assert rubric._claim("F=m*a", ["因此 F=m/a"])[0] == "contradicted"
    assert rubric.checkpoints(["/guide"], "GET /guide HTTP/1.1", "")["passed"]
    assert not rubric.checkpoints(["/guide"], "GET /guide2 HTTP/1.1", "")["passed"]


def test_no_five_point_cap_or_implicit_core():
    parts = ["甲", "乙", "丙", "丁", "戊", "己", "庚", "辛"]
    result = rubric.checkpoints(parts, "；".join(parts[1:]), "")
    assert len(result["rubric"]) == 8
    assert result["score"] == 88
    assert not result["passed"]

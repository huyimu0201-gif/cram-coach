import pytest

from cram_coach.cards import (
    INSTRUCTIONS,
    parse_json,
    validate_card,
    validate_questions,
)


PAGES = [
    dict(id=1, filename="Sky (A).md", num=5, body="S = a × b"),
    dict(id=4, filename="Lake.md", num=6, body="P = 2 × (a + b)"),
]
CHECK = dict(question="有几排？", hint="看短边", answer="3")
CARD = dict(
    intuition=" 🟡 观察地砖 ",
    definition="面积 $S=ab$ (Sky (A).md p.5)",
    reasoning="每行等长，所以按行相乘。",
    example="3 排 4 列共 12 格。",
    mistakes="❌ 周长 → ✓ 面积",
    checks=[CHECK],
)
QUESTION = dict(page_id=1, stem="4 × 3 = ?", answer="12", analysis="每行四格，共三行")


def test_task_formats():
    assert set(INSTRUCTIONS) == {"teach", "rethink", "generate", "merge", "followup"}
    assert "prereqs" in INSTRUCTIONS["merge"]
    assert "换一个" in INSTRUCTIONS["rethink"]
    assert "Markdown" in INSTRUCTIONS["followup"]
    assert parse_json('⚠️ ```JSON\n{"a":"b"}\n```') == {"a": "b"}
    assert parse_json('{"a":1}') == {"a": 1}
    for malformed in ('{"a":1,"a":2}', "[]", "{", None, "{} {}"):
        with pytest.raises(ValueError):
            parse_json(malformed)


def test_card_normalization_and_required_fields():
    card = validate_card(dict(CARD, label="spoof"), PAGES)
    assert set(card) == set(CARD)
    assert card["definition"] == CARD["definition"]
    assert card["intuition"] == "🟡 观察地砖"
    assert card["reasoning"].startswith("⚠️")
    assert validate_card(card, PAGES) == card
    for key in CARD:
        with pytest.raises(ValueError):
            validate_card({k: v for k, v in CARD.items() if k != key}, PAGES)


def test_reject_hollow_cards_and_bad_citations():
    for change in (
        dict(definition="面积"),
        dict(definition="(Sky (A).md p.5)"),
        dict(definition="面积 (Sky (A).md p.5) (Sky (A).md p.6)"),
        dict(reasoning="⚠️ 待补充"),
        dict(example="..."),
        dict(mistakes="❌ → ✓"),
        dict(checks=[]),
        dict(checks=[CHECK] * 2),
        dict(checks=[CHECK] * 3),
        dict(checks=[dict(CHECK, hint="(Fake.md p.5) 看短边")]),
        dict(checks=[dict(CHECK, answer=0)]),
    ):
        with pytest.raises(ValueError):
            validate_card(CARD | change, PAGES)


def test_question_batch():
    choice = dict(QUESTION, stem="两排四列？", options="A. 6\nB. 8", answer="B")
    result = validate_questions([QUESTION, choice], PAGES)
    assert result == [dict(QUESTION, options=""), choice]
    for invalid in (
        [],
        [QUESTION] * 4,
        [QUESTION, dict(QUESTION, stem="4×3=?")],
        [dict(QUESTION, page_id=True)],
        [dict(QUESTION, page_id=5)],
        [dict(QUESTION, answer=" ")],
        [dict(QUESTION, options=[])],
        [QUESTION, dict(choice, answer="C")],
        [dict(QUESTION, analysis="依据 (Lake.md p.6)")],
    ):
        with pytest.raises(ValueError):
            validate_questions(invalid, PAGES)

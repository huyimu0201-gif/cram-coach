"""One self-contained document, rendered from a single local course snapshot."""

from base64 import b64encode
from contextlib import closing
from hashlib import sha256
from html import escape

from . import engine, exports, lens_catalog, lens_context, sprint
from .db import connect
from .graph import weak_chains

STYLE = """@page{size:A4;margin:8mm}
body{font:16px/1.55 system-ui,sans-serif;color:#172737;max-width:72rem;margin:auto;padding:1rem;overflow-wrap:anywhere}
h1{font-size:1.45em;border-bottom:2px solid #246360;padding-bottom:.5em}
h2{font-size:1.12em;color:#175954;margin:.6em 0;break-after:avoid}
ol{margin:0;padding-left:1.55em}
li{white-space:pre-line;break-inside:avoid;margin-bottom:.65em}
li::marker{color:#246360;font-weight:bold}
@media screen and (min-width:46rem){main{columns:2;column-gap:2rem}}
@media screen and (min-width:68rem){main{columns:3}}
@media print{body{font-size:9pt;line-height:1.35;padding:0;color:black}
h1{margin:0 0 3mm}main{column-count:3;column-gap:5mm;column-rule:1px solid #bbb}}"""
STYLE_HASH = b64encode(sha256(STYLE.encode()).digest()).decode()
CSP = (
    f"default-src 'none'; style-src 'sha256-{STYLE_HASH}'; "
    "base-uri 'none'; form-action 'none'"
)


def _sheet(db, course, mode):
    structured = exports.print_sheet(db, course)
    lines = engine.sheet_lines(db, course, mode, engine.mistakes(db, course), False)
    seen = set(lines)
    for item in structured["formulas"]:
        line = f"{item['formula']} {item['cite']}"
        if line not in seen:
            lines.append(line)
            seen.add(line)
    for pair in structured["confusion_matrix"]:
        sides = [pair["left"], pair["right"]]
        lines.append(
            "易混对照 · "
            + " ↔ ".join(f"{s['anchor'] or s['title']} {s['cite']}" for s in sides)
        )
    for item in structured["pitfalls"]:
        lines.append(
            f"易错 × {item['frequency']} · {item['stem']} {item['cite']}\n{item['tip']}"
        )
    return lines


def _weaknesses(db, course):
    # Each L2 aggregate points at the latest contributing L1 event. Show
    # only the visible question or card front, never notes or raw responses.
    rows = db.execute(
        """SELECT w.count,w.text,n.title,
            coalesce(q.stem,s.front) stem,s.source_ref
        FROM memories w
        LEFT JOIN concepts n ON n.id=w.concept_id AND n.course=w.course
        LEFT JOIN memories m ON m.id=w.source_id AND m.course=w.course AND m.layer='L1'
        LEFT JOIN review_logs l ON m.kind='review' AND l.id=m.source_id
        LEFT JOIN available_cards s ON s.id=l.card_id AND s.course=w.course
        LEFT JOIN attempts a ON m.kind='attempt' AND a.id=m.source_id AND a.course=w.course
        LEFT JOIN active_questions q ON q.id=coalesce(s.question_id,a.qid) AND q.course=w.course
        WHERE w.course=? AND w.layer='L2' AND NOT w.mastered AND w.count>0
        ORDER BY w.count DESC,w.id DESC LIMIT 10""",
        (course,),
    )
    for r in rows:
        heading = f"{r['title'] or '未归类'} × {r['count']}"
        yield "\n".join(filter(None, (heading, r["stem"], r["source_ref"], r["text"])))


def _checklist(db, course):
    try:
        material, _, _ = lens_context.build(db, course, {"lens_id": "premortem"}, 6000)
    except LookupError:
        return ["暂无可用原页。读题时圈出范围，交卷前逐项核对条件与结论。"]
    return lens_catalog.offline("premortem", material)


def _section(title, lines):
    items = "".join(f"<li>{escape(lens_context.clean(line))}</li>" for line in lines)
    return f"<h2>{title}</h2><ol>{items or '<li>暂无记录</li>'}</ol>"


def render(data, course):
    with closing(connect(data)) as db:
        db.execute("BEGIN")
        sprint.guard(db, course, "export", {})
        row = db.execute("SELECT mode FROM courses WHERE name=?", (course,)).fetchone()
        if not row:
            raise LookupError("Unknown course")
        # Lazy indexing is rolled back on close. Export never changes progress.
        sheet = _sheet(db, course, row["mode"])
        roots = (
            f"{' → '.join(r['titles'])} · 影响 {r['affected']} 个考点，共 {r['count']} 次"
            for r in weak_chains(db, course)
        )
        sections = [
            _section("01 · A4 三栏速查表", sheet),
            _section("02 · Weak-Chain 根因薄弱点", roots),
            _section("03 · L2 Top 10 错题", _weaknesses(db, course)),
            _section("04 · Premortem 考前止损清单", _checklist(db, course)),
        ]
    title = f"Exam Night Kit · {escape(lens_context.clean(course))}"
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        f'<meta http-equiv="Content-Security-Policy" content="{CSP}">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{title}</title><style>{STYLE}</style></head>"
        f"<body><h1>{title}</h1><main>{''.join(sections)}</main></body></html>"
    ).encode()

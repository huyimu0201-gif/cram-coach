"""Layout reconstruction from PDFium's positioned text objects (points)."""

from bisect import bisect_left, bisect_right
import re
from statistics import median


_HEADER = re.compile(
    r"题号|序号|题干|题目|选项|(?:参考|标准)?答案|项目|科目|名称|分值|符号|单位|"
    r"变量|定义|公式|参数|类型|数值|数量|备注|指标|"
    r"(?:item|quantity|unit|symbol|name|value|score|question|answer|parameter)s?",
    re.I,
)
_NUMBER = re.compile(r"[+\-−]?[\d.,]+(?:\s*(?:%|[a-zA-Z]{1,4}))?")


def _bounds(row):
    return (
        min(item[0] for item in row),
        min(item[1] for item in row),
        max(item[2] for item in row),
        max(item[3] for item in row),
    )


def _join(row):
    parts = []
    end = None
    for x, b, right, top, text in row:
        if end is not None and x - end > max(1, (top - b) * 0.18):
            parts.append(" ")
        parts.append(text)
        end = right
    return "".join(parts).strip()


def _rows(boxes, height):
    """Group baselines first, then join glyphs/words separated by small gaps."""
    rows = []
    for box in sorted(boxes, key=lambda v: (-v[3], v[0])):
        if not rows or abs(box[3] - rows[-1][0][3]) > max(2, height * 0.5):
            rows.append([])
        rows[-1].append(box)
    for row in rows:
        groups = []
        for box in sorted(row):
            if not groups or box[0] - groups[-1][-1][2] > max(8, height * 1.25):
                groups.append([])
            groups[-1].append(box)
        yield [(*_bounds(group), _join(group)) for group in groups]


def _aligned(a, b, tolerance):
    """Accept left, right and centre-aligned table cells."""
    return len(a) == len(b) and all(
        min(
            abs(x[0] - y[0]),
            abs(x[2] - y[2]),
            abs((x[0] + x[2]) - (y[0] + y[2])) / 2,
        )
        <= tolerance
        for x, y in zip(a, b)
    )


def _is_table(rows, height, rules):
    if len(rows) < 2 or len(rows[0]) < 2:
        return False
    first, last = rows[0], rows[-1]
    if any(_HEADER.fullmatch(cell[4].strip(" :：")) for cell in first):
        return True
    for x, b, right, top in rules:
        if right - x > 3 or b > last[0][3] or top < first[0][1]:
            continue
        if any(a[2] <= x <= z[0] for a, z in zip(first, first[1:])):
            return True
    pitch = (first[0][3] - last[0][3]) / (len(rows) - 1)
    if pitch > max(24, height * 3.2):
        return False
    numeric = sum(any(_NUMBER.fullmatch(c[4]) for c in row) for row in rows)
    if numeric >= len(rows) // 2 + int(len(rows) == 2):
        return True
    return (
        len(first) >= 3
        and len(rows) >= 3
        and all(len(cell[4]) < 18 for row in rows for cell in row)
    )


def _gutter(rows, height):
    """Find a repeated whitespace gap, independent of the page midpoint.

    Count occupied intervals with binary search so dense formula pages do not
    turn into a quadratic scan. Long headings may cross the winning gutter.
    """
    if len(rows) < 2:
        return None
    starts = sorted(c[0] for row in rows for c in row)
    ends = sorted(c[2] for row in rows for c in row)
    if len(starts) < 4:
        return None
    half = max(5, height * 0.62)
    best, cut = 0, None
    for x in starts:
        left = bisect_right(ends, x - 2 * half)
        right = len(starts) - bisect_left(starts, x)
        crossed = len(starts) - left - right
        if min(left, right) < 2:
            continue
        score = 3 * min(left, right) - 2 * crossed
        if score > best:
            best, cut = score, x - half
    return cut


def _columns(rows, height, depth=0):
    cut = _gutter(rows, height) if depth < 3 else None
    if cut is None:
        yield from rows
        return
    left, right, original = [], [], []
    for row in [*rows, []]:
        if row and not any(c[0] < cut < c[2] for c in row):
            original.append(row)
            if part := [c for c in row if c[2] <= cut]:
                left.append(part)
            if part := [c for c in row if c[0] >= cut]:
                right.append(part)
            continue
        if min(len(left), len(right)) >= 2:
            yield from _columns(left, height, depth + 1)
            yield from _columns(right, height, depth + 1)
        else:
            yield from original
        left, right, original = [], [], []
        if row:
            yield row


def read(boxes, width, layout=None, rules=()):
    if not boxes:
        return ""
    height = max(2, min(width / 8, median(top - b for _, b, _, top, _ in boxes)))
    rows = list(_rows(boxes, height))
    output = []

    def emit(row, table=False):
        output.append(" | ".join(c[4] for c in row) if table else _join(row))
        if layout is not None:
            layout.append(_bounds(row))

    start, i = 0, 0
    while i < len(rows):
        j = i + 1
        if len(rows[i]) > 1:
            while (
                j < len(rows)
                and rows[j - 1][0][3] - rows[j][0][3] <= max(40, height * 5)
                and _aligned(rows[i], rows[j], max(4, height))
            ):
                j += 1
            if _is_table(rows[i:j], height, rules):
                for row in _columns(rows[start:i], height):
                    emit(row)
                for row in rows[i:j]:
                    emit(row, table=True)
                start = j
        i = j
    for row in _columns(rows[start:], height):
        emit(row)
    return "\n".join(output)

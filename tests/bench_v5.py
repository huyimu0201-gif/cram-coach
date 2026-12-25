"""Run a loopback benchmark with synthetic data only. Optional browser needs Playwright."""

import argparse
import gzip
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import perf_counter_ns
from http.client import HTTPConnection

ROOT = Path(__file__).resolve().parents[1]
SERVE = """
from pathlib import Path
import sys
import threading
from cram_coach import service, web
if sys.argv[2]:
    web.STATIC = Path(sys.argv[2])
with web.server(sys.argv[1], 0) as server:
    service.handle(sys.argv[1], 'demo')
    print(server.server_port, flush=True)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    sys.stdin.readline()
    server.shutdown()
    thread.join()
"""


def post(conn, action, **params):
    conn.request(
        "POST",
        "/api",
        json.dumps(dict(action=action, **params)).encode(),
        {"Content-Type": "application/json"},
    )
    resp = conn.getresponse()
    assert resp.status == 200, (action, resp.status)
    return json.load(resp)


def semester(root):
    for course in ("Quill", "Cirrus", "Helix", "_Archive"):
        folder = root / course
        for name in ("lectures", "questions", "review", "labs"):
            (folder / name).mkdir(parents=True)
            for i in range(8):
                (folder / name / f"page{i}.md").write_text("Sample", encoding="utf-8")
        for i in range(100):
            (folder / f"image{i}.vmdk").touch()
        (folder / "node_modules").mkdir()
        for i in range(50):
            (folder / "node_modules" / f"ignored{i}.md").touch()
    return root


def bench(url, n, term):
    conn = HTTPConnection(url.removeprefix("http://"), timeout=15)
    lenses = post(conn, "lens_list")["lenses"]
    assert sum(bool(row["builtin"]) for row in lenses) == 10
    cid = post(conn, "tree", course="Atlas")["chapters"][0]["sections"][0]["concepts"][
        0
    ]["id"]
    actions = {
        "home_summary": {},
        "overview": {},
        "dashboard": {"course": "Atlas"},
        "tree": {"course": "Atlas"},
        "graph": {"course": "Atlas"},
        "lesson_start": {"course": "Atlas", "id": cid},
        "ingest_preview": {"path": str(term)},
    }
    timings = {k: [] for k in actions}
    for i in range(n + 3):
        for action, params in actions.items():
            t = perf_counter_ns()
            response = post(conn, action, **params)
            elapsed = (perf_counter_ns() - t) / 1e6
            assert response and "error" not in response
            if action == "ingest_preview":
                assert response["documents"] == 128 and response["skipped_noise"] == 404
                assert sum(c["selected"] for c in response["courses"]) == 3
            if i >= 3:
                timings[action].append(elapsed)
    for action in ("lens_list", "ingest_preview"):
        body = json.dumps(dict(action=action, **actions.get(action, {}))).encode()
        sizes = []
        for encoding in ("identity", "gzip"):
            conn.request(
                "POST",
                "/api",
                body,
                {"Content-Type": "application/json", "Accept-Encoding": encoding},
            )
            response = conn.getresponse()
            assert response.status == 200
            raw = response.read()
            sizes.append(len(raw))
            if encoding == "identity":
                original = raw
            else:
                assert response.getheader("Content-Encoding") == "gzip"
                assert gzip.decompress(raw) == original
        print(
            f"{action:15} gzip {sizes[0]} -> {sizes[1]} bytes ({100 * (1 - sizes[1] / sizes[0]):.1f}% saved)"
        )
    conn.close()
    for action, times in timings.items():
        p95 = sorted(times)[(95 * n - 1) // 100]
        print(
            f"{action:15} median {statistics.median(times):6.2f} p95 {p95:6.2f} max {max(times):6.2f} ms"
        )
    return all(
        sorted(t)[(95 * n - 1) // 100] < 30
        for key, t in timings.items()
        if key != "ingest_preview"
    )


# Count commits that actually rendered a view. A parent fiber can appear on a
# commit path without rendering. Count only a changed fiber with PerformedWork.
INIT = r"""
localStorage.setItem("cc_course", "Orbit");
localStorage.setItem("cc_lang", "zh");
window.calls = { raf: 0, wheel: 0, style: 0, csp: 0 };
document.addEventListener("securitypolicyviolation", () => calls.csp++);
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = fn => raf(t => { calls.raf++; fn(t) });
const computed = window.getComputedStyle.bind(window);
let wheel = false;
window.addEventListener('wheel', () => { wheel = true; calls.wheel++ }, {capture:true,passive:true});
window.getComputedStyle = (...args) => {
  if (wheel && window.event?.type === "wheel") calls.style++;
  return computed(...args);
};
window.counts = {DashboardView:0, TutorView:0, GraphView:0, MockExamView:0};
const signature = {DashboardView:"onResumeStudy", TutorView:"onPendingSessionConsumed",
  GraphView:"onSelectConceptForTutor", MockExamView:"onPendingExamConsumed"};
const previous = new Map();
window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber:true, inject:()=>1, onCommitFiberUnmount(){},
  onCommitFiberRoot(id,root) {
    const todo = [root.current];
    while (todo.length) {
      const f = todo.pop();
      if (f.sibling) todo.push(f.sibling);
      if (f.child) todo.push(f.child);
      if (typeof f.type !== 'function' || !f.memoizedProps) continue;
      for (const [view, prop] of Object.entries(signature)) {
        if (typeof f.memoizedProps[prop] !== "function") continue;
        if (previous.get(view) !== f && (f.flags & 1)) counts[view]++;
        previous.set(view, f);
      }
    }
  }
};
"""


def browser_check(url):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.set_default_timeout(10000)
        external, errors = [], []
        page.on(
            "request",
            lambda req: external.append(req.resource_type)
            if req.url.startswith(("http:", "https:"))
            and not req.url.startswith(url + "/")
            else None,
        )
        page.on("pageerror", lambda error: errors.append(error.name))
        page.add_init_script(INIT)
        page.goto(url + "/?no_onboarding=1", wait_until="networkidle")
        page.get_by_test_id("dashboard-view").wait_for()
        page.wait_for_timeout(3000)
        page.evaluate("calls.raf=0")
        page.wait_for_timeout(3000)
        idle = page.evaluate("calls.raf")
        print("dashboard idle rAF callbacks in 3 s:", idle)
        page.mouse.move(630, 480)
        for _ in range(10):
            page.mouse.wheel(0, 120)
            page.wait_for_timeout(60)
        for name in ["tutor", "graph", "mock"]:
            page.get_by_test_id("nav-" + name).click()
            page.wait_for_timeout(1200)
            if name != "mock":
                page.wait_for_timeout(1800)
                page.evaluate("calls.raf=0")
                page.wait_for_timeout(3000)
                reading = page.evaluate("calls.raf")
                print(name, "idle rAF callbacks in 3 s:", reading)
                idle += reading
        page.get_by_test_id("mock-mode-open").click()
        page.get_by_test_id("mock-create-btn").click()
        counter = page.get_by_test_id("mock-countdown")
        counter.wait_for()
        page.wait_for_timeout(2500)
        start = counter.inner_text()
        before = page.evaluate("counts")
        page.wait_for_timeout(4200)
        end = counter.inner_text()
        after = page.evaluate("counts")
        delta = {k: after[k] - v for k, v in before.items()}
        print("view renders (calibration):", before)
        print("countdown", start, "->", end, delta)
        # Exercise all four views while each is mounted with a live open exam.
        for name in ["dashboard", "tutor", "graph"]:
            page.get_by_test_id("nav-" + name).click()
            page.wait_for_timeout(2500)
            timer = page.get_by_test_id("island-mock-timer")
            first = "".join(timer.inner_text().split())
            counts = page.evaluate("counts")
            page.wait_for_timeout(2400)
            last = "".join(timer.inner_text().split())
            changes = {k: v - counts[k] for k, v in page.evaluate("counts").items()}
            print(name, first, "->", last, changes)
            assert first != last and not any(changes.values())
        # Positive control: the welcome scene must still move when visible.
        page.get_by_test_id("util-home").click()
        canvas = page.locator(".fluted-backdrop canvas").first
        canvas.wait_for()
        page.wait_for_timeout(3000)
        frames = []
        for transform in ("", "translateY(4000px)", ""):
            canvas.evaluate("(el,value) => el.style.transform = value", transform)
            page.wait_for_timeout(600)
            page.evaluate("calls.raf=0")
            page.wait_for_timeout(1400)
            frames.append(page.evaluate("calls.raf"))
        print("welcome rAF visible/offscreen/visible (1.4 s each):", frames)
        metrics = page.evaluate("calls")
        print(
            "wheel events:",
            metrics["wheel"],
            "computed style:",
            metrics["style"],
            "CSP:",
            metrics["csp"],
            "external requests:",
            external,
            "errors:",
            errors,
        )
        browser.close()
        assert frames[0] > 0 and frames[1] == 0 and frames[2] > 0
        assert all(before.values()) and start != end and metrics["wheel"] >= 1
        return not any(
            [idle, *delta.values(), metrics["style"], metrics["csp"], external, errors]
        )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", action="store_true")
    parser.add_argument(
        "--python", default=sys.executable, help="Backend Python interpreter"
    )
    parser.add_argument("--static", default="", help="Optional baseline distribution")
    parser.add_argument("--samples", type=int, default=50)
    args = parser.parse_args()
    if args.samples < 1:
        parser.error("--samples must be positive")
    with TemporaryDirectory() as tmp:
        term = semester(Path(tmp) / "term")
        with subprocess.Popen(
            [args.python, "-c", SERVE, str(Path(tmp) / "db"), args.static],
            cwd=ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            env={
                k: v for k, v in os.environ.items() if not k.startswith("CRAM_COACH_")
            },
        ) as proc:
            try:
                url = f"http://127.0.0.1:{int(proc.stdout.readline())}"
                ok = bench(url, args.samples, term)
                if args.browser:
                    ok = browser_check(url) and ok
            finally:
                proc.stdin.close()
                proc.wait(timeout=15)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

"""Exercise the production PWA against an isolated, loopback-only SQLite library.

Run with a Python interpreter that has Playwright, passing --python if the backend
uses a different environment. phone.localhost exercises the LAN origin checks
and pairing flow while remaining a secure context for Chromium service workers.
"""

import argparse
from contextlib import closing, contextmanager
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SERVE = """
import sys
import threading
from contextlib import closing
from pathlib import Path
from cram_coach import db, lan, service, web
data, static = sys.argv[1:]
web.STATIC = Path(static)
lan.addresses = lambda: ["phone.localhost"]
with web.server(data, 0) as server:
    server.pairing = lan.Pairing()
    service.handle(data, "demo")
    with closing(db.connect(data)) as conn, conn:
        conn.execute("UPDATE file_tiers SET tier='T0' WHERE course='Atlas'")
    print(server.server_port, flush=True)
    thread = threading.Thread(target=server.serve_forever)
    thread.start()
    sys.stdin.readline()
    server.shutdown()
    thread.join()
"""

INIT = """
localStorage.cc_lang ||= 'zh';
localStorage.cc_theme ||= 'alabaster';
window.frameCount = 0;
const schedule = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = f => schedule(t => { window.frameCount++; f(t); });
document.addEventListener('securitypolicyviolation', e => console.error('CSP', e.violatedDirective));
"""

READ_DB = """
store => new Promise((resolve, reject) => {
  const open = indexedDB.open('cram-coach-offline');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result;
    const req = db.transaction(store).objectStore(store).getAll();
    req.onsuccess = () => { db.close(); resolve(req.result); };
    req.onerror = () => { db.close(); reject(req.error); };
  };
})
"""


@contextmanager
def server(python, data, static):
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(("CRAM_COACH_", "NAIWA_COACH_"))
    }
    env["NAIWA_COACH_EMBEDDING_PROVIDER"] = "offline"
    with subprocess.Popen(
        [python, "-c", SERVE, str(data), str(static.resolve())],
        cwd=ROOT,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as proc:
        try:
            yield int(proc.stdout.readline())
        finally:
            proc.stdin.close()
            proc.wait(timeout=15)


def swipe(page, dx):
    """Drive real touch input, including Chromium's native pan arbitration."""
    box = page.get_by_test_id("pocket-result").bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    session = page.context.new_cdp_session(page)
    for step in range(6):
        session.send(
            "Input.dispatchTouchEvent",
            {
                "type": "touchMove" if step else "touchStart",
                "touchPoints": [{"x": x + dx * step / 5, "y": y}],
            },
        )
    session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    session.detach()


def check_layout(page, shots=None, name=None):
    page.wait_for_timeout(300)
    issues = page.evaluate("""() => {
      const bad = [...document.querySelectorAll('.pocket-shell :is(button,select,input,textarea,summary)')]
        .filter(e => e.offsetWidth && (e.offsetWidth < 44 || e.offsetHeight < 44))
        .map(e => e.dataset.testid || e.className);
      if (document.body.scrollWidth > innerWidth || document.body.scrollHeight > innerHeight)
        bad.push('viewport overflow');
      if (document.querySelector('.pocket-scroll').scrollWidth > innerWidth)
        bad.push('card overflow');
      return bad;
    }""")
    assert not issues, (name, page.viewport_size, issues)
    if shots and name:
        page.screenshot(path=shots / ("pocket-" + name + ".png"))


def run(pw, port, data, shots):
    desktop = pw.request.new_context(base_url=f"http://127.0.0.1:{port}")
    pin = desktop.get("/api/lan/info").json()["pin"]
    url = f"http://phone.localhost:{port}"
    browser = pw.chromium.launch(
        args=["--host-resolver-rules=MAP phone.localhost 127.0.0.1"]
    )
    context = browser.new_context(
        viewport={"width": 390, "height": 844},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
        timezone_id="Asia/Tokyo",
    )
    context.set_default_timeout(8_000)
    context.add_init_script(INIT)
    errors = []
    calls = []

    def observe(request):
        parsed = urlsplit(request.url)
        if (
            parsed.scheme in ("http", "https")
            and parsed.netloc != f"phone.localhost:{port}"
        ):
            errors.append("unexpected origin")
        if parsed.path.startswith("/api"):
            calls.append(parsed.path)
            if not parsed.path.startswith(("/api/mobile/", "/api/lan/pair")):
                errors.append("unexpected route " + parsed.path)

    context.on("request", observe)
    context.on("pageerror", lambda error: errors.append(str(error)))
    context.on(
        "console", lambda msg: errors.append(msg.text) if msg.type == "error" else None
    )
    page = context.new_page()
    tid = page.get_by_test_id
    page.goto(url, wait_until="networkidle")
    expect(tid("pocket-pin")).to_be_visible()
    assert not calls
    tid("pocket-pin").fill(pin)
    tid("pocket-pair").tap()
    expect(tid("pocket-course")).to_have_value("Atlas")
    expect(tid("pocket-card")).to_be_visible()
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    files = page.evaluate("""async () => (await Promise.all((await caches.keys()).map(async key =>
      (await (await caches.open(key)).keys()).map(r => new URL(r.url).pathname)))).flat()""")
    assert "/" in files and "/assets/app-icon-192.png" in files
    assert not any(f.startswith(("/api", "/media")) for f in files)

    tid("pocket-course").select_option("Orbit")
    expect(tid("pocket-stem")).to_contain_text("3 × 4")
    expect(tid("pocket-progress")).to_have_text("0 / 3")
    for theme, width, height in [
        ("warm", 320, 568),
        ("crystal", 430, 932),
        ("obsidian", 390, 844),
        ("alabaster", 390, 844),
    ]:
        page.set_viewport_size({"width": width, "height": height})
        tid("pocket-device").tap()
        expect(tid("pocket-desktop")).to_have_count(0)
        page.get_by_label("阅读主题").select_option(theme)
        tid("pocket-device").tap()
        expect(page.locator("html")).to_have_attribute("data-theme", theme)
        check_layout(page, shots, theme)
    page.evaluate("() => new Promise(resolve => requestAnimationFrame(resolve))")
    assert page.evaluate("window.frameCount") > 0
    page.evaluate("window.frameCount = 0")
    page.wait_for_timeout(1300)
    assert page.evaluate("window.frameCount") == 0

    context.set_offline(True)
    expect(tid("pocket-sync")).to_contain_text("离线")
    tid("pocket-answer").fill("12")
    page.get_by_label("答对的把握").select_option("0.75")
    tid("pocket-reveal").tap()
    expect(tid("pocket-result")).to_be_visible()
    check_layout(page, shots, "compare")
    swipe(page, 116)
    expect(tid("pocket-progress")).to_have_text("1 / 3")
    tid("pocket-undo").tap()
    expect(tid("pocket-result")).to_be_visible()
    expect(tid("pocket-answer")).to_have_count(0)
    # A second, offline tab must see locked evidence, not offer another try.
    peer = context.new_page()
    peer.goto(url, wait_until="networkidle")
    expect(peer.get_by_test_id("pocket-result")).to_be_visible()
    page.bring_to_front()
    tid("pocket-rate-4").tap()
    expect(peer.get_by_test_id("pocket-progress")).to_have_text("1 / 3")
    peer.bring_to_front()
    peer.get_by_test_id("pocket-undo").tap()
    expect(tid("pocket-result")).to_be_visible()
    expect(tid("pocket-pending")).to_have_count(0)
    peer.close()
    page.bring_to_front()
    tid("pocket-rate-4").tap()
    tid("pocket-choice-C").tap()
    expect(tid("pocket-choice-C")).to_have_attribute("aria-pressed", "true")
    page.wait_for_timeout(150)
    # Close the renderer entirely and start a new page with the network disabled.
    page.close()
    page = context.new_page()
    tid = page.get_by_test_id
    page.goto(url + "/?pocket=1", wait_until="networkidle")
    expect(tid("pocket-choice-C")).to_have_attribute("aria-pressed", "true")
    expect(tid("pocket-pending")).to_have_text("1")
    check_layout(page, shots, "choice")
    tid("pocket-reveal").tap()
    expect(tid("pocket-rate-4")).to_be_in_viewport()
    check_layout(page, shots, "choice-compare")
    swipe(page, -112)
    expect(tid("pocket-progress")).to_have_text("2 / 3")
    tid("pocket-answer").fill("PRIVATE_LOCAL_ANSWER")
    tid("pocket-reveal").tap()
    tid("pocket-rate-3").tap()
    expect(tid("pocket-pending")).to_have_text("3")
    expect(tid("pocket-finish")).to_be_visible()
    events = [
        {k: v for k, v in row.items() if k not in {"local", "sequence"}}
        for row in page.evaluate(READ_DB, "outbox")
    ]
    assert len(events) == 3 and "PRIVATE_LOCAL_ANSWER" not in json.dumps(events)
    assert events[0]["confidence"] == 0.75
    assert all(
        event["timezone"] == "Asia/Tokyo" and event["scope_id"] for event in events
    )
    ids = [event["event_id"] for event in events]
    assert len(set(ids)) == 3
    # Simulate an earlier successful request whose acknowledgement was lost.
    route = "/api/mobile/sync-events"
    assert (
        desktop.post(route, data={"events": events[:1]}).json()["accepted"] == ids[:1]
    )
    with page.expect_response("**" + route, timeout=25_000) as response:
        context.set_offline(False)
    assert response.value.json()["duplicates"] == ids[:1]
    expect(tid("pocket-pending")).to_have_count(0, timeout=20_000)
    assert page.evaluate(READ_DB, "outbox") == []
    assert desktop.post(route, data={"events": events}).json()["duplicates"] == ids
    with closing(
        sqlite3.connect((data / "study.sqlite").as_uri() + "?mode=ro", uri=True)
    ) as db:
        payloads = db.execute("SELECT payload FROM mobile_events").fetchall()
        assert len(payloads) == 3 and "PRIVATE_LOCAL_ANSWER" not in str(payloads)
        logs = db.execute(
            """SELECT l.mastery_level,l.timezone,l.confidence FROM review_logs l
               JOIN srs_cards c ON c.id=l.card_id WHERE c.course='Orbit' ORDER BY l.id"""
        ).fetchall()
        assert logs == [
            (4, "Asia/Tokyo", 0.75),
            (1, "Asia/Tokyo", None),
            (3, "Asia/Tokyo", None),
        ]
    page.reload(wait_until="networkidle")
    for tab, text in (("nodes", "图谱精华"), ("kit", "考前急救表")):
        tid("pocket-tab-" + tab).tap()
        expect(page.get_by_role("heading", level=1)).to_have_text(text)
    tid("pocket-tab-cloze").tap()
    expect(tid("pocket-card")).to_be_visible()
    tid("pocket-reveal").tap()
    expect(tid("pocket-next")).to_be_visible()
    expect(tid("pocket-rate-4")).to_have_count(0)
    tid("pocket-sync").tap()
    expect(tid("pocket-pending")).to_have_count(0)

    # The desktop is a different origin. Its BroadcastChannel cannot help the phone.
    tid("pocket-course").select_option("Atlas")
    tid("pocket-filter-t0").tap()
    expect(tid("pocket-card")).to_be_visible()
    context.set_offline(True)
    expect(tid("pocket-sync")).to_contain_text("离线")
    tid("pocket-reveal").tap()
    expect(tid("pocket-next")).to_be_visible()
    assert desktop.post(
        "/api/course/rename", data={"course": "Atlas", "new_name": "Orion"}
    ).ok
    context.set_offline(False)
    expect(tid("pocket-course")).to_have_value("Orion")
    tid("pocket-sync").tap()
    expect(tid("pocket-pending")).to_have_count(0)
    expect(tid("pocket-filter-red")).to_contain_text("1")

    saved = desktop.post("/api/backups/create", data={}).json()["snapshot"]
    context.set_offline(True)
    expect(tid("pocket-sync")).to_contain_text("离线")
    tid("pocket-tab-cloze").tap()
    tid("pocket-reveal").tap()
    expect(tid("pocket-pending")).to_have_text("1")
    restored = desktop.post(
        "/api/backups/restore",
        data={"snapshot_id": saved["snapshot_id"], "confirm": True},
    )
    assert restored.ok and restored.json()["undo_snapshot_id"]
    context.set_offline(False)
    expect(tid("pocket-pending")).to_have_count(0)
    tid("pocket-device").tap()
    expect(page.get_by_text("导出隔离评分")).to_be_visible()
    with page.expect_download() as download:
        page.get_by_text("导出隔离评分").tap()
    [held] = json.loads(download.value.path().read_bytes())
    assert held["course"] == "Orion" and "local" not in held and "sequence" not in held
    tid("pocket-device").tap()
    assert desktop.post(
        "/api",
        data={
            "action": "mock_create",
            "course": "Orion",
            "mode": "closed",
            "count": 1,
            "offline": True,
        },
    ).ok
    page.reload(wait_until="networkidle")
    expect(page.get_by_text("电脑正在进行闭卷考试", exact=False)).to_be_visible()
    expect(tid("pocket-card")).to_have_count(0)
    assert "Orion" not in [s["course"] for s in page.evaluate(READ_DB, "snapshots")]
    assert not errors, errors
    print(
        f"PASS: 4 themes, 44px controls, {len(files)} cached app files, 0 idle rAF, 0 console/CSP errors"
    )
    print(
        "PASS: PIN, offline cold launch, touch swipes, cross-tab undo, lost ACK, 3 SQLite reviews for 3 event IDs"
    )
    print(
        "PASS: cloze, digest, exam kit, remote rename, red card, restore quarantine, export, exam lock"
    )
    browser.close()
    desktop.dispose()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--static", type=Path, default=ROOT / "cram_coach" / "static")
    parser.add_argument("--shots", type=Path)
    args = parser.parse_args()
    if args.shots:
        args.shots.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as tmp:
        data = Path(tmp).resolve() / "library"
        with server(args.python, data, args.static) as port, sync_playwright() as pw:
            run(pw, port, data, args.shots)


if __name__ == "__main__":
    main()

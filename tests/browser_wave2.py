"""Exercise the complete browser workspace with an isolated, offline demo library.

Run with a Playwright-capable Python. --python is the interpreter for the server.
Screenshots, when requested, contain only data from the bundled demo / this test.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from bench_v5 import demo_server
from playwright.sync_api import Page, expect, sync_playwright

INIT = """
localStorage.cc_course ??= 'Orbit';
localStorage.cc_lang ??= 'zh';
localStorage.cc_theme ??= 'alabaster';
window.rafCalls = 0;
const originalRequest = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = callback => {
    window.rafCalls++;
    return originalRequest(callback);
};
window.addEventListener('securitypolicyviolation', e => console.error('CSP', e.violatedDirective));
"""

# Compute sRGB contrast using the actual nested foreground/background colours.
# Only visible text nodes on flat surfaces count. Gradients need visual inspection.
CONTRAST = """
() => {
    const style = new Map();
    function css(el) {
        if (!style.has(el)) style.set(el, getComputedStyle(el));
        return style.get(el);
    }
    function rgba(colour) {
        if (colour.startsWith('color(srgb ')) {
            const [r,g,b,a=1] = colour.slice(11, -1).trim().split(/[ /]+/).map(Number);
            return [255*r, 255*g, 255*b, a];
        }
        if (!colour.startsWith('rgb')) return null;
        const [r, g, b, a=1] = colour.match(/[0-9.]+/g).map(Number);
        return [r,g,b,a];
    }
    function blend(front,back) {
        const a = front[3]+back[3]*(1-front[3]);
        if (a === 0) return [0,0,0,0];
        return [...front.slice(0,3).map((c,i) => (c*front[3]+(1-front[3])*back[i]*back[3])/a), a];
    }
    function l(c) {
        const [r,g,b] = c.slice(0,3).map(v => v/255).map(n => n <= .04045 ? n/12.92 : ((n+.055)/1.055)**2.4);
        return .2126*r+.7152*g+.0722*b+.05;
    }
    const texts = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    let t, checked = 0, min = 99;
    const failures = [];
    while (t = texts.nextNode()) {
        const text = t.textContent.trim(), el = t.parentElement;
        if (!text || !(el instanceof HTMLElement) || el.closest(':disabled, [hidden], .sr-only, [data-sonner-toaster]')) continue;
        if (!el.checkVisibility() || !el.getClientRects().length || el.offsetWidth < 2 || el.offsetHeight < 2 || css(el).visibility !== 'visible') continue;
        let front = rgba(css(el).color), back = [0,0,0,0], ok = !!front;
        for (let a=el; a && ok; a=a.parentElement) {
            const c=css(a), bg=rgba(c.backgroundColor);
            if (parseFloat(c.opacity)<.99 || (back[3]<1 && c.backgroundImage!=='none') || !bg) {ok=false;break}
            back = blend(back,bg);
        }
        if (!ok || back[3]<.999) continue;
        const x=l(blend(front, back)), y=l(back), ratio=Math.max(x/y,y/x);
        const px = parseFloat(css(el).fontSize);
        const large = px>=24 || (parseFloat(css(el).fontWeight)>=700 && px>=18.667);
        min = Math.min(min,ratio);
        checked++;
        if (ratio < (large?3:4.5)) failures.push([text.slice(0,30), el.className, ratio.toFixed(2)]);
    }
    return {checked,min:+min.toFixed(2),failures};
}
"""

# A Chromium ClipboardEvent avoids touching the operating system clipboard.
PASTE = """
async ([text, useField]) => {
  const data = new DataTransfer();
  if(text) data.setData('text/plain', text);
  else {
    const blob = await fetch('/assets/app-icon-192.png').then(response => response.blob());
    data.items.add(new File([blob], 'synthetic.png', {type:'image/png'}));
  }
  const target = useField ? document.activeElement : document.body;
  return !target.dispatchEvent(new ClipboardEvent('paste', {clipboardData:data,bubbles:true,cancelable:true}));
}
"""


class Workspace:
    def __init__(self, page: Page, url: str, output: Path | None):
        self.page, self.url, self.output = page, url, output
        self.tid = page.get_by_test_id
        self.errors: list[str] = []
        self.actions: list[dict] = []
        self.samples: dict[str, int] = {}
        self.audits: dict[str, dict] = {}
        page.set_default_timeout(6500)
        page.add_init_script(INIT)
        page.on("pageerror", lambda exc: self.errors.append(str(exc)))
        page.on(
            "console",
            lambda msg: self.errors.append(msg.text) if msg.type == "error" else None,
        )
        page.on("dialog", lambda d: d.accept())
        page.on("request", self.observe)

    def observe(self, req):
        address = urlsplit(req.url)
        if (
            address.scheme in ("http", "https")
            and address.netloc != urlsplit(self.url).netloc
        ):
            self.errors.append("External request " + address.hostname)
        if req.url == self.url + "/api" and req.method == "POST":
            self.actions.append(req.post_data_json)

    def post(self, action, **kwargs):
        res = self.page.request.post(
            self.url + "/api", data=dict(action=action, **kwargs)
        )
        assert res.ok, (action, res.status, res.text()[:230])
        return res.json()

    def settle(self, name, *, idle=True, audit=True):
        page = self.page
        page.evaluate("document.fonts.ready")
        page.wait_for_timeout(850)
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), name
        assert page.evaluate("""() => [...document.querySelectorAll('.nw-bar button')]
            .filter(el => el.checkVisibility()).every(el => {
                const rect = el.getBoundingClientRect();
                return rect.left >= -1 && rect.right <= innerWidth + 1;
            })"""), name
        if idle:
            # Include the normal end-of-feedback animation before measuring idle.
            page.locator("[data-sonner-toast]").first.wait_for(
                state="detached", timeout=8000
            )
            page.wait_for_timeout(200)
            page.evaluate("window.rafCalls=0")
            page.wait_for_timeout(1100)
            self.samples[name] = page.evaluate("window.rafCalls")
            assert not self.samples[name], (name, self.samples)
        if audit:
            self.audits[name] = page.evaluate(CONTRAST)
            assert self.audits[name]["checked"] > 10, self.audits[name]
        if self.output:
            page.screenshot(path=self.output / (name + ".png"))
        print(name, self.audits.get(name, {}), flush=True)
        assert not self.errors, self.errors

    def start(self):
        p, t = self.page, self.tid
        p.goto(self.url + "/?no_onboarding=1", wait_until="networkidle")
        t("priority-queue").wait_for()
        assert p.evaluate("""async () => {
            const n=window.rafCalls;
            await new Promise(resolve => requestAnimationFrame(resolve));
            return window.rafCalls>n;
        }""")
        for name in (
            "projected-retention",
            "current-retention",
            "deck-readiness",
            "mean-solve",
            "calibration-gap",
        ):
            expect(t(name)).to_have_text("—")
        for theme in ("alabaster", "obsidian", "warm", "crystal"):
            if theme != "alabaster":
                t("util-theme").click()
                t("theme-option-" + theme).click()
                p.keyboard.press("Escape")
                expect(t("theme-popover")).to_have_count(0)
            expect(p.locator("html")).to_have_attribute("data-theme", theme)
            self.settle("today-" + theme)
            t("all-courses").click()
            p.wait_for_timeout(460)
            self.audits[theme + "-expanded"] = p.evaluate(CONTRAST)
            t("all-courses").click()
        t("util-theme").click()
        t("density-compact").click()
        t("island-motion-off").click()
        p.reload(wait_until="networkidle")
        expect(p.locator("html")).to_have_attribute("data-density", "compact")
        expect(p.locator("html")).to_have_attribute("data-theme", "crystal")
        t("util-theme").click()
        expect(t("island-motion-off")).to_have_attribute("aria-pressed", "true")
        t("density-comfortable").click()
        t("theme-option-alabaster").click()
        t("island-motion-standard").click()
        t("util-lang").click()
        expect(p.locator("main h1")).to_have_text("Today")
        t("util-lang").click()
        p.keyboard.press("Escape")
        t("island-focus-toggle").click()
        t("focus-zen-toggle").click()
        expect(t("nav-dashboard")).not_to_be_visible()
        p.keyboard.press("Escape")
        expect(t("nav-dashboard")).to_be_visible()
        t("fit-details").click()
        t("fit-srs").click()
        expect(t("fit-result")).to_contain_text("0 / 20")
        t("fit-details").click()
        t("set-exam-date").click()
        t("exam-date-input").fill("")
        t("save-exam-date").click()
        expect(t("exam-readiness")).to_contain_text("设置日期后")
        expect(t("projected-retention")).to_have_text("—")
        t("set-exam-date").click()
        t("exam-date-input").fill((date.today() + timedelta(days=10)).isoformat())
        t("save-exam-date").click()
        expect(t("set-exam-date")).to_contain_text("10 天")
        t("plan-calendar").click()
        expect(t("panorama").locator(".nw-day")).to_have_count(7)
        t("panorama").get_by_text("下页").click()
        expect(t("panorama")).to_contain_text("8–")
        t("panorama").get_by_text("上页").click()
        expect(t("panorama")).to_contain_text("1–7")
        t("plan-calendar").click()
        t("cram-24h-toggle").click()
        expect(t("cram-24h-toggle")).to_have_attribute("aria-checked", "true")
        t("cram-24h-toggle").click()
        expect(t("cram-24h-toggle")).to_have_attribute("aria-checked", "false")

    def study(self):
        p, t = self.page, self.tid
        t("energy-minimum").click()
        expect(t("pack-minutes")).to_contain_text("/ 15")
        t("energy-rescue").click()
        expect(t("pack-minutes")).to_contain_text("/ 3")
        t("postponed").locator("summary").click()
        expect(t("postponed")).to_contain_text("今日时间不足")
        t("edit-budget").click()
        t("budget-input").fill("1")
        t("budget-input").press("Enter")
        expect(t("dashboard-primary-cta")).to_have_text("只做第一步")
        self.settle("rescue")
        t("dashboard-primary-cta").click()
        expect(t("practice-plan")).to_contain_text("确认已知")
        t("practice-next-btn").click()
        t("practice-plan-next").click()
        t("energy-minimum").click()
        expect(t("start-plan-item")).to_have_count(3)
        queue = self.post("priority_queue", course="Orbit", energy="minimum")["queue"]
        p.get_by_text("调整顺序", exact=True).click()
        p.get_by_label(re.compile("^下移 ")).first.click()
        p.get_by_text("完成", exact=True).first.click()
        t("dashboard-primary-cta").click()
        t("practice-plan").wait_for()
        assert [a for a in self.actions if a["action"] == "drill"][-1][
            "question_id"
        ] == queue[1]["question_id"]
        t("practice-next-btn").click()
        t("practice-next-btn").click()
        t("practice-intuition-input").fill("先找已知量")
        t("practice-intuition-submit").click()
        t("practice-answer-input").fill("11")
        assert p.evaluate("JSON.parse(sessionStorage.cc_draft_Orbit).text") == "11"
        p.locator(".study-space fieldset button").nth(3).click()
        t("practice-answer-input").press("Control+Enter")
        expect(t("practice-grade-result")).to_contain_text("11")
        assert not p.evaluate("!!sessionStorage.cc_draft_Orbit")
        self.settle("comparison")
        t("practice-plan-next").click()
        t("practice-plan").wait_for()
        assert [a for a in self.actions if a["action"] == "drill"][-1][
            "question_id"
        ] == queue[0]["question_id"]
        t("nav-dashboard").click()
        t("priority-queue").wait_for()
        actual = self.post("exam_readiness", course="Orbit")
        assert actual["metrics"]["calibrated_reviews"] > 0, actual
        expect(t("calibration-gap")).not_to_have_text("—")
        expect(t("mean-solve")).not_to_have_text("—")
        self.settle("after-practice")

    def tools(self):
        p, t = self.page, self.tid
        p.keyboard.press("Alt+5")
        t("graph-topic").first.wait_for()
        self.settle("graph")
        t("graph-filter").fill("2 ×")
        expect(t("graph-topic")).to_have_count(1)
        t("graph-tab-paths").click()
        expect(t("graph-path-list")).to_be_visible()
        t("graph-tab-mindmap").click()
        expect(t("graph-mindmap-canvas")).to_be_visible()
        t("nav-vision").click()
        expect(p.locator("main h1")).to_have_text("截图解题")
        self.settle("vision")
        t("util-theme").click()
        t("util-replay-onboarding").click()
        for number in range(1, 6):
            t(f"onboarding-step-{number}").wait_for()
            t("onboarding-next-btn").click()
        expect(t("onboarding-step-6")).to_contain_text("naiwa-coach")
        t("onboarding-finish-btn").click()
        t("nav-dashboard").click()
        t("priority-queue").wait_for()
        token = "OrbitRecall42"
        assert p.evaluate(PASTE, [token, False])
        expect(t("capture-text")).to_have_value(token)
        t("capture-text").focus()
        assert not p.evaluate(PASTE, ["field", True])
        t("capture-answer").fill("UnindexedKey17")
        t("capture-answer").press("Control+Enter")
        expect(t("source-page-body")).to_contain_text(token)
        expect(t("source-page-body")).not_to_contain_text("UnindexedKey17")
        p.keyboard.press("Escape")
        t("source-pane").wait_for(state="detached")
        assert p.evaluate(PASTE, ["", False])
        t("quick-capture").locator("img").wait_for()
        t("capture-text").fill("ImageField29")
        self.settle("capture")
        t("capture-save").click()
        expect(t("source-page-body")).to_contain_text("ImageField29")
        p.keyboard.press("Escape")
        t("source-pane").wait_for(state="detached")
        t("util-search").click()
        box = t("search-modal").get_by_role("combobox")
        expect(box).to_be_focused()
        box.fill(token)
        expect(t("search-result").first).to_contain_text(token)
        t("search-scope").click()
        expect(t("search-scope")).to_have_attribute("aria-pressed", "false")
        expect(t("search-result").first).to_contain_text(token)
        self.settle("search")
        count = sum(a["action"] == "search_evidence" for a in self.actions)
        box.fill("> ")
        expect(t("search-modal").get_by_text("切换课程", exact=True)).to_have_count(0)
        box.fill("> 备份")
        expect(t("search-result")).to_have_count(0)
        assert all(
            action.get("embedding_destination") == ""
            for action in self.actions
            if action["action"] == "search_evidence"
        )
        p.wait_for_timeout(310)
        assert sum(a["action"] == "search_evidence" for a in self.actions) == count
        p.keyboard.press("Escape")
        expect(t("util-search")).to_be_focused()
        t("course-switcher").click()
        p.locator(".nw-course-option").filter(has_text="Harbor").click()
        expect(t("course-switcher")).to_contain_text("Harbor")
        p.keyboard.press("Control+k")
        box.fill(token)
        t("search-result").first.click()
        expect(t("course-switcher")).to_contain_text("Orbit")
        expect(t("source-page-body")).to_contain_text(token)
        p.keyboard.press("Escape")
        t("source-pane").wait_for(state="detached")
        assert not self.errors, self.errors

    def exam(self):
        p, t = self.page, self.tid
        t("nav-mock").click()
        t("mock-mode-closed").click()
        t("mock-dur-60").click()
        self.settle("mock-setup")
        t("mock-create-btn").click()
        t("mock-active-exam").wait_for()
        expect(t("mock-countdown")).to_be_visible()
        p.set_viewport_size(dict(width=320, height=760))
        expect(t("mock-countdown")).to_be_visible()
        expect(t("mock-submit-btn")).to_have_text("立即交卷")
        self.settle("narrow-exam", idle=False)
        p.set_viewport_size(dict(width=1440, height=960))
        expect(t("nav-tutor")).to_be_disabled()
        expect(t("util-search")).to_be_disabled()
        assert not p.evaluate(PASTE, ["CannotCapture", False])
        p.keyboard.press("Control+k")
        expect(t("search-modal")).to_have_count(0)
        t("mock-answer-input").fill("12")
        t("mock-flag-btn").click()
        self.settle("mock-active")
        p.reload(wait_until="networkidle")
        t("mock-active-exam").wait_for()
        expect(t("mock-answer-input")).to_have_value("12")
        t("mock-submit-btn").click()
        t("mock-report").wait_for(timeout=20_000)
        expect(t("mock-final-score")).to_be_visible()
        expect(t("nav-tutor")).to_be_enabled()
        self.settle("mock-report")
        t("nav-dashboard").click()
        t("priority-queue").wait_for()
        t("nav-mock").click()
        t("mock-reopen-report-btn").first.click()
        expect(t("mock-report")).to_be_visible()

    def library(self):
        p, t = self.page, self.tid
        # Exercise a second tab with an in-progress answer, not just seeded keys.
        queued = self.post("priority_queue", course="Orbit")["queue"]
        question = next(task for task in queued if task["question_id"])
        self.post("drill", course="Orbit", question_id=question["question_id"])
        self.post("next", course="Orbit")
        self.post("next", course="Orbit")
        other = p.context.new_page()
        companion = Workspace(other, self.url, None)
        other.goto(self.url + "/?no_onboarding=1", wait_until="networkidle")
        u = companion.tid
        u("nav-practice").click()
        u("practice-intuition-input").fill("先核对计量单位")
        u("practice-intuition-submit").click()
        u("practice-answer-input").fill("保留这一行草稿")
        u("util-capture").click()
        u("capture-text").fill("第二个标签页")
        p.bring_to_front()
        t("util-backups").click()
        t("backup-health").wait_for()
        t("backup-retry").click()
        t("snapshot-create").click()
        manual = p.locator("article").filter(has_text="手动快照").first
        manual.wait_for()
        self.settle("library-backups")
        t("library-courses").click()
        harbor = t("library-course").filter(has_text="Harbor")
        harbor.get_by_test_id("course-archive").click()
        expect(harbor).to_contain_text("已归档")
        expect(u("capture-text")).to_have_value("第二个标签页")
        harbor.get_by_test_id("course-archive").click()
        expect(harbor).not_to_contain_text("已归档")
        expect(u("capture-text")).to_have_value("第二个标签页")
        other.keyboard.press("Escape")
        expect(u("practice-answer-input")).to_have_value("保留这一行草稿")
        p.evaluate("""() => {
            sessionStorage.cc_tutor_sid_Orbit_3 = "12";
            sessionStorage.cc_draft_Orbit = JSON.stringify({course:"Orbit", text:"draft"});
            localStorage.cc_tree_order_Orbit = "tree";
            sessionStorage.cc_draft_Orbit_1 = "preserve";
        }""")
        original = t("library-course").filter(has_text="Orbit")
        original.get_by_test_id("course-rename").click()
        t("course-confirm-input").fill("Harbor")
        expect(t("course-confirm")).to_be_disabled()
        name = "Nova_1"
        t("course-confirm-input").fill(name)
        t("course-confirm").click()
        nova = t("library-course").filter(has_text=name)
        expect(nova).to_contain_text("当前")
        expect(t("course-switcher")).to_contain_text(name)
        assert p.evaluate("""() => localStorage.cc_course === "Nova_1" &&
            sessionStorage.cc_tutor_sid_Nova_1_3 === "12" && !sessionStorage.cc_tutor_sid_Orbit_3 &&
            localStorage.cc_tree_order_Nova_1 === "tree" && !localStorage.cc_tree_order_Orbit &&
            JSON.parse(sessionStorage.cc_draft_Nova_1).course === "Nova_1" &&
            !sessionStorage.cc_draft_Orbit && sessionStorage.cc_draft_Orbit_1 === "preserve" """)
        expect(u("course-switcher")).to_contain_text(name)
        u("nav-practice").click()
        expect(u("practice-answer-input")).to_have_value("保留这一行草稿")
        assert not other.evaluate("!!sessionStorage.cc_draft_Orbit")
        other.set_viewport_size(dict(width=390, height=844))
        u("pocket-device").wait_for()
        other.evaluate("sessionStorage.cc_active_exam_Nova_1 = 'stale'")
        toggle = nova.get_by_test_id("course-archive")
        toggle.click()
        expect(nova).to_contain_text("已归档")
        expect(t("nav-practice")).to_be_disabled()
        expect(t("nav-graph")).to_be_enabled()
        toggle.click()
        expect(nova).not_to_contain_text("已归档")
        expect(t("nav-practice")).to_be_enabled()
        for immediate in (True, False):
            harbor = t("library-course").filter(has_text="Harbor")
            harbor.get_by_test_id("course-delete").click()
            t("course-confirm-input").fill("harbor")
            expect(t("course-confirm")).to_be_disabled()
            t("course-confirm-input").fill("Harbor")
            t("course-confirm").click()
            t("course-undo-now").wait_for()
            if immediate:
                t("course-undo-now").click()
            else:
                t("library-trash").click()
                t("course-recover").click()
                t("library-courses").click()
            expect(harbor).to_have_count(1)
        t("library-backups").click()
        manual.get_by_test_id("snapshot-choose").click()
        for warning in ("所有课程", "未提交草稿", "离线题包", "撤销点"):
            expect(t("snapshot-confirmation")).to_contain_text(warning)
        with p.expect_response(
            lambda r: r.url.endswith("/api")
            and r.request.post_data_json["action"] == "snapshot_restore"
        ) as request:
            t("snapshot-confirm").click()
        recovery = request.value.json()["undo_snapshot_id"]
        expect(t("restore-undo")).to_contain_text(recovery)
        expect(t("snapshot-undo")).to_be_enabled()
        assert p.evaluate("""() => !sessionStorage.cc_tutor_sid_Nova_1_3 && !sessionStorage.cc_draft_Nova_1
            && !sessionStorage.cc_draft_Orbit_1 && !localStorage.cc_tree_order_Nova_1
            && localStorage.cc_course !== "Nova_1" && localStorage.cc_theme === "alabaster" """)
        assert "Orbit" in {c["name"] for c in self.post("courses")["courses"]}
        self.settle("library-restored")
        other.wait_for_function(
            "!sessionStorage.cc_active_exam_Nova_1 && !sessionStorage.cc_draft_Nova_1"
        )
        other.set_viewport_size(dict(width=1320, height=870))
        expect(u("course-switcher")).not_to_contain_text(name)
        assert not companion.errors, companion.errors
        other.close()
        t("snapshot-undo").click()
        expect(t("restore-undo")).not_to_contain_text(recovery)
        t("library-courses").click()
        expect(nova).to_have_count(1)
        expect(original).to_have_count(0)
        assert not p.evaluate("!!sessionStorage.cc_draft_Nova_1")
        assert [
            a["snapshot_id"] for a in self.actions if a["action"] == "snapshot_restore"
        ][-1] == recovery
        self.settle("library-undo")

    def consent(self):
        p, t = self.page, self.tid
        target = "https://example.invalid/v1"

        # Simulate the displayed config only. The actual server remains offline.
        def settings(route):
            if (
                route.request.method != "POST"
                or route.request.post_data_json["action"] != "settings"
            ):
                route.continue_()
                return
            response = route.fetch()
            route.fulfill(
                response=response,
                json={
                    **response.json(),
                    "embedding_provider": "openai",
                    "base_url": target,
                },
            )

        def latest():
            return [a for a in self.actions if a["action"] == "search_evidence"][-1][
                "embedding_destination"
            ]

        p.route("**/api", settings)
        p.reload(wait_until="networkidle")
        t("util-search").click()
        box = t("search-modal").get_by_role("combobox")
        expect(t("search-remote")).to_be_disabled()
        box.fill("光帆")
        t("search-result").first.wait_for()
        assert latest() == ""
        t("search-remote").check()
        t("search-result").first.wait_for()
        assert latest() == target
        box.fill("面积")
        expect(t("search-remote")).not_to_be_checked()
        t("search-result").first.wait_for()
        assert latest() == ""
        t("search-remote").check()
        t("search-result").first.wait_for()
        assert latest() == target
        t("search-scope").click()
        expect(t("search-remote")).not_to_be_checked()
        t("search-result").first.wait_for()
        assert latest() == ""
        p.keyboard.press("Escape")
        p.unroute("**/api", settings)

    def concepts(self):
        p, t = self.page, self.tid
        name = "Plane"
        self.post("setup", course=name)
        for text in (
            "直角三角形面积\n两直角边的积再除以二",
            "等腰三角形\n两腰相等，两底角相等",
        ):
            self.post("quick_capture", course=name, text=text)
        p.evaluate("course => localStorage.cc_course = course", name)
        p.reload(wait_until="networkidle")
        expect(t("start-plan-item")).to_have_count(2)
        t("start-plan-item").last.click()
        t("topic-plan").wait_for()
        expect(t("tutor-reply-input")).to_be_editable()
        t("tutor-reply-input").fill("从底边中点作高")
        t("topic-plan-next").click()
        t("priority-queue").wait_for()
        t("start-plan-item").last.click()
        expect(t("tutor-reply-input")).to_have_value("从底边中点作高")
        assert self.post("exam_readiness", course=name)["review_streak"] == 0
        t("nav-dashboard").click()
        self.post("flashcards", course=name)
        queue = self.post("priority_queue", course=name)["queue"]
        expected = queue[-1]["card_id"]
        assert expected and expected != queue[0]["card_id"]
        p.reload(wait_until="networkidle")
        t("start-plan-item").last.click()
        t("card-plan").wait_for()
        t("fsrs-flip-btn").click()
        assert any(
            a.get("focus_card_id") == expected
            for a in self.actions
            if a["action"] == "review_queue"
        )
        t("fsrs-rate-4").click()
        t("card-plan-next").click()
        t("priority-queue").wait_for()
        assert [a["card_id"] for a in self.actions if a["action"] == "review"][
            -1
        ] == expected
        self.settle("concept-recall")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--static", default="")
    parser.add_argument("--shots", type=Path)
    args = parser.parse_args()
    if args.shots:
        args.shots.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory() as folder,
        demo_server(args.python, folder, args.static) as url,
        sync_playwright() as pw,
    ):
        browser = pw.chromium.launch(args=["--renderer-process-limit=2"])
        context = browser.new_context(viewport=dict(width=1440, height=960))
        page = context.new_page()
        suite = Workspace(page, url, args.shots)
        try:
            suite.start()
            suite.study()
            suite.tools()
            suite.exam()
            suite.library()
            suite.consent()
            suite.concepts()
            assert not suite.errors, suite.errors
            print("Samples", json.dumps(suite.samples))
            minimum = min(row["min"] for row in suite.audits.values())
            print("Contrast", sum(r["checked"] for r in suite.audits.values()), minimum)
            assert not [v for v in suite.audits.values() if v["failures"]]
        except Exception:
            if args.shots:
                page.screenshot(path=args.shots / "failed.png")
            print("Errors", suite.errors, page.locator("body").inner_text()[-550:])
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    main()

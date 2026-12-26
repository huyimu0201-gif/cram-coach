"""Reproduce the public WebP screenshots from the shipped build and demo only.

Use a Playwright Python, optionally passing --python for the backend interpreter.
The output goes to a dedicated directory so a failed run cannot partially replace
the published set. This script never opens a user's existing server or browser.
"""

from __future__ import annotations

import argparse
import base64
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from bench_v5 import demo_server
from playwright.sync_api import Browser, Page, expect, sync_playwright


class Gallery:
    def __init__(
        self, browser: Browser, url: str, directory: Path, preview: Path | None
    ):
        self.browser = browser
        self.url = url
        self.directory = directory
        self.preview = preview
        self.errors: list[str] = []

    def page(self, *, phone=False):
        context = self.browser.new_context(
            viewport=dict(width=390, height=844)
            if phone
            else dict(width=1440, height=944),
            device_scale_factor=2,
            is_mobile=phone,
            has_touch=phone,
            locale="zh-CN",
            timezone_id="Asia/Shanghai",
        )

        def guard(route):
            target = urlsplit(route.request.url)
            if (
                target.scheme in ("http", "https")
                and target.netloc != urlsplit(self.url).netloc
            ):
                self.errors.append("unexpected destination")
                route.abort()
            else:
                route.continue_()

        context.route("**/*", guard)
        page = context.new_page()
        page.set_default_timeout(12000)
        page.add_init_script("""
          localStorage.cc_lang ??= 'zh';
          localStorage.cc_course ??= 'Orbit';
          localStorage.cc_theme ??= 'alabaster';
          addEventListener('securitypolicyviolation', e => console.error('CSP', e.violatedDirective));
        """)
        page.on("pageerror", lambda error: self.errors.append(str(error)))
        page.on(
            "console",
            lambda msg: self.errors.append(msg.text) if msg.type == "error" else None,
        )
        return page

    def capture(self, page: Page, name: str):
        page.mouse.move(1, 1)
        page.evaluate("document.fonts.ready")
        page.locator("[data-sonner-toast]").first.wait_for(state="detached")
        page.wait_for_timeout(1000)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        text = page.locator("body").inner_text()
        assert not re.search(
            r"(?:[A-Z]:[\\/]|/(?:Users|home|tmp)/|@|Cram Coach|localhost|127\.0\.0\.1)",
            text,
            re.I,
        )
        assert not self.errors, self.errors
        if self.preview:
            page.screenshot(path=self.preview / (name + ".png"), scale="css")
        cdp = page.context.new_cdp_session(page)
        clip = page.evaluate("""() => ({x: scrollX, y: scrollY, width: innerWidth,
          height: innerHeight, scale: devicePixelRatio})""")
        data = cdp.send(
            "Page.captureScreenshot",
            {"format": "webp", "quality": 94, "fromSurface": True, "clip": clip},
        )
        cdp.detach()
        image = base64.b64decode(data["data"])
        assert image[:4] == b"RIFF" and image[8:12] == b"WEBP"
        (self.directory / (name + ".webp")).write_bytes(image)
        size = page.evaluate(
            """async raw => {
            const bytes = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
            const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/webp' }));
            const size = [bitmap.width, bitmap.height];
            bitmap.close();
            return size;
        }""",
            data["data"],
        )
        assert size == [2 * clip["width"], 2 * clip["height"]], size
        print(name, size, len(image), flush=True)

    def pocket(self):
        p = self.page(phone=True)
        t = p.get_by_test_id
        p.goto(self.url + "/?pocket=1", wait_until="networkidle")
        t("pocket-card").wait_for()
        if t("pocket-course").input_value() != "Orbit":
            t("pocket-course").select_option("Orbit")
        expect(t("pocket-stem")).to_contain_text("3 × 4")
        p.wait_for_function("navigator.serviceWorker.controller !== null")
        p.context.set_offline(True)
        expect(t("pocket-sync")).to_contain_text("离线")
        t("pocket-answer").fill("12")
        p.get_by_label("答对的把握").select_option("0.75")
        t("pocket-reveal").tap()
        t("pocket-rate-4").tap()
        t("pocket-choice-C").tap()
        expect(t("pocket-pending")).to_have_text("1")
        self.capture(p, "shot-pocket")
        t("pocket-device").tap()
        p.get_by_label("阅读主题").select_option("obsidian")
        t("pocket-device").tap()
        t("pocket-reveal").tap()
        expect(t("pocket-rate-4")).to_be_in_viewport()
        self.capture(p, "shot-pocket-review")
        p.context.close()

    def workspace(self):
        p = self.page()
        t = p.get_by_test_id

        def post(action, **kwargs):
            response = p.request.post(
                self.url + "/api", data=dict(action=action, course="Orbit", **kwargs)
            )
            assert response.ok, (action, response.status)
            return response.json()

        # Seed two actual timed reviews. All totals, forecasts, dates and priority
        # rankings below are computed by the same backend as the installed app.
        for i, card in enumerate(post("flashcards")["cards"]):
            post(
                "review",
                card_id=card["id"],
                mastery_level=4 + i % 2,
                duration_ms=124000 + 22000 * i,
                confidence=0.75 + 0.25 * (i % 2),
                closed_book=True,
                recall_score=1,
                timezone="Asia/Shanghai",
            )
        assert post("exam_readiness")["projected_retention"] is not None
        p.goto(self.url + "/?no_onboarding=1", wait_until="networkidle")

        def switch(theme, lang="zh"):
            p.evaluate(
                """([theme,lang]) => {
              localStorage.cc_theme = theme;
              localStorage.cc_lang = lang;
            }""",
                [theme, lang],
            )
            p.reload(wait_until="networkidle")
            expect(p.locator("html")).to_have_attribute("data-theme", theme)
            t("priority-queue").wait_for()

        def minimum():
            t("energy-minimum").click()
            expect(t("start-plan-item")).to_have_count(3)
            t("projected-retention").wait_for()

        minimum()
        self.capture(p, "shot-cockpit")
        switch("alabaster", "en")
        minimum()
        self.capture(p, "shot-today-en")
        p.set_viewport_size(dict(width=1440, height=992))
        switch("obsidian")
        t("energy-rescue").click()
        t("postponed").locator("summary").click()
        self.capture(p, "shot-obsidian")
        p.set_viewport_size(dict(width=1440, height=1040))
        switch("crystal")
        minimum()
        t("start-plan-item").nth(1).click()
        expect(t("practice-stem")).to_contain_text("缎带")
        t("practice-next-btn").click()
        t("practice-next-btn").click()
        t("practice-intuition-input").fill("先找长和宽，再核对题目要求的单位。")
        t("practice-intuition-submit").click()
        p.locator(".study-choices button").nth(1).click()
        expect(t("practice-answer-input")).to_have_value("B")
        p.locator(".study-space fieldset button").nth(3).click()
        t("practice-answer-input").press("Control+Enter")
        t("practice-grade-result").wait_for()
        self.capture(p, "shot-practice")
        p.set_viewport_size(dict(width=1440, height=1000))
        switch("warm")
        t("nav-tutor").click()
        t("problem-first-card").wait_for()
        t("tutor-hint-btn").click()
        expect(t("tutor-hint-btn")).to_contain_text("2/2")
        self.capture(p, "shot-tutor")
        p.context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--preview", type=Path)
    args = parser.parse_args()
    for directory in (args.output, args.preview):
        if directory:
            directory.mkdir(parents=True, exist_ok=True)
    with (
        TemporaryDirectory() as folder,
        demo_server(args.python, folder) as url,
        sync_playwright() as pw,
    ):
        browser = pw.chromium.launch(args=["--renderer-process-limit=2"])
        try:
            gallery = Gallery(browser, url, args.output, args.preview)
            gallery.pocket()
            gallery.workspace()
            assert not gallery.errors, gallery.errors
        finally:
            browser.close()


if __name__ == "__main__":
    main()

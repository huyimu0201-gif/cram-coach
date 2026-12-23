"""Optional real-browser acceptance. Run with Playwright and Chromium installed."""

import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cram_coach.service import handle
from cram_coach.web import server

with TemporaryDirectory() as tmp, sync_playwright() as pw:
    data = Path(tmp) / "private"
    with server(data, 0) as srv:
        Thread(target=srv.serve_forever, daemon=True).start()
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 1360, "height": 900})
        page.set_default_timeout(4000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"http://127.0.0.1:{srv.server_port}")
        page.get_by_text("从一道题开始。").wait_for()
        if "--demo" in sys.argv:
            page.get_by_text("体验示例课程").click()
        else:
            src = Path(tmp) / "library"
            src.mkdir()
            (src / "questions.md").write_text(
                "---\ntitle: 轨道测量\n---\n## 第 3 页\nAnchor: S = a × b\nQ: 3 × 4 = ?\nAnswer: 12",
                encoding="utf8",
            )
            handle(data, "ingest", "Orbit", path=str(src), template="stem_formula")
            page.reload()

        def click(s):
            page.get_by_role("button", name=s).first.click()

        click("开始练习")
        click("查看关键词")
        click("写下预判")
        page.locator("textarea").fill("应该比一条边更大")
        if "--shot" in sys.argv:
            import tempfile

            page.screenshot(path=str(Path(tempfile.gettempdir()) / "cc-ui.png"))
        click("提交预判")
        click("离线桥接")
        page.locator("dialog textarea").first.wait_for()
        assert "<<<MATERIAL" in page.locator("dialog textarea").first.input_value()
        click("✕")
        page.locator("textarea:visible").fill("11")
        click("提交批改")
        page.get_by_text("更新错因").wait_for()
        click("考场表述")
        click("小抄")
        page.locator("dialog pre").wait_for()
        page.keyboard.press("Escape")
        page.keyboard.press("Control+k")
        page.locator("dialog input").fill("Orbit")
        page.keyboard.press("Escape")
        click("模型设置")
        click("保存")
        click("EN")
        page.get_by_text("Next question").wait_for()
        assert not errors, errors
        print("Chromium", browser.version, "OK")
        browser.close()
        srv.shutdown()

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

        def snapshot(name):
            if "--shot" in sys.argv:
                import tempfile

                page.wait_for_timeout(380)
                page.screenshot(
                    path=str(Path(tempfile.gettempdir()) / f"cc-{name}.png")
                )

        snapshot("intro")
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

        page.get_by_text("开始练习", exact=False).first.wait_for()
        snapshot("home")
        click("开始练习")
        click("查看关键词")
        click("写下预判")
        page.locator("textarea").fill("应该比一条边更大")
        snapshot("ui")
        click("专注")
        assert not page.locator("header").is_visible()
        click("退出专注")
        page.keyboard.press("Control+k")
        field = page.get_by_role("combobox", name="快速查找")
        field.fill("Orbit")
        assert page.locator("dialog").get_by_role("option", name="Orbit").is_visible()
        field.fill("")
        field.press("ArrowDown")
        assert field.get_attribute("aria-activedescendant") == "match-1"
        field.press("Home")
        assert field.get_attribute("aria-activedescendant") == "match-0"
        field.fill("3 × 4")
        page.locator(".hit").first.wait_for()
        snapshot("palette")
        field.press("Enter")
        page.locator("dialog mark").wait_for()
        page.keyboard.press("Escape")
        assert page.locator("textarea:visible").input_value() == "应该比一条边更大"
        click("切换深色")
        snapshot("dark")
        page.set_viewport_size({"width": 390, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        snapshot("mobile")
        page.set_viewport_size({"width": 1360, "height": 900})
        page.locator("textarea:visible").press("Control+Enter")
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
        page.get_by_text("服务地址与超时").click()
        timeout_field = page.get_by_label("超时秒数")
        timeout_field.scroll_into_view_if_needed()
        assert (
            timeout_field.bounding_box()["y"] + timeout_field.bounding_box()["height"]
            <= page.get_by_role("button", name="保存", exact=True).bounding_box()["y"]
        )
        snapshot("models")
        page.get_by_role("button", name="保存", exact=True).click()
        click("EN")
        page.get_by_text("Next question").wait_for()
        long_src = Path(tmp) / "extended"
        long_src.mkdir()
        (long_src / "questions.md").write_text(
            "Q: " + ("测量光帆的边长，并比较两个矩形的面积。" * 55) + "\nAnswer: 3",
            encoding="utf8",
        )
        handle(data, "ingest", "Extended", path=str(long_src))
        page.reload()
        page.get_by_label("Switch course").select_option("Extended")
        click("Start →")
        page.locator(".stem").wait_for()
        for width in (390, 1024):
            page.set_viewport_size({"width": width, "height": 820})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            assert page.locator(".paper").evaluate("e=>e.scrollWidth<=e.clientWidth")
        assert not errors, errors
        print("Chromium", browser.version, "OK")
        browser.close()
        srv.shutdown()

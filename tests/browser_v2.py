"""Full browser acceptance with an isolated HTTP model. No real accounts required."""

import json
import os
from pathlib import Path
import sys
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from tempfile import TemporaryDirectory
from threading import Thread, Event
from time import perf_counter
from unittest.mock import patch
from contextlib import contextmanager

from playwright.sync_api import sync_playwright, expect

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cram_coach.web import server
from cram_coach.service import handle


class Tutor(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert request["stream"]
        prompt = request["messages"][0]["content"]
        self.server.prompts.append(prompt)
        material = json.JSONDecoder().raw_decode(
            prompt.split("<<<MATERIAL ")[1].split("\n", 1)[1]
        )[0]
        pages = material.get("pages", [])
        if "同义考点" in prompt:
            ids = {p["num"]: p["id"] for p in pages}
            answer = {
                "concepts": [
                    dict(
                        chapter="光帆",
                        title="方格",
                        stars=1,
                        pages=[ids[7]],
                        prereqs=[],
                    ),
                    dict(
                        chapter="光帆",
                        title="面积",
                        stars=3,
                        pages=[ids[3]],
                        prereqs=["方格"],
                    ),
                    dict(
                        chapter="光帆",
                        title="周长",
                        stars=2,
                        pages=[ids[5]],
                        prereqs=[],
                    ),
                ]
            }
        elif "针对性练习" in prompt:
            answer = {
                "questions": [
                    dict(
                        page_id=pages[0]["id"],
                        stem="交接时刻需要登记吗？",
                        answer="需要",
                        analysis="交接清单包括时刻。",
                    )
                ]
            }
        elif "message" in material:
            assert material["card"]
            answer = "一排有四格，三排共有 $3 \\times 4$ 格。(questions.md p.3)"
        elif pages:
            answer = dict(
                intuition="换成棋盘观察" if "旧卡" in prompt else "想象三排瓷砖",
                definition="面积 $S=a \\times b$ (questions.md p.3)",
                reasoning="每排长度一致。\n$$\\frac{12}{3}=4$$",
                example="### 核对\n- 看单位\n- 数格子\n\n| 行 | 列 |\n|---|---|\n| 3 | 4 |\n\n"
                + chr(96) * 3
                + "text\n3 x 4\n"
                + chr(96) * 3
                + "\n\n<em>literal</em>",
                mistakes="❌ 数边长 → ✓ 数方格",
                checks=[
                    dict(
                        question="一排四格，三排几格？",
                        hint="用三次加法",
                        answer="十二格",
                    )
                ],
            )
        else:
            answer = "OK"
        if isinstance(answer, dict):
            answer = json.dumps(answer, ensure_ascii=False)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        try:
            for i in range(0, len(answer), 32):
                payload = {"choices": [dict(delta=dict(content=answer[i : i + 32]))]}
                self.wfile.write(("data: " + json.dumps(payload) + "\n\n").encode())
                self.wfile.flush()
                if i == 0:
                    self.server.release.wait(10)
            self.wfile.write(b"data: [DONE]\n\n")
        except ConnectionError:
            pass


@contextmanager
def running(app):
    with app:
        thread = Thread(target=app.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{app.server_port}"
        finally:
            app.shutdown()
            thread.join()


def check(page, url, data, tutor, endpoint):
    problems = []

    def record(msg):
        if msg.type == "error" or "Content Security Policy" in msg.text:
            problems.append(msg.text)

    page.on("console", record)
    page.on("pageerror", lambda e: problems.append(str(e)))
    page.on(
        "request",
        lambda r: problems.append("external load")
        if not r.url.startswith(url + "/")
        else None,
    )
    page.add_init_script(
        "addEventListener('securitypolicyviolation',e=>console.error('CSP '+e.violatedDirective))"
    )
    page.set_default_timeout(7000)
    loc = page.locator

    def click(name):
        page.get_by_role("button", name=name, exact=True).click()

    def fits():
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), (
            page.viewport_size
        )

    def size(width):
        page.set_viewport_size({"width": width, "height": 870})
        fits()

    def passed(label):
        assert not problems, problems
        print("PASS", label, flush=True)

    page.goto(url, wait_until="networkidle")
    expect(loc(".welcome button")).to_have_count(2)
    assert not loc("dialog").is_visible()
    size(320)
    size(1360)
    loc(".start-actions .primary").click()
    loc(".learn-heading").wait_for()
    assert loc("#hint").is_visible() and not loc("dialog").is_visible()
    passed("welcome and demo")
    for name in ["obsidian", "warm", "alabaster", "crystal"]:
        click("外观")
        loc(f".preset[data-theme={name}]").click()
        expect(loc("html")).to_have_attribute("data-theme", name)
        fits()
    passed("four themes")
    loc(".learn-topic").nth(1).click()
    loc(".learn-card .katex-display").first.wait_for()
    loc(".learn-definition .md-cite").first.click()
    expect(loc("dialog")).to_contain_text("p.5")
    page.keyboard.press("Escape")
    loc(".learn-topic").first.click()
    loc(".learn-source").first.wait_for()
    click("复制离线提示词")
    page.get_by_text("提示词已复制").wait_for()
    assert "<<<MATERIAL" in page.evaluate("navigator.clipboard.readText()")
    passed("offline lesson, citation, prompt")
    click("模型设置")
    report = {
        name: dict(available=True, verified=True, flags=[])
        for name in ("doubao", "claude", "codex", "agy")
    }
    with patch("cram_coach.providers.doctor", return_value=report):
        click("一键诊断")
        expect(loc(".hub-report .ready")).to_have_count(4)
    for key in ("doubao", "codex", "claude", "agy", "cli"):
        page.get_by_label("终端向导").select_option(key)
        expect(loc(".hub-steps li")).to_have_count(3)
        if key != "cli":
            expect(loc(".hub-link")).to_have_attribute("rel", "noopener noreferrer")
            expect(loc(".hub-link")).to_have_attribute("target", "_blank")
    click("API Key")
    for key in ("openai", "deepseek", "gemini", "gateway"):
        page.get_by_label("API 服务商").select_option(key)
        expect(loc(".hub-steps li")).to_have_count(3)
    click("Ollama")
    click("用于核心任务")
    page.get_by_label("本地 API 地址").fill(endpoint + "/v1")
    page.get_by_label("精讲正文字符上限").fill("4")
    secret = "fictional-demo-sentinel"
    loc("input[type=password]").fill(secret)
    click("保存")
    expect(loc("dialog")).not_to_be_visible()
    assert secret not in page.content() and secret not in str(handle(data, "settings"))
    assert handle(data, "settings")["has_api_key"]
    page.get_by_text("本节关联页较多", exact=False).wait_for()
    page.get_by_text("本节关联页较多", exact=False).click()
    loc(".learn-check input").last.check()
    click("应用优先页")
    expect(loc(".learn-source").first).to_contain_text("p.7")
    click("模型设置")
    expect(loc("input[type=password]")).to_have_value("")
    page.get_by_label("精讲正文字符上限").fill("12000")
    size(375)
    assert loc("dialog").evaluate("d=>d.scrollWidth<=d.clientWidth")
    click("保存")
    expect(loc("dialog")).not_to_be_visible()
    expect(loc(".learn-check")).to_have_count(0)
    size(1360)
    passed("guides and write-only key")

    tutor.release.clear()
    click("生成精讲")
    expect(loc("#island")).to_have_attribute("data-state", "streaming")
    expect(loc(".learn-reader>.learn-stream")).to_contain_text("三排瓷砖")
    chat = page.get_by_label("追问内容")
    chat.fill("为什么？")
    tutor.release.set()
    expect(loc(".learn-card>section")).to_have_count(6)
    expect(chat).to_be_focused()
    expect(loc("#live")).to_be_empty()
    expect(loc("#island")).to_have_attribute("data-state", "idle")
    assert loc(".learn-card .katex").count() >= 2
    assert loc(".learn-card table").count() == 1
    assert loc(".learn-card .md-copy").count() == 1
    assert loc(".learn-card .md-wrong").count() and loc(".learn-card .md-right").count()
    assert "<em>literal</em>" in loc(".learn-card").inner_text()
    assert not loc(".learn-example em").count()
    passed("SSE lesson, island, focus and Markdown")
    loc(".learn-checks summary").click()
    loc(".learn-checks textarea").fill("七")
    assert "十二格" not in loc(".learn-checks").inner_text()
    click("核对回答")
    expect(loc(".learn-hint")).to_contain_text("用三次加法")
    assert "十二格" not in loc(".learn-checks").inner_text()
    click("查看答案")
    expect(loc(".learn-checks")).to_contain_text("十二格")
    passed("microcheck hint before reveal")
    page.reload(wait_until="networkidle")
    expect(chat).to_have_value("为什么？")
    tutor.release.clear()
    click("发送追问")
    expect(loc(".learn-chat .learn-stream")).to_contain_text("一排有四格")
    chat.fill("保留新草稿")
    tutor.release.set()
    expect(loc(".learn-history .learn-reply")).to_have_count(1)
    expect(chat).to_have_value("保留新草稿")
    click("还是不懂，换个角度重讲")
    expect(loc(".learn-intuition")).to_contain_text("换成棋盘观察")
    page.reload(wait_until="networkidle")
    expect(loc(".learn-history .learn-reply")).to_have_count(1)
    expect(chat).to_have_value("保留新草稿")
    passed("follow-up stream, persistent drafts, rethink")
    for action in ["取消", "转离线桥接"]:
        tutor.release.clear()
        click("重新生成")
        expect(loc(".learn-reader>.learn-stream")).to_contain_text("三排瓷砖")
        click(action)
        expect(loc("#live")).to_be_empty()
        tutor.release.set()
        if action != "取消":
            assert "<<<MATERIAL" in loc("dialog textarea").first.input_value()
            page.keyboard.press("Escape")
        expect(loc(".learn-intuition")).to_contain_text("换成棋盘观察")
    passed("cancel and switch to offline")

    click("编辑精讲卡")
    loc(".learn-edit textarea").first.fill("三排新方格")
    click("保存精讲卡")
    expect(loc(".learn-intuition")).to_contain_text("三排新方格")
    page.get_by_label("个人笔记").fill("记下单位")
    click("保存笔记")
    page.get_by_text("笔记已保存").wait_for()
    page.reload(wait_until="networkidle")
    expect(page.get_by_label("个人笔记")).to_have_value("记下单位")
    passed("edited lesson and notes")
    for width in (320, 390, 768, 1024, 1360):
        size(width)
    click("练本节配套题 · 开始练习 →")
    click("查看关键词 →")
    click("写下预判 →")
    answer = loc(".composer textarea")
    answer.fill("长度增加面积更大")
    click("精讲复习")
    loc(".learn-card").wait_for()
    click("刷题实战")
    expect(answer).to_have_value("长度增加面积更大")
    answer.press("Control+Enter")
    click_target = page.get_by_role("button", name="提交批改", exact=True)
    click_target.wait_for()
    answer.fill("12")
    page.reload(wait_until="networkidle")
    expect(answer).to_have_value("12")
    click_target.click()
    page.get_by_label("蒙对/不确定").check()
    expect(loc(".guess input:enabled")).to_be_checked()
    assert handle(data, "status", "Orbit")["graded_score"] == 100
    click("小抄")
    expect(loc("dialog pre")).to_contain_text("蒙对/不确定")
    page.keyboard.press("Escape")
    click("精讲复习")
    expect(page.get_by_label("掌握度")).to_have_value("1")
    passed("practice, saved answer, confidence and review")
    click("AI 归并考点")
    expect(loc(".learn-topic")).to_have_count(3)
    click("课程全景")
    expect(loc(".learn-plan tbody tr")).to_have_count(7)
    expect(loc(".learn-matrix tbody tr")).to_have_count(3)
    expect(loc(".learn-map")).to_contain_text("方格")
    for width in (320, 390, 768, 1024, 1360):
        size(width)
    click("归档")
    expect(loc("dialog[open]")).to_contain_text("S = a")
    page.keyboard.press("Escape")
    expect(loc("dialog")).not_to_be_visible()
    passed("merge, prerequisites, matrix, calendar, archive")
    page.get_by_label("切换课程").select_option("Harbor")
    loc(".learn-sprint").wait_for()
    click("生成配套题并练习")
    expect(loc(".paper")).to_contain_text("AI-generated")
    expect(loc(".paper")).to_contain_text("交接时刻需要登记吗")
    size(390)
    page.emulate_media(reduced_motion="reduce")
    assert (
        loc("#island .pick").evaluate("n=>getComputedStyle(n,'::before').animationName")
        == "none"
    )
    assert all("<<<MATERIAL" in s for s in tutor.prompts)
    passed("emergency, generated practice and reduced motion")
    size(1360)
    for i, title in enumerate(("Blue sail", "Golden sail")):
        folder = data.parent / f"version{i}"
        folder.mkdir()
        (folder / "chapter.md").write_text(
            f"Anchor: Sky\n{title} (chapter.md p.1)", encoding="utf8"
        )
        handle(data, "ingest", "Sky", path=folder)
    page.reload(wait_until="networkidle")
    page.get_by_label("切换课程").select_option("Sky")
    expect(loc(".course h2")).to_have_text("Sky")
    click("精讲复习")
    loc(".learn-source .md-cite").first.click()
    expect(loc("dialog[open] button")).to_have_count(3)
    loc("dialog[open] button").filter(has_text="Golden sail").click()
    expect(loc("dialog pre")).to_contain_text("Golden sail")
    passed("same-name source resolution")
    passed("no console errors, CSP violations or external assets")


def main():
    started = perf_counter()
    for key in list(os.environ):
        if key.startswith("CRAM_COACH_"):
            del os.environ[key]
    with TemporaryDirectory() as folder, sync_playwright() as pw:
        data = Path(folder) / "demo"
        tutor = ThreadingHTTPServer(("127.0.0.1", 0), Tutor)
        tutor.prompts = []
        tutor.release = Event()
        tutor.release.set()
        with running(tutor) as endpoint, running(server(data, 0)) as url:
            browser = pw.chromium.launch()
            try:
                page = browser.new_page(
                    viewport={"width": 1360, "height": 900},
                    permissions=["clipboard-read", "clipboard-write"],
                )
                check(page, url, data, tutor, endpoint)
                print(
                    "Chromium",
                    browser.version,
                    "OK",
                    round(perf_counter() - started, 2),
                    "s",
                )
            finally:
                tutor.release.set()
                browser.close()


if __name__ == "__main__":
    main()

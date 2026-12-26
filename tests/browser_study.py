"""Extra Wave 2 study checks against an isolated synthetic Orbit course."""

import argparse
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from bench_v5 import demo_server


def exercise(url):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page(
                viewport={"width": 1440, "height": 900}, timezone_id="Asia/Tokyo"
            )
            page.set_default_timeout(10000)
            calls, errors = [], []

            def post(action, **data):
                response = page.request.post(
                    url + "/api",
                    data={
                        "course": "Orbit",
                        "timezone": "Asia/Tokyo",
                        "action": action,
                        **data,
                    },
                )
                assert response.ok and "error" not in response.json()
                return response.json()

            def requests(action):
                return [r for r in calls if r.get("task", r["action"]) == action]

            def observe(request):
                if request.url.startswith(("http://", "https://")) and not (
                    request.url.startswith(url + "/")
                ):
                    errors.append("external request")
                if request.method == "POST" and request.url == url + "/api":
                    calls.append(request.post_data_json)

            def check_idle():
                # No Playwright polling, locator or screenshot work during measurement.
                page.wait_for_timeout(1100)
                page.evaluate("window.studyFrames = 0")
                page.wait_for_timeout(1200)
                assert page.evaluate("window.studyFrames") == 0

            tomorrow = (
                datetime.now(timezone(timedelta(hours=9))).date() + timedelta(days=1)
            ).isoformat()
            post("setup", exam=tomorrow)
            queue = post("priority_queue", minutes=120)["queue"]
            target = next(row for row in queue if row["concept_id"] == 2)
            question = post(
                "drill",
                question_id=target["question_id"],
                concept_id=target["concept_id"],
            )
            assert question["step"] == 1
            assert question["id"] == target["question_id"]
            assert not question["answer"]
            page.add_init_script(
                """
                localStorage.cc_course="Orbit";
                localStorage.cc_theme="alabaster";
                localStorage.cc_lang="zh";
                window.studyFrames=0;
                const request = window.requestAnimationFrame.bind(window);
                window.requestAnimationFrame = callback => {
                    ++window.studyFrames;
                    return request(callback);
                };
                addEventListener('securitypolicyviolation', () => console.error("CSP"));
                """
            )
            page.on("request", observe)
            page.on("pageerror", lambda exc: errors.append(str(exc)))
            page.on(
                "console",
                lambda msg: errors.append(msg.text) if msg.type == "error" else None,
            )
            tid = page.get_by_test_id
            page.goto(url + "/?no_onboarding=1", wait_until="networkidle")
            tid("nav-practice").click()
            expect(tid("practice-stem")).to_contain_text(question["stem"])
            assert not requests("next")
            expect(tid("practice-answer-input")).to_have_count(0)
            expect(tid("practice-grade-result")).to_have_count(0)
            tid("practice-open-source").click()
            tid("source-pane").wait_for()
            # Opening the source must survive leaving and resuming this attempt.
            assert page.evaluate("sessionStorage.cc_practice_hint_Orbit") == str(
                question["id"]
            )
            tid("nav-tutor").click()
            tid("problem-first-card").wait_for()
            expect(tid("tutor-reveal-btn")).to_have_count(0)
            tid("tutor-open-source").click()
            tid("source-pane").wait_for()
            assert requests("tutor_hint")[-1]["peeked_answer"]
            tid("source-pane").get_by_label("收起原页").click()
            tid("tutor-hint-btn").click()
            expect(tid("tutor-hint-btn")).to_contain_text("2/2")
            expect(tid("tutor-reveal-btn")).to_have_count(0)
            tid("tutor-hint-btn").click()
            tid("tutor-reveal-btn").click()
            expect(tid("tutor-stream")).to_contain_text("只列出关键设定")
            expect(tid("tutor-reveal-btn")).to_have_count(0)
            expect(tid("problem-first-variant")).to_have_count(0)
            expect(tid("tutor-stream")).not_to_contain_text("原题核验")
            check_idle()
            print("tutor source, two hints, one-step reveal, no spoilers, idle OK")

            tid("nav-practice").click()
            expect(tid("practice-stem")).to_contain_text(question["stem"])
            expect(page.locator(".study-practice")).to_contain_text("已看原页")
            tid("practice-stem").click()
            page.keyboard.press("Space")
            expect(tid("practice-next-btn")).to_contain_text("3/6")
            page.keyboard.press("Space")
            intuition = tid("practice-intuition-input")
            intuition.fill("先看相邻两边")
            intuition.press("Enter")
            box = tid("practice-answer-input")
            expect(box).to_be_visible()
            wrong = re.search(r"([A-D])\.\s*12\b", tid("practice-stem").inner_text())
            assert wrong
            page.locator(".study-choices button").filter(has_text=wrong[0]).click()
            expect(box).to_have_value(wrong[1])
            page.locator(".study-space fieldset button").nth(3).click()
            box.press("Control+Enter")
            result = tid("practice-grade-result")
            expect(result).to_contain_text("不计独立")
            expect(result).to_contain_text("高估 75")
            expect(result.get_by_test_id("answer-comparison")).to_contain_text(
                "参考答案"
            )
            grades = requests("grade")
            assert len(grades) == 1 and grades[0]["used_hint"]
            assert grades[0]["confidence"] == 0.75
            assert not page.evaluate("sessionStorage.cc_practice_hint_Orbit")
            tag = result.get_by_label("修改错因")
            tag.select_option("calc_error")
            expect(tag).to_have_value("calc_error")
            result.get_by_text("我不确定").click()
            expect(result).to_contain_text("已标不确定")
            result.get_by_text("已标不确定").click()
            expect(result).to_contain_text("我不确定")
            assert [r["uncertain"] for r in requests("confidence")] == [True, False]
            check_idle()
            tid("practice-next-btn").click()
            expect(tid("practice-next-btn")).to_contain_text("下一题")
            tid("practice-next-btn").click()
            expect(tid("practice-next-btn")).to_contain_text("2/6")
            expect(tid("practice-grade-result")).to_have_count(0)
            print("drill, resume, grade, source evidence, uncertainty undo, idle OK")

            tid("practice-tab-drill").press("ArrowRight")
            expect(tid("practice-tab-fsrs")).to_have_attribute("aria-selected", "true")
            tid("fsrs-generate-btn").click()
            tid("fsrs-flip-btn").wait_for()
            tid("fsrs-card-front").click()
            page.keyboard.press("Space")
            tid("fsrs-card-back").wait_for()
            page.keyboard.press("5")
            tid("fsrs-last-due").wait_for()
            review = requests("review")[-1]
            assert review["mastery_level"] == 5
            assert review["closed_book"] and not review["peeked_answer"]
            tid("practice-tab-cloze").click()
            tid("cloze-blank-0").click()
            expect(tid("cloze-blank-0")).to_have_attribute("data-revealed", "true")
            expect(tid("cloze-rate-4")).to_have_count(0)
            tid("cloze-rate-1").click()
            page.wait_for_function(
                """() => !document.querySelector('[role="tabpanel"][aria-busy="true"]')"""
            )
            cloze = requests("review")[-1]
            assert cloze["mastery_level"] == 1
            assert not cloze["closed_book"] and cloze["peeked_answer"]
            assert "recall_score" not in cloze
            assert not errors, errors
            print("keyboard recall, cloze reveal and conservative rating OK")
        finally:
            browser.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--python", default=sys.executable)
    parser.add_argument("--static", type=Path)
    args = parser.parse_args()
    assets = str(args.static.resolve()) if args.static else ""
    with TemporaryDirectory() as root, demo_server(args.python, root, assets) as url:
        exercise(url)


if __name__ == "__main__":
    main()

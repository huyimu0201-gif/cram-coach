"""Exercise Wave 1 user journeys on an isolated loopback server, with synthetic data only."""

import argparse
from datetime import datetime, timedelta, timezone
import re
import sys
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright, expect

from bench_v5 import demo_server


def exercise(url):
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(
            timezone_id="Asia/Tokyo", viewport={"width": 1440, "height": 900}
        )
        page.set_default_timeout(10000)
        tomorrow = (
            datetime.now(timezone(timedelta(hours=9))).date() + timedelta(days=1)
        ).isoformat()
        setup = page.request.post(
            url + "/api", data={"action": "setup", "course": "Orbit", "exam": tomorrow}
        )
        assert setup.ok and setup.json()["ok"]
        page.add_init_script(
            'localStorage.cc_course="Orbit"; localStorage.cc_lang="zh"'
        )
        calls = []
        errors = []

        def observe(request):
            if request.url.startswith(
                ("https://", "http://")
            ) and not request.url.startswith(url + "/"):
                errors.append("external request")
            if request.method == "POST" and request.url == url + "/api":
                calls.append(request.post_data_json)

        page.on("request", observe)
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        tid = page.get_by_test_id
        page.goto(url + "/?no_onboarding=1", wait_until="networkidle")
        try:
            tid("nav-tutor").click()
            tid("problem-first-card").wait_for()
            expect(tid("tutor-speedrun-btn")).to_be_visible()
            stream = tid("tutor-stream")

            def reply(answer):
                tid("tutor-reply-input").fill(answer)
                tid("tutor-submit-btn").click()

            def gated():
                expect(tid("problem-first-variant")).to_have_count(0)
                expect(tid("tutor-turn-reveal")).to_have_count(0)
                expect(stream).not_to_contain_text("原题核验")

            gated()
            reply("S=ab")
            expect(stream).to_contain_text("只列出关键设定")
            gated()
            reply("3 × 4")
            expect(stream).to_contain_text("现在用你的设定求解")
            gated()
            stream.get_by_label("答对的把握").select_option("0.75")
            reply("12")
            tid("problem-first-variant").wait_for()
            expect(stream).not_to_contain_text("变式参考答案")
            reply("16")
            expect(tid("problem-first-grading")).to_contain_text("100")
            replies = [
                v for v in calls if v.get("task", v.get("action")) == "tutor_reply"
            ]
            assert len(replies) == 4 and all(
                v["timezone"] == "Asia/Tokyo" for v in replies
            )
            assert replies[2]["duration_ms"] > 0 and replies[2]["confidence"] == 0.75
            print("gated tutor, variant, clock, confidence and timezone OK")
            tid("outline-concept-2").click()
            tid("tutor-speedrun-btn").click()
            tid("problem-first-variant").wait_for()
            expect(stream).to_contain_text("原题核验")
            assert any(v.get("tutor_mode") == "speedrun" for v in calls)
            print("speedrun OK")
            tid("nav-practice").click()
            tid("practice-start-btn").click()
            tid("practice-stem").wait_for()
            expect(tid("practice-stem")).to_contain_text("A.")

            def next_step(index):
                button = tid("practice-next-btn")
                expect(button).to_contain_text(f"{index}/6")
                button.click()

            next_step(2)
            next_step(3)
            tid("practice-intuition-input").fill("P=2(a+b)")
            tid("practice-intuition-submit").click()
            correct = re.search(r"([A-D])\.\s*16\b", tid("practice-stem").inner_text())
            assert correct
            tid("practice-answer-input").fill(correct[1])
            tid("practice-grade-btn").click()
            tid("practice-grade-result").wait_for()
            expect(tid("practice-grade-result")).to_contain_text("100%")
            grades = [v for v in calls if v.get("action") == "grade"]
            assert len(grades) == 1 and grades[0]["duration_ms"] > 0
            assert grades[0]["timezone"] == "Asia/Tokyo"
            next_step(6)
            expect(tid("practice-next-btn")).to_contain_text("下一题")
            tid("practice-next-btn").click()
            expect(tid("practice-reveal-btn")).to_be_visible()
            tid("practice-reveal-btn").click()
            tid("practice-grade-result").wait_for()
            assert len([v for v in calls if v.get("action") == "practice_reveal"]) == 1
            assert not any(
                v.get("action") == "t0_mastery" and v.get("limit") == 100 for v in calls
            )
            print("practice without mastery refetch OK")
            assert not errors, errors
        except Exception:
            print(page.locator("body").inner_text()[-850:])
            print([v.get("task", v.get("action")) for v in calls[-12:]])
            print(errors)
            raise
        finally:
            browser.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--python", default=sys.executable)
    opts = parser.parse_args()
    with TemporaryDirectory() as temp, demo_server(opts.python, temp) as url:
        exercise(url)


if __name__ == "__main__":
    main()

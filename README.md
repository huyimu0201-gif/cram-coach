# Cram Coach 2.0

[简体中文](README_CN.md) · [Agent CLI](AGENT_GUIDE.md) · [Design decisions](DECISIONS.md)

A local study desk for notes, question banks and timed revision. Predict the result in words before opening a derivation. Check the source page, compare your work against each reference point, and revisit mistakes through a verified variation. The web app and CLI share a SQLite database. No account, API key or frontend build is required.

## Start

Use Python 3.11+ with SQLite FTS5 trigram support. Run inside a fresh virtual environment.

```sh
python -m pip install -e .
cram-coach serve --demo
```

Open [127.0.0.1:8765](http://127.0.0.1:8765). Choose **Orbit** for a formula exercise or **Harbor** for recall practice from notes alone. The fictional materials are in Chinese. Switch interface language with EN or 中文. Ctrl/Cmd+K searches courses, anchors and pages. The demo creates temporary noise fixtures, including a 51 MiB placeholder, and leaves existing courses unchanged.

## Learn and practice

Try the second Orbit topic for a complete offline lesson on perimeter, including page citations, equations and a recall check.

Open **Learn** to see files and anchors with linked pages. Self-rate each topic, set the exam date and daily hours, then open the overview. Prerequisites come first. Priority and weakness break ties. The final three days emphasize three-star topics and their prerequisites. The daily plan allocates 50%, 30% and 20% of available minutes to learning, reinforcement and timed practice. It counts today through the eve of the exam, with one session on exam day if needed.

Read sources offline or copy the fenced lesson request. Optional model actions merge page summaries (title, anchor and up to 200 characters per page), teach from the selected pages (12,000 body characters by default), answer follow-ups and explain from another angle. Follow-ups and re-explanations include card excerpts and up to 12 recent messages, each group capped at 6,000 characters. Your notes stay local. Previous cards and notes displaced by a merge remain in the archive. Click a source badge to verify the page. The recall check compares wording and offers a hint before showing the reference for self-assessment.

Practice starts with up to three nearby questions. With no matching bank, you can request generated questions and review their source. Flag guesses even after a correct answer to keep them in review and on the sheet. The score stays unchanged. Stars are estimates. Saved progress migrates on first open. Back up the data directory before upgrading. Unsent drafts stay in this browser profile.

## Import

```sh
cram-coach ingest ./notes -c Workshop --template stem_formula --mode closed --exam 2027-06-01 --weights "Exam 70%"
cram-coach issues -c Workshop
cram-coach search "orbit" -c Workshop
cram-coach cheatsheet -c Workshop --mode open --format html > index-sheet.html
```

Use **domain_anchor** for procedures, rules and commands. Set dates and weights from exam settings. Weights are descriptive. At one day remaining, sprint mode focuses on frequent questions, mistakes and core anchors. Open-book sheets index pages. Closed-book sheets prioritize mistakes. Use the browser download for a UTF-8 file on older PowerShell versions.

Keep source folders separate from the data directory. Imports append snapshots, deduplicate exact bytes within a course and report matches across courses. Changed files add new snapshots. Use a new course for a clean replacement. Inspect the ledger for skipped, duplicate, encrypted, damaged, sparse and repeated layers. Default limits are 50 MiB per file and 300 characters for short logs. No OCR runs. The optional `--safe` filter reads only Markdown or text in paths marked _知识库md, 题库 or question. Inspect and authorize source folders first.

MD, TXT, CSV and JSON are read as text. Use flat YAML scalars, numbered Markdown headings and either a table or labeled lines for questions. See [sample](cram_coach/demo/Orbit/questions.md).

```md
---
title: Area
ocr: false
---
## Page 8
Anchor: Area = length × width
Q: 3 × 4 = ?
Answer: 12
Analysis: Count three rows of four.
```

Install `python -m pip install -e ".[documents]"` for PDF, DOCX and PPTX. Format detection examines file signatures. DOCX is one logical page. Put a screenshot such as notes.p8.png or notes.p8.jpg beside notes.md. Otherwise the viewer tries notes.pdf, caches a PNG, then falls back to text. Keep originals unchanged for accurate verification. Search uses trigram BM25, title and anchor boosts, and literal matching for one or two characters.

## Data and models

Data defaults to ~/.cram-coach. Use --data-dir consistently to isolate profiles. SQLite, cached pages and config.toml are local and unencrypted. Keep them private. The HTTP server is loopback only, for one trusted user. Do not proxy it or use it on a shared host. The normal lesson flow works offline. A command such as `cram-coach ask explain -c Orbit` after intuition, or the web assistant button, explicitly requests supplemental help. Model output cannot advance the lesson or overwrite grades.

```toml
[providers]
light = "offline"
core = "offline"
light_model = ""
core_model = ""
base_url = "https://api.openai.com/v1"
local_url = "http://127.0.0.1:11434/v1"
timeout = 180
context_limit = 12000

[ingest]
max_mb = 50
min_log_chars = 300
page_pattern = '^## (?:Page |第 *)([0-9]+) *页?'
[ingest.keys]
title = "title"
source = "source"
ocr = "ocr"
[ingest.anchors]
domain_anchor = 'Rule|Step|流程'
```

Optional ingest fields question_pattern, option_pattern, answer_pattern and analysis_pattern accept trusted regexes. Use capture group 1 for question, answer and analysis. Options preserve the whole line. A template name under ingest.anchors selects its anchor regex.

### Pick a connection

Choose a route under **Providers**, save, then run a connection test. The top diagnostic checks CLI flags and Doubao sign-in. CLI tools can contact third-party servers. Only use materials you may share. Windows examples below require a trusted installation source. Inspect downloaded scripts before running them.

| Route | Install | Sign in or prepare | Verify |
|---|---|---|---|
| [Doubao](https://www.npmjs.com/package/@bytedance/doubao-cli) | `npm install -g @bytedance/doubao-cli` | `doubao auth login` | `doubao auth status --verify` |
| [Claude Code](https://code.claude.com/docs/en/setup) | `winget install Anthropic.ClaudeCode` | `claude auth login` | `claude auth status` |
| [Codex](https://developers.openai.com/codex/cli/) | `npm install -g @openai/codex` | `codex login` | `codex login status` |
| [Antigravity](https://antigravity.google/docs/getting-started/) | `irm https://antigravity.google/cli/install.ps1 -OutFile install.ps1` | Review and run `.\install.ps1` | `agy login` then `agy --help` |
| [Ollama](https://ollama.com/download) | Install the app | `ollama pull qwen3:4b` | `ollama list`, select local and enter `qwen3:4b` |
| [Custom CLI](AGENT_GUIDE.md) | Install a trusted tool | Configure [cli] below and sign in per vendor | Select cli and test |
| Offline | No install | Select offline | Copy and review the fenced prompt |

For HTTP, create a key with your chosen provider, set the exact compatible base URL and model, then enter the key and save. Use [OpenAI](https://platform.openai.com/api-keys) `https://api.openai.com/v1`, [DeepSeek](https://api-docs.deepseek.com/) `https://api.deepseek.com`, [Gemini](https://ai.google.dev/gemini-api/docs/openai) `https://generativelanguage.googleapis.com/v1beta/openai/` or your trusted gateway's HTTPS base. The client appends `/chat/completions`. Both HTTP routes support SSE. CLI and bridge replies arrive together. Settings return only key presence. The file is private, unencrypted and tied to the endpoint. With environment overrides set both CRAM_COACH_API_KEY and CRAM_COACH_BASE_URL for a custom endpoint. Environment fields take precedence over [web] then [providers]. Light handles diagnostics and rubrics. Core handles lessons, conversations, generation and practice assistance. Suspicious material triggers a local bridge instead. This check is heuristic.

```toml
[cli]
command = "my-trusted-model"
args = []
input_mode = "stdin"
strip_ansi = true
env_passthrough = []
timeout = 180
```

Use doctor for installed flags and the settings connection test for a live check. CLI processes run serially per process with a fresh read-only working directory. This does not confine access elsewhere or prevent a CLI from contacting remote services. Use trusted executables only. Prefer stdin or file with a standalone {file} argument. Explicit arg mode with {prompt} exposes material in process listings. No shell scripts on Windows. Do not run as root.

## Accuracy and tests

Offline diagnosis draws from up to 25 nonempty pages. Subjective scores match textual points and can miss paraphrases or context. Review against the source. Variants support simple integer arithmetic, choice inversion and focused recall where a reference can be checked. Unknown solutions require manual review. Citations identify source facts, 🟡 marks additions and ⚠️ labels generated or inferred content.

```sh
python -m pip install -e ".[dev]"
python -m pytest -q
```

With Playwright and Chromium installed, run `python tests/browser_smoke.py --demo` for practice and `python tests/browser_v2.py` for guided learning, including a streaming loopback model. Tests require no live model account.

## Credits

[Obsidian Prism](https://github.com/RMvdesi/obsidian-prism), [Codex Prism](https://github.com/XiGuaOhh/codex-prism) and [Transitions.dev](https://transitions.dev/) informed the palettes, glass overlays and motion. All workspace styles were implemented independently.

[ZhehanLiu0916](https://github.com/ZhehanLiu0916/final-exam-review-skill) informed self-ratings, six-part teaching, quick checks and time planning. [asukaneko](https://github.com/asukaneko/university-final-review-skill) (MIT) inspired subject-specific explanations, priority estimates and recall. [Fy1ng](https://github.com/Fy1ng/FinalExam-Reviewer-SKILL) informed dependency ordering, completeness checks and confidence states at a conceptual level only. No code, prompts or templates from these repositories were copied. [KaTeX](https://katex.org/) 0.19.1 (MIT) is bundled with its [license](cram_coach/static/vendor/katex/LICENSE).

[ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill) (MIT) inspired the six stages, provenance, material fences and progress line. [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor) (Apache-2.0) informed guided study and provider settings.

Design references include emilkowalski/skills, dip/cmdk, emilkowalski/sonner, barvian/number-flow, Jakubantalik/thinking-orbs, ibelick/prompt-kit and assistant-ui/assistant-ui (MIT), vercel/streamdown (Apache-2.0), siteboon/claudecodeui and midday-ai/midday (AGPL-3.0). See [NOTICE](NOTICE) for attribution. Original code and illustration under [MIT](LICENSE).

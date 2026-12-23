# Cram Coach 1.0

[简体中文](README_CN.md) · [Agent CLI](AGENT_GUIDE.md) · [Design decisions](DECISIONS.md)

A local study desk for notes, question banks and timed revision. Predict the result in words before opening a derivation. Check the source page, compare your work against each reference point, and revisit mistakes through a verified variation. The web app and CLI share a SQLite database. No account, API key or frontend build is required.

## Start

Use Python 3.11+ with SQLite FTS5 trigram support. Run inside a fresh virtual environment.

```sh
python -m pip install -e .
cram-coach demo
cram-coach serve
```

Open [127.0.0.1:8765](http://127.0.0.1:8765). Choose **Orbit** for a formula exercise or **Harbor** for recall practice from notes alone. The fictional materials are in Chinese. Switch interface language with EN or 中文. Ctrl/Cmd+K searches courses, anchors and pages. The demo creates temporary noise fixtures, including a 51 MiB placeholder, and leaves existing courses unchanged.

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
timeout = 90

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

Routes are offline, openai, local, codex, agy and cli. Both HTTP routes expect chat/completions below a compatible base URL. For Ollama, LM Studio or vLLM select local and enter the served model name. For openai set CRAM_COACH_API_KEY privately or use providers.api_key in local TOML. Verify endpoints before saving or testing. Environment variables CRAM_COACH_ plus uppercase field names override generated [web] settings, then [providers]. Light covers diagnostic and rubric requests. Core covers explain, grade and variant. The bridge produces a copyable fenced prompt. Review it before sharing. Suspicious material blocks automatic transmission. Detection is heuristic.

```toml
[cli]
command = "my-trusted-model"
args = []
input_mode = "stdin"
strip_ansi = true
env_passthrough = []
timeout = 90
```

Use doctor for installed flags and the settings connection test for a live check. CLI processes run serially per process with a fresh read-only working directory. This does not confine access elsewhere or prevent a CLI from contacting remote services. Use trusted executables only. Prefer stdin or file with a standalone {file} argument. Explicit arg mode with {prompt} exposes material in process listings. No shell scripts on Windows. Do not run as root.

## Accuracy and tests

Offline diagnosis draws from up to 25 nonempty pages. Subjective scores match textual points and can miss paraphrases or context. Review against the source. Variants support simple integer arithmetic, choice inversion and focused recall where a reference can be checked. Unknown solutions require manual review. Citations identify source facts, 🟡 marks additions and ⚠️ labels generated or inferred content.

```sh
python -m pip install -e ".[dev]"
python -m pytest -q
```

With Playwright and Chromium already installed, run `python tests/browser_smoke.py --demo`. CI uses synthetic data and mock processes. It requires no model access.

## Credits

[ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill) (MIT) inspired the six stages, provenance, material fences and progress line. [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor) (Apache-2.0) informed guided study and provider settings.

Design references include emilkowalski/skills, dip/cmdk, emilkowalski/sonner, barvian/number-flow, Jakubantalik/thinking-orbs, ibelick/prompt-kit and assistant-ui/assistant-ui (MIT), vercel/streamdown (Apache-2.0), siteboon/claudecodeui and midday-ai/midday (AGPL-3.0). See [NOTICE](NOTICE) for attribution. Original code and illustration under [MIT](LICENSE).
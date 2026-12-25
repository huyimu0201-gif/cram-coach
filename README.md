<p align="center"><img src="docs/assets/app-icon.png" width="96" alt="Cram Coach"></p>
<h1 align="center">Cram Coach 5.0</h1>
<p align="center">
  <a href="README.md">English</a> |
  <a href="README_CN.md">简体中文</a>
</p>

[CI](https://github.com/huyimu0201-gif/cram-coach/actions/workflows/ci.yml)
[Python 3.11+](pyproject.toml)
[MIT](LICENSE)
Local-First
[Strict CSP](cram_coach/web.py)

![Milk Frog at the study desk](docs/assets/github-hero.webp)

**What should you review tonight?** Start with a missed question. Find the exact page, check the prerequisite you missed and try again from memory. Cram Coach keeps your notes, attempts and schedule in a local SQLite workspace. The built-in lessons and review queue work offline.

## How a mistake becomes a review plan

![Cram Coach 5.0 Architecture](docs/assets/architecture-banner.webp)

```mermaid
flowchart LR
  A[Notes and past papers] --> B[Topics with page references]
  B --> C[Predict and solve]
  C --> D[Check against the rubric]
  D --> E[Trace weak prerequisites]
  E --> F[Spaced review]
  F --> C
  E --> G[Exam Night Kit]
```

**Tomorrow's exam** · Start the demo and [download the Atlas kit](http://127.0.0.1:8765/export/exam-kit/Atlas). Save one offline HTML file with a reference sheet, weak chains, up to ten recurring L2 mistakes and a premortem checklist. Read it on your phone or print in three columns on A4. Long courses can span several sheets.

**Focused practice** · Use `only_mistakes` and `min_stars` together to review high-priority mistakes. Share a custom lens as JSON with `lens_export` and `lens_import`. Check templates for personal information before sharing. See the [v5 API contract](API_V5_CONTRACT.md) for request bodies.

## Installation and upgrades

1. **One-line `pip` install (cross-platform, no Node.js/Bun required)** · The prebuilt web bundle is included:
   ```sh
   pip install git+https://github.com/huyimu0201-gif/cram-coach.git && cram-coach serve
   ```
   To upgrade later, add `--upgrade`:
   ```sh
   pip install --upgrade git+https://github.com/huyimu0201-gif/cram-coach.git
   ```
2. **Source clone** · Clone the repository, then double-click `start.bat` on Windows (run `.\create_shortcut.ps1` in PowerShell to add the desktop icon) or install editable with Python 3.11+ (SQLite FTS5 trigram support):
   ```sh
   git clone https://github.com/huyimu0201-gif/cram-coach.git
   cd cram-coach
   python -m pip install -e .
   python -m cram_coach serve --demo
   ```
   To upgrade a source checkout, run `git pull`.
3. **Windows standalone single-file build** · Download `Cram-Coach.exe` from GitHub Releases and double-click to run with zero setup, or build your own locally with `.\build_exe.ps1` (see the build instructions below).
4. **Terminal MCP / Skill direct integration** · Register Cram Coach as a local stdio MCP server (`cram-coach mcp`) and load `skills/cram-coach/SKILL.md` directly inside Codex CLI, Claude Code, Cursor, or Claude Desktop (see [MCP & Skill](#mcp--skill) below).

> **Manual update check** · The bottom of the Settings drawer includes a manual **Check for updates** button. Cram Coach makes zero background network calls by default; clicking the button checks your version against GitHub Releases.

Open [the workspace](http://127.0.0.1:8765). Try Orbit for formulas, Harbor for recall or Atlas for illustrated mistakes. Load the separate fictional Sentinel workbook with `python -m cram_coach demo -c Sentinel`. Omit `--demo` to start with your own workspace. Use `--no-open` to suppress browser launch.

## Local AI & four-role routing

Keep offline mode for private material—lessons, FSRS review, and mocks work with zero API keys. When you want AI assistance, open Settings and click **One-Click Detect Local CLI / Ollama & API**. Cram Coach automatically fetches the real available model list and supported thinking-effort levels from signed-in local CLIs, local Ollama, and configured-key OpenAI-compatible APIs (OpenAI / DeepSeek / OpenRouter, etc.), then generates a four-role recommendation (**Index / Reasoning / Vision / Auxiliary**, keeping **Core / Light** as top-level fallbacks) prioritized by reasoning quality.

- **Signed-out CLIs**: the detection card displays the exact terminal login command—sign in and click detect again.
- **Installed but not on `PATH`**: enter the executable path under **Custom local CLI paths** in Settings (`where <cli>` on Windows, `which <cli>` on macOS/Linux) to probe directly.
- **Privacy boundary**: CLI and HTTP requests send only explicitly selected content to your chosen provider; image submission requires separate opt-in consent.

| Local AI Tool | Positioning | Official Install |
|---|---|---|
| **Ollama** | Pure local offline open-source models | [ollama.com/download](https://ollama.com/download) |
| **Codex CLI** | OpenAI terminal agent | [github.com/openai/codex](https://github.com/openai/codex) |
| **Claude Code CLI** | Anthropic terminal agent | [code.claude.com/docs/en/quickstart](https://code.claude.com/docs/en/quickstart) |
| **Antigravity CLI / `agy`** | Google terminal agent | [antigravity.google/product/antigravity-cli/](https://antigravity.google/product/antigravity-cli/) |
| **Doubao CLI (`doubao`)** | ByteDance terminal agent | [doubao.com/work/docs/zh-cn/doubao-cli](https://www.doubao.com/work/docs/zh-cn/doubao-cli) |

## Workspace preview

| Cockpit | Guided lesson |
|---|---|
| ![Cockpit](docs/assets/shot-cockpit.webp) | ![Guided lesson](docs/assets/shot-tutor.webp) |
| **Sentinel lenses** | **Onboarding and sprint** |
| ![Sentinel lenses](docs/assets/shot-cybersec-lenses.webp) | ![Onboarding and sprint](docs/assets/shot-onboarding-blitz.webp) |

## MCP & Skill

Connect Cram Coach to Codex CLI, Claude Code, Cursor, or Claude Desktop over local stdio MCP (`9` built-in tools: `list_courses`, `get_t0_mastery`, `get_weak_chain`, `search_evidence`, `run_lens`, `generate_drill`, `log_mistake_or_srs`, `get_exam_plan`, `export_exam_kit`) together with the bundled coaching skill (`skills/cram-coach/SKILL.md`).

**Recommended — paste one sentence to your AI Agent to auto-setup MCP + Skill:**

```text
Please register my locally installed Cram Coach as a stdio MCP server named "cram-coach" using command "cram-coach mcp" (if not on PATH, locate my local cram-coach directory and run its venv python -m cram_coach mcp), and load skills/cram-coach/SKILL.md from the repo. After setup, call list_courses once to verify connectivity.
```

**Or register with a one-line terminal command:**

```sh
codex mcp add cram-coach -- cram-coach mcp
claude mcp add cram-coach -- cram-coach mcp
```

Standard MCP JSON config (stdio):

```json
{"mcpServers":{"cram-coach":{"command":"cram-coach","args":["mcp"]}}}
```

## LAN mobile practice (`cram-coach serve --lan`)

Review on your phone while keeping all data local on your computer:

```sh
cram-coach serve --lan
```

- **No extra app or browser needed**: with your phone and computer on the same Wi-Fi, open the LAN pairing QR code from the Dynamic Island, scan it directly with your phone's **built-in system camera**, and enter the **6-digit PIN** to start drilling with automatic bidirectional sync (offline practice syncs automatically when back on Wi-Fi).
- **WeChat scan tip**: if you scan the QR code inside WeChat, tap the top-right menu (`⋯`) and choose **Open in Default Browser** for full PWA and offline cache support.
- **Security note**: plain `cram-coach serve` binds loopback (`127.0.0.1`) only; `--lan` is an explicit opt-in for trusted local Wi-Fi protected by a 6-digit PIN.

## Build and verify

Run from the repository root. Frontend changes require Bun and Node.js.

```sh
python -m pip install -e ".[dev]" ruff
python -m pytest -q
ruff check .
python tests/bench_v5.py
cd web
bun install --frozen-lockfile
bun run build
```

For a Windows single-file build, return to the root in PowerShell. Output goes to `dist/Cram-Coach.exe`.

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install . "PyInstaller>=6,<7"
.\build_exe.ps1
```

## Learn and practice

Try the second Orbit topic for a complete offline lesson on perimeter, including page citations, equations and a recall check.

Open **Learn** to see files and anchors with linked pages. Self-rate each topic, set the exam date and daily hours, then open the overview. Prerequisites come first. Priority and weakness break ties. The final three days emphasize three-star topics and their prerequisites. The daily plan allocates 50%, 30% and 20% of available minutes to learning, reinforcement and timed practice. It counts today through the eve of the exam, with one session on exam day if needed.

Read sources offline or copy the fenced lesson request. Optional model actions merge batches of page summaries (directory cues, key terms and evidence selected throughout each page), teach from the selected pages (12,000 body characters by default), answer follow-ups and explain from another angle. Follow-ups and re-explanations include card excerpts and up to 12 recent messages, each group capped at 6,000 characters. Your notes stay local. Previous cards and notes displaced by a merge remain in the archive. Click a source badge to verify the page. The recall check compares wording and offers a hint before showing the reference for self-assessment.

Practice starts with up to three nearby questions. With no matching bank, you can request generated questions and review their source. Flag guesses even after a correct answer to keep them in review and on the sheet. The score stays unchanged. Stars are estimates. Saved progress migrates on first open. Back up the data directory before upgrading. Unsent drafts stay in this browser profile.

## Import

```sh
cram-coach ingest ./notes -c Workshop --template stem_formula --mode closed --exam 2027-06-01 --weights "Exam 70%"
cram-coach issues -c Workshop
cram-coach search "orbit" -c Workshop
cram-coach cheatsheet -c Workshop --mode open --format html > index-sheet.html
```

Use **domain_anchor** for procedures, rules and commands. Set dates and weights from exam settings. Weights are descriptive. At one day remaining, sprint mode focuses on frequent questions, mistakes and core anchors. Open-book sheets index pages. Closed-book sheets prioritize mistakes. Use the browser download for a UTF-8 file on older PowerShell versions.

Keep source folders separate from the data directory. Imports append snapshots, deduplicate exact bytes within a course and report matches across courses. Use `cram-coach ingest lectures exercises -c Workshop` to add folders and `cram-coach sync -c Workshop` to update changed files. Earlier versions remain available for existing references. Inspect the ledger for skipped, duplicate, encrypted, damaged, sparse and repeated layers. Default limits are 50 MiB per file and 300 characters for short logs. Image transcription is opt-in through a vision-enabled model or CLI. The optional `--safe` filter reads only Markdown or text in paths marked _知识库md, 题库 or question. Inspect and authorize source folders first.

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

PDF, DOCX and PPTX support is included. DOCX uses sections and paragraph boundaries. PPTX includes speaker notes, tables, groups and images. Put a screenshot such as notes.p8.png or notes.p8.jpg beside notes.md. Otherwise the viewer tries notes.pdf, caches a PNG, then falls back to text. Keep originals unchanged for accurate verification. Search uses trigram BM25, title and anchor boosts, and literal matching for one or two characters.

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
| [Ollama](https://ollama.com/download) | Install the app | `ollama pull qwen3:4b` | `ollama list`, or use One-Click Detect |
| [Codex CLI](https://github.com/openai/codex) | `npm install -g @openai/codex` | `codex login` | `codex login status` |
| [Claude Code CLI](https://code.claude.com/docs/en/quickstart) | `winget install Anthropic.ClaudeCode` | `claude auth login` | `claude auth status` |
| [Antigravity CLI (`agy`)](https://antigravity.google/product/antigravity-cli/) | Follow official quickstart | `agy login` | `agy --help` |
| [Doubao CLI](https://www.doubao.com/work/docs/zh-cn/doubao-cli) | `npm install -g @bytedance/doubao-cli` | `doubao auth login` | `doubao auth status --verify` |
| Custom CLI | Install a trusted tool | Configure `[cli]` below or **Custom local CLI paths** | Select `cli` and test |
| Offline | No install | Select `offline` | Copy and review the fenced prompt |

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

## Scoring limits

Offline diagnosis draws from up to 25 nonempty pages. Subjective scores match textual points and can miss paraphrases or context. Review against the source. Variants support simple integer arithmetic, choice inversion and focused recall where a reference can be checked. Unknown solutions require manual review. Citations identify source facts, 🟡 marks additions and ⚠️ labels generated or inferred content.

## Credits

[Obsidian Prism](https://github.com/RMvdesi/obsidian-prism), [Codex Prism](https://github.com/XiGuaOhh/codex-prism) and [Transitions.dev](https://transitions.dev/) informed the palettes, glass overlays and motion. All workspace styles were implemented independently.

[ZhehanLiu0916](https://github.com/ZhehanLiu0916/final-exam-review-skill) informed self-ratings, six-part teaching, quick checks and time planning. [asukaneko](https://github.com/asukaneko/university-final-review-skill) (MIT) inspired subject-specific explanations, priority estimates and recall. [Fy1ng](https://github.com/Fy1ng/FinalExam-Reviewer-SKILL) informed dependency ordering, completeness checks and confidence states at a conceptual level only. No code, prompts or templates from these repositories were copied. [KaTeX](https://katex.org/) 0.19.1 (MIT) is bundled with its [license](cram_coach/static/vendor/katex/LICENSE).

[ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill) (MIT) inspired the six stages, provenance, material fences and progress line. [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor) (Apache-2.0) informed guided study and provider settings.

Design references include emilkowalski/skills, dip/cmdk, emilkowalski/sonner, barvian/number-flow, Jakubantalik/thinking-orbs, ibelick/prompt-kit and assistant-ui/assistant-ui (MIT), vercel/streamdown (Apache-2.0), siteboon/claudecodeui and midday-ai/midday (AGPL-3.0). See [NOTICE](NOTICE) for attribution. Original code and illustration under [MIT](LICENSE).

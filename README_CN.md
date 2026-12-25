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

![奶蛙的考前复习工作台](docs/assets/github-hero.webp)

**明早要考试，今晚先补哪一题？** 从一道错题回到讲义原页，沿先修关系找到卡住的知识点，再合上资料试一次。Cram Coach 用本机 SQLite 保存笔记、作答和复习进度。内置精讲与复习队列可离线使用。

## 从一道错题到下一轮复习

![Cram Coach 5.0 架构全景](docs/assets/architecture-banner.webp)

```mermaid
flowchart LR
  A[讲义与试卷] --> B[考点及原页]
  B --> C[预判与作答]
  C --> D[逐项核对采分点]
  D --> E[追溯薄弱先修点]
  E --> F[间隔复习]
  F --> C
  E --> G[明早考场终极冲刺包]
```

**明早考场终极冲刺包** · 启动示例后，[下载 Atlas 冲刺包](http://127.0.0.1:8765/export/exam-kit/Atlas)。一份离线 HTML 收录速查表、Weak-Chain 薄弱根因、最多十条 L2 高频错因和考前止损清单。保存到手机即可阅读，A4 打印采用三栏，内容过长时自动续页。

**集中补弱** · 组合 `only_mistakes` 与 `min_stars`，优先回练高星红牌题。用 `lens_export` 与 `lens_import` 交换自定义透镜 JSON，分享前请检查模板中的个人信息。调用示例见 [v5 API 契约](API_V5_CONTRACT.md)。

## 安装与升级方式

1. **一行 `pip` 安装（跨平台、无需 Node.js / Bun）** · 仓库已内置前端构建产物：
   ```sh
   pip install git+https://github.com/huyimu0201-gif/cram-coach.git && cram-coach serve
   ```
   后续升级只需加上 `--upgrade`：
   ```sh
   pip install --upgrade git+https://github.com/huyimu0201-gif/cram-coach.git
   ```
2. **源码克隆** · `git clone` 仓库后，Windows 安装 Python 3.11+ 直接双击 `start.bat`（PowerShell 运行 `.\create_shortcut.ps1` 可创建奶蛙桌面快捷方式）；跨平台可用支持 SQLite FTS5 trigram 的 Python 3.11+ 执行：
   ```sh
   git clone https://github.com/huyimu0201-gif/cram-coach.git
   cd cram-coach
   python -m pip install -e .
   python -m cram_coach serve --demo
   ```
   源码方式升级直接 `git pull` 即可。
3. **Windows 免安装单文件版** · 从 GitHub Releases 下载 `Cram-Coach.exe` 双击即用，或按后文构建步骤在本地运行 `.\build_exe.ps1` 自行打包。
4. **终端 MCP / Skill 直接接入** · 将 Cram Coach 注册为本地 stdio MCP Server（`cram-coach mcp`）并加载 `skills/cram-coach/SKILL.md`，在 Codex CLI / Claude Code / Cursor / Claude Desktop 中直接调用（详见下文 [MCP & Skill](#mcp--skill)）。

> **手动检查新版本** · 设置抽屉底部提供手动**「检查新版本」**按钮：平时零外连，主动点击后才会对比 GitHub Releases 检查更新。

打开[本机工作台](http://127.0.0.1:8765)。选 Orbit 练公式，Harbor 练复述，Atlas 看带图错题。另用 `python -m cram_coach demo -c Sentinel` 加载虚构的 Sentinel 示例。省略 `--demo` 即可启动自己的工作区，用 `--no-open` 关闭浏览器自动打开。

## 接入本机 AI 与四角色智能分配

私密材料可全程保持离线——精讲、FSRS 复习与模考不配任何 API Key 也能完整使用。需要 AI 辅助时，在设置抽屉点击**「一键检测本机 CLI / Ollama 与 API」**，系统会自动拉取已登录本机 CLI、本机 Ollama 与已配 Key 兼容 API（支持 OpenAI / DeepSeek / OpenRouter 等）的真实模型列表与思考强度，按推理质量优先生成四角色推荐（**索引 Index / 推理 Reasoning / 视觉 Vision / 辅助阅卷 Auxiliary**，顶层保留 `Core / Light` 回退）。

- **未登录自动提示**：若某款本机 CLI 尚未登录，检测卡片会直接给出对应终端登录命令，登录完成后重测即可。
- **自定义本机 CLI 路径**：已安装但未在 `PATH` 中扫到时，可在设置抽屉「自定义本机 CLI 路径」填入可执行文件路径（Windows 查 `where <cli>`，macOS/Linux 查 `which <cli>`）直接检测。
- **隐私边界**：CLI 与 API 请求仅发送你显式选中的内容；发送图片仍需单独开启视觉授权。

| 本机 AI 工具 | 定位 | 官网安装直达 |
|---|---|---|
| **Ollama** | 纯本地离线开源模型 | [ollama.com/download](https://ollama.com/download) |
| **Codex CLI** | OpenAI 终端代理 | [github.com/openai/codex](https://github.com/openai/codex) |
| **Claude Code CLI** | Anthropic 终端代理 | [code.claude.com/docs/en/quickstart](https://code.claude.com/docs/en/quickstart) |
| **Antigravity CLI / `agy`** | Google 终端代理 | [antigravity.google/product/antigravity-cli/](https://antigravity.google/product/antigravity-cli/) |
| **豆包 CLI（`doubao`）** | 字节跳动终端代理 | [doubao.com/work/docs/zh-cn/doubao-cli](https://www.doubao.com/work/docs/zh-cn/doubao-cli) |

## 工作台预览

| 驾驶舱 | 精讲辅导 |
|---|---|
| ![驾驶舱](docs/assets/shot-cockpit.webp) | ![精讲辅导](docs/assets/shot-tutor.webp) |
| **Sentinel 认知透镜** | **新手引导与冲刺** |
| ![Sentinel 认知透镜](docs/assets/shot-cybersec-lenses.webp) | ![新手引导与冲刺](docs/assets/shot-onboarding-blitz.webp) |

## MCP & Skill

通过本地 stdio MCP Server（内置 `9` 工具：`list_courses`、`get_t0_mastery`、`get_weak_chain`、`search_evidence`、`run_lens`、`generate_drill`、`log_mistake_or_srs`、`get_exam_plan`、`export_exam_kit`）与仓库内置 Agent Skill（`skills/cram-coach/SKILL.md`），可直接让 Codex CLI、Claude Code、Cursor 或 Claude Desktop 按考前方法论带练并回流进度。

**首推 —— 一句话发给你的 AI Agent 自动接入 MCP + Skill：**

```text
帮我把本机已安装的 Cram Coach 接入为本地 stdio MCP Server（服务名 cram-coach，命令 cram-coach mcp；如果 cram-coach 不在 PATH 中，请定位本机 cram-coach 目录并用其虚拟环境 python -m cram_coach mcp），同时加载其仓库内的 skills/cram-coach/SKILL.md；配置完成后调用一次 list_courses 验证是否连通。
```

**或使用终端一行快捷命令直接注册：**

```sh
codex mcp add cram-coach -- cram-coach mcp
claude mcp add cram-coach -- cram-coach mcp
```

标准 MCP JSON 配置（stdio）：

```json
{"mcpServers":{"cram-coach":{"command":"cram-coach","args":["mcp"]}}}
```

## 局域网手机刷题（`cram-coach serve --lan`）

数据继续留在本机，手机在同 Wi-Fi 下即可随身刷题并自动回流进度：

```sh
cram-coach serve --lan
```

- **无需下载额外 App 或新浏览器**：手机与电脑连在同一 Wi-Fi 下，打开顶部灵动岛的局域网配对二维码，直接用手机**系统自带相机扫码**并输入 **6 位 PIN** 即可开始刷题同步（离线做题回到 Wi-Fi 后自动双向同步）。
- **微信扫码提示**：若使用微信扫一扫打开，建议点右上角菜单选择**「在默认浏览器中打开」**，以获得完整的 PWA 与离线缓存体验。
- **安全说明**：默认 `cram-coach serve` 仅绑定环回地址（`127.0.0.1`）；`--lan` 为显式开启的同 Wi-Fi 局域网配对模式，由 6 位 PIN 保护，请勿暴露在不可信公共网络。

## 构建与验证

从仓库根目录运行。重新构建前端需要 Bun 和 Node.js。

```sh
python -m pip install -e ".[dev]" ruff
python -m pytest -q
ruff check .
python tests/bench_v5.py
cd web
bun install --frozen-lockfile
bun run build
```

构建 Windows 单文件版时，在 PowerShell 中回到仓库根目录。产物位于 `dist/Cram-Coach.exe`。

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install . "PyInstaller>=6,<7"
.\build_exe.ps1
```

## 从精讲到配套练习

进入精讲复习，选择文件下的知识点，标注自己熟悉到什么程度。设置考试日期与每日时长后，课程全景会给出先修关系、星级矩阵和每日计划。先安排先修，再综合星级与薄弱程度排序。剩余三天内优先三星及其先修链。复习时间按掌握 50%、强化 30%、冲刺 20% 分配，从今天算到考前一天。考试当天仍可安排一轮。星级为建议，无法保证命中。

离线也能看原文、记笔记或复制带围栏的提示词。默认在本机分批建树。主动点击 AI 归并时会分批提交目录、标题、关键词和从整页选取的证据。精讲按考点、章节、错题和查询相关性选取原文，正文默认最多 12,000 字符，超长时可勾选优先页。追问和重讲还会携带精讲卡节选与最近至多 12 条对话，两部分各限 6,000 字符，个人笔记不随请求发送。重新归并后，旧卡片、笔记和对话保留在归档中。精讲卡可编辑，点引用核对原页。微测按文字比对，表述有差异时会先提示，再由你核对参考答案。

“练本节配套题”优先选 1 至 3 道原题，无匹配题时可请求模型生成并写入题库。批改后标记“蒙对/不确定”，原始得分保留，该知识点进入回炉清单和小抄。首次打开会迁移旧库，升级前建议备份数据目录。未发送草稿保存在当前浏览器的本地存储中。

## 导入自己的课程

```sh
cram-coach ingest ./notes -c Workshop --template domain_anchor --exam 2027-06-01 --mode open --weights "期末 70%"
cram-coach issues -c Workshop
cram-coach search "流程" -c Workshop --json
cram-coach next -c Workshop
```

也可在网页点击“导入”，填写本机目录。理工科选 stem_formula，规范与流程选 domain_anchor。权重仅作备注。剩余一天以内优先推送常考题、易错题和核心锚点。默认数据目录为 `~/.cram-coach/`，必须与资料目录分开。切换数据目录时，所有命令都应带相同的 `--data-dir`。

使用 `cram-coach ingest lectures exercises -c Workshop` 绑定多个目录，用 `cram-coach sync -c Workshop` 增量同步。加 `--verify-hash` 可逐文件复核内容。相同内容在课内去重，修订保留历史快照和学习进度。禁止将含有凭据、敏感内容或未获授权材料的混合目录直接作为通用导入源。

- Markdown、TXT、CSV、JSON 按文本读取。默认跳过超过 50 MiB 的文件和少于 300 字的短日志，拦截压缩包、镜像、可执行文件和数据库。低密度页会登记到台账。扫描页可通过启用视觉的本地 CLI 或模型按需转写。
- `--safe` 只读取路径含 `_知识库md`、`题库` 或 `question` 的普通 Markdown 与 TXT，保留文本核对，禁用关联二进制预览。它按路径筛选，无法判断文件内容的保密级别。
- 默认支持 PDF、DOCX 和 PPTX。DOCX 按标题与段落分页，PPTX 保留表格、组合内容、讲者备注和嵌入图片。缺依赖、加密、损坏和异常重复文本可查台账。
- 在普通模式下，把 notes.p8.png 或 notes.p8.jpg 放在 notes.md 旁边即可关联第 8 页。没有截图时尝试渲染同目录的 notes.pdf，缓存到数据目录。无法渲染则展示文字。原文件变更可能导致引用错位。

### 资料格式

```md
---
title: 光帆测量
ocr: true
---
## 第 8 页
锚点：面积等于长乘宽
题干：3 × 4 = ?
答案：12
解析：分成三排，每排四格。
```

支持简单 YAML 标量、编号题、独立选项行和带题干与答案列的 Markdown 表格。参考[示例题库](cram_coach/demo/Orbit/questions.md)。在数据目录的 config.toml 中可设置以下字段。正则表达式仅应由可信用户维护。

```toml
[ingest]
max_mb = 50
min_log_chars = 300
page_pattern = '^## 第 *([0-9]+) *页'
[ingest.keys]
title = "title"
source = "source"
ocr = "ocr"
[ingest.anchors]
domain_anchor = '规则|步骤|流程'
```

可另在 [ingest] 设置 question_pattern、option_pattern、answer_pattern、analysis_pattern。题干、答案、解析取第一捕获组，选项保留整行。复杂表格和 OCR 文本可能识别错误，请抽查原文。

## 模型与隐私

离线引擎最多从 25 个非空页面生成诊断题。资料引用带文件名和页码，🟡 表示补充，⚠️ 标记生成、推断和无标准答案。主观题按参考答案的文字要点核分，无法可靠判断同义改写或复杂否定。变式支持简单整数算式、选项条件反选和指定要点回练。无法核验时会拒绝生成。辅助模型只给建议，不会自动改分。

### 选一种接入方式

初次使用可以保持离线。已有终端账号时，按下表完成安装和登录，在模型设置中选择对应服务，保存并测试。顶部诊断检查本机命令与豆包登录状态。下表以 Windows 为例，运行下载的脚本前请核对来源和内容。

| 服务 | 安装 | 登录或准备 | 验证 |
|---|---|---|---|
| [Ollama](https://ollama.com/download) | 安装客户端 | `ollama pull qwen3:4b` | `ollama list`，或点一键检测 |
| [Codex CLI](https://github.com/openai/codex) | `npm install -g @openai/codex` | `codex login` | `codex login status` |
| [Claude Code CLI](https://code.claude.com/docs/en/quickstart) | `winget install Anthropic.ClaudeCode` | `claude auth login` | `claude auth status` |
| [Antigravity CLI（`agy`）](https://antigravity.google/product/antigravity-cli/) | 按官网指南安装 | `agy login` | `agy --help` |
| [豆包 CLI](https://www.doubao.com/work/docs/zh-cn/doubao-cli) | `npm install -g @bytedance/doubao-cli` | `doubao auth login` | `doubao auth status --verify` |
| [自定义 CLI](README.md#pick-a-connection) | 按厂商说明安装 | 配置 `[cli]` 或「自定义本机 CLI 路径」 | 选择 `cli` 后测试 |
| 离线桥接 | 无需安装 | 选择 `offline` | 检查并复制提示词 |

使用 API 时，先在服务商官网创建 Key，再填写服务地址和模型名，最后输入 Key 并保存测试。可选 [OpenAI](https://platform.openai.com/api-keys) `https://api.openai.com/v1`、[DeepSeek](https://api-docs.deepseek.com/) `https://api.deepseek.com`、[Gemini](https://ai.google.dev/gemini-api/docs/openai) `https://generativelanguage.googleapis.com/v1beta/openai/` 或可信中转站的 HTTPS 地址。程序追加 `/chat/completions`。两个 HTTP 路由支持 SSE，默认超时 180 秒。CLI 和桥接整段返回。轻量任务负责诊断与采分点，核心任务负责精讲、归并、追问、出题与刷题辅助。配置示例见 [README](README.md#data-and-models)。

环境变量 `CRAM_COACH_` 加大写字段名优先于网页生成的 [web]，其次读取 [providers]。网页保存的 Key 绑定当时的端点，配置文件限制访问权限，界面仅返回是否配置。环境变量方式使用 `CRAM_COACH_API_KEY`，自定义端点需同时设置 `CRAM_COACH_BASE_URL`。请核对服务地址及材料授权。检测到可疑指令会转为离线，启发式检测有局限。

`cram-coach doctor` 检测非交互参数，设置页可单独发起连接测试。自定义 CLI 只在配置文件 [cli] 下设置。优先使用 stdin 或 file，arg 模式可能在进程列表中暴露内容。CLI 在同一服务进程内串行运行，使用只读临时工作目录。该措施不能限制可信程序访问其他目录或联网。请使用普通用户权限，避免在共享主机上运行。

Web 仅绑定环回地址，未设登录。不要配置公网代理。数据库、缓存、配置均未加密，勿上传或提交到版本库。

## 致谢

视觉参考包括 [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism)、[Codex Prism](https://github.com/XiGuaOhh/codex-prism) 与 [Transitions.dev](https://transitions.dev/)。四套配色、玻璃浮层与动效均独立实现。

[ZhehanLiu0916](https://github.com/ZhehanLiu0916/final-exam-review-skill) 提供学情摸底、精讲、微测和分阶段时间表的设计参考。[asukaneko](https://github.com/asukaneko/university-final-review-skill)（MIT）启发了跨学科讲解、考频分级与主动回忆。[Fy1ng](https://github.com/Fy1ng/FinalExam-Reviewer-SKILL) 仅参考先修排序、完整性检查与置信度分级的抽象思路。三者均未复制源码、模板或提示词。离线公式使用 [KaTeX](https://katex.org/) 0.19.1（[MIT 许可](cram_coach/static/vendor/katex/LICENSE)）。


教学设计借鉴 [ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill)（MIT），引导式学习与配置交互参考 [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor)（Apache-2.0）。前端参考与署名见 [NOTICE](NOTICE)。本项目使用 [MIT](LICENSE) 许可。

# Cram Coach 2.0

[English](README.md) · [Agent 使用约定](AGENT_GUIDE.md) · [设计记录](DECISIONS.md)

把讲义和题库放在本地，通过一道题串起预判、推导、批改与复盘。浏览器和命令行共用进度，默认离线，无需注册、密钥或前端构建。

## 三步体验

准备 Python 3.11 以上版本，SQLite 需支持 FTS5 trigram。建议在虚拟环境中执行。

```sh
python -m pip install -e .
cram-coach serve --demo
```

打开 [本机工作台](http://127.0.0.1:8765)。示例全为虚构资料，导入时会临时生成 51 MiB 的超限文件等测试样本。已有同名课程会保留。

- 选 Orbit 的第二节周长考点，可以离线阅读预置精讲卡、核验引用和展开微测。点击“开始练习”，阅读原题和关键词，用一句话预判结果，再看推导。刻意答错可体验错因重标和变式。
- 选 Harbor 体验无真题冷启动。系统从讲义抽取要点，生成复述题。首次建课距考试一天，自动使用冲刺排序。
- 按 Ctrl/Cmd+K 搜课程、锚点和正文。点击页码查看原页。右上角切换语言和主题，资料原文保留原语言。
- 开卷小抄按文件与页码索引，闭卷小抄按错因和锚点排序。浏览器可打印或下载 HTML、Markdown。

## 从精讲到配套练习

进入精讲复习，选择文件下的知识点，标注自己熟悉到什么程度。设置考试日期与每日时长后，课程全景会给出先修关系、星级矩阵和每日计划。先安排先修，再综合星级与薄弱程度排序。剩余三天内优先三星及其先修链。复习时间按掌握 50%、强化 30%、冲刺 20% 分配，从今天算到考前一天。考试当天仍可安排一轮。星级为建议，无法保证命中。

离线也能看原文、记笔记或复制带围栏的提示词。主动点击 AI 归并才会提交各页的标题、锚点、页码标识和最多 200 字首段摘要。精讲仅取关联页，正文默认最多 12,000 字符，超长时可勾选优先页。追问和重讲还会携带精讲卡节选与最近至多 12 条对话，两部分各限 6,000 字符，个人笔记不随请求发送。重新归并后，旧卡片、笔记和对话保留在归档中。精讲卡可编辑，点引用核对原页。微测按文字比对，表述有差异时会先提示，再由你核对参考答案。

“练本节配套题”优先选 1 至 3 道原题，无匹配题时可请求模型生成并写入题库。批改后标记“蒙对/不确定”，原始得分保留，该知识点进入回炉清单和小抄。首次打开会迁移旧库，升级前建议备份数据目录。未发送草稿保存在当前浏览器的本地存储中。

## 导入自己的课程

```sh
cram-coach ingest ./notes -c Workshop --template domain_anchor --exam 2027-06-01 --mode open --weights "期末 70%"
cram-coach issues -c Workshop
cram-coach search "流程" -c Workshop --json
cram-coach next -c Workshop
```

也可在网页点击“导入”，填写本机目录。理工科选 stem_formula，规范与流程选 domain_anchor。权重仅作备注。剩余一天以内优先推送常考题、易错题和核心锚点。默认数据目录为 `~/.cram-coach/`，必须与资料目录分开。切换数据目录时，所有命令都应带相同的 `--data-dir`。

导入记录为追加快照。同课相同字节只导入一次，跨课重复会登记并保留独立进度。文件改动后重导会新增快照，整批换版建议另起课程。禁止将含有凭据、敏感内容或未获授权材料的混合目录直接作为通用导入源。

- Markdown、TXT、CSV、JSON 按文本读取。默认跳过超过 50 MiB 的文件和少于 300 字的短日志，拦截压缩包、镜像、可执行文件和数据库。每页少于 40 个非空白字符会登记待 OCR，程序不做 OCR。
- `--safe` 只读取路径含 `_知识库md`、`题库` 或 `question` 的普通 Markdown 与 TXT，保留文本核对，禁用关联二进制预览。它按路径筛选，无法判断文件内容的保密级别。
- 需要读 PDF、DOCX、PPTX 时运行 `python -m pip install -e ".[documents]"`。程序按文件签名识别类型，DOCX 合并为一个逻辑页。缺依赖、加密、损坏和异常重复文本可查台账。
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
| [豆包 CLI](https://www.npmjs.com/package/@bytedance/doubao-cli) | `npm install -g @bytedance/doubao-cli` | `doubao auth login` | `doubao auth status --verify` |
| [Claude Code](https://code.claude.com/docs/en/setup) | `winget install Anthropic.ClaudeCode` | `claude auth login` | `claude auth status` |
| [Codex](https://developers.openai.com/codex/cli/) | `npm install -g @openai/codex` | `codex login` | `codex login status` |
| [Antigravity](https://antigravity.google/docs/getting-started/) | `irm https://antigravity.google/cli/install.ps1 -OutFile install.ps1` | 检查后运行 `.\install.ps1` | `agy login` 后执行 `agy --help` |
| [Ollama](https://ollama.com/download) | 安装客户端 | `ollama pull qwen3:4b` | `ollama list`，选择 local 并填写 `qwen3:4b` |
| [自定义 CLI](README.md#pick-a-connection) | 按厂商说明安装 | 配置 [cli] 并登录 | 选择 cli 后测试 |
| 离线桥接 | 无需安装 | 选择 offline | 检查并复制提示词 |

使用 API 时，先在服务商官网创建 Key，再填写服务地址和模型名，最后输入 Key 并保存测试。可选 [OpenAI](https://platform.openai.com/api-keys) `https://api.openai.com/v1`、[DeepSeek](https://api-docs.deepseek.com/) `https://api.deepseek.com`、[Gemini](https://ai.google.dev/gemini-api/docs/openai) `https://generativelanguage.googleapis.com/v1beta/openai/` 或可信中转站的 HTTPS 地址。程序追加 `/chat/completions`。两个 HTTP 路由支持 SSE，默认超时 180 秒。CLI 和桥接整段返回。轻量任务负责诊断与采分点，核心任务负责精讲、归并、追问、出题与刷题辅助。配置示例见 [README](README.md#data-and-models)。

环境变量 `CRAM_COACH_` 加大写字段名优先于网页生成的 [web]，其次读取 [providers]。网页保存的 Key 绑定当时的端点，配置文件限制访问权限，界面仅返回是否配置。环境变量方式使用 `CRAM_COACH_API_KEY`，自定义端点需同时设置 `CRAM_COACH_BASE_URL`。请核对服务地址及材料授权。检测到可疑指令会转为离线，启发式检测有局限。

`cram-coach doctor` 检测非交互参数，设置页可单独发起连接测试。自定义 CLI 只在配置文件 [cli] 下设置。优先使用 stdin 或 file，arg 模式可能在进程列表中暴露内容。CLI 在同一服务进程内串行运行，使用只读临时工作目录。该措施不能限制可信程序访问其他目录或联网。请使用普通用户权限，避免在共享主机上运行。

Web 仅绑定环回地址，未设登录。不要配置公网代理。数据库、缓存、配置均未加密，勿上传或提交到版本库。

## 验证与致谢

视觉参考包括 [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism)、[Codex Prism](https://github.com/XiGuaOhh/codex-prism) 与 [Transitions.dev](https://transitions.dev/)。四套配色、玻璃浮层与动效均独立实现。

[ZhehanLiu0916](https://github.com/ZhehanLiu0916/final-exam-review-skill) 提供学情摸底、精讲、微测和分阶段时间表的设计参考。[asukaneko](https://github.com/asukaneko/university-final-review-skill)（MIT）启发了跨学科讲解、考频分级与主动回忆。[Fy1ng](https://github.com/Fy1ng/FinalExam-Reviewer-SKILL) 仅参考先修排序、完整性检查与置信度分级的抽象思路。三者均未复制源码、模板或提示词。离线公式使用 [KaTeX](https://katex.org/) 0.19.1（[MIT 许可](cram_coach/static/vendor/katex/LICENSE)）。

运行 `python -m pip install -e ".[dev]"` 和 `python -m pytest -q`。已有 Playwright 和 Chromium 时可执行 `python tests/browser_smoke.py --demo` 验证刷题，再执行 `python tests/browser_v2.py` 验证精讲与流式交互。测试全部采用虚构资料和本机模拟服务，无需真实模型或登录。

教学设计借鉴 [ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill)（MIT），引导式学习与配置交互参考 [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor)（Apache-2.0）。前端参考与署名见 [NOTICE](NOTICE)。本项目使用 [MIT](LICENSE) 许可。

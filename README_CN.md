# Cram Coach 1.0

[English](README.md) · [Agent 使用约定](AGENT_GUIDE.md) · [设计记录](DECISIONS.md)

把讲义和题库放在本地，通过一道题串起预判、推导、批改与复盘。浏览器和命令行共用进度，默认离线，无需注册、密钥或前端构建。

## 三步体验

准备 Python 3.11 以上版本，SQLite 需支持 FTS5 trigram。建议在虚拟环境中执行。

```sh
python -m pip install -e .
cram-coach demo
cram-coach serve
```

打开 [本机工作台](http://127.0.0.1:8765)。示例全为虚构资料，导入时会临时生成 51 MiB 的超限文件等测试样本。已有同名课程会保留。

- 选 Orbit 练习公式题。点击“开始练习”，阅读原题和关键词，用一句话预判结果，再看推导。刻意答错可体验错因重标和变式。
- 选 Harbor 体验无真题冷启动。系统从讲义抽取要点，生成复述题。首次建课距考试一天，自动使用冲刺排序。
- 按 Ctrl/Cmd+K 搜课程、锚点和正文。点击页码查看原页。右上角切换语言和主题，资料原文保留原语言。
- 开卷小抄按文件与页码索引，闭卷小抄按错因和锚点排序。浏览器可打印或下载 HTML、Markdown。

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

配置样例见 [README](README.md#data-and-models)。轻量任务包括诊断、拆采分点，核心任务包括讲解、复核、变式建议。可用 offline、openai、local、codex、agy、cli。HTTP 服务应提供兼容的 chat/completions 接口。Ollama、LM Studio、vLLM 使用 local，填写正在服务的模型名和本机地址。

环境变量 `CRAM_COACH_` 加大写字段名优先于网页生成的 [web]，其次读取 [providers]。密钥使用环境变量 `CRAM_COACH_API_KEY` 或本机配置 [providers] 下的 api_key。保存前核实服务地址。只有显式请求才会将当前练习发送给选定服务。离线桥接会生成带随机围栏的提示词，复制前自行核对。可疑指令会触发阻断，启发式检测有局限。

`cram-coach doctor` 检测非交互参数，设置页可单独发起连接测试。自定义 CLI 只在配置文件 [cli] 下设置。优先使用 stdin 或 file，arg 模式可能在进程列表中暴露内容。CLI 在同一服务进程内串行运行，使用只读临时工作目录。该措施不能限制可信程序访问其他目录或联网。请使用普通用户权限，避免在共享主机上运行。

Web 仅绑定环回地址，未设登录。不要配置公网代理。数据库、缓存、配置均未加密，勿上传或提交到版本库。

## 验证与致谢

运行 `python -m pip install -e ".[dev]"` 和 `python -m pytest -q`。已有 Playwright 和 Chromium 时可额外执行 `python tests/browser_smoke.py --demo`。测试全部采用虚构资料，无需真实模型或登录。

教学设计借鉴 [ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill)（MIT），引导式学习与配置交互参考 [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor)（Apache-2.0）。前端参考与署名见 [NOTICE](NOTICE)。本项目使用 [MIT](LICENSE) 许可。
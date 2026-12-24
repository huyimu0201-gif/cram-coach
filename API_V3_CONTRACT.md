# Cram Coach 3.0 后端接口契约

适用于本地 Python 服务与 Phase 2 前端。数据库版本 `PRAGMA user_version=3`。新库、v1 和 v2 库首次打开时在同一写事务内完成所需升级，失败回滚。升级保留原题、作答、笔记、对话、索引和旧掌握度，不虚构旧复习时间。

## 接入约定

- 通过 `cram-coach serve --demo --port 0 --json` 启动，读取首行 `{"url":"http://127.0.0.1:8765"}` 中实际分配的端口。服务只绑定回环地址。开发代理须将 Host 和 Origin 对齐到后端同一地址及端口。支持 `127.0.0.1` 和 `localhost`。生产请求使用同源相对 URL。
- `POST /api` 要求 `Content-Type: application/json`，UTF-8 单个对象，正文 1–1,000,000 字节。响应默认 HTTP 200 JSON，无外层包装。本文每组先列请求，后列响应。示例课程均为合成数据，每节可独立初始化，时间与自增 ID 仅为示例。
- 除全局操作、设置和作业外要传 `course`。使用服务返回的整数 ID，区分考点、页、题、复习卡、会话、考试和卷内题。页码 `num` 不等于 `page_id`。时间以服务端为准，取日期时注意时区。不要将课程文本或模型 Markdown 当作可信 HTML。
- 所有直接教学请求使用本地逻辑。只有主动启动模型任务才会按用户配置发送资料。客户端不应在启动、切换课程、轮询或健康检查时自动请求模型。先看 `provider`、`warning`、`error` 再显示结果。v2 的 `teach` 等任务保留原行为，互动入口用 `tutor_start`。

|功能|POST /api 的 action 或 HTTP 路径|
|---|---|
|课程和资料|`demo`、`courses`、`setup`、`ingest`、`info`、`issues`、`search`、`page`、`preview`|
|设置与任务|`settings`、`save`、`doctor`、`start`、`poll`、`cancel`、`GET /events/<job>`|
|精讲、计划和归档|`outline`、`panorama`、`concept`、`archive`、`assess`、`mastery`、`note`|
|六步刷题|`practice`、`status`、`next`、`submit-intuition`、`grade`、`confidence`、`tag`、`variant`、`cheatsheet`|
|五步互动私教|`tutor_start`、`tutor_state`、`tutor_reply`、`tutor_hint`、`tutor_reveal`、`tutor_next`、`tutor_followup`|
|复习与图谱|`flashcards`、`review_queue`、`review`、`mistake_radar`、`graph`、`GET /export/anki/<course>`|
|模拟考|`mock_create`、`mock_get`、`mock_save`、`mock_submit`|

### HTTP 错误

|状态|响应 JSON|场景|
|---|---|---|
|400|`{"error":"Missing field"}`|必需键缺失，或轮询、取消未知作业|
|400|`{"error":"请检查输入和学习步骤 / Check input and study step"}`|无效动作、参数、JSON、图谱、步骤、过期作答版本、超时保存或未知原页|
|400|`{"error":"Invalid course"}`|导出路径不是有效 UTF-8|
|403|`{}`|来源或 Host 不匹配，POST 路径或媒体类型错误|
|404|`{"error":"未覆盖 / No coverage"}`|无搜索命中、找不到课程资源或无可批改题|
|404|`{}`|未知 GET 路径或 SSE 作业|
|404|`{"error":"No cards"}`|课程无可导出的卡片|
|500|`{"error":"Operation failed"}`|未预期的服务端异常|

作业入队成功不代表任务成功。异步异常在 `done.result.error` 中给出，例如 `{"state":"done","result":{"error":"Task unavailable. Check study step or provider."}}`。不要依赖错误文字区分业务状态。

## 设置、模型与流式作业

`settings` 返回当前有效配置。`save` 只更新传入的 `values`，返回与 `settings` 同形的完整配置。可另传只写的 `api_key`，省略保留，空字符串清除。客户端不缓存密钥。`core` 和 `light` 可取 `offline`、`local`（含 Ollama 的本机兼容接口）、`openai`、`doubao`、`claude`、`codex`、`agy` 或已配置的 `cli`。`timeout` 单位秒，范围 1–900。`context_limit` 单位字符，范围 1–200000，互动私教另有 12000 上限。

```json
{"action":"settings"}
```

```json
{"light":"offline","core":"offline","light_model":"","core_model":"","base_url":"https://api.openai.com/v1","local_url":"http://127.0.0.1:11434/v1","timeout":180,"context_limit":12000,"has_api_key":false}
```

完整保存请求示例为 `{"action":"save","values":{"core":"offline","light":"offline","context_limit":12000}}`。从默认配置发出时，返回上面的同一对象。

### 创建与等待

`{"action":"doctor"}` 启动 CLI 可用性检查，返回作业号。完成结果按预设名给出 `available`、`flags`、`security`，豆包还可有 `verified`。例如四个终端均不可用时返回以下结果。

```json
{"doubao":{"available":false,"flags":[],"security":"仅目录隔离"},"claude":{"available":false,"flags":[],"security":"只读沙箱"},"codex":{"available":false,"flags":[],"security":"只读沙箱"},"agy":{"available":false,"flags":[],"security":"只读沙箱"}}
```

`start` 创建异步任务，返回 32 位十六进制作业号。参数与 `task` 放在同一层级。

```json
{"action":"start","task":"teach","course":"Orbit","id":1,"pages":[1],"offline":true}
```

```json
{"job":"0123456789abcdef0123456789abcdef"}
```

|task|附加字段与前置条件|完成结果|
|---|---|---|
|`merge`|`course`，基于页面摘要重新组织考点|模型结果的 `data` 为 `outline` 结构，重新获取考点 ID|
|`teach`、`rethink`、`generate`|`course`、考点 `id`，可选 `pages` 整数数组|新卡、重讲或至多三道标记题，`data` 为 `concept` 详情|
|`followup`|同上，另传非空 `message`|回复写入对话，`data` 为 `concept` 详情|
|`bridge`、`explain`、`diagnose`|`course`，练习已到第 4 步|当前题引导，bridge 固定离线|
|`grade`、`rubric`、`variant`|`course`，练习已到第 5 步|返回模型建议，不改变刷题步骤|
|`test`、`test_light`|无需课程，用户主动发起|测试主模型或轻量模型|
|`doctor`|无需课程|同 `action=doctor`|
|全部 `tutor_*`、`mock_create`、`mock_submit`|参数同各自同步操作|直接返回会话或试卷对象|

v2 模型结果示例为 `{"provider":"local","text":"⚠️ OK","prompt":"Reply only OK.","warning":""}`，实际 `prompt` 还带引用规则与围栏资料。`offline:true`、未配置模型或提供方不可用时可返回 `provider="offline"`，此时 `text` 和 `prompt` 是相同的待导出提示词，v2 不写入生成结果。格式校验失败可带 `error`。`rubric`、`diagnose` 和 `test_light` 走轻量模型，其余默认主模型。v3 私教与试卷的本地回退规则见后文。

|请求 JSON|响应 JSON 示例|
|---|---|
|`{"action":"poll","job":"0123456789abcdef0123456789abcdef"}`|`{"state":"running","result":null}`|
|`{"action":"cancel","job":"0123456789abcdef0123456789abcdef"}`|`{"state":"cancelled"}`|

### GET /events/<job>

返回 `text/event-stream; charset=utf-8`，每条事件为 `data: ` 加一个 JSON 对象，以两个换行结束。可用 `EventSource`，以下是一次 v2 测试任务的示意流。

```text
data: {"state":"running","result":null}

data: {"delta":"OK"}

data: {"state":"done","result":{"text":"⚠️ OK","provider":"local","prompt":"Reply only OK.","warning":""}}

```

无片段时约每 10 秒发一次 `running`。一次 `delta` 可合并多个片段，部分任务仅有最终状态。取消终帧为 `data: {"state":"cancelled"}`。`poll` 与 SSE 的终态对象相同。`done` 或 `cancelled` 后立即 `close()`。断线重连从头重播，断线可使运行中任务取消。已完成任务不会被 `cancel` 撤销。作业仅保留在本进程内，最多 64 个，满载时先淘汰已结束的作业。

## 课程与原页

### 示例、课程列表、配置和导入

`demo` 只补缺失的演示课程，已存在的课程返回 `{"existing":true}`。`ledger` 为示例异常文件统计。`courses` 按名称排序。日期示例假定今天是 2030-01-01。

```json
{"action":"demo"}
```

```json
{"Orbit":{"files":1,"pages":3,"questions":3,"duplicates":0,"oversize":0,"blocked":0,"issues":0,"ocr":0},"Harbor":{"files":2,"pages":4,"questions":0,"duplicates":0,"oversize":0,"blocked":0,"issues":1,"ocr":1},"ledger":{"files":0,"pages":0,"questions":0,"duplicates":1,"oversize":1,"blocked":1,"issues":6,"ocr":0}}
```

```json
{"action":"courses"}
```

```json
{"courses":[{"name":"Harbor","mode":"open","exam":"2030-01-02","template":"domain_anchor","weights":"70%","daily_hours":2},{"name":"Orbit","mode":"closed","exam":"2030-01-08","template":"stem_formula","weights":"70%","daily_hours":2}]}
```

`setup` 新建课程或修改指定字段。`course` 是非空可打印字符串，最多 120 字。可选 `template` 为 `stem_formula` 或 `domain_anchor`，`mode` 为 `open` 或 `closed`，`weights` 为说明文字，`daily_hours` 大于 0 且不超过 24。`exam_date` 是 `exam` 的新别名，传 ISO 日期或空字符串清除，若同时提供则以前者为准。修改日期会从原始 FSRS 状态重新计算到期时间。

```json
{"action":"setup","exam_date":"2030-01-08","daily_hours":2,"course":"Example"}
```

```json
{"ok":true}
```

`ingest` 接受相同配置字段和必需的服务端本地目录 `path`，与数据库目录不可相互包含。`safe:true` 只处理指定的知识库和题库文本。示例目录里有一份 `questions.md`。

```json
{"action":"ingest","path":"docs","template":"stem_formula","safe":true,"course":"Example"}
```

```json
{"files":1,"pages":1,"questions":1,"duplicates":0,"oversize":0,"blocked":0,"issues":0,"ocr":0}
```

### 资料定位

`info` 返回至多 200 个锚点及问题计数，`issues` 列出相对路径和原因。`search` 的 `query` 最多 500 字，最多返回 20 条，未命中为 404。

```json
{"action":"info","course":"Orbit"}
```

```json
{"anchors":[{"id":1,"anchor":"S = a × b","filename":"questions.md","num":3},{"id":2,"anchor":"P = 2 × (a + b)","filename":"questions.md","num":5}],"issues":{"blocked":1,"damaged":1,"duplicate_same":1,"encrypted":1,"fragment":1,"oversize":1}}
```

```json
{"action":"issues","course":"Orbit"}
```

```json
{"issues":[{"path":"broken.pdf","reason":"damaged"},{"path":"copy.md","reason":"duplicate_same"},{"path":"large.dat","reason":"oversize"},{"path":"locked.pdf","reason":"encrypted"},{"path":"skip.iso","reason":"blocked"},{"path":"tiny.log","reason":"fragment"}]}
```

```json
{"action":"search","query":"方格","course":"Orbit"}
```

```json
{"results":[{"id":3,"title":"星环工坊 · 光帆测量","anchor":"S = a × b","filename":"questions.md","num":7,"ocr":0,"excerpt":"怎样用方格核验矩形光帆的面积？写出两步。\n","cite":"(questions.md p.7)"}]}
```

### 左栏原页预览

`page` 按课程与页 ID 取完整正文，不受精讲预算限制。`preview` 与它使用同一 ID。

```json
{"action":"page","id":1,"course":"Orbit"}
```

```json
{"id":1,"course":"Orbit","file_id":1,"filename":"questions.md","num":3,"title":"星环工坊 · 光帆测量","body":"3 × 4 = ?\n","ocr":0,"anchor":"S = a × b"}
```

```json
{"action":"preview","course":"Orbit","id":1}
```

若有对应图片或可渲染 PDF，返回 HTTP 200 与 `image/png` 或 `image/jpeg` 的二进制正文。前端按 `Content-Type` 选择 `blob()`，切换页面后释放对象 URL。示例纯文本页返回 HTTP 200、`application/json` 和字面值 `null`，此时显示 `page.body`。`safe` 导入的纯文本资料也走此回退。

## v2 精讲与复习计划

### 目录和日程

`outline` 按先修关系与优先级排序。`stars` 为 1–3，`prereqs` 是直接先修考点 ID 列表。`core` 为核心链标记。`panorama` 增加逐日计划，`learn`、`reinforce`、`sprint` 单位均为分钟。`offset` 从 0 开始，返回至多 366 天，`plan_more` 为真时累加已返回天数。`days=null` 表示未定考试日期。`plan` 仅是 CLI 别名。

```json
{"action":"outline","course":"Orbit"}
```

```json
{"concepts":[{"id":1,"course":"Orbit","chapter":"questions.md","title":"S = a × b","stars":3,"prereqs":[],"assessment":0,"mastery":0,"active":1,"origin":"source","mastery_level":null,"question_count":2,"has_card":0,"core":true},{"id":2,"course":"Orbit","chapter":"questions.md","title":"P = 2 × (a + b)","stars":3,"prereqs":[],"assessment":0,"mastery":0,"active":1,"origin":"source","mastery_level":null,"question_count":1,"has_card":1,"core":true}],"daily_hours":2,"days":7,"emergency":false,"plan":[],"plan_more":false}
```

```json
{"action":"panorama","offset":6,"course":"Orbit"}
```

```json
{"concepts":[{"id":1,"course":"Orbit","chapter":"questions.md","title":"S = a × b","stars":3,"prereqs":[],"assessment":0,"mastery":0,"active":1,"origin":"source","mastery_level":null,"question_count":2,"has_card":0,"core":true},{"id":2,"course":"Orbit","chapter":"questions.md","title":"P = 2 × (a + b)","stars":3,"prereqs":[],"assessment":0,"mastery":0,"active":1,"origin":"source","mastery_level":null,"question_count":1,"has_card":1,"core":true}],"daily_hours":2,"days":7,"emergency":false,"plan":[{"date":"2030-01-07","learn":0,"reinforce":0,"sprint":120}],"plan_more":false}
```

### 考点、评估和笔记

`concept` 可传优先页 `pages`。各页 `partial` 及顶层 `truncated` 标明截断。`questions` 为最多三道配套题摘要，`messages` 是 `{"role":"user","content":"为什么？"}` 这类对象的数组，另一角色为 `assistant`。`archive` 列出有笔记或对话的旧考点，使用 `{"action":"concept","course":"Orbit","id":1,"archived":true}` 读取已归档 ID。

```json
{"action":"concept","id":1,"pages":[1],"course":"Orbit"}
```

```json
{"concept":{"id":1,"course":"Orbit","chapter":"questions.md","title":"S = a × b","stars":3,"prereqs":[],"assessment":0,"mastery":0,"active":1,"origin":"source","mastery_level":null},"pages":[{"id":1,"filename":"questions.md","num":3,"body":"3 × 4 = ?\n","title":"星环工坊 · 光帆测量","anchor":"S = a × b","partial":false},{"id":3,"filename":"questions.md","num":7,"body":"怎样用方格核验矩形光帆的面积？写出两步。\n","title":"星环工坊 · 光帆测量","anchor":"S = a × b","partial":false}],"truncated":false,"card":null,"note":"","messages":[],"questions":[{"id":1,"stem":"3 × 4 = ?","label":""},{"id":3,"stem":"怎样用方格核验矩形光帆的面积？写出两步。","label":""}]}
```

```json
{"action":"archive","course":"Orbit"}
```

```json
{"concepts":[]}
```

`assess` 更新起点自评 0–2，`mastery` 更新旧版掌握度 0–3 并清除六档覆盖值，二者均直接返回考点。图谱使用下文转换规则。

```json
{"action":"assess","id":1,"assessment":1,"course":"Orbit"}
```

```json
{"id":1,"course":"Orbit","chapter":"questions.md","title":"S = a × b","stars":3,"prereqs":[],"assessment":1,"mastery":0,"active":1,"origin":"source","mastery_level":null}
```

```json
{"action":"mastery","id":1,"mastery":2,"course":"Orbit"}
```

```json
{"id":1,"course":"Orbit","chapter":"questions.md","title":"S = a × b","stars":3,"prereqs":[],"assessment":1,"mastery":2,"active":1,"origin":"source","mastery_level":null}
```

`note` 可更新 `note`（0–30000 字）和/或完整 `card` 对象，返回考点详情。卡片的五个文本字段及一到两条 `checks` 都必须非空，`definition` 至少带一个匹配的原页引用，校验失败整次回滚。

```json
{"action":"note","id":1,"note":"先检查单位","course":"Orbit"}
```

```json
{"concept":{"id":1,"course":"Orbit","chapter":"questions.md","title":"S = a × b","stars":3,"prereqs":[],"assessment":1,"mastery":2,"active":1,"origin":"source","mastery_level":null},"pages":[{"id":1,"filename":"questions.md","num":3,"body":"3 × 4 = ?\n","title":"星环工坊 · 光帆测量","anchor":"S = a × b","partial":false},{"id":3,"filename":"questions.md","num":7,"body":"怎样用方格核验矩形光帆的面积？写出两步。\n","title":"星环工坊 · 光帆测量","anchor":"S = a × b","partial":false}],"truncated":false,"card":null,"note":"先检查单位","messages":[],"questions":[{"id":1,"stem":"3 × 4 = ?","label":""},{"id":3,"stem":"怎样用方格核验矩形光帆的面积？写出两步。","label":""}]}
```

同形的卡片编辑请求示例

```json
{"action":"note","course":"Orbit","id":1,"card":{"intuition":"想象一块铺满小方砖的地面。","definition":"矩形面积等于长乘宽。(questions.md p.3)","reasoning":"每排同样多，按排数累加。","example":"两排各四格共八格。","mistakes":"周长与覆盖面积的单位不同。","checks":[{"question":"宽不变，长翻倍，面积怎样变化？","hint":"比较新旧排数。","answer":"翻倍。"}]}}
```

## 六步刷题与信心更正

下列操作返回同一种练习状态。可传 `lang:"en"` 使用英文引导。`id` 为当前题，`page_id` 为来源页，`score` 是课程累计平均分，`graded_score` 是本题百分制分数，无参考答案时可能为 `null`。`practice_remaining` 不包括当前题。`status` 是给学生看的进度文字，前端用整数 `step` 判断操作。

|动作|请求示例|状态变化|
|---|---|---|
|读取|`{"action":"status","course":"Orbit"}`|不推进，无当前题时为 0|
|配套刷题|`{"action":"practice","course":"Orbit","id":1}`|选定考点后重置批次，最多三题，开始第 1 步|
|前进|`{"action":"next","course":"Orbit"}`|0 或 6 → 1 选题，1 → 2 关键词，2 → 3 等预判，5 → 6 总结|
|预判|`{"action":"submit-intuition","course":"Orbit","intuition":"面积会随边长变化"}`|3 → 4。使用文字，禁止公式|
|评分|`{"action":"grade","course":"Orbit","answer":"11","mastery_level":1,"mistake_tag":"calc_error","note":"检查单位","timezone":"UTC"}`|4 → 5。此时才返回答案和逐条反馈|
|信心更正|`{"action":"confidence","course":"Orbit","uncertain":true}`|第 5、6 步更新本次尝试与对应 FSRS 记录，不重复计次|
|更改错因|`{"action":"tag","course":"Orbit","tag":"misread"}`|第 5、6 步的错题可改旧标签，七种标准标签同步到雷达|
|变式|`{"action":"variant","course":"Orbit"}`|第 5、6 步的原题可发起经核验的单条件变式，重回第 1 步|
|小抄|`{"action":"cheatsheet","course":"Orbit","mode":"closed","format":"md"}`|状态不变，增加 `content`。`mode` 可取 open 或 closed，`format` 可取 md 或 html|

初始状态和一次评分的完整请求与返回如下。

```json
{"action":"status","course":"Orbit"}
```

```json
{"step":0,"id":null,"page_id":null,"stem":"","options":"","label":"","cite":"","keywords":[],"intuition":"","anchor":"","derivation":[],"answer":"","feedback":[],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":0,"status":"📍 Orbit · 0/6 · 0% · 0 ✗ · 7d · next","heat":{},"chapter":"Orbit","total_count":3,"graded_score":null,"rubric_label":"","review":"","mistake_tag":"","uncertain":false,"practice_concept":null,"practice_remaining":0}
```

```json
{"action":"grade","answer":"11","mastery_level":1,"mistake_tag":"calc_error","note":"检查单位","timezone":"UTC","course":"Orbit"}
```

```json
{"step":5,"id":1,"page_id":1,"stem":"3 × 4 = ?","options":"","label":"","cite":"(questions.md p.3)","keywords":["已知量一 → 3","已知量二 → 4","运算 → ×"],"intuition":"面积会随边长变化","anchor":"S = a × b","derivation":["复用 · S = a × b (questions.md p.3)","🟡 a ← 3 · b ← 4","🟡 3 × 4 = □","🟡 回看预判 · 面积会随边长变化"],"answer":"12","feedback":["✗ 修正为 12 (questions.md p.3)"],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":1,"status":"📍 星环工坊 · 光帆测量 · 5/6 · 0% · 1 ✗ · 7d · next","heat":{"calculation":1},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":0,"rubric_label":"","review":"🟡 对照预判与结果 · 面积会随边长变化 → 12 (questions.md p.3)","mistake_tag":"calculation","uncertain":false,"practice_concept":1,"practice_remaining":1,"srs":{"mastery_level":1,"mistake_tag":"calc_error","note":"检查单位","card_id":1}}
```

第 5、6 步新增 `srs`，无记录时为 `null`。顶层 `mistake_tag` 和 `heat` 保留旧版口径，六档与标准标签读 `srs`。`grade` 可传与 `review` 相同的评分元数据。答错或部分得分选 0–1，答对选 2–5。没有显式等级时错题默认为 1，满分且 `uncertain:true` 为 2，其他满分为 4。无标准答案时可显式自评。小抄包含已交卷的失分、标疑和猜答题。

<details>
<summary>展开其余刷题请求与完整返回</summary>

以下请求沿用上文示例。第二次 `next` 进入第 3 步后提交预判，按上文 `grade` 示例评分后再更正信心和标签。

**practice**

```json
{"action":"practice","id":1,"course":"Orbit"}
```

```json
{"step":1,"id":1,"page_id":1,"stem":"3 × 4 = ?","options":"","label":"","cite":"(questions.md p.3)","keywords":[],"intuition":"","anchor":"","derivation":[],"answer":"","feedback":[],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":0,"status":"📍 星环工坊 · 光帆测量 · 1/6 · 0% · 0 ✗ · 7d · next","heat":{},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":null,"rubric_label":"","review":"","mistake_tag":"","uncertain":false,"practice_concept":1,"practice_remaining":1}
```

**next**

```json
{"action":"next","course":"Orbit"}
```

```json
{"step":2,"id":1,"page_id":1,"stem":"3 × 4 = ?","options":"","label":"","cite":"(questions.md p.3)","keywords":["已知量一 → 3","已知量二 → 4","运算 → ×"],"intuition":"","anchor":"","derivation":[],"answer":"","feedback":[],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":0,"status":"📍 星环工坊 · 光帆测量 · 2/6 · 0% · 0 ✗ · 7d · next","heat":{},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":null,"rubric_label":"","review":"","mistake_tag":"","uncertain":false,"practice_concept":1,"practice_remaining":1}
```

**submit-intuition**

```json
{"action":"submit-intuition","intuition":"面积会随边长变化","course":"Orbit"}
```

```json
{"step":4,"id":1,"page_id":1,"stem":"3 × 4 = ?","options":"","label":"","cite":"(questions.md p.3)","keywords":["已知量一 → 3","已知量二 → 4","运算 → ×"],"intuition":"面积会随边长变化","anchor":"S = a × b","derivation":["起点 · S = a × b (questions.md p.3)","🟡 a ← 3 · b ← 4","🟡 3 × 4 = □","🟡 回看预判 · 面积会随边长变化"],"answer":"","feedback":[],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":0,"status":"📍 星环工坊 · 光帆测量 · 4/6 · 0% · 0 ✗ · 7d · grade","heat":{},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":null,"rubric_label":"","review":"","mistake_tag":"","uncertain":false,"practice_concept":1,"practice_remaining":1}
```

**confidence**

```json
{"action":"confidence","uncertain":true,"course":"Orbit"}
```

```json
{"step":5,"id":1,"page_id":1,"stem":"3 × 4 = ?","options":"","label":"","cite":"(questions.md p.3)","keywords":["已知量一 → 3","已知量二 → 4","运算 → ×"],"intuition":"面积会随边长变化","anchor":"S = a × b","derivation":["复用 · S = a × b (questions.md p.3)","🟡 a ← 3 · b ← 4","🟡 3 × 4 = □","🟡 回看预判 · 面积会随边长变化"],"answer":"12","feedback":["✗ 修正为 12 (questions.md p.3)"],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":1,"status":"📍 星环工坊 · 光帆测量 · 5/6 · 0% · 1 ✗ · 7d · next","heat":{"calculation":1},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":0,"rubric_label":"","review":"🟡 对照预判与结果 · 面积会随边长变化 → 12 (questions.md p.3)","mistake_tag":"calculation","uncertain":true,"practice_concept":1,"practice_remaining":1,"srs":{"mastery_level":1,"mistake_tag":"calc_error","note":"检查单位","card_id":1}}
```

**tag**

```json
{"action":"tag","tag":"misread","course":"Orbit"}
```

```json
{"step":5,"id":1,"page_id":1,"stem":"3 × 4 = ?","options":"","label":"","cite":"(questions.md p.3)","keywords":["已知量一 → 3","已知量二 → 4","运算 → ×"],"intuition":"面积会随边长变化","anchor":"S = a × b","derivation":["复用 · S = a × b (questions.md p.3)","🟡 a ← 3 · b ← 4","🟡 3 × 4 = □","🟡 回看预判 · 面积会随边长变化"],"answer":"12","feedback":["✗ 修正为 12 (questions.md p.3)"],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":1,"status":"📍 星环工坊 · 光帆测量 · 5/6 · 0% · 1 ✗ · 7d · next","heat":{"misread":1},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":0,"rubric_label":"","review":"🟡 对照预判与结果 · 面积会随边长变化 → 12 (questions.md p.3)","mistake_tag":"misread","uncertain":true,"practice_concept":1,"practice_remaining":1,"srs":{"mastery_level":1,"mistake_tag":"misread","note":"检查单位","card_id":1}}
```

**cheatsheet**

```json
{"action":"cheatsheet","mode":"closed","format":"md","course":"Orbit"}
```

```json
{"step":5,"id":1,"page_id":1,"stem":"3 × 4 = ?","options":"","label":"","cite":"(questions.md p.3)","keywords":["已知量一 → 3","已知量二 → 4","运算 → ×"],"intuition":"面积会随边长变化","anchor":"S = a × b","derivation":["复用 · S = a × b (questions.md p.3)","🟡 a ← 3 · b ← 4","🟡 3 × 4 = □","🟡 回看预判 · 面积会随边长变化"],"answer":"12","feedback":["✗ 修正为 12 (questions.md p.3)"],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":1,"status":"📍 星环工坊 · 光帆测量 · 5/6 · 0% · 1 ✗ · 7d · next","heat":{"misread":1},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":0,"rubric_label":"","review":"🟡 对照预判与结果 · 面积会随边长变化 → 12 (questions.md p.3)","mistake_tag":"misread","uncertain":true,"practice_concept":1,"practice_remaining":1,"content":"# 闭卷速背\n\n- misread × 1\n- 蒙对/不确定 × 1 · S = a × b (questions.md p.3)\n- S = a × b (questions.md p.3)\n- P = 2 × (a + b) (questions.md p.5)\n- S = a × b (questions.md p.7)","srs":{"mastery_level":1,"mistake_tag":"misread","note":"检查单位","card_id":1}}
```

**variant**

```json
{"action":"variant","course":"Orbit"}
```

```json
{"step":1,"id":4,"page_id":1,"stem":"4 × 4 = ?","options":"","label":"⚠️ AI-adapted","cite":"(questions.md p.3)","keywords":[],"intuition":"","anchor":"","derivation":[],"answer":"","feedback":[],"exam_sentence":"","days":7,"sprint":false,"score":0,"mistakes":1,"status":"📍 星环工坊 · 光帆测量 · 1/6 · 0% · 1 ✗ · 7d · next","heat":{"misread":1},"chapter":"星环工坊 · 光帆测量","total_count":3,"graded_score":null,"rubric_label":"","review":"","mistake_tag":"","uncertain":false,"practice_concept":1,"practice_remaining":1}
```

</details>

## 先修图谱与导图

```json
{"action":"graph","course":"Orbit"}
```

```json
{"nodes":[{"id":1,"chapter":"questions.md","title":"S = a × b","stars":3,"mastery_level":0,"tutor_step":0,"tutor_completed":false,"fsrs_due_count":0,"status":"unstarted"},{"id":2,"chapter":"questions.md","title":"P = 2 × (a + b)","stars":3,"mastery_level":0,"tutor_step":0,"tutor_completed":false,"fsrs_due_count":0,"status":"unstarted"}],"edges":[],"mermaid":"flowchart TD\n  n1[\"S = a × b\"]\n  n2[\"P = 2 × (a + b)\"]","markmap_md":"# Orbit\n## questions\\.md\n### S \\= a × b\n### P \\= 2 × \\(a \\+ b\\)"}
```

`nodes` 按 ID 排列，只含当前课程的有效考点。`edges` 从先修指向后继，例如 `[{"source":1,"target":2}]`，依赖缺失或成环返回 400。`mermaid` 可作为完整 flowchart 源码，`markmap_md` 的层级是课程、章节、考点。使用严格渲染策略，保留服务端转义。

`tutor_step` 为最近一次互动会话步骤，无记录为 0，`tutor_completed` 表示曾通过互动关卡。`fsrs_due_count` 只统计当前可见且已到期的卡。`mastery_level` 优先采用六档值，否则将旧值 0、1、2、3 分别映射为 0、1、3、4。`unstarted` 是未开始，`weak` 是已有低档反馈（0–2），`mastered` 需要 4–5 且无待首次通过的互动关卡，其余为 `learning`。

CLI 入口为 `cram-coach graph -c Orbit --json`。

## 五步互动私教

同步请求使用本地教学。若允许访问已配置的核心模型，以 `{"action":"start","task":"tutor_start","course":"Orbit","id":1}` 形式启动同名任务，其他字段保持一致。CLI 命令与 action 同名。显式 `offline:true` 或 CLI `--offline` 禁止外发，写操作额外返回仅含本次可见内容的围栏 `prompt`。SSE 的 `delta` 为校验并提交后的教师发言，按条推送，绝不发送内部模型原文。最终 `result` 直接为下述完整对象，应按 turn 的 `id` 去重。

### 启动与恢复

```json
{"action":"tutor_start","course":"Orbit","id":1,"mode":"interactive","pages":[1]}
```

全新演示库的同步响应示例，时间为 UTC。

```json
{"session":{"id":1,"course":"Orbit","concept_id":1,"mode":"interactive","current_step":1,"hint_tier":0,"feynman_score":null,"status":"active","created_at":"2030-01-01 00:00:00","updated_at":"2030-01-01 00:00:00"},"turns":[{"id":1,"session_id":1,"step":1,"role":"assistant","kind":"teach","content":"🟡 像按配方调整蛋糕的分量，先看哪些材料一起变化。这里要判断输入变化时，S 会怎样变。\n先判断哪些条件会影响结论。","created_at":"2030-01-01 00:00:00","meta":{}},{"id":2,"session_id":1,"step":1,"role":"assistant","kind":"check_prompt","content":"凭直觉猜一猜，改变哪一个条件可能让原来的做法失效？","created_at":"2030-01-01 00:00:00","meta":{}}],"step_name":"intuition","pages":[1,3],"truncated":false,"practice_unlocked":false,"provider":"offline","warning":""}
```

`id` 是当前有效考点编号。可选 `pages` 指定优先原页 ID，非关联页拒绝。返回 `pages` 为实际采用的原页 ID，正文合计最多 12000 字且遵守更低的用户配置。默认 `mode="interactive"`。若选 `quick_card`，直接返回已完成会话，单条 `teach.meta.card` 保存 v2 全卡，跳过复述且不计作通过互动关卡。

```json
{"action":"tutor_state","course":"Orbit","session_id":1}
```

从图谱恢复进度时也可传 `{"action":"tutor_state","course":"Orbit","id":1}`，按考点查找最近的互动会话，排除速览卡。若同时提供 `session_id`，以会话编号为准。

后续 action 均返回相同结构及截至当前的完整公开对话。写操作可带 `last_turn_id`，推荐传入最近一次响应的末条 turn ID 以防重复提交。查无会话、跨课程、无可用正文返回 404。步骤不匹配、过期提交、已结束会话写入或字段非法返回 400。异步任务按通用作业协议报告错误。

### 回合推进

|当前步骤|请求 JSON 示例|效果|
|---|---|---|
|1 intuition|`{"action":"tutor_reply","course":"Orbit","session_id":1,"message":"我猜组数会影响结果","last_turn_id":2}`|收到非空猜想才进第 2 步，返回带原页依据的讲解和一道微测。|
|2 derivation|`{"action":"tutor_reply","course":"Orbit","session_id":1,"message":"2","mastery_level":1,"mistake_tag":"wrong_method","note":"重看乘法"}`|答对进第 3 步。第一次、第二次答错停留在本步，分别给方向与关键步骤，第三次答错揭晓并进第 3 步。|
|2 derivation|`{"action":"tutor_hint","course":"Orbit","session_id":1}`|主动取下一档提示，已达两档则揭晓。|
|2 derivation|`{"action":"tutor_reveal","course":"Orbit","session_id":1}`|明确要求揭晓后进第 3 步。|
|3 worked_example|`{"action":"tutor_reply","course":"Orbit","session_id":1,"message":"我先找每排数量"}`|需先用文字提交思路。追加本步解法和第 4 步的 2–3 条易错对比。|
|4 pitfalls|`{"action":"tutor_next","course":"Orbit","session_id":1}`|进入第 5 步，邀请复述。|
|5 feynman_gate|`{"action":"tutor_reply","course":"Orbit","session_id":1,"message":"当长宽为 a 和 b，因为每排数量相同，所以 S = a × b。例如三行四列共十二格。"}`|分数低于 8 可继续复述。8–10 分标记 completed、写入掌握度 5 并开放配套练习。|
|任意活动步骤|`{"action":"tutor_followup","course":"Orbit","session_id":1,"message":"再提醒一下目标"}`|回顾本步已展示内容，不推进、不消耗提示。|

`message` 非空，最多 12000 字。学生发言为 `role="user"`，含 `student_reply` 与 `feynman_submit`。教师发言为 `role="assistant"`，含 `teach`、`check_prompt`、`hint`、`reveal`、`followup`、`feynman_eval`。微测作答的 `meta` 示例为 `{"correct":false,"mastery_level":1}`，提示为 `{"tier":1}`，复述评估为 `{"score":7,"passed":false,"gaps":["缺少适用条件"],"reteach":"补充适用条件再试。"}`。不通过时补讲最多 100 字。离线微测按参考文本匹配，复述按原理覆盖、条件、因果和举例线索启发式估分，不能验证任意自然语言推导。

微测作答可带 `mastery_level`、`mistake_tag`、`note`、`timezone`、`day_start`、`duration_ms`。答错允许 0–1，默认 1，答对允许 2–5，默认 4。每次作答写入 FSRS，进入第 3 步前隐藏对应微测卡。主动提示和揭晓不计作答。仅开始过互动会话且尚未通过该考点时，`practice` 受限。没有互动记录的旧版用户继续沿用原练习流程。

## FSRS 复习、错因与 Anki

`flashcards` 按考点生成需解释依据的 `reasoning` 或跨情境 `transfer` 卡，每章最多 25 张，迁移题至少占 20%。同一考点重复生成时沿用卡 ID 与调度历史。`question` 和 `check` 分别来自刷题或考场、互动微测。以下示例使用上文的 Example 课程。

```json
{"action":"flashcards","course":"Example"}
```

```json
{"cards":[{"id":2,"course":"Example","concept_id":3,"question_id":null,"card_type":"transfer","front":"Area\n3 × 4 = ?\n把这条原理迁移到另一个情境。哪些条件必须保留？改变其中一个，结论会怎样？","back":"先写出两个情境中的对应条件，再用原页依据逐项检验改变后的推论。\n原页依据：Three rows of four units.","source_ref":"(questions.md p.1)","fsrs_state_json":"{\"card_id\": 2, \"state\": 1, \"step\": 0, \"stability\": null, \"difficulty\": null, \"due\": \"2030-01-01T00:00:01+00:00\", \"last_review\": null}","due_at":"2030-01-01T00:00:01+00:00","stability":null,"difficulty":null,"reps":0,"lapses":0,"created_at":"2030-01-01T00:00:01+00:00","session_id":null}]}
```

`review_queue` 返回当前已到期的可见卡片，按 `due_at` 和 `id` 升序。可选 `limit` 为 1–500，默认 100。前端翻面前只显示 `front`，翻面后再显示 `back` 和 `source_ref`。没有到期卡时为 `{"cards":[]}`。

```json
{"action":"review_queue","limit":10,"course":"Example"}
```

```json
{"cards":[{"id":2,"course":"Example","concept_id":3,"question_id":null,"card_type":"transfer","front":"Area\n3 × 4 = ?\n把这条原理迁移到另一个情境。哪些条件必须保留？改变其中一个，结论会怎样？","back":"先写出两个情境中的对应条件，再用原页依据逐项检验改变后的推论。\n原页依据：Three rows of four units.","source_ref":"(questions.md p.1)","fsrs_state_json":"{\"card_id\": 2, \"state\": 1, \"step\": 0, \"stability\": null, \"difficulty\": null, \"due\": \"2030-01-01T00:00:01+00:00\", \"last_review\": null}","due_at":"2030-01-01T00:00:01+00:00","stability":null,"difficulty":null,"reps":0,"lapses":0,"created_at":"2030-01-01T00:00:01+00:00","session_id":null}]}
```

### 评分

`review` 需要 `card_id` 和 `mastery_level`，返回已更新的 `card`。`fsrs_state_json` 是供服务端恢复原始调度的字符串，界面以 UTC 时间戳 `due_at` 为准。`stability` 和 `difficulty` 在首次评分前可为空。`reps` 统计复习次数，`lapses` 记录从复习状态答错的次数。

```json
{"action":"review","card_id":2,"mastery_level":2,"timezone":"UTC","note":"再练一次","duration_ms":2600,"course":"Example"}
```

```json
{"card":{"id":2,"course":"Example","concept_id":3,"question_id":null,"card_type":"transfer","front":"Area\n3 × 4 = ?\n把这条原理迁移到另一个情境。哪些条件必须保留？改变其中一个，结论会怎样？","back":"先写出两个情境中的对应条件，再用原页依据逐项检验改变后的推论。\n原页依据：Three rows of four units.","source_ref":"(questions.md p.1)","fsrs_state_json":"{\"card_id\": 2, \"state\": 1, \"step\": 0, \"stability\": 0.212, \"difficulty\": 6.4133, \"due\": \"2030-01-01T00:01:01+00:00\", \"last_review\": \"2030-01-01T00:00:01+00:00\"}","due_at":"2030-01-01T00:01:01+00:00","stability":0.212,"difficulty":6.4133,"reps":1,"lapses":0,"created_at":"2030-01-01T00:00:01+00:00","session_id":null}}
```

|mastery_level|含义|FSRS rating|
|---|---|---|
|0|不会|1 Again|
|1|做错|1 Again|
|2|蒙对或猜对|1 Again|
|3|做对但不确定|2 Hard|
|4|基本掌握|3 Good|
|5|熟练掌握|4 Easy|

可选 `mistake_tag` 为 `no_idea` 无从下手、`forgot_formula` 公式遗忘、`wrong_method` 方法选错、`calc_error` 计算粗心、`misread` 审题漏条件、`too_slow` 会做但太慢、`guessed` 蒙对回炉。可选 `note` 最多 2000 字，`duration_ms` 为非负整数。`timezone` 为 IANA 时区名，默认主机本地时区。`day_start` 为 0–23 的整数小时，默认 4。日志记录复习前状态、UTC Unix 毫秒时间和上述本地日期分界，便于按学习日统计。

`exam_date` 以相应时区考试日零点为截止点。排期在原始 FSRS 间隔基础上用双曲正切平滑压缩，保留剩余窗口的最后 10%。已到或已过截止日的卡立即视为到期。清除或更改考试日期按原始状态重算，避免二次压缩。

### 错因雷达

```json
{"action":"mistake_radar","course":"Example"}
```

```json
{"by_chapter":{"questions.md":1},"by_tag":{"guessed":1},"weak_points":[{"concept_id":3,"title":"Area","chapter":"questions.md","count":1,"by_tag":{"guessed":1}}],"recent_notes":[{"concept_id":3,"card_id":2,"review_time_ms":1893456001000,"mistake_tag":"guessed","note":"再练一次"}]}
```

`by_chapter` 和 `by_tag` 统计次数，`weak_points` 按错误数降序，同分按考点 ID 排序。无明确归属时 `concept_id` 和 `title` 可为 `null`，章节为“未归类”。仅有旧作答的错误也会计入，已记录为复习日志的作答不重复统计。

`recent_notes` 返回本课程最近 50 条非空复习备注，按记录 ID 倒序，`review_time_ms` 为 UTC Unix 毫秒。

### GET /export/anki/<course>

以 `encodeURIComponent(course)` 编码路径段，例如 `GET /export/anki/Orbit`。成功返回 HTTP 200、`application/octet-stream` 与 `Content-Disposition: attachment; filename="cram-coach.apkg"`，正文为二进制 Anki 包。导出所有可见卡，包含尚未到期的卡。无卡时返回 404，可先执行 `flashcards`。

同课程共享由课程名和用途确定的 `deck_id`、`model_id`，每条笔记的 `guid` 由课程名和稳定的本地卡 ID 派生。更新内容后重新导出沿用身份，压缩包时间戳可能不同。导出的是卡片内容与出处，FSRS 日志保留在本地。

```sh
cram-coach flashcards -c Orbit --json
cram-coach review_queue -c Orbit --limit 20 --json
cram-coach review 1 -c Orbit --mastery-level 4 --timezone UTC --json
cram-coach mistake_radar -c Orbit --json
cram-coach export-anki -c Orbit
```

默认写入当前目录的 `Orbit.apkg`，课程名中不适用于默认文件名的字符会替换为下划线。可传 `-o study.apkg` 指定输出文件。

## 定时模拟考场

四个同步 action 使用本地题库和本地批改。以下示例使用全新 Orbit 演示库和固定时钟。时间均为 UTC，倒计时按服务器时钟计算。

### 组卷与恢复

```json
{"action":"mock_create","course":"Orbit","count":1}
```

```json
{"course":"Orbit","title":"模拟考试","duration_min":90,"total_points":100,"status":"active","started_at":"2030-01-01T00:00:00+00:00","submitted_at":null,"score":null,"revision":0,"exam_id":1,"report":null,"items":[{"position":1,"question_id":1,"concept_id":1,"chapter":"questions.md","points":100,"stem":"3 × 4 = ?","options":"","student_answer":"","mistake_tag":"","item_id":1,"label":"","flagged":false,"guessed":false}],"deadline":"2030-01-01T01:30:00+00:00","remaining_seconds":5400}
```

`title` 可选，最多 160 字。`duration_min` 取 1–1440，默认 90，建议提供 60、90、120 三档。`total_points` 取 1–10000，默认 100。`count` 是题数上限，取 1 到总分与 100 中较小者，默认 10 或更小的总分。真题优先，按星级、频次、薄弱程度和逾期卡数排序，去重后按实际题数分配全部分值。仅有原文时可生成带 ⚠️ 的本地回忆题。无可批改题则返回 404。

```json
{"action":"mock_get","course":"Orbit","exam_id":1}
```

恢复时返回当前完整试卷，结构与组卷或交卷响应相同。`remaining_seconds` 降为 0 后服务端拒绝保存，客户端应调用 `mock_submit` 结算已保存答案，未答题计零分。交卷前无参考答案、解析或采分点。

### 单题增量保存

```json
{"action":"mock_save","course":"Orbit","exam_id":1,"item_id":1,"student_answer":"12","flagged":true,"guessed":true,"revision":0}
```

```json
{"exam_id":1,"item_id":1,"revision":1}
```

使用试卷内的 `item_id`。至少提供一项修改，可写 `student_answer`（最多 12000 字，空串清除）、`flagged`（标疑）、`guessed`（猜答）、`mistake_tag`（七种标准错因之一或空串）。未提供字段保留原值。可带全卷 `revision` 做并发检查，建议串行保存并使用最新返回值。版本过期、已交卷、超时或参数非法返回 400，跨课程或题目不属于试卷返回 404。

### 交卷

```json
{"action":"mock_submit","course":"Orbit","exam_id":1}
```

```json
{"course":"Orbit","title":"模拟考试","duration_min":90,"total_points":100,"status":"submitted","started_at":"2030-01-01T00:00:00+00:00","submitted_at":"2030-01-01T00:00:00+00:00","score":100.0,"revision":1,"exam_id":1,"report":{"score":100.0,"total_points":100,"chapters":{"questions.md":{"score":100.0,"total_points":100,"rate":1.0}},"mistake_counts":{"guessed":1},"review_count":1,"model_items":0},"items":[{"position":1,"question_id":1,"concept_id":1,"chapter":"questions.md","points":100,"stem":"3 × 4 = ?","options":"","student_answer":"12","mistake_tag":"guessed","item_id":1,"label":"","flagged":true,"guessed":true,"answer":"12","analysis":"将矩形光帆分成三排，每排四个单位格。","cite":"(questions.md p.3)","page_id":1,"earned_points":100.0,"rubric":[{"hit":true,"feedback":"✓ 12 (questions.md p.3)","points":100.0,"earned_points":100.0}]}],"deadline":"2030-01-01T01:30:00+00:00","remaining_seconds":0}
```

各章 `rate` 为 0–1 的得分率。离线按客观答案或参考要点逐行核分，分值精确到 0.01 分。失分、标疑、猜答、主动标错因的题目自动进入 FSRS 即时复习和小抄。单纯标疑且答对不推测错因。`review_count` 统计本次回流题数，`model_items` 统计实际采用模型批改的题数。重复交卷返回同一成绩单，不重复回流。

### 可选模型任务

```json
{"action":"start","task":"mock_create","course":"Orbit","count":8}
```

```json
{"action":"start","task":"mock_submit","course":"Orbit","exam_id":1,"tier":"light"}
```

异步接口沿用作业和 SSE 格式，完成后 `result` 直接为上述试卷对象。组卷不足时最多请求一次模型补充 1–3 道 ⚠️ 标记题。交卷可选 `tier` 为 `core`（默认）或 `light`，系统按模型核对的逐行命中情况自行计算分值。离线或模型不可用时回退本地逻辑。模型格式非法或批改期间答案有变更时任务报错，保留已保存作答，可重新获取并交卷。

## 离线视觉资产

以下文件位于 `web/public/assets/`，由 Phase 2 前端的 public 目录提供。旧版服务继续使用 `cram_coach/static/`。所有资产均为 16:9 WebP，合计 353892 字节。标题放在画面左侧。

|前端路径|用途|像素|字节|来源|
|---|---|---:|---:|---|
|`/assets/hero-light.webp`|浅色首页|1344 × 756|89974|用户提供|
|`/assets/hero-dark.webp`|深色首页|1600 × 900|32674|生成|
|`/assets/cover-stem.webp`|理工科|1344 × 756|34894|用户提供|
|`/assets/cover-humanities.webp`|人文与规则|1600 × 900|85804|生成|
|`/assets/cover-cs.webp`|计算机|1344 × 756|43256|用户提供|
|`/assets/cover-sprint.webp`|冲刺与模拟考|1600 × 900|67290|生成|

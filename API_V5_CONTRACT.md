# Cram Coach 5.0.0 · 前端交接契约

本文件是 v5 本地 Web 前端唯一接入依据。版本 5.0.0，SQLite `user_version=5`。首次连接在单个写事务内迁移旧库，保留历史会话、题目、笔记、手调章节、FSRS 原始状态和日志。除移动端 event_id 外，业务 ID 由服务分配。显示用的页码 `num` 不能代替 `page_id`。

## 通信和权限

启动 `cram-coach serve --port 0 --json`，读取首行的 `url`。默认仅允许回环地址 127.0.0.1 或 localhost，Host 须含实际端口，Origin 存在时须与服务的协议、主机和端口一致。默认用相对 URL。除图片上传、快照恢复及下文列出的专用路由外，写请求统一用 `POST /api` 和 `Content-Type: application/json`，正文为 1–1,000,000 字节的 UTF-8 JSON 对象。返回 HTTP 200 和裸对象，二进制接口另述。模型文本、讲义和学生输入均应按不可信文本处理。教学请求同步执行时只在本地处理。`action:"start"` 模型任务和显式 `index_mode:"ai"` 可使用已配置的模型。`offline:true` 禁止外发。默认导入和同步均在本地处理。

|状态|语义|
|---|---|
|400|缺字段、错误参数、格式、版本、状态、媒体不合法或作业不可用|
|403|非同源、错误 POST 路径或类型|
|404|跨课程或缺少资源、无可用题、无覆盖、未知 GET 路径|
|409|恢复时仍有活动作业|
|423|当前课程闭卷锁定|
|500|处理失败，消息不包含本地路径与模型内部输出|

错误体为 `{"error":"..."}` 或空对象。异步失败读取终帧 `result.error`，不要根据异常文字分支。所有课程动作传 `course`，名称 1–120 个可打印字符。下文示例仅展示相关字段。


### 本地响应、缓存与测量

本地 Web 服务支持 HTTP/1.1 连接复用，SQLite 连接按请求独占，归还前清理未完成事务。SSE 在终帧后关闭。首次迁移、首轮扫描与模型运行应单独计时。

悬停或聚焦切课、切页入口时，可预取模块及 `outline|tree|graph`。仅对单课程无附加参数的导航数据使用 SWR 内存缓存（最多 20 项），同一读取合并请求。1.5 秒内视为新鲜，至 15 秒内可在订阅刷新时先返回旧值再更新。命中时先向服务端重查 `exam_lock`。写入、作业完成、恢复、423 会使缓存失效。禁止复用答案、草稿、设置和 `lesson_start` 创建结果。

运行 `python tests/bench_v5.py` 在独立临时库中加载默认三门合成课并核对 10 个内置透镜。回环 HTTP 每接口预热 3 次，再各采样 50 次，输出中位数、P95 和最大值。脚本检查 `overview|dashboard|tree|graph|lesson_start` 各自的热请求 P95 是否低于 30 ms，`lesson_start` 每次新建会话。另测 `ingest_preview` 的四个虚构课程目录，共 128 份文档、400 个空镜像占位文件、4 个整棵跳过的依赖目录。预览耗时随目录规模和文件系统而变。

构建前端后，在已有 Playwright 和支持 WebGL 的 Chromium 环境附加 `--browser`，可用 `--python` 单独指定后端解释器。脚本分别采样静止阅读时的帧回调、实发滚轮事件中的样式查询、倒计时期间已挂载主视图的 React 渲染，并检查 CSP、外部请求及脚本错误。欢迎页画布在可见、移出视口、再次可见时各采样 1.4 秒，验证动画暂停和恢复。

## v5 接入顺序

1. 启动后并行读取 `settings`、`courses`、`overview`。选课后查询 `dashboard`。如果 `locked=true`，跳转至 `active_exam.exam_id`，暂停资料展示、清空旧答案组件和本课回放缓存。
2. 导入目录优先用 `start` 启动作业，最终结果检查 `warning` 和 `paper_candidates`。按需确认真题源并拆卷。作业完成重新读 `tree` 和 `graph`，重新获取有效考点 ID。
3. 点击知识点统一调用 `lesson_start`。按 `turns` 顺序渲染正文、配图和来源，按 `phase` 展示输入框。刷新时使用保存的 `session_id` 调用 `tutor_state`。同步请求走本地，用户主动请求模型时改用 `start` 和同名 `task`。
4. 模考保存后替换本地 `revision`。交卷成功再展示参考答案、双评明细和争议处理。刷新 `review_queue` 和 `dashboard`。
5. 所有新增响应字段均为增量。下文收录完整的基础接口，历史客户端请求仍可使用。示例中的 ID 是占位值，响应示例可省略可选或重复字段。

### 60 秒离线联调

在项目目录执行 `python -m cram_coach serve --demo`，默认打开系统浏览器。`--no-open` 禁止弹出，SSH 会话自动跳过。Windows 可双击 `start.bat` 或在 PowerShell 中运行 `.\start.ps1`，首次使用在项目虚拟环境内准备依赖。`--port 0 --json` 可取得实际地址。

新建演示库时，`demo` 在 `Orbit`、`Harbor` 之外增加 `Atlas`。用 `Atlas.sample.{concept_id,page_id,question_id}` 或重新读取 `tree`、`concept`。调用 `lesson_start`，输入“按排数相乘”，再按返回的变式作答。划选原页“每排格数”调用 `little_ask`。`GET /export/anki/Atlas` 直接下载含错题和原图的牌组。原有同名课程不覆盖。

## 题目驱动教学与证据

```json
{"action":"lesson_start","course":"Atlas","id":3}
```

`id` 是当前课程的考点，选填 `pages:int[]`、`query:string`。也可用 `tutor_start` 加 `flow:"problem_first"`。旧版 `tutor_start` 不传 flow 时保留精讲流程。`lesson_start` 使用互动模式，不能与 `quick_card` 合用。新课取代表真题或例题，无可用题时返回 `flow:"concept"` 并进入下文五步精讲。

|返回状态|客户端行为|
|---|---|
|`flow:"problem_first"`，`phase:"intuition"`，`current_step:1`|依次展示题干、关键词、直觉提问。调用 `tutor_reply`，传 `session_id,message`，学生用文字预测。|
|`phase:"variant"`，`current_step:2`|按回合展示起始公式、每步原页证据、原题答案与单条件变式。用 `tutor_reply` 提交多行答案，或上传手写图。`tutor_hint` 最多两级，`tutor_reveal` 跳过变式并按未掌握记录。|
|`phase:"graded"`，`current_step:5`|展示 `grading.lines` 和答案，刷新 FSRS。顶层 `passed` 与 `grading.passed` 均为布尔值，沿用练习判对标准，作答满 100 分才为 true，零分、部分得分和跳过均为 false。核分前省略。新核分回合的 `meta.passed` 同值。旧会话回放按分数补齐结果字段。`session.status="completed"` 仅表示本轮结束，`practice_unlocked` 沿用既有练习权限，两者都不能用作通关或掌握提示。掌握等级另读 FSRS。`tutor_state` 可回放，禁止用重复提交恢复。|

`step_name` 与本流程的 `phase` 相同，`current_step` 在 `session` 上。`tutor_followup` 用于追问。提交时推荐携带上次所见 `last_turn_id`，过期时重读状态。`problem` 返回 `{question_id,page_id,source,number,points,stem,options,keywords,cite}`，`source` 取 `paper|example|generated`，无题号或分值为 null。`variant` 在第二阶段起返回 `{stem,options,change:{before,after},verified}`。`verified:false` 表示模型变式未通过独立验算，必须标注。无可靠改题条件时显示 `warning`，退为原题限填练习。最终 `grading` 包含 `{score,mistake_tag,feedback,lines,response,media_id,attempt_id,question_id,answer}`，score 为百分制，缺参考时可能为 null。`lines[]` 每行含 `{number,text,mark,reason}`，mark 取 ✓ 或 ✗。传统六步的 `status`、`next`、`grade` 等增加顶层 `inline_media` 与 `trace`，评分后可读 `line_grades`、`analysis` 和 `media_id`。

### 技术实务、案例与论述题

在 `setup` 或 `ingest` 指定 `template:"cybersec_ops"`。单次 `lesson_start` 也可指定此模板，只影响新会话。可按下列顺序离线试课，实际 ID 从响应读取。

```json
{"action":"demo","course":"Sentinel"}
```

```json
{"action":"lesson_start","course":"Sentinel","id":1}
```

1. 用 `Sentinel.sample.concept_id` 替换上例的 1。首轮展示题干和可选 `problem.snippet:{language,text,page_id,cite}`。代码、报文、日志以纯文本呈现，不能作为脚本或链接执行。
2. 用 `tutor_reply` 提交直觉。讲义可写“流程：接收 → 登记 → 保全”，分别以“原理：”“特征：”“防护：”起行并附带语言标识的围栏代码块。教学回合按证据展示步骤、原页片段与三栏 `matrix`。预测前不返回参考答案、核分细则或讲解。
3. 在变式阶段分行提交要件。Sentinel 的首道变式中只答 `GET` 得 40 分，补齐第二行 `/guide` 得 100 分。示例只提供虚构的 HTTP 阅读、取证流程和记录核对练习。

参考答案可分行或用中文分号分隔，末尾用“（2分）”“（3分）”等标权，未标默认 1，权重最多两位小数。以服务端参考为准，作答不能改权重。例题带课的 `grading.rubric[]`、六步核分的 `rubric[]` 和已交卷的 `items[].rubric[]` 按要件给出 `number,reference,weight,hit,mark,evidence,points,earned_points,feedback`。标记为 ✓ 或 ✗，得分按权重分摊，模考使用题目分值。核分后的 `passed` 为严格布尔值，零分、漏项、跳过均为 false。离线核验按参考短语与否定语境匹配，多种同义表达需人工复核。费曼复述沿用独立的十分制。

### 行内图和透明轨迹

```json
{"role":"assistant","kind":"teach","content":"3 × 5 = ?","meta":{"phase":"question"},"inline_media":[{"media_id":4,"kind":"question","page_id":8,"after_line":0,"mime":"image/png","width":720,"height":418}],"trace":[{"kind":"concept","concept_id":3},{"kind":"question","question_id":4},{"kind":"page","page_id":8,"num":1}]}
```

- `turns[].meta.phase` 按教学步骤可取 `question|keywords|intuition|formula|derivation|worked_answer|variant|grading`。逐行分割 `content` 后，先插入 `after_line=0` 的图，正整数表示在第几行之后插入。同一位置保持数组原序。`kind` 取 `question|lecture|formula|answer|draft`。草稿的 `page_id` 可以为 null。只加载后端实际返回的图。用 `GET /media/<course>/<media_id>`，课程名编码为一个 URL 段。
- 教师回合、划词追问的各轮以及模型任务结果含 `trace` 数组。顶层导师 trace 汇总最近一组教师回合。作业在终帧的 `result.trace` 读取。折叠显示，未知类型忽略，空数组表示无可展示依据。`page`、`formula` 带 `page_id` 和可选印刷页码 `num`，`concept`、`question` 分别带 `concept_id`、`question_id`。`memory` 带 `layer,count,ids`，全局偏好可能仅有计数。`media|handwriting` 带 `media_id`。`cross_grade` 带 `item_id,selected`。`task|local` 仅标示动作，不构成课件引用。
- 这些记录由服务端根据实际素材生成，只用于定位依据，不含模型思维过程、内部提示词、记忆正文或绝对路径。用 `page`、`concept`、`memory_get` 核对原文。模型推演与自编题仍需核对。SSE 只把最终结果当作持久状态。

## Thinking Lenses（认知透镜引擎）

沿用 `POST /api`、同源检查、闭卷权限和通用作业协议。透镜定义对本机用户全局可用，学情、证据和推送记录按课隔离。L3 仍只共享用户主动填写的偏好。驾驶舱先读 `dashboard.locked`，解锁后可调用 `premortem` 或 `zpd_daily`。不会在读取驾驶舱时自动推理或外发。

### 透镜管理

五项管理操作均为同步，不需要 course，不调用模型。透镜 ID 是字符串，不能用考点数字 ID 替代。

|action|参数和结果|
|---|---|
|`lens_list`|返回 `{lenses:Lens[]}`，先列 10 个内置透镜，再列自定义透镜。|
|`lens_save`|新增必传 `title,summary,template`。编辑传 `id` 和至少一项修改，省略的字段保留。直接返回保存后的 Lens。|
|`lens_export`|可传自定义透镜 `id` 单独导出，省略时导出全部自定义透镜。返回可直接保存为 UTF-8 `.json` 的 `{version:1,lenses:[...]}`。|
|`lens_import`|传 `bundle`，即解析后的完整 JSON 对象。返回 `{imported:number,lenses:Lens[]}`，不回显模板。|
|`lens_delete`|传 `id`，返回 `{"ok":true}`。不删除历史教学回合。|

Lens 含 `id,title,category,summary,builtin,recommended_contexts,requires_compare_target`。仅 `lens_export` 显式导出自定义模板，列表、保存结果、任务、事件和回放均不含模板正文。前端编辑时可仅改元数据，替换模板需重新输入。内置透镜禁止编辑或删除。

- 名称 1–80 字，描述 1–500 字，类别 1–40 字，默认“自定义”。正文 5–8000 字，可换行或使用制表符。去首尾空白，需含文字或数字，拒绝非法控制字符、本机路径和触发指令检测的模板。模板作为教学偏好，不能改变证据、权限或输出协议。
- 可选 `recommended_contexts` 为不重复的字符串数组，取值为 `tutor_followup|little_ask|concept|question|mistake|dashboard`，默认前两项。只作推荐，不限制入口。`requires_compare_target` 仅钢人对比为 true，提示界面可收集第二项，服务端支持自动选择。

导出的每条记录只含 `title,summary,category,template,recommended_contexts`。文件包含私有模板，请在分享前检查内容。内置透镜不能单独导出。导入逐条沿用 `lens_save` 新建时的长度、字符、路径、指令注入及上下文校验，只接受上述字段，拒绝 `id`、`builtin` 和未知字段。每次导入分配新 ID，同名不覆盖。任意一条不合格时整个批次回滚，返回 400。大批量迁移可按 ID 分次导出，遵循通用请求体大小限制。

```json
{"action":"lens_import","bundle":{"version":1,"lenses":[{"title":"检查单位","summary":"核对单位","template":"逐行列出各物理量的单位，再检查换算。"}]}}
```

```json
{"action":"lens_list"}
```

```json
{"action":"lens_save","title":"检查单位","summary":"逐行检查量纲与换算","template":"先逐行列出每个量的单位，再用量纲一致性核验每一步。","recommended_contexts":["question","mistake"]}
```

```json
{"action":"lens_save","id":"custom_0123456789abcdef0123456789abcdef","title":"逐行检查单位"}
```

```json
{"action":"lens_delete","id":"custom_0123456789abcdef0123456789abcdef"}
```

### 运行与接入教学

`lens_run` 必传 `course,lens_id`。可选正整数 `concept_id,question_id`，非空 `topic`（最多 500 字）、`message`（最多 12000 字）、`compare_target`（仅钢人对比，最多 500 字）和布尔 `offline`。真题、例题和错题用本课当前 question_id，不能传 attempt_id、item_id 或页码。同时给出考点与题目时两者须关联。只传主题时先检索课内资料，未指定目标时根据活跃弱点、错误频次、掌握度和星级选题。没有依据返回 404。未公开的参考答案、解析和变式答案不会作为教学材料提供。

|lens_id|教学内容及附加行为|
|---|---|
|`explain_twice`|先生活化讲解，再给术语、机制、边界和误区。|
|`socratic_probe`|一次一个问题，最多六轮，最后收敛为判断准则。|
|`devil_debate`|重述主张、质询前提、检验反例、补强论证。|
|`first_principles`|公理、假设、目标、约束四张清单，随后重建推导。|
|`steelman_compare`|分别论证 A 和 B，指出选择边界。省略 compare_target 时优先本课相关易混考点，返回实际 compare_target。缺少对照依据会提示。|
|`expert_panel`|命题、直觉和阅卷三个视角，交叉质询后给综合判词。|
|`reverse_engineer`|逆拆已公开的参考解答。没有可用解答时只分析作答结构。|
|`premortem`|结合本课 L2 和错因雷达倒推失分信号、遗漏前提及止损清单。|
|`borrow_solutions`|优先使用 L3 的 analogy 偏好，做结构类比并回到本课依据。|
|`zpd_daily`|按掌握度给出切入、案例、关联和即时自测。按课程记录最近 7 天的主题，优先换考点，再换训练角度，全部用完后复用最早主题。仅成功提交后计入。|

同步调用仅在本机执行。异步将 action 改为 `start` 并传同名 task，其余参数不变。按 `reasoning_provider,reasoning_model` 分别继承 core 配置。同步、显式离线、模型关闭、不可用或校验失败均返回 `provider:"offline"` 和非空 `warning`。离线为本地分段教学，自定义模板离线时仅展示课内依据和核验步骤。资料外类比和背景标 🟡，推断、预测和自编内容标 ⚠️。按不可信文本渲染。

```json
{"action":"lens_run","course":"Atlas","lens_id":"premortem"}
```

```json
{"action":"start","task":"lens_run","course":"Atlas","lens_id":"zpd_daily","offline":true}
```

```json
{"action":"lens_run","course":"Atlas","lens_id":"reverse_engineer","question_id":4,"message":"漏写哪一步会丢分？"}
```

`lens_run` 直接返回 `{lens_id,topic,concept_id,question_id,content,sections,sources,trace,provider,warning}`。没有绑定题目时 question_id 为 null。content 是完整正文，`sections[]` 按输出顺序含 `title,content`，前端选一种渲染。`sources[]` 含 `page_id,cite,quote`，用于定位实际召回的本课材料。教学阶段受限时 quote 只取已公开内容。trace 由服务端生成，字段见“行内图和透明轨迹”。L3 只给计数和空 ID 列表。

独立苏格拉底追问增加 `probe_id,round,complete`。第一轮不传 probe_id，后续传同课返回的 probe_id 和新 message，不能重绑目标。第六轮 complete 为 true。以下为离线响应节选与继续请求。

```json
{"action":"lens_run","course":"Orbit","lens_id":"socratic_probe","question_id":1}
```

```json
{"lens_id":"socratic_probe","probe_id":1,"round":1,"complete":false,"topic":"S = a × b","concept_id":1,"question_id":1,"content":"逐层追问\n只看这一步所在的那句，题目最终要你判断什么？","sections":[{"title":"逐层追问","content":"只看这一步所在的那句，题目最终要你判断什么？"}],"sources":[{"page_id":1,"cite":"(questions.md p.3)","quote":"3 × 4 = ?"},{"page_id":3,"cite":"(questions.md p.7)","quote":"怎样用方格核验矩形光帆的面积？写出两步。"}],"trace":[{"kind":"concept","concept_id":1},{"kind":"question","question_id":1},{"kind":"page","page_id":1,"num":3},{"kind":"page","page_id":3,"num":7},{"kind":"formula","page_id":1}],"provider":"offline","warning":"本次仅在本地处理，已使用离线教学结构。"}
```

```json
{"action":"lens_run","course":"Orbit","lens_id":"socratic_probe","probe_id":1,"message":"求一共多少个格子"}
```

- `tutor_followup` 与 `little_ask` 每轮可传 lens_id 和钢人对比的 compare_target。不传 lens_id 沿用原行为。继续苏格拉底透镜时仍传 lens_id，按 session_id 或 thread_id 累计轮次，无需 probe_id。
- `lesson_start` 和 `tutor_start` 的活动会话均支持透镜追问，保留 last_turn_id 校验，不推进关卡、不消耗提示。会话顶层增补运行字段，教师 followup 的 meta 保存透镜元数据、分段和来源，回合的 content 和 trace 可用 tutor_state 回放。透镜不返回离线 prompt。
- `little_ask` 沿用选文、来源、消息长度和线程绑定要求。该轮 answer 为完整正文，回合增加 lens_id、sections、topic、concept_id、question_id 等字段。末轮使用透镜时顶层增加 lens_id、provider、warning、sources。用 little_get 回放。不改变教学、复习或学情记忆。

```json
{"action":"tutor_followup","course":"Orbit","session_id":1,"message":"哪种情况下换方法？","lens_id":"steelman_compare","compare_target":"P = 2 × (a + b)"}
```

```json
{"action":"start","task":"little_ask","course":"Atlas","source":"page","source_id":8,"selection":"每排格数","message":"换个生活例子","lens_id":"borrow_solutions"}
```

三个异步入口均返回 `{job}`，可 poll 或订阅 `GET /events/<job>`。校验、提交成功后才发送一条公开正文 `delta`，不转发模型原始流。终帧 `{"state":"done","result":...}` 的 result 与同名同步响应同形，取消遵循通用协议。以终帧为准，避免把 delta 重复追加为回合。

参数、内置修改、非法绑定、过期提交和超过六轮返回 400。透镜不存在、跨课、资源失效或无覆盖返回 404。闭卷期间同课三种入口、启动作业及旧作业回放均受限，HTTP 423 `exam_locked`。推理期间开考会在提交前再次拦截。作业启动后的错误看 result.error，运行中 SSE 遇锁可收到 cancelled。其他状态见通用约定。

### 存储兼容

保持 SQLite `user_version=5`。原 v5 首次连接时在一个写事务内补建 `custom_lenses,lens_topics,lens_probes` 和 `little_turns.lens_json`，旧回合默认空对象。旧版仍按原升级链迁移后补齐。兼容扩展前的 v5 快照。整库快照含私有自定义模板，单课快照排除模板和 L3，保留本课追问、透镜回合和已推送主题。单课恢复时重映射冲突 ID。

## 四角色模型配置

```json
{"action":"save","values":{"core":"local","core_model":"base","index_provider":"cli","index_model":"fast","reasoning_provider":"local","reasoning_model":"teacher","vision":true,"vision_provider":"local","vision_model":"reader","auxiliary_provider":"local","auxiliary_model":"reviewer"}}
```

|设置字段|使用场景|
|---|---|
|`index_provider,index_model`|显式 AI 分章和整合|
|`reasoning_provider,reasoning_model`|导师、追问、生成、主评|
|`vision_provider,vision_model`|手写转录、扫描页识别和视觉解题|
|`auxiliary_provider,auxiliary_model`|独立辅助阅卷|

每个字段默认空串，分别继承 `core`、`core_model`。显式 `offline` 关闭对应通道。provider 枚举与基础设置相同。HTTP 角色共用已配置的端点与端点绑定密钥。`vision` 仍为布尔开关，关闭时图片不会发给模型。旧版 `light` 保留给诊断、采分点和显式轻量阅卷。双评需配置不同模型才能获得不同模型的意见，未配置辅助槽时按主模型发起另一份独立请求。`settings` 和 `save` 只返回密钥存在标志。

## AI 分章、真题与可恢复任务

```json
{"action":"start","task":"ingest","course":"Mechanics","paths":["lectures","papers"],"index_mode":"ai"}
```

- `ingest|sync|index|paper_split` 都支持 `index_mode`。默认 `auto` 用本地规则，`directory` 按目录直接建树，二者不请求模型。显式 `ai` 将分批摘要交给索引模型或 CLI，经 Map、Reduce 校验后在事务中发布，保留 `locked=1` 节点。`offline:true`、提供方失败或无效输出均回退本地并带 `warning`。
- Web 直接调用 `index` 且指定 `ai`、或直接 `paper_split`，都返回 `{job}`。普通目录 `ingest|sync` 返回统计，默认附后台 `job`，仅分目录且无需拆卷时直接附 `index`。大目录优先全程使用 `start`。`result.index` 含 `mode,pages,batches,concepts`。AI 还含 `new_batches,reused_batches,warning,trace`，降级时有 `requested_mode:"ai"`。顶层也返回 `warning,trace`。
- 每批 Map、Reduce 结果验证后立即提交 SQLite。拆卷与配对按批提交题目、配图与解析位置，再报告进度。`progress.stage` 可为 `scan|split|pair|map|reduce|publish`。`pause/resume` 使用当前 `job`。进程重启后旧 job 已失效，继续按钮重新提交同课程的 `index` 或 `paper_split` 及原参数。成功批次按内容复用，变化部分重新计算。尚未完成的拆卷需要原 PDF 可读。
- 导入和同步返回 `paper_candidates`。用 `paper_sources` 读取 `{sources,paper_candidates}`。每项为 `{file_id,filename,role,pages,questions,answer_file_id,completed_pages}`，角色取 `document|candidate|paper|answer`。疑似卷先隔离并提示。可对整目录导入传 `paper_source:true`，或选择指定 PDF 的 `file_id`。可选 `answer_file_id` 指定同目录答案卷，省略时尝试匹配同目录或卷尾解析。`safe:true` 仅导入受限文本，不能拆 PDF。

```json
{"action":"start","task":"paper_split","course":"Mechanics","file_id":11,"answer_file_id":12,"index_mode":"auto"}
```

`file_id` 省略时继续全部已标记试卷。最终返回 `{papers,questions,new_questions,items,new_batches,reused_pages,unreadable_pages,warning,trace,index,paper_candidates}`。`items[]` 为 `{question_id,file_id,number,points,page_id,has_answer}`，题号为字符串，分值可空，`has_answer` 为 0/1。合并导入时拆卷明细在 `paper_split`。原文检索与 FTS 仅索引可公开题干，真题原 PDF 预览、答案页及其 OCR 均受限。题目图按题关联，答案图仅在原题揭晓、已作答或已交卷后可用。识别依赖可提取文本和清晰题号，扫描无字页返回警告，无法安全区分的图不裁。未标记且未命中规则的普通文档按讲义处理。

迁移 v4 时保留历史记录与旧索引内容，按明确的 PDF 卷名识别旧卷，查询时隔离。重新拆卷只发布可见题干。对名称不明确的旧卷，请通过 `paper_sources` 找到原文件并手动标记。

## 闭卷、手写与双评

```json
{"action":"mock_create","course":"Mechanics","mode":"closed","dual_grade":true,"count":3,"duration_min":45}
```

- 模考 `mode` 取 `open|closed`，旧请求缺省 open。课程 `setup.mode` 仍决定速查表默认模式。`exam_lock` 传 course，返回 `{locked,exam:null|{exam_id,mode,deadline,remaining_seconds}}`。同课同时只允许一个活跃闭卷考场。截止后停止保存，交卷后解锁。
- 闭卷期间可访问本课程当前卷的 `mock_get|mock_save|mock_submit`、时钟和受限驾驶舱、已上传草稿、本卷题图。其他学习接口、原页、旧作业、导出与整库快照受限。被拒绝时 HTTP 423 返回 `{error:"exam_locked",locked:true,exam}`。其他课程仍可学习。已在本机下载的文件不受考场锁控制。
- `mock_create` 或 `mock_submit` 可传 `dual_grade:boolean`，交卷参数优先。`items[].media` 为已放行的题图数组，交卷后可含答案图。`mock_save` 增加 `media_id`，须来自本课 `POST /upload/<course>` 的返回 `id`。传 null 清除，省略保留，可与 `student_answer` 共存。每次保存使用返回的新 revision。
- 照片和双评使用异步交卷。服务端先识别草稿，再独立核分。不能识别时不交卷，可重试，或显式 `text_only:true` 仅批已保存文字并保留照片。主评或辅助不可用时以 `warning` 显示降级，禁止虚构第二份结果。错误格式或并发修改会中止提交。同步交卷默认本地批改。
- 六步第 4 步提交手写图用 `start`、`task:"grade"` 加 `media_id` 和可选 `answer`。导师变式用 `task:"tutor_reply"` 加 `session_id,media_id` 和可选 `message`。成功结果含 `transcript`。关闭视觉、禁用模型或识别失败时不推进。普通文字仍用同步接口。
- `grade` 或 `tutor_reply` 同步带图返回 HTTP 400，形如 `{"error":"handwriting_requires_job","code":"handwriting_requires_job","message":"手写图片需要异步识别，请使用 start（task=tutor_reply）。也可移除图片后提交文字。","keep_draft":true,"trace":[]}`。异步任务的 `result` 沿用相同结构，离线、关闭视觉或识别失败为 `vision_unavailable`，附件不存在或不属于本课程为 `image_unavailable`。显示 `message`，保留原文字与附件选择，确认成功后才清空。失败不写入作答、核分或复习记录。

```json
{"action":"mock_save","course":"Mechanics","exam_id":7,"item_id":32,"revision":0,"student_answer":"最后一步见图","media_id":18}
```

```json
{"action":"start","task":"mock_submit","course":"Mechanics","exam_id":7,"revision":1,"dual_grade":true}
```

交卷后每题增加 `transcript`、`cross_grade`、`dispute_saved`、`dispute_card_id`。计算与简答题参与双评，选择题单评。没有有效双评时 `cross_grade=null`。有效时 `primary` 和 `auxiliary` 各含 `earned_points,rubric[]`，每个采分点为 `{hit,feedback,points,earned_points}`。`gap_ratio` 为两评分之差的绝对值除以本题满分。严格大于 0.20 时 `disputed=true`，默认 `selected` 取低分方，前端标红并并排展示理由。其余采用主评。`adjudicated` 表示已人工采纳。报告含 `dispute_count,cross_graded_items`。

```json
{"action":"mock_adjudicate","course":"Mechanics","exam_id":7,"item_id":32,"revision":1,"decision":"auxiliary"}
```

`decision` 取 `primary|auxiliary|review`。前两者重算单题、各章和总分，校正原复习记录。`review` 收入争议本并置顶到期卡，下一次复习后退出优先位。返回完整试卷，重复操作不会新增评分记录。`mock_disputes` 支持 `limit`（默认 50，1–200）和 `before_item_id`，返回 `{items,next_before_item_id}`。每项含 `item_id,exam_id,title,submitted_at,question_id,concept_id,chapter,points,earned_points,card_id,media_id,student_answer,transcript,stem,options,cross_grade`。`review_queue.cards[].dispute_priority` 表示置顶。

## 冲刺驾驶舱

`graph.weak_chains` 返回本课全部薄弱根因，`dashboard.weak_chains` 取前五。首项同步到 `dashboard.recommended` 和 `overview.courses[].recommended`，无推荐为 null。闭卷锁定时推荐为空、链路列表为空，不预取受限内容。

从有未掌握 L2 记录的有效考点沿先修图向上找根因。活跃 L2 或明确的低掌握度可作为薄弱证据，允许跨过中间已掌握的考点，未学过本身不算弱点。每项含 `{concept_id,title,chapter,count,affected,depth,path,titles}`。从根因出发，按受影响考点数、累计次数、最长路径边数降序，再按 ID 升序。菱形依赖对同一根因只计一次下游考点，`path` 和 `titles` 给出一条最长证据链。点击推荐用根因的 `concept_id` 发起教学。组卷同等条件下优先根因。

|请求|结果|
|---|---|
|`{"action":"overview","minutes":120}`|`{date,minutes,courses}`，minutes 取 1–1440，默认取各课 daily_hours 最大值换算的分钟数。按考试紧迫度、到期量和红卡量分配，总分钟和百分比用最大余数法配平。|
|`{"action":"dashboard","course":"Atlas"}`|本课统计及 `active_exam,due_cards,weak_points,resume`。|

公共统计为 `{course,exam,days,due_count,red_count,locked}`。无考试日期时 days 为 null，过期为负。红卡为到期且最近标疑、掌握度不高于 2 或争议置顶的卡。总览每课额外返回 `suggested_minutes,share_percent`。单课 `active_exam` 是最近活跃卷或 null，含 `exam_id,mode,deadline,remaining_seconds`，闭卷优先。`due_cards` 最多 50 条 `{id,concept_id,card_type,due_at}`，`weak_points` 为错因雷达前五。`resume` 是 null 或 `{kind,target_id,updated_at,step?}`，`practice|tutor|review` 分别指题目、会话和卡片。闭卷时隐藏卡片、弱点与断点内容。

## 导出与迁移

- `GET /export/exam-kit/<course>` 下载 `exam-kit.html`（`text/html; charset=utf-8`）。课程名按路径段编码，课程不存在返回 404，闭卷进行中返回 423。Exam Night Kit 从同一数据库快照本地生成，合并本课开卷/闭卷速查条目、Weak-Chain 根因和证据链、活跃 L2 错因前十（按频次、ID 降序，附最近关联的可见题干或卡面和建议）及离线 `premortem` 清单。无记录显示空态。单份 HTML 无脚本和外部资源，CSP 只允许校验通过的内嵌样式，窄屏单栏，打印为 A4 三栏、8 mm 边距，内容较多时自然续页。文件含本课私有学习记录，请妥善保存。
- `GET /export/obsidian/<course>` 返回 `application/zip`。`Index.md` 按章导航，`Chapters/` 包含 YAML frontmatter、笔记、`[[先修知识点]]` 双链及课件引用，`Mistakes.md` 带错题标签，`assets/` 含关联的公开原图和草稿。按原目录解压为一个库。
- `cheatsheet` 保留 `content` 和 `format:md|html`，同时返回 `print_layout:{paper:"A4",columns:3,margin_mm:8}`。`formulas[]` 为 `{concept_id,chapter,title,page_id,cite,anchor,formula,media}`。`confusion_matrix[]` 含 `left,right,shared`，两侧为来源条目，shared 是共用符号，空数组表示跨章对照建议。`pitfalls[]` 按频次排列，含 `stem,tag,frequency,cite,media,question_id,tip,correction` 和关联的 `attempt_id` 或 `card_id`。`tip` 是防错建议，`correction` 是解析、参考答案或卡片背面内容。无对应素材时列表可空。打印图片先按媒体 ID 加载。
- `GET /export/snapshot` 导出整库，`GET /export/snapshot/<course>` 导出单课。返回 ZIP，含 `manifest.json`、`study.sqlite`、`assets/`。媒体内容单独存储，需整包恢复。单课排除其他课程和全局偏好，整库含全局偏好。快照含私有作答、答案、来源绑定等数据，不含配置密钥、浏览器草稿、外部资料目录和缓存。请仅从可信来源恢复。换机后已入库的课件、图片、卡片和进度可直接使用，增量同步、未完成拆卷和依赖原 PDF 的预览需要可用原件。
- `POST /restore/snapshot` 或 `POST /restore/snapshot/<course>`，`Content-Type: application/zip`，正文为原始 ZIP 字节，不用 multipart。目标范围必须与清单相同，接受 v5 快照，传输和展开总大小各限 1 GiB。空库或新增课程直接恢复，已有数据默认拒绝。明确覆盖才追加 `?replace=1`，整库覆盖会替换所有课程。单课保留其他课程，ID 冲突时重新映射。校验和写入失败会回滚。运行中任务返回 HTTP 409 `jobs_active`，等待结束再恢复。
- 成功返回 `{ok:true,course:string|null,media:number,remapped:boolean}`。清空前端 ID 与 job 缓存，重新读取总览。耗时取决于库大小、磁盘和设备。

## 基础接口与兼容调用

### 命令行新增入口

```sh
cram-coach ingest lectures exercises -c Orbit --index-mode directory --json
cram-coach folders -c Orbit --json
cram-coach sync -c Orbit --verify-hash --json
cram-coach index -c Orbit --json
cram-coach tree -c Orbit --json
cram-coach coach_mode free -c Orbit --json
cram-coach mock_create -c Orbit --blueprint '[{"type":"short","count":1,"points":20}]' --offline --json
```

命令行 ingest 支持多个位置参数，sync 支持 `--folder-ids` 加一个或多个整数。Web 本地模式的同步 `index` 返回 `{index}`。自动分章提取全页候选命题、标题、公式、强调句和末段证据，每批 16 页。归并优先使用显式名称和公式，无明确名称时根据本课术语重合度合并相似材料。正文可用 `先修：面积` 标注依赖，无法核实的边不会写入。本地相似度与星级都属于启发式建议。

## 文件夹、导入与同步

### 学期预览与按需建课

```json
{"action":"ingest_preview","path":"term","safe":false}
```

```json
{"courses":[{"course":"Quill","selected":true,"documents":2,"skipped_noise":4,"oversize":0,"roles":[{"name":"讲义","role":"lecture","documents":2}]}],"documents":2,"skipped_noise":4,"oversize":0}
```

预览只查目录项和元数据，不开文档、不建课、不写库。一级子目录为候选，`roles[].name` 为课内相对目录，根为 `.`。角色为 `lecture|question_bank|review|lab|other`。文件数按扩展名、安全模式和大小筛选，实际可解析数量以导入为准。下划线、点号开头、隐藏、备份、运维和无有效文档目录默认不勾选。合计包含未选候选。

扫描按文件名原生排除虚拟机、取证镜像、编译产物和可执行文件等。依赖或元数据目录（如 `node_modules`、`.git`、`.venv`）整棵跳过，计一次。噪音与受限条目计入 `skipped_noise`，超限文件另记 `oversize`。普通模式允许静态读取 `.http .log .sql .sh .py .c`。旧格式 `.doc .ppt` 可分别用本机 `antiword`、`catppt` 提取文本，缺失时统计 `missing_adapter` 并提示。不会运行材料、宏或脚本。

前端只提交勾选课程，每课一项 `start` 作业，保持预览时的 `safe`，拼接已选根目录和候选目录名。`new_only:true` 拒绝向同名已有课追加材料。CLI 可用 `cram-coach ingest_preview term --json`。

```json
{"action":"start","task":"ingest","path":"term/Quill","course":"Quill","template":"cybersec_ops","safe":false,"new_only":true}
```

### 单课导入和同步

```json
{"action":"ingest","course":"Orbit","paths":["lectures","exercises"],"index_mode":"auto","safe":false}
```

- `ingest` 新建或追加。传 `path` 单目录或 `paths` 目录数组，二选一。可带 setup 字段。禁止资料目录和数据目录互相包含，拒绝符号链接与重解析点。安全模式只读题库和指定知识库的 Markdown、TXT。绑定保留 safe 选项。
- `folders` 返回 `{"folders":[{"id":1,"name":"lectures","safe":false,"files":5}]}`，不返回绝对路径。
- `sync` 默认同步全课已绑定目录，可传 `folder_ids:[1,2]`。同步逐文件核对 SHA-256，元数据相同也检查，`verify_hash:false` 不会关闭校验。相同内容复用解析结果。缺失或损坏的来源保留最后有效内容，不因短暂离线删除资料。
- 两者均返回本次统计 `{files,pages,questions,duplicates,oversize,blocked,issues,ocr,unchanged,updated}`。files/pages/questions 仅计本次解析写入，目录离线时 missing_folders 为缺失目录数，updated 指已有路径内容变化。Web 默认额外返回 `job`，用于跟踪后台索引。无需拆卷时传 `index_mode:"directory"` 立即按目录建树，零模型调用，返回 `index` 代替 job。CLI 同步等待索引完毕。
- 当前搜索、组卷和新练习使用最新有效版本。历史页仍可按原 ID 读取，`page` 增加 `current:boolean` 和 `media`。题库答案和解析保存在题目记录中，不提前展示。章节编辑、笔记和记忆历史不被同步重置。
- 为避免大目录阻塞界面，推荐 `{"action":"start","task":"ingest","course":"Orbit","path":"lectures"}` 或 `task:"sync"`。仅需重试分章用 `task:"index"`。这三种任务返回 `{job}`。中断导入会保留已提交的文件，重新同步可继续。手工触发模型归并仍用 `task:"merge"`。

## 进度与教学树

`GET /events/<job>` 返回 UTF-8 EventSource 数据流。每帧一个 `data: JSON`，以空行结束。也可用 `{"action":"poll","job":"..."}` 获取快照。普通模型任务可发 `{"delta":"..."}`。导入与索引的事件示意如下。

```text
data: {"state":"running","result":null,"progress":{"stage":"map","current":8,"total":40,"file":"slides.pptx"}}

data: {"state":"paused","result":null,"progress":{"stage":"map","current":8,"total":40,"file":"slides.pptx"}}

data: {"state":"done","result":{"index":{"pages":40,"batches":3,"concepts":12,"mode":"auto"}}}

```

- `stage` 为 scan、map、reduce、publish。current/total 是阶段内计数，total 为 0 时显示不定进度。file 是文件名，无当前文件时为空。使用 `pause` / `resume` / `cancel`，均传 job。暂停在文件或分批边界生效，不持有数据库写锁。断开 SSE 不取消索引。终态 done 或 cancelled 时关闭 EventSource。作业表仅在服务进程内保留，最多 64 项。
- `tree` 返回 `{"chapters":[{"title":"力学","sections":[{"title":"运动学","concepts":[{"id":1,"title":"匀加速","stars":3,"prereqs":[],"pages":[1,3]}]}]}]}`。保留 `outline` 和 `panorama` 的扁平 concepts，增加 section、locked。页数组为本课有效页 ID，旧来源已失效的保留节点可为空。
- `concept_edit` 传考点 id，至少选填 chapter、section、title（1–240 字）、stars（1–3）、prereqs（同课有效考点 ID 数组，无环），返回更新后的考点。修改后 locked=1，自动归并不改手调节点。
- `setup` 支持 `coach_mode:"strict"|"free"`，默认 strict。独立 `coach_mode` 动作不传该字段查询，传入即设置，返回 `{"coach_mode":"strict"}`。课程开闭卷 mode 与教学模式分别保存。

## 课件图、截图与按需识别

DOCX 按标题、显式分页和长段落分组，PPTX 按幻灯片顺序读取表格、嵌套组合、图片和讲者备注，PDF 读取文本层与内嵌图，扫描或低文本图页标记 `ocr=1`。遇到解析库不可用时照旧报告 `missing_adapter`。导入不会发起视觉请求。

### 图片传输

- `POST /upload/<encodeURIComponent(course)>` 直接发送 PNG 或 JPEG 的原始字节，Content-Type 必须匹配，最大 6 MiB，单边不超过 8192 像素且至多 2400 万像素。拒绝动画、解码失败或伪造的图片。去除元数据，按课程及规范化内容去重，成功返回 `{"id":1,"mime":"image/png","width":640,"height":480}`。该结构记作 `Media`。
- `GET /media/<encodeURIComponent(course)>/<id>` 仅接受本课程的正整数媒体编号，返回对应图片二进制。页面和复习卡的 `media` 均为 `Media[]`，空数组表示无图。图像保存在本地数据库，不接收文件路径或远程 URL。
- `settings` 和 `save.values` 增加布尔字段 `vision`，默认 false。只有显式启用并经 `start` 提交才向已配置的主模型发送图片。兼容 `local` 和 `openai` 的多模态 Chat Completions，`codex` 以图片参数传临时文件，自定义 `cli` 在本地配置 `[cli].image_args = ["--image","{image}"]`，提示词用 stdin 或 file，图片参数可按 CLI 约定调整。CLI 的联网行为取决于该工具配置。

### 截图解题

```json
{"action":"start","task":"vision_solve","course":"Orbit","media_id":1,"question":"请说明为什么用面积","concept_id":1}
```

`media_id` 必填。`question` 为可选补充要求，最多 2000 字。`concept_id` 可选，限定本课程的有效考点以帮助召回。先识别图中文字，再结合本课公式和相关原页生成解答，最多两次模型请求。任务成功的 `result` 形如

```json
{"solution_id":1,"provider":"local","warning":"","media":{"id":1,"mime":"image/png","width":640,"height":480},"question":"矩形长 3 宽 4，求面积","intuition":"逐排计数","formula":"S = a × b","steps":["代入 3 和 4","相乘得到 12"],"pitfalls":["写平方单位"],"sources":[{"page_id":1,"cite":"(questions.md p.3)"}],"card_id":null,"mistake_tag":null}
```

`sources` 仅接受本次召回的原页。空数组表示模型没有提供可核实的课内出处，解答需人工核对。步骤与易错点为纯文本字符串数组，模型返回的内容不可当 HTML 执行。同步 `vision_get` 与 `vision_save` 传 `course,solution_id`，返回上述完整结构。`vision_save` 幂等收藏，在错题雷达登记并生成立即到期的带图复习卡，返回整数 `card_id`。Anki 导出随卡打包题图与引用页配图。

`vision_save` 可传 `mistake_tag`（复习的七种标准错因之一）。首次收藏登记一次错题，默认 `no_idea`、掌握度 0，选择 `guessed` 记 2，其余记 1。掌握度同步至关联考点，FSRS 为新建卡登记一次 Again，旧卡调度不变。重复请求原样返回首次选定的 `mistake_tag`，不重复计次。

### 扫描页补全

```json
{"action":"start","task":"page_recognize","course":"Orbit","id":1}
```

`id` 是原页 ID。优先识别该页完整预览，没有预览时选取课件中提取的图片，可传该页的 `media_id` 指定单图。返回 `{"id":1,"provider":"local","warning":"","text":"识别出的文字或公式","ocr":0}`。原文保留，补充内容带警示标识写入正文并更新全文索引，相同图片的重复请求复用结果。模型调用期间页面发生变化时拒绝覆盖，请刷新。

两项视觉任务在同步直调、`offline:true`、未启用视觉、纯文本提供方、不可用或识别失败时返回 `{"provider":"offline","warning":"…","code":"vision_unavailable"}`，不写解答或补文。无可用页图返回 `code="image_unavailable"`，结构或引用校验失败返回 `code="invalid_vision_result"`。可提示学生手动录入题干或改用支持图片的模型。无效编号、跨课程和并发冲突按通用错误约定处理。

## 精讲导师、补课与划词追问

混合检索并行考虑 FTS5 BM25 排名和轻量术语召回，后者覆盖中英文术语、缩写、命令短语及近邻共现。用 RRF 融合两路名次（`k=60`，同分同名次），再结合考点链接与章节等证据。保持当前课程、当前版本和显式指定页的边界。

`tutor_start` 可加 `query`（1–500 字）指定希望深挖的内容。仍支持 `pages`，只接受本考点的当前页。检索器优先显式指定的页，综合 FTS5 BM25、章节、考点链接与历史错题从本课当前版本挑选相关窗口。正文总字符预算遵循 `context_limit`，单页窗口至多 6000 字，`truncated` 标明省略。若有效原文为空返回 404。课件、学生记忆和模型文本均视为不可信数据。

导师回合在原结构上增加以下顶层字段。

|字段|含义|
|---|---|
|`coach_mode`|课程当前 `strict` 或 `free`。默认严格，沿用五步闯关。自由模式默认 `quick_card`，仍可显式开启互动，允许直接练习，不把速览计为通关。|
|`due_count`、`reminder`|本课已到期可见卡数，严格模式有到期卡时返回醒目提示文字，其他情况为空串。|
|`detours`|先修栈，从底到顶，每项 `{concept_id,title,page_id,cite,quote,question}`。无补课时为 `[]`。|
|`blocks`|见下表，通常为空，每次至多一个。|

严格模式下，推演、例题或复述时说出不懂的前置概念、反复答错或复述暴露关联盲区，导师可插入有原页引用的短课。有明确先修关系时也可在 `tutor_reply` 传 `prerequisite_id` 和非空 `message` 指定当前直接先修。主线 `session.current_step`、提示档和原题保持，按栈顶的 `question` 回答。可嵌套，最多 8 层。仍用 `tutor_reply` 作答，没答对继续提示，答对弹出一层并重发上一题。栈内可用 `tutor_hint`、`tutor_followup`，不能揭晓或跳步；切自由模式可继续主线。继续沿用 `last_turn_id` 并发保护。新回合 `meta.detour` 可能为 `push`、`hint`、`pop`。非法先修或不适用的动作返回 400。

复述评估沿用 `score/passed/gaps/reteach`。v4 逐点核验的 `feynman_eval.meta.rubric` 为数组，每项含 `id`、`dimension`（`claim`、`reasoning`、`boundary`、`transfer`）、`reference`（本次核对目标）、`status`（`met`、`missing`、`contradicted`）、`evidence`（学生原话片段或空串）和 `feedback`。各维占 3、3、2、2 分，1–10 分，关键命题、论证或必要条件未满足时不能通过。离线按原文短语、符号、逻辑次序、条件与反例证据保守核验，复杂同义改写或证明可能需要人工确认。旧式模型只给完整总评时兼容 v3 四字段，并通过 warning 提示。若原文与复述存在明确冲突，仍由本地核验拒绝通关。新式逐点结果不完整或证据非学生原话时降级到本地核验，`warning` 给出原因。

### 互动块

公式进入推导、分步例题已经揭晓时可自动附加。也可通过 `{"action":"tutor_state","course":"Orbit","session_id":1,"visual":"matrix","compare_id":2}` 按需读取，不写入回合。省略 `compare_id` 优先找跨章相关项。未到公开阶段、补课中或没有合适依据时返回空数组，非法类型或比较自身返回 400。所有普通字符串按文本处理，Mermaid 必须严格模式渲染，不接受客户端或模型提交的图形源码。

|visual 与 type|块的其余字段|
|---|---|
|`intuition`|`{concept:string,intuition:string,principle:string,cite:string}`|
|`matrix`|`{columns:string[],rows:[{concept_id:int,chapter:string,cells:string[],page_id:int,cite:string}]}`，每行的 cells 与 columns 一一对应。|
|`steps`|`{steps:[{number:int,text:string}],cite:string}`，按 number 递增展开。|
|`mermaid`|`{source:string}`，仅含服务端生成并转义的考点及其相邻关系。|

### Little Tutor

首次发起示例 `{"action":"little_ask","course":"Orbit","source":"page","source_id":1,"selection":"3 × 4","message":"两个量分别指什么？"}`。支持 `page`（当前原页 ID）、`tutor`（已公开教师 turn ID）、`mock`（已交卷的 item_id）和 `text`（默认，自带选文，不传 ID）。绑定来源时须传来源中可见的选文，1–4000 字。`message` 为 1–2000 字。继续追问仅需 `course/thread_id/message`。同步请求走本地，`start` 配 `task:"little_ask"` 可调用配置的模型，`offline:true` 禁止外发。读取用 `{"action":"little_get","course":"Orbit","thread_id":1}`。

返回 `{thread_id:int,course:string,source:string,source_id:int|null,selection:string,turns:[{id:int,message:string,answer:string,sources:[{page_id:int,cite:string,quote:string}],provider:string,warning:string,created_at:string}]}`，按回合 ID 递增。模型不可用或引用不合格时回落到本地释义，资料不足时明确提示。未交卷、跨课程、未知来源或线程返回 404。选文不符、改绑线程或并发追问冲突返回 400。追问只写独立对话，不推进教学、不计复习、不写入学情记忆。

## 三层学情记忆

所有请求传入有效 `course`。L1 保存本课的复习、作答和导师轨迹，L2 按本课考点和错因聚合，L3 仅跨课共享学生主动填写的 `style` 讲解风格或 `analogy` 类比偏好。界面写入 L3 前应明确提示所有课程可见。L1、L2 的读取、编辑、历史和注入都按课程检查，跨课 ID 返回 404。

|action|其余字段|返回|
|---|---|---|
|`memory_list`|可选 `layer`、`concept_id` 正整数、`kind` 分类字符串、`mastered` 布尔、`before_id` 正整数、`limit` 1–200，默认 50|按 ID 倒序的 `{items:Memory[],next_before_id:number\|null}`，下一页传返回的游标|
|`memory_get`|`id`|一条 Memory|
|`memory_save`|新增传 `layer`、`text`，L1/L2 可传有效 `concept_id`，L3 必传 `kind`，仅限 `style` 或 `analogy`。编辑传 `id,text`，不可改变归属与类别|一条 Memory|
|`memory_master`|`id`，可选 `mastered` 布尔，默认 true，传 false 恢复|一条 Memory|
|`memory_history`|`id`，可选 `before_revision` 和 `limit`，范围同上|按版本倒序的 `{items:Memory[],next_before_revision:number\|null}`|

```json
{"action":"memory_save","course":"Orbit","layer":"L3","kind":"style","text":"先给简短的几何直觉，再列公式"}
```

```json
{"id":42,"layer":"L3","course":null,"kind":"style","concept_id":null,"text":"先给简短的几何直觉，再列公式","count":1,"mastered":false,"revision":1,"source_id":null,"created_at":"2030-01-01 00:00:00","updated_at":"2030-01-01 00:00:00"}
```

用户文本去除首尾空白后非空，最多 2000 字。修改可附当前 `revision` 防并发覆盖，版本不符或参数错误返回 400。时间为 UTC。自动条目的 `source_id` 对 L1 的 `review`、`attempt`、`mock` 分别指向原复习日志、旧作答、卷内题 ID，对 L2 指向最近一次相关 L1 ID，无对应来源时为 null。L2 的 `count` 为有效错因次数，信心或标签更正会回算，降为零的条目自动收起。手动编辑和状态变动可查历史，不改写 FSRS。已攻克条目退出提示上下文，同一弱点再错时自动恢复。提示材料仅含本课近期轨迹摘要、活跃弱点和显式共享偏好。

## 蓝图组卷与考后冲刺包

```json
{"action":"mock_create","course":"Orbit","total_points":100,"blueprint":[{"type":"choice","count":1,"points":20},{"type":"calculation","count":1,"points":35},{"type":"short","count":1,"points":45}]}
```

在原组卷参数上新增可选 `blueprint`。按数组顺序出题，`choice` 含选项、`calculation` 为无选项数值计算、`short` 为其他简答。每组 `count` 为正整数题数，`points` 为正整数每题分值。题数合计 1–100，分值合计 1–10000。顶层 `count`、`total_points` 省略时由蓝图求和，若传入必须完全匹配，否则 400。指定蓝图缺题返回 404，不会静默改变题型或分值。省略蓝图时 `count` 仍为上限，题库不足可少出，按权重分配整数分，保证每题至少 1 分且总分精确。各题新增 `type`。整卷新增 `blueprint`，未指定时为 null。

原题优先，去重后按到期紧迫度、考点星级、历史错误率三个因子的乘积排序，同权重优先高频题。无历史时参考掌握度。补题候选按全课考点风险和章节覆盖选页，同权页面轮换。异步任务可向配置的模型请求补题，单批正文遵守 `context_limit`，每批至多 3 道。无蓝图最多请求 1 批，指定蓝图最多请求缺口题数除以 3 向上取整批，单批没有进展时停止。同步和 `offline:true` 不调用外部服务。允许简答时可用无题原页生成本地回忆题。交卷前不返回解析或正确答案。

交卷、恢复已交试卷时 `report.sprint_pack` 为数组，按卷面顺序列出每个失分题。旧版已结算报告可无该字段。每项将实际漏点与原页及另一相关概念对照，缺少第二个考点时对照作答与依据，此时作答行 `page_id=null`、`cite=""`。失分、猜答、标疑等沿用 FSRS 即时回流。重复交卷只读取原报告。

```json
{"item_id":1,"concept_id":1,"card_id":2,"lost_points":35,"mistake_tag":"calc_error","missed":["✗ 修正为 12 (questions.md p.3)"],"comparison":[{"label":"S = a × b","evidence":"将矩形光帆分成三排，每排四个单位格。","page_id":1,"cite":"(questions.md p.3)"},{"label":"P = 2 × (a + b)","evidence":"长边与宽边各有两条。先求相邻两边之和，再乘二。","page_id":2,"cite":"(questions.md p.5)"}],"retry":"重新计算并检查单位。"}
```

## 通用响应字段与兼容接口

下文给出 v5 继续支持的请求、状态转换及响应示例。为便于对照既有客户端，示例可省略前文定义的新增字段。解析时请保留以下字段。

|位置|新增字段|
|---|---|
|courses.courses[]|coach_mode|
|page、concept.pages[]|media 为 Media 数组，page 另有 current|
|outline.concepts[]、panorama.concepts[]、concept.concept、assess 和 mastery|section 为小节名，空字符串时显示 chapter，locked 为 0 或 1|
|tutor_*|coach_mode、due_count、reminder、detours、blocks|
|flashcards.cards[]、review_queue.cards[]、review.card|media 为 Media 数组，card_type 增加 vision|
|mock_create、mock_get、mock_submit|blueprint、items[].type、交卷后 report.sprint_pack|

## 设置、模型与流式作业

`settings` 返回当前有效配置。`save` 只更新传入的 `values`，返回与 `settings` 同形的完整配置。可另传只写的 `api_key`，省略保留，空字符串清除。客户端不缓存密钥。`core` 和 `light` 可取 `offline`、`local`（含 Ollama 的本机兼容接口）、`openai`、`doubao`、`claude`、`codex`、`agy` 或已配置的 `cli`。`timeout` 单位秒，范围 1–900。`context_limit` 单位字符，范围 1–200000，导师按相关窗口取材。

```json
{"action":"settings"}
```

```json
{"light":"offline","core":"offline","light_model":"","core_model":"","index_provider":"","index_model":"","reasoning_provider":"","reasoning_model":"","vision_provider":"","vision_model":"","auxiliary_provider":"","auxiliary_model":"","base_url":"https://api.openai.com/v1","local_url":"http://127.0.0.1:11434/v1","timeout":180,"context_limit":12000,"vision":false,"has_api_key":false}
```

完整保存请求示例为 `{"action":"save","values":{"core":"offline","light":"offline","context_limit":12000}}`。从默认配置发出时，返回上面的同一对象。

### 创建与等待

`{"action":"doctor"}` 启动本机探测，返回作业号。终帧按预设名给出 `available`、`flags`、`security`，豆包还可有 `verified`。本机 Ollama 仅向配置的回环服务读取 `GET /api/tags`，未连接时 `ollama.models` 为空。探测不下载模型、不改设置。

CLI 探测只检查程序和参数兼容性，不验证登录、配额或真实推理。优先使用可用的本机生成模型。进入 CLI 推荐时，若 codex 和 agy 都可用，`reasoning` 用 codex，`index` 和 `auxiliary` 用 agy，codex 支持 `--image` 时才推荐其承担 `vision`。

`recommendation` 含 `available,values,flags,security`。优先推荐本机生成模型，其次按可用的 codex、claude、agy、已验证 doubao 推荐。用户点击绑定后，将 `recommendation.values` 作为 `save` 的 `values`，包括核心配置及 `index|reasoning|auxiliary|vision` 四角色各自的 `_provider` 和 `_model`。视觉模型按名称初筛，没有适合的模型时建议离线，绑定保留原有识图授权。无推荐时 `available:false,values:{}`，禁用绑定。以下只展示四个 CLI 均不可用时的 CLI 字段。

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
|`merge`|`course`，从全页选取重点和末段证据，每批至多 16 页，结果按考点名跨批归并，任何一批校验失败都不应用|模型结果的 `data` 为 `outline` 结构，重新获取考点 ID|
|`teach`、`rethink`、`generate`|`course`、考点 `id`，可选 `pages` 整数数组|新卡、重讲或至多三道标记题，`data` 为 `concept` 详情|
|`followup`|同上，另传非空 `message`|回复写入对话，`data` 为 `concept` 详情|
|`bridge`、`explain`、`diagnose`|`course`，练习已到第 4 步|当前题引导，bridge 固定离线|
|`grade`、`rubric`、`variant`|`course`，未带图且练习已到第 5 步|返回模型建议，不改变刷题步骤|
|`test`、`test_light`|无需课程，用户主动发起|测试主模型或轻量模型|
|`doctor`|无需课程|同 `action=doctor`|
| `index`、`sync`、`ingest` |同文件夹与同步接口|导入统计和 index，单独 index 仅有 index|
| `vision_solve`、`page_recognize`、`little_ask` |同各自请求|解析、识别或追问线程|
|`lens_run`|同独立透镜请求，必传 course 和 lens_id|结构化正文、来源、轨迹及降级信息。little_ask、tutor_followup 也支持 lens_id 和 compare_target|
|全部 `tutor_*`、`mock_create`、`mock_submit`|参数同各自同步操作|直接返回会话或试卷对象|

Web 作业不传内部提示词。离线桥接无生成结果时 `text` 为空串并附带 `warning`。CLI 保留原有离线导出功能。任务发生错误时读取 `error`。

|请求 JSON|响应 JSON 示例|
|---|---|
|`{"action":"poll","job":"0123456789abcdef0123456789abcdef"}`|`{"state":"running","result":null}`|
|`{"action":"cancel","job":"0123456789abcdef0123456789abcdef"}`|`{"state":"cancelled"}`|

### GET /events/<job>

返回 `text/event-stream; charset=utf-8`，每条事件为 `data: ` 加一个 JSON 对象，以两个换行结束。可用 `EventSource`，以下是一次 v2 测试任务的示意流。

```text
data: {"state":"running","result":null}

data: {"delta":"OK"}

data: {"state":"done","result":{"text":"⚠️ OK","provider":"local","trace":[{"kind":"task"}],"warning":""}}

```

无片段时约每 10 秒发一次 `running`。一次 `delta` 可合并多个片段，部分任务仅有最终状态。取消终帧为 `data: {"state":"cancelled"}`。`poll` 与 SSE 的终态对象相同。`done` 或 `cancelled` 后立即 `close()`。普通模型任务断线重连从头重播，断线可能取消任务。导入及索引断线继续运行，重连重放最近至多 512 帧进度，可用 poll 查最新状态。已完成任务不会被 `cancel` 撤销。作业仅保留在本进程内，最多 64 个，满载时先淘汰已结束的作业。

## 课程与原页

### 示例、课程列表、配置和导入

Windows 启动脚本在新数据目录默认零课程，保留已有数据。`python -m cram_coach serve --demo` 与无课程参数的 `demo` 保留三课行为。

- 指定单课时 `demo.course` 仅接受 `Atlas` 或 `Sentinel`。后者调用 `{"action":"demo","course":"Sentinel"}`，只创建一门虚构的 `cybersec_ops` 课。首次返回 `Sentinel.sample.{concept_id,page_id,question_id}`，同名仅返回 `{"Sentinel":{"existing":true}}`。课程列表的 `is_demo` 由服务端判断，只有为 true 才显示清理入口。两课使用相同的清理接口，参数替换为对应名称。
- 欢迎页用 `{"action":"demo","course":"Atlas"}`，只返回 `Atlas`，首次含 `Atlas.sample`，不创建 Orbit、Harbor 或异常文件样本。同名已存在时只返回 `{"Atlas":{"existing":true}}`，不接管已有课。
- 清理按钮调用 `{"action":"demo_clear","course":"Atlas"}`，成功返回 `{"ok":true,"course":"Atlas"}`。按名称仅删除本机新建并带示例标记的单门课及其学习记录、索引和媒体，不动源文件、其他课程或全局设置。成功后刷新 `courses`，空列表回欢迎页。无课程名、同名自建、旧版未标记、恢复自快照或新增资料目录的课程拒绝清理（400）。本课有进行中任务返回 409 `jobs_active`，闭卷锁返回 423。

`demo` 只补缺失的演示课程，已存在的课程返回 `{"existing":true}`。`ledger` 为示例异常文件统计。`courses` 按名称排序，每项带 coach_mode。日期示例假定今天是 2030-01-01。

```json
{"action":"demo"}
```

```json
{"Atlas":{"files":1,"pages":1,"questions":1,"sample":{"concept_id":3,"page_id":8,"question_id":4}},"Orbit":{"files":1,"pages":3,"questions":3,"duplicates":0,"oversize":0,"blocked":0,"issues":0,"ocr":0},"Harbor":{"files":2,"pages":4,"questions":0,"duplicates":0,"oversize":0,"blocked":0,"issues":1,"ocr":1},"ledger":{"files":0,"pages":0,"questions":0,"duplicates":1,"oversize":1,"blocked":1,"issues":6,"ocr":0}}
```

```json
{"action":"courses"}
```

```json
{"courses":[{"name":"Atlas","mode":"closed","exam":"2030-01-04","template":"stem_formula","weights":"70%","daily_hours":2,"coach_mode":"strict"},{"name":"Harbor","mode":"open","exam":"2030-01-02","template":"domain_anchor","weights":"70%","daily_hours":2,"coach_mode":"strict"},{"name":"Orbit","mode":"closed","exam":"2030-01-08","template":"stem_formula","weights":"70%","daily_hours":2,"coach_mode":"strict"}]}
```

`setup` 新建课程或修改指定字段。`course` 是非空可打印字符串，最多 120 字。可选 `template` 为 `stem_formula|domain_anchor|cybersec_ops`，`mode` 为 `open` 或 `closed`，`weights` 为说明文字，`daily_hours` 大于 0 且不超过 24。`exam_date` 是 `exam` 的新别名，传 ISO 日期或空字符串清除，若同时提供则以前者为准。修改日期会从原始 FSRS 状态重新计算到期时间。

```json
{"action":"setup","exam_date":"2030-01-08","daily_hours":2,"course":"Example"}
```

```json
{"ok":true}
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

`page` 按课程与页 ID 取完整正文，不受精讲预算限制。`preview` 与它使用同一 ID。历史页或已替换原件不返回现文件的预览。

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

## 精讲与复习计划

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

`practice`、`next` 和 `review_queue` 都接受可选布尔 `only_mistakes`（默认 false）和整数 `min_stars`（1、2 或 3，省略不限）。两项取交集，非法类型或范围返回 400。按有效考点星级设置下限，未关联有效考点的条目不参与星级筛选。

- `review_queue` 只查已到期、可见的卡片。`only_mistakes:true` 与驾驶舱红卡口径一致，最近标疑、掌握度不高于 2 或争议置顶，先筛选再排序截取。无匹配返回 `{"cards":[]}`。
- `practice` 在指定考点内先筛选再取最多三道原题。`next` 只在需要选新题时应用过滤，先筛剩余批次，再从全课选题。刷题可提前重练尚未到期的红卡关联题。没有复习日志的旧题以最近作答错误或不确定为准。无匹配返回 404，不重置进度。筛选参数不会写入课程设置，连续筛选需在每次选题时传入。

```json
{"action":"review_queue","course":"Atlas","only_mistakes":true,"min_stars":2,"limit":10}
```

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

同步请求使用本地教学。若允许访问已配置的推理模型，以 `{"action":"start","task":"tutor_start","course":"Orbit","id":1}` 形式启动同名任务，其他字段保持一致。CLI 命令与 action 同名。显式 `offline:true` 或 CLI `--offline` 禁止外发。兼容精讲流程的离线响应可含用于复制的 `prompt`，只包含学生可见的本步材料。调用 `tutor_start` 时指定 `mode:"interactive",offline:true`，省略 `flow,query,pages`，若该考点最近的互动会话仍活跃，则复用当前进度，不重置会话。`lesson_start` 不返回 `prompt`。SSE 的 `delta` 为校验并提交后的教师发言，按条推送，绝不发送内部模型原文。最终 `result` 直接为下述完整对象，应按 turn 的 `id` 去重。

### 启动与恢复

```json
{"action":"tutor_start","course":"Orbit","id":1,"mode":"interactive","pages":[1]}
```

全新演示库的同步响应节选，时间为 UTC。

```json
{"session":{"id":1,"course":"Orbit","concept_id":1,"mode":"interactive","current_step":1,"hint_tier":0,"feynman_score":null,"status":"active","created_at":"2030-01-01 00:00:00","updated_at":"2030-01-01 00:00:00"},"turns":[{"id":1,"session_id":1,"step":1,"role":"assistant","kind":"teach","content":"🟡 把一个输入固定，只改变另一个，先预测 S 增大、减小还是不变。\n先判断哪些条件会影响结论。","created_at":"2030-01-01 00:00:00","meta":{}},{"id":2,"session_id":1,"step":1,"role":"assistant","kind":"check_prompt","content":"凭直觉猜一猜，改变哪一个条件可能让原来的做法失效？","created_at":"2030-01-01 00:00:00","meta":{}}],"step_name":"intuition","pages":[1,3],"truncated":false,"practice_unlocked":false,"provider":"offline","warning":""}
```

`id` 是当前有效考点编号。可选 `pages` 指定优先原页 ID，非关联页拒绝。返回 `pages` 为实际采用的原页 ID，正文合计遵守用户配置。严格模式默认 `mode="interactive"`。若选 `quick_card`，直接返回已完成会话，单条 `teach.meta.card` 保存 v2 全卡，跳过复述且不计作通过互动关卡。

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

`message` 非空，最多 12000 字。学生发言为 `role="user"`，含 `student_reply` 与 `feynman_submit`。教师发言为 `role="assistant"`，含 `teach`、`check_prompt`、`hint`、`reveal`、`followup`、`feynman_eval`。微测作答的 `meta` 示例为 `{"correct":false,"mastery_level":1}`，提示为 `{"tier":1}`，复述评估为 `{"score":7,"passed":false,"gaps":["缺少适用条件"],"reteach":"补充适用条件再试。"}`。不通过时补讲最多 100 字。离线微测按参考文本匹配，复述逐点证据见上文 Rubric 约定。

微测作答可带 `mastery_level`、`mistake_tag`、`note`、`timezone`、`day_start`、`duration_ms`。答错允许 0–1，默认 1，答对允许 2–5，默认 4。每次作答写入 FSRS，进入第 3 步前隐藏对应微测卡。主动提示和揭晓不计作答。严格模式下，开始过互动会话且尚未通过该考点时，`practice` 受限。没有互动记录的旧版用户继续沿用原练习流程。

## FSRS 复习、错因与 Anki

`flashcards` 按考点生成需解释依据的 `reasoning` 或跨情境 `transfer` 卡，每章最多 25 张，迁移题至少占 20%。同一考点重复生成时沿用卡 ID 与调度历史。`question` 和 `check` 分别来自刷题或考场、互动微测。以下示例使用上文的 Example 课程。

```json
{"action":"flashcards","course":"Example"}
```

```json
{"cards":[{"id":2,"course":"Example","concept_id":3,"question_id":null,"card_type":"transfer","front":"Area\n3 × 4 = ?\n把这条原理迁移到另一个情境。哪些条件必须保留？改变其中一个，结论会怎样？","back":"先写出两个情境中的对应条件，再用原页依据逐项检验改变后的推论。\n原页依据：Three rows of four units.","source_ref":"(questions.md p.1)","fsrs_state_json":"{\"card_id\": 2, \"state\": 1, \"step\": 0, \"stability\": null, \"difficulty\": null, \"due\": \"2030-01-01T00:00:01+00:00\", \"last_review\": null}","due_at":"2030-01-01T00:00:01+00:00","stability":null,"difficulty":null,"reps":0,"lapses":0,"created_at":"2030-01-01T00:00:01+00:00","session_id":null}]}
```

`review_queue` 返回当前已到期的可见卡片，最近一次评分被标记为优先回炉的卡排在前面，组内按 `due_at` 和 `id` 升序。可选 `limit` 为 1–500，默认 100。前端翻面前只显示 `front`，翻面后再显示 `back` 和 `source_ref`。没有到期卡时为 `{"cards":[]}`。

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

同课程共享由课程名和用途确定的 `deck_id`、`model_id`，每条笔记的 `guid` 由课程名和稳定的本地卡 ID 派生。更新内容后重新导出沿用身份，压缩包时间戳可能不同。导出卡片内容、出处及关联媒体，截图卡题图在正面，课件配图在背面，FSRS 日志保留在本地。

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

`title` 可选，最多 160 字。`duration_min` 取 1–1440，默认 90，建议提供 60、90、120 三档。`total_points` 取 1–10000，默认 100。`count` 是题数上限，取 1 到总分与 100 中较小者，默认 10 或更小的总分。真题优先，风险权重与分值算法见“蓝图组卷与考后冲刺包”。仅有原文时可生成带 ⚠️ 的本地回忆题。无可批改题则返回 404。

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

异步接口沿用作业和 SSE 格式，完成后 `result` 直接为上述试卷对象。无蓝图时最多请求一次模型补充 1–3 道 ⚠️ 标记题，蓝图任务按缺口分批。交卷可选 `tier` 为 `core`（默认）或 `light`，系统按模型核对的逐行命中情况自行计算分值。离线或模型不可用时回退本地逻辑。模型格式非法或批改期间答案有变更时任务报错，保留已保存作答，可重新获取并交卷。

## 2.5A Hand-off

以下 JSON 操作沿用 `POST /api`，课程字段为 `course`。旧客户端可忽略所有新增返回字段。数据库保持 V5，首次打开补建 `file_tiers`、`t0_mastery` 与供改判重放的 `t0_events`。旧文件按本地规则补档，无法从历史记录确认闭卷状态的题目从未通过开始。

### 资料与通关

|操作|请求与返回|
|---|---|
|`ingest_preview`|每个 `courses[]` 增加 `files:[{path,tier,confidence,reason,source}]`。只预测，不写库。|
|`file_tiers`|传 course，返回 `{files:[{file_id,course,path,tier,source,confidence,reason,manual_override}]}`，仅当前有效文件。|
|`file_tier`|传 `{course,file_id,tier}`，也可直接 POST 到 `/api/course/file-tier`。返回该条记录（不含 path），`source="manual",manual_override=1`。同步替换文件后重新读取 ID。|
|`t0_mastery`|传 course，可选 `limit`（0–100，默认 10）和布尔 `cram_24h_mode`，返回下方进度对象。|
|`t0_attempt`|外部自测传 `{course,qid,correct}` 和可选布尔 `closed_book,used_hint,peeked_answer,uncertain,cram_24h_mode`。默认闭卷，偷看时可只传 `peeked_answer:true`。返回更新后的进度。每次调用算一次自测，不要自动重试。|
|`search_evidence`|传 `course,query` 和可选 `concept_id`，返回 `{results,truncated,evidence_hops}`。results 含 `id,filename,num,body,partial,tier,authority?`，用 id 定位原页。|

T0 为期末必会、原题与复习重点，T1 为作业、实验和测验，T2 为常规教材与课件。confidence 范围 0–1，source 取 rule、ai、manual。默认 auto、directory 和显式 offline 均不调用模型。仅在 `ingest/sync` 显式指定 `index_mode:"ai"` 且非离线时，将本批新文件的相对路径、前 300 字公开摘要和每页题数一次交给 index 角色复核。失败时沿用规则，手动值优先。

```json
{"course":"Atlas","total":1,"mastered":0,"green":0,"red_card":0,"remaining":1,"pass_rate":0.0,"cram_24h_mode":false,"recommendations":[{"qid":3,"red_card":0,"closed_book_passes":1,"spaced_passes":0,"consecutive_clean":1,"last_pass_at":"2030-01-01T02:00:00+00:00","retest_at":"2030-01-01T06:00:00+00:00","variant_qid":null,"variant":null}]}
```

- 仅统计当前有效 T0 原题，排除生成题和变式。独立闭卷通过后，距上次通过满 4 小时或跨本地自然日再次独立通过才计入 mastered。时间用 UTC ISO，未通过时两时间均为 null。答错或偷看清空本轮通过记录并亮红牌，连续两次独立答对才消牌。提示、非闭卷、标疑均不算独立通过。
- 极速开关按请求传递，默认 false。green 为所选模式绿灯数，极速只需一次独立通过，mastered 始终保留严格口径。remaining 为 total 减 green，pass_rate 为 green 除以 total，无题时为 0。极速绿灯后仍有红牌的题保留在推荐中。variant 为可空的 `{stem,options,change?}`，不给答案。
- `grade` 默认采用课程闭卷设置，可显式传 closed_book、used_hint、peeked_answer。第 4 步成功请求讲解等辅助会被记录。带原题的 `review` 需显式 closed_book 为 true 且 mastery_level 至少 3 才可增加通过数。已通过 grade、review 或闭卷模考记账的作答不要再发 t0_attempt。客户端应如实上报本地提示与揭晓。
- `dashboard`、`overview.courses[]` 和首页每课均含 `t0_mastery`，省略 variant 正文，闭卷锁定时 recommendations 为空。先展示原题推荐，再展示普通 weak_chains。练习 next、practice、review_queue 和摘要均可传 cram_24h_mode。review_queue 卡片增加 tier 与 desired_retention，T0/T1/T2 分别为 0.94、0.88、0.83。T0 在距考试日零点 72 小时内进一步缩短排期。

### 首页与传输

- `GET /api/home-summary` 或 `action:"home_summary"` 一次返回 `{date,minutes,courses,due_count,doctor}`。POST 可传 minutes 与 cram_24h_mode。courses 沿用 overview 字段，含每课 suggested_minutes、share_percent、due_count、red_count、locked 和 t0_mastery。顶层 due_count 是到期总量。doctor 为 `{checked,available,offline_available}`，复用当前 Jobs 中最近完成的探测，未探测时 checked 为 false，不在热请求中启动 CLI。要刷新可先发 doctor 作业。
- 首页、courses、overview、dashboard、tree、graph、outline、tutor_state、exam_lock、review_queue、lens_list、file_tiers、t0_mastery 返回 ETag。按请求体、URL 和编码区分缓存，携带 If-None-Match 命中时返回空体 304，复用此前对象。支持 gzip 时超过 1024 字节的非流式响应压缩。成功的 /assets/ 静态响应缓存一年且 immutable。
- `GET /export/course/<编码后的课程名>` 下载 `course.cram.zip`。以 `Content-Type: application/zip` 将原始字节 POST 到 `/restore/course/<编码后的课程名>`。默认拒绝同名覆盖，显式 `?replace=1` 才替换。返回 `{ok,course,media,remapped,imported_lenses}`，导入后重新读取 ID。包内含已入库的本课资料、媒体、作答、错题、FSRS、分层、通关记录和**所有全局自定义透镜**，不带源目录绑定或配置。目标库同 ID 透镜优先。旧 snapshot 路由及单课模板隔离保持原样。

### 具名事件与证据

先 POST `{"action":"start","task":"lens_run","course":"Atlas","lens_id":"premortem","offline":true}` 获取 job。用 `EventSource` 打开 `/events/<job>?format=sse`，通过 addEventListener 分别监听下列事件。以下为帧形状示意，done.result 以对应任务的完整对象为准，done 与 error 二选一。

```text
event: status
data: {"state":"running","stage":"evidence","evidence_hops":[{"hop":1,"page_id":3,"concept_id":2,"tier":"T0","authority":"T0_final_review"},{"hop":2,"page_id":8,"concept_id":1,"tier":"T1"}]}

event: delta
data: {"delta":"先圈出已知条件。"}

event: done
data: {"state":"done","result":{"content":"先圈出已知条件。"}}

event: error
data: {"state":"cancelled","error":"Cancelled"}

```

每帧立即刷新，不压缩。stage 与 evidence_hops 可选，任务错误也可带 state=done、error、result。收到终帧立即关闭连接，网络 error 无 data 时可用 poll 核对。旧 `/events/<job>` 继续发送 data-only。普通讲解可逐行接收本机 CLI 输出，结构化教学、透镜和小助教在生成中发送进度，正文通过校验和提交后分片，agy 只发布成功结果。以最终 result 覆盖临时拼接内容。

hop 1 为主证据，T0 一律附 authority=T0_final_review，冲突时优先采用它。hop 2 为沿同课程直接前置边补查的 T1/T2 原理页，最多两页，每页最多 384 UTF-8 字节，占用不超过检索字符预算的三分之一，补查时间预算 20 ms。没有合适前置或超时仅保留主证据。讲解、课程会话与透镜的 evidence_hops 用 page_id 关联引用，普通小助教无补查时可返回空数组。

### Agent 对接

以 `cram-coach mcp --data-dir <workspace>` 启动本机 stdio 服务。每行一个 UTF-8 JSON-RPC 2.0 对象，使用 initialize、notifications/initialized、tools/list 和 tools/call。成功响应同时提供 structuredContent 与 JSON 文本，工具运行失败时检查 isError。挂载示例见 [Agent Skill](skills/cram-coach/SKILL.md)。

|工具|参数与用途|
|---|---|
|list_courses|无参，列出课程|
|get_t0_mastery|course，可选 limit 和 cram_24h_mode|
|get_weak_chain|course，返回 weak_chains|
|search_evidence|必传 query，可选 course，传课程时可限定 concept_id|
|run_lens|course、lens_id，可选 topic、question_id、concept_id 等，本地运行|
|generate_drill|course，开始或续练，指定 concept_id 切换到考点练习|
|log_mistake_or_srs|course、card_id、mastery_level，可选 mistake_tag、note 和闭卷标记，写入复习记录|
|get_exam_plan|course，可选 cram_24h_mode，返回 dashboard|
|export_exam_kit|course，返回 filename 和 html，不直接写磁盘|

## 2.5C Hand-off · Neon

### 课程、检索与复习

- `POST /api/course/status` 传 `{course,status,term?}`，返回 `{ok:true,course,status,term}`。状态为 `active` 或 `archived`。学期是最多 80 字符的标签，默认空串。对应 `studyApi.setCourseStatus(course,status,term?)`。从 `courses` 展示归档列表，恢复时提交 `active`。每日冲刺和到期队列自动排除归档课，恢复后沿用原调度。
- `POST /api/course/evergreen` 传 `{course,evergreen,card_id}` 或 `{course,evergreen,concept_id}`，返回 `{ok:true,evergreen,...target}`。对应 `studyApi.setEvergreen(course,target,evergreen)`。卡片或所属概念任一开启，下一次评分使用 `desired_retention=0.80`。归档优先。
- `POST /api` 的 `search`、`search_evidence` 及同名 MCP 证据检索可省略课程，跨学期返回最多 100 条，含 `course,status,term`。跳过进行闭卷考试的课。归档课保留原题、图谱、笔记和证据。MCP 练习、透镜和评分不接受归档课。
- `sync` 新增 `new_t0_detected:boolean`。检出新 T0 时提示刷新，已存在资料保留人工分级、笔记、掌握度和复习记录。首次连接及服务启动时按本地日期热备到 `<data_dir>/backups/study-YYYY-MM-DD.sqlite`，保留当天和前六天。备份仅含 SQLite 内容，不含外部媒体。

### 配对与离线

默认 `serve` 绑定回环。显式 `serve --lan` 监听 IPv4，启动信息提供 `urls,pin`。手机离线安装需要浏览器信任且覆盖访问 IP 的 HTTPS 证书，可用 `serve --lan --cert <chain.pem> --key <key.pem>`。固定同一协议、地址和端口以复用设备存储。普通 LAN HTTP 传输未加密，无法注册手机 Service Worker。

|请求|契约|
|---|---|
|GET /api/lan/info|仅启用 LAN 的电脑回环端，返回 `{urls,qr_svg,pin}`。二维码只编码首个局域网 URL。PIN 为 6 位字符串，有效期 10 分钟，5 次尝试，用完或过期为 null。|
|POST /api/lan/pair|传 `{pin}`，成功返回 `{ok:true}` 并写入同源 HttpOnly 会话 Cookie。单次配对，重启服务后重新配对。|
|GET /api/mobile/snapshot/&lt;course&gt;|课程名按单个 URL 段编码。返回 `{course,generated_at,t0_questions,red_cards,clozes,nodes,cheatsheet}`。挖空片段含 front、back，按 card_id 回传 review，按 qid 回传 t0_attempt。节点只含精华，原对话及题目数组省略内容。|
|POST /api/mobile/sync-events|传 `{events:MobileEvent[]}`，每批最多 200 条。返回 `{accepted:string[],duplicates:string[]}`。同 ID 同内容重试只确认，不再计分。同 ID 异内容为 400，任一条失败整批回滚。归档课不接收新事件。|

局域网只提供静态壳、配对和已配对的两个移动接口。设备端不推理。事件含 `event_id,course,kind` 和可选带时区 ISO 时间 `occurred_at`。类型 `review` 传 `card_id,mastery_level`（1–4），`t0_attempt` 传 `qid,correct`。显式记录 `closed_book,used_hint,peeked_answer,uncertain`，缺少闭卷声明不计独立通过。回流与去重同一事务写入，复习日志按实际时间回放。

- `web/src/lib/offlinePwa.ts` 导出 `registerOfflinePwa()`、`storageStatus()`、`requestPersistence()`、`pullSnapshot(course)`、`saveSnapshot(snapshot)`、`readSnapshot(course)`、`listOfflineCourses()`、`createMobileEvent(input)`、`appendEvent(input)`、`pendingEvents()`、`flushOutbox()`。IndexedDB 按追加顺序提交，仅清除服务确认的事件。启动和恢复联网时重试。iOS 的 `sevenDayRisk` 表示非独立模式的清理风险，建议添加到主屏幕。
- `useWorkspace().study` 提供 `refreshLanInfo()`、`pairLan(pin)`、`refreshSnapshot(course)`、`restoreSnapshot(course)`、`appendEvent(input)`、`syncEvents()`。先配对再拉课，离线从 snapshot 读取。静态壳优先缓存，快照优先联网，仅网络失败时回退。权限拒绝、课程不存在或闭卷锁定时不使用旧响应。离线期间设备无法接收新锁定状态。

### 节点精华

- `studyApi.nodeDigest(course: string, conceptId: number): Promise<NodeDigest>` 调用 `GET /api/course/node-digest?course=Atlas&concept_id=1`。只读聚合 `course,concept_id,title,core,note,summary,t0_questions,red_cards,lenses,conversation`。透镜摘要按 lens_id 收集，红牌含 mistake_tag。原对话 `{collapsed:true,rounds,messages:[{role,content}]}` 默认收起。
- `studyApi.summarizeNodeDigest(course: string, conceptId: number): Promise<NodeDigest>` 调用 `POST /api/course/node-digest/summarize`，传 `{course,concept_id}`。仅电脑端用户点击触发，模型不可用或输出无效时返回 400。三条要点缓存在 `concept_notes.digest`，追加追问后失效，保留用户笔记。Store 使用 `refreshNodeDigest`、`summarizeNodeDigest` 和 `nodeDigest`。

### 资产

`scripts/optimize_web_assets.py` 为独立手动工具，不随启动或构建执行。母版位于 `build/assets-2k-masters/`。可选 `asset-manifest.json` 以文件名映射 `{width,height,bytes,sha256}`。发布审计校验 11 张基准图、扩展前缀和 WebP 文件头、PWA 清单、隐私规则以及单个 JS 小于 450000 字节。

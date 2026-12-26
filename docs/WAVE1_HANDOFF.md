# NaiWa Coach · Wave 1 交接报告

**本轮范围**　保留 `cram_coach/` 包路径和原 CLI，改造学习、排程、资料解析、检索、模型缓存、数据恢复及发布链路。前端仅接入本轮需要的交互、类型和已有页面，重建随包静态资源。README、历史 API 契约、QA 文档、产品截图与全站文案留给 Wave 2。

所有演练均使用随库示例或临时合成数据。未提交、推送、发布或迁移真实用户资料。以下路径均相对仓库根目录。

## 一、改动地图

| 领域 | 主要文件 | 关键变化 |
| --- | --- | --- |
| 记忆与复测 | `cram_coach/mastery.py`、`srs.py`、`srs_fit.py`、`drill_filters.py`、`mobile.py` | 按时间重放事件，隔离辅助答题，分级调度、错峰、个性化权重与预测。补交按发生时间排序，损坏的卡状态可从日志重建。 |
| 主动回忆 | `engine.py`、`rubric.py`、`web/src/lib/{antiFakeMastery,clozeEngine,recallAnswer,recallClock}.ts`、`views/PracticeView.tsx`、`components/{ClozeRecall,RecallControls,MobilePocketShell,PocketRecall}.tsx` | 保留变式 `change`，每题直接返回复测信息。输入后核对、隐藏标签页暂停计时、揭晓留痕。公式和空白容错，按参考答案实际采分点计数，明确标记才算核心。 |
| 教学 | `stepwise.py`、`tutor.py`、`problem_first.py`、`teaching_blocks.py`、`learn.py`、`web/src/views/TutorView.tsx`、`web/src/lib/stepwise.ts` | 新题依次过原理、设定、求解、变式、核分。解答开放前隐藏解题内容、答案媒体和未来步骤。速通走本地答案，保留查看痕迹。 |
| 排程 | `priority.py`、`outline.py`、`sprint.py`、`exam_plan.py`、`mock_exam.py`、`graph.py` | 使用统一的题目和考点优先级，按可用时间排程，合并真题和复习风险，弱链纳入 T0 红牌和 FSRS 遗忘。 |
| 文档 | `documents.py`、`omml.py`、`pdf_layout.py`、`material_tier.py`、`ingest.py`、`papers.py`、`vision.py` | DOCX、PPTX 原生数学节点转 LaTeX。PDF 分栏、跨栏标题和表格按坐标重排。扫描页按需识别，试卷正文、答案与普通资料分开处理。资料分级覆盖封面、目录、关键页或中页及末页。 |
| 本地检索 | `lexical.py`、`glossary.tsv`、`retrieval.py`、`search.py`、`embeddings.py`、`indexing.py` | SQLite FTS5、BM25、CJK 相邻短语、英文词边界、课程内缩写学习。按需合并向量排序，检索摘要窗口跟随命中位置移动，移除原先 20 ms 中断和 384 字节前缀限制。 |
| 缓存与服务 | `providers/__init__.py`、`providers/response_cache.py`、`ai_index.py`、`service.py`、`web.py` | 按内容缓存并合并同键在途请求，保留流式返回、取消、模型路由和离线回退。分章检查点绑定模型，配套题重复提交幂等。 |
| 数据韧性 | `db.py`、`time_machine.py`、`course_lifecycle.py`、`snapshots.py` | 原地增量迁移、可观测每日备份、恢复前撤销点、课程重命名、归档和回收站。用 SQLite 事务替换经过验证的行，保持 WAL 与连接池句柄。 |
| 品牌与发布 | `cli.py`、`mcp_server.py`、`updates.py`、`pyproject.toml`、`.github/workflows/ci.yml`、`build_exe.ps1`、`create_shortcut.ps1`、`packaging/{launcher.py,naiwa-coach.spec}` | 主命令与兼容别名、数据目录回退、更新地址、Anki 名称、Windows 产物和 CI 检查。 |
| 联调和验收 | `web/src/lib/{api,types}.ts`、`cram_coach/static/`、`tests/test_wave1_*.py`、`tests/test_srs_learning.py`、`tests/test_recall_grading.py`、`tests/{bench_v5,browser_wave1,audit_release}.py`、`web/src/lib/__tests__/` | 补齐类型、真实浏览器流程、缓存隐私与并发、故障回滚、边界日期、旧数据和发布检查。既有 v3–v5 测试同步核对新行为。 |

表中未带目录的 Python 模块位于 `cram_coach/`，前端的 `views/`、`components/` 位于 `web/src/`。

## 二、Wave 2 API 契约

除直接路径外，统一使用 `POST /api`、`Content-Type: application/json`，正文包含 `action` 和参数。课程级动作使用 `course`。`web/src/lib/api.ts` 的 `studyApi` 已封装主要入口，`types.ts` 提供响应类型。下面的课程名与 ID 仅作格式示例，接入时使用服务端返回值。

### 2.1 时间、独立作答和学习指标

- `timezone` 使用 IANA 时区名。Web 端默认携带浏览器时区并保留显式传值。省略时服务端使用主机时区，无效值报错。复测按 UTC 实际经过时间计算，本地日期仅用于考期和展示。
- `status`、`next`、`practice`、`drill` 等练习状态增加 `retest`，无可复测记录时为空。可读 `qid`、`closed_book_passes`、`last_pass_at`、`retest_at`、`retest_local`、`timezone`。选项洗牌按当前题的 `retest_at` 决定，保留双向选项映射，无需逐题请求 100 条掌握度。
- `t0_mastery` 支持 `limit`、`cram_24h_mode` 和 `timezone`。`recommendations[]` 提供 `consecutive_clean`、`spaced_passes`、`red_card`，缓存变式保留 `variant.change`。T0 原题红牌要求连续两次独立闭卷正确，最近一次正确至复测至少 **4 个实际小时**。跨午夜、换时区和同一时间重复提交都不能满足间隔。提示、窥答、开卷和不确定会中断连续独立答对。`cram_24h_mode` 仅改变冲刺展示和排序，无法绕过红牌清除条件。
- `grade`、`review`、`t0_attempt`、`tutor_reply` 及移动端事件可提交 `duration_ms` 和 `confidence`。后者取 0 到 1，不填时不推断。`calibration_gap = confidence - accuracy`，正值表示高估。`review` 支持 `recall_score`，部分答对不能登记为成功。`grade` 的 `assisted` 保留本次使用帮助的事实，修改自评不能取消。`t0_attempt` 仅供独立外部自测，已由练习、复习或模考落库的结果不应重复提交。
- 移动快照增加 `mode` 和 `clozes[].target`。`POST /api/mobile/sync-events` 保留 `event_id` 幂等、`occurred_at` 事件时间及整批回滚语义。手机输入留在设备，提交核对结果与计时。主观内容没有可核验目标时由用户自评。

```json
{"action":"review","course":"Orbit","card_id":7,"mastery_level":4,"duration_ms":42000,"confidence":0.75,"recall_score":1,"closed_book":true,"timezone":"Asia/Shanghai"}
```

| 掌握度 | FSRS 评级 | 调度含义 |
| --- | --- | --- |
| 0 | Again | 无从下手，复习间隔上限 30 秒 |
| 1 | Again | 确实答错，按正常遗忘与重学处理 |
| 2 | Hard | 猜对，最多 5 分钟后再练，不清红牌 |
| 3 | Hard | 不确定，保留保守评分 |
| 4 | Good | 基本掌握 |
| 5 | Easy | 熟练 |

评级代表无其他辅助标记时的映射。提示、开卷、提前揭晓会下调独立回忆评级。原生 FSRS Fuzzing 与考前压缩末端的稳定错峰同时生效。T0、T1、T2 目标留存率分别为 0.94、0.88、0.83。按学习者当地日期过考后采用 0.80 Evergreen，停止用已过期的考点截断新间隔，保留手动长期记忆设置。`post_exam`、`manual_evergreen`、`evergreen` 和 `desired_retention` 可区分生效原因。

### 2.2 考前预计留存与本地拟合

| 动作 | 请求与返回 |
| --- | --- |
| `exam_readiness` | `{course,timezone?}`。返回 `state`、`as_of`、`exam_date`、`projected_at`、`personalized`、`by_tier`、`metrics` 和下列总体指标。 |
| `srs_optimize` | `{course}`。返回 `status`、`applied`、`sample_count`、`minimum_samples`、`validation_count`、`truncated_history`、`baseline_loss`、`optimized_loss`、`parameters`，生效时另有 `trained_time_ms`。 |

`state` 为 `scheduled`、`today`、`no_exam` 或 `post_exam`。未来考试以学习者当地考试日零点为预测点，当天取当前时刻。无考试或考后预测字段为空。`cards`、`reviewed`、`unseen` 和 `coverage` 表示可用卡覆盖情况。`current_retention` 与 `projected_retention` 对已练卡取平均，`projected_exam_readiness` 以整套可用卡为分母，未练卡贡献为零。预测假设此后不再复习。空值不要显示为零分。`metrics` 中含 `timed_reviews`、`mean_solve_ms`、`calibrated_reviews`、`calibration_gap`、`mean_absolute_gap`。

拟合在本机按课程重放最近 2,048 条日志。至少 20 个间隔满 24 小时的观测，成功和失败各至少 2 个，最后约 20% 按时间留作验证。只调整四组 FSRS 系数，训练与验证损失都改善才启用，提交前复查日志是否变化。结果为 `insufficient_history`、`no_improvement` 或 `optimized`。仅影响后续复习，不追改原始评分。

### 2.3 单步教学和动态队列

```jsonl
{"action":"priority_queue","course":"Orbit","energy":"rescue","timezone":"Asia/Shanghai"}
{"action":"drill","course":"Orbit","question_id":1,"concept_id":1,"timezone":"Asia/Shanghai"}
{"action":"lesson_start","course":"Orbit","id":1,"timezone":"Asia/Shanghai"}
{"action":"tutor_reply","course":"Orbit","session_id":1,"last_turn_id":3,"message":"S=ab"}
{"action":"tutor_next","course":"Orbit","session_id":1,"tutor_mode":"speedrun","timezone":"Asia/Shanghai"}
```

以上为独立请求。直达练习用 `question_id`，有确切归属时可加 `concept_id`。`lesson_start.id` 为考点 ID。异步模型任务沿用 `action="start"`、`task` 与原 SSE 或轮询接口。

1. 新课主线用 `lesson_start`，默认 `tutor_mode="gated"`。`phase` 依次为 `intuition`、`setup`、`solve`、`variant`、`graded`。前三个阶段兼容旧 `session.current_step=1`，页面应读取 `phase` 区分。`tutor_reply` 可带最后一条 `last_turn_id` 防止重复提交。`tutor_state` 恢复已公开进度。
2. `tutor_hint` 只提示当前步骤。使用原页辅助时传 `peeked_answer=true`。只有 `can_reveal_step` 为真时显示 `tutor_reveal`。跳过局部步骤或看过原题答案需保留辅助标记。`tutor_followup` 不跳过门控。兼容旧版纯概念 `tutor_start` 与快捷卡片入口。
3. 只有本地考试当日或前一日可用 `speedrun_available`。用 `tutor_next` 切换正在进行的主线，或在 `lesson_start` 传 `tutor_mode="speedrun"`。练习页使用 `practice_reveal {course,id,timezone?}`，`id` 必须匹配当前题。速通展示原题解答，变式仍待作答，提前揭晓不计独立通过。
4. `priority_queue` 接受 `energy`、`minutes`、`cram_24h_mode`、`timezone`。`normal` 使用课程每日预算，`minimum` 上限 15 分钟，`rescue` 上限 3 分钟。显式预算为 1–1,440 的整数，可以进一步缩短。当前预算不足以完成整题时，`first_step_only=true` 表示只做起始步骤。`panorama` 另含 `packs.minimum`、`packs.rescue` 和 `plan[].items`，支持从 `offset` 取最多 366 天的日程。
5. 先保护可做的 T0 和高风险真题，同组按考频、来源及星级权重、分值、遗忘风险、复发率和近期重复作答修正项的乘积排序。生成题不累加真题考频。`queue[]` 提供题目、考点、卡片和来源页 ID，另有 `frequency`、`exam_weight`、`points`、`forgetting_risk`、`fsrs_retention`、`red_rate`、`recency_factor`、`priority`、`protected` 和时间预算。没有标准答案字段。
6. `postponed[]` 给出 `reason`、`ready_at`、`scheduled_for`、`remaining_minutes`、`continuation`、`outside_exam_window`。原因有 `spacing`、`capacity`、`exam_first`。明细最多 100 条，检查 `postponed_count` 和 `postponed_more`。汇总还含 `protected_pending`、`overload_minutes` 和 `outside_exam_window_minutes`。重新打开时按实际进度滚动计算，漏学不清零，顺延预测不改写 FSRS 到期日。
7. `graph.weak_chains[]` 增加 `memory_count`、`t0_red`、`review_red`、`fsrs_lapses`。一个失误可能同时命中多个来源，服务端按考点合并并去重。页面优先使用已汇总的 `count`、`affected` 以及作为路径证据的 `path`、`titles`。

### 2.4 导入、检索与模型设置

| 入口 | 对接注意事项 |
| --- | --- |
| `ingest`、`sync`、`index` | 可传布尔值 `recognize_scans`。启用视觉且选择 `index_mode="ai"` 时，默认按页识别公开扫描资料。显式 `false` 关闭，`offline=true` 禁止本次模型调用。后台任务在完成帧读取 `scan_recognition`。 |
| `scan_recognition` | 有符合条件的扫描页才返回。含 `pending`、`recognized`、`cached`、`failed`、`questions`。未配置可用视觉路由时可能返回 `code="vision_unavailable"`。按图片内容哈希复用本地转录。 |
| `paper_split` | 可传 `file_id`、`answer_file_id`。封存试卷只有显式 `recognize_scans=true` 才送视觉模型。新增 `recognized_pages`、`cached_scans`，保留 `unreadable_pages`。单独拆卷不识别课程内其他公开扫描资料。 |
| `search`、`search_evidence` | 保持结果与引用结构。查询最长 500 个字符，FTS 匹配完整可检索页。数字、选项和公式优先精确匹配。混合检索以倒数排名融合两路结果，不用向量相似度替代精确证据。 |
| `settings` | 新增 `embedding_provider`、`embedding_model`、`cache_enabled`。兼容 `NAIWA_COACH_*` 与 `CRAM_COACH_*`，新前缀按字段优先。密钥仍与其原端点绑定。 |

- `embedding_provider=""` 默认只探测回环地址上的 Ollama，识别已安装的本地嵌入模型，不下载模型。`local` 可指定模型，`openai` 需显式指定嵌入模型并使用既有兼容端点及绑定凭证。`offline` 禁用嵌入。只配置聊天模型不会自动把资料交给外部嵌入 API。启用外部向量或视觉供应商意味着必要的查询、资料片段或图像将发往所选端点。
- 索引 `page_fts` 与 `page_aliases` 由公开页派生。支持中文双字词、混合语言和课程内双语括注。可在数据目录加入 `glossary.tsv`，UTF-8、每行 2–12 个同义词、Tab 分隔、`#` 开头为注释，每词最多 96 字符，最多 4,096 行和 512 KiB。下次查询生效。词表缺失时基础全文检索仍可工作。
- `cache/embeddings.sqlite` 保存内容哈希与向量。大型库按查询增量预热，每次向量计算有时间预算。模型不可用、超时或缓存损坏时仍返回词面证据。`cache/llm.sqlite` 使用 `(task, model, source_hash, prompt_hash)`，请求身份覆盖路由、端点、推理档位、完整材料、指令和图片内容，忽略仅用于传输的随机围栏。
- 模型回复缓存默认开启，保留 30 天，最多 2,048 条或 64 MiB 回复正文。`cache_hit` 标记可缓存请求是否命中。命中仍需通过离线、视觉授权、端点密钥和材料检查。取消、无效生成、连接测试、学生判分和手写作答等不写入回复缓存。缓存可丢弃，不进入课程包或学习库快照。模型回复本身可能包含课内资料，应视同本地学习数据保护。

### 2.5 七天时间机器与课程管理

以下直接路径沿用本地服务权限，也可将动作名放在 `POST /api` 的 `action` 字段。恢复、删除、改名和撤销由本地服务执行。受保护的课程变更遇到活跃后台任务返回 HTTP 409 和 `jobs_active`，闭卷考试锁返回 HTTP 423。输入错误通常返回 400，未知或过期 ID 返回 404。不要自动重放变更请求。

| 动作 | 直接路径 | 入参与返回 |
| --- | --- | --- |
| `backup_health` | `GET /api/backups/health` | 返回 `healthy`、`error_code`、`last_attempt_at`、`latest_daily`、`retention_days`、`snapshots`。通过动作形式传 `retry=true` 可立即重试。 |
| `snapshot_list` | `GET /api/backups/snapshots` | 与健康响应同形。每项含 `snapshot_id`、`day`、`created_at`、`bytes`、`kind`，类别为 `daily`、`manual`、`undo`。 |
| `snapshot_create` | `POST /api/backups/create` | 空对象即可。返回 `{ok,snapshot}`。 |
| `snapshot_restore` | `POST /api/backups/restore` | `{snapshot_id,confirm:true}`。整库恢复，返回 `{ok,course:null,media,remapped,snapshot_id,undo_snapshot_id}`。将 `undo_snapshot_id` 交给同一接口可撤回本次恢复。 |
| `course_rename` | `POST /api/course/rename` | `{course,new_name}`，返回 `{ok,previous_name,course}`。检查空名、前后空格、控制字符、长度及重名，保留课程关联、事件去重与学习历史。 |
| `course_status` | `POST /api/course/status` | `{course,status,term?}`，`status` 取 `active` 或 `archived`。归档暂停学习和模考写入，保留历史、图谱、检索及导出。恢复继续原有进度。 |
| `course_delete` | `POST /api/course/delete` | `{course,confirm}`，`confirm` 必须与课程名完全一致。返回 `{ok,course,undo_id,expires_at}`。不删除电脑上的资料原件。 |
| `course_trash` | `GET /api/course/trash` | 返回 `courses[]`，含 `course`、`undo_id`、`deleted_at`、`expires_at`，不含回收数据正文。 |
| `course_undo` | `POST /api/course/undo` | `{course,undo_id}`，返回 `{ok,course,media,remapped}`。冲突 ID 自动映射。同名课程已经存在时拒绝覆盖。 |

- 每个主机自然日首次连接或跨日后生成一致的 SQLite 快照。服务空闲时也检查日期，失败会记录错误类别并在约 60 秒后重试。正常学习无需等待损坏快照被人工处置。检测到已损坏的同名每日文件不会覆盖它，先创建手动检查点，再保留损坏副本以供恢复。
- 列表保留当天和前六个自然日，`created_at` 使用带偏移的时间戳。恢复只接收当前列表内的标识，不接受任意文件路径。先持有写入保留锁并保存撤销点，再校验表结构、媒体哈希和引用关系，事务失败保留原库。只读页面继续读上次提交的数据，目录有未归类页时才升级到写事务并重查状态。
- 课程回收站自删除起保留七天。撤销包在同一事务中保存，沿用 1 GiB 包体上限，无法生成有效撤销包时停止删除。课程回收站独立于学习内容恢复，便携导出不携带回收站、用户配置或模型缓存。整库恢复不会授予恢复课程“可直接清除演示课”的本地标记。
- 时间机器保护数据库记录与已入库媒体。外部目录的源文件、`config.toml` 和凭证应独立保存。同盘快照无法覆盖整盘损坏。

## 三、品牌兼容与发布

- `pyproject.toml` 的发行包为 `naiwa-coach`，`naiwa-coach` 与 `cram-coach` 指向同一 `cram_coach.cli:main`。原 Python 导入路径保留。MCP 名称使用 `naiwa-coach`，更新检查指向 `huyimu0201-gif/NaiWa-coach`。Anki 卡组为 `NaiWa Coach::<course>`，命令行默认文件名 `naiwa-coach-<course>.apkg`，HTTP 默认 `naiwa-coach.apkg`，保留旧卡组 ID 和笔记 GUID 规则以兼容再次导入。
- 显式 `--data-dir` 优先。新用户默认 `~/.naiwa-coach`。发现 `~/.cram-coach` 且新目录没有 `study.sqlite` 时原地使用旧目录。两边都有库时优先新库，不自动合并、移动或删除。需要另一套库时显式选择目录。
- 保留 SQLite `user_version=5`，连接时按新增表和字段幂等补齐。新增 `questions.variant_change/pending_hint`、`attempts.assisted`、`t0_events.timezone`、`review_logs.confidence/calibration_gap`、`srs_parameters`、`page_fts`、`page_aliases`、`course_trash` 以及时间顺序索引。支持旧 `cram-coach` 备份标记与 `.cram.zip` 课程包。新整库备份标记 `naiwa-coach`。新库或新备份回写旧程序的兼容性没有保证，降级前保留升级前的独立副本。
- Ruff 目标 Python 3.11，排除虚拟环境、临时构建目录和生成的静态文件，检查源码与测试中的未用导入、未定义名称、尾随空白、可变默认值、循环闭包和异常链等。后端 CI 覆盖 Ubuntu 与 Windows 的 Python 3.11、3.12，执行 Ruff、pytest、发布审计与双入口冒烟。Windows 3.12 额外打包并启动 `dist/NaiWa-Coach.exe`。前端使用 Node 22 和 Bun 1.4.4，锁文件安装后执行测试、类型检查、构建和审计。
- 新旧入口在重新安装此发行包后生效。本轮未改动用户全局 Python、模型配置或系统安装。发布时需要纳入新增模块、词表、`packaging/naiwa-coach.spec` 和本次构建后的完整 `cram_coach/static/`，避免旧哈希资源和新入口混用。

## 四、验收记录

在 Windows、Python 3.12.3、Ruff 0.12.0、Node 24.15.0、Bun 1.4.4 上实测。测试使用临时目录，未使用个人课程。

| 项目 | 实测结果 |
| --- | --- |
| `ruff check .` 和 `git diff --check` | 两项均通过。 |
| `python -m pytest -q --tb=short` | 工作树与仅含待发布文件的干净副本各 549 项通过，0 失败，分别耗时 290.88 秒和 287.69 秒。 |
| `web/` 下 `bun test` | 14 个文件，90 项通过，0 失败，1,386 个断言。 |
| `web/` 下 `bun run build` | `tsc --noEmit` 和 Vite 6.4.6 生产构建通过，2,418 个模块。随包静态目录共 113 个文件。核对 83 个不同的资源引用，未发现缺失文件，全部 JS 与 CSS 分块均有引用。 |
| `python tests/audit_release.py` | 工作树扫描 506 个路径，干净发布副本扫描 474 个文件。两边均有 37 张 WebP，均为 0 个问题。工作树还检查了旧索引中待替换的静态资源。最大 JS 文件 `index-CW7rlxa8.js` 为 279,013 字节。 |
| 本地 HTTP 契约演练 | 用示例库生成的卡片、会话和轮次 ID 实发文中 6 个示例，连同预测、拟合、创建快照、改名、恢复及撤回等共 14 次请求，全部返回 200。核对了校准偏差、三分钟预算、分步状态和撤回前后的课程名称。 |
| `python tests/browser_wave1.py` | Chromium 合成数据实测通过。验证题目分步防剧透、变式 100% 核分、时区/耗时/自信度、速通、切题、揭晓及没有额外 100 行掌握度请求。 |
| `python tests/bench_v5.py --samples 50 --clients 8 --browser` | 通过。50 次回环测试的 p95，首页 1.51 ms、概览 1.25 ms、仪表盘 1.46 ms、目录树 1.15 ms、图谱 1.17 ms、新课 3.71 ms。目录预览 30.35 ms，单列统计。8 客户端两组各 400 次成功，导航与新接口 p95 为 14.59 ms 和 16.01 ms，p99 为 16.61 ms 和 18.78 ms。无页面错误、CSP 违规、外站请求或空闲帧回调。 |
| 旧库兼容 | 从改造前提交 `d2a6258` 提取后端，生成模拟已评分记录和教学会话。原地升级、整库 ZIP、单课 ZIP、便携课程包四条路径均保留步骤 5、1 条复习记录、1 个会话和 3 条中文命中。四库 `integrity_check` 正常，`foreign_key_check` 无异常。 |
| 公式与检索 | 用项目自带 KaTeX 严格渲染 139 个转换结果，未出现语法错误。合成多栏、表格、嵌套 OMML、图题、两字中文、长页尾命中、向量超时降级与重复调用合并均有自动化覆盖。 |
| 发布产物 | 临时目录构建并解包 `naiwa_coach-5.0.0-py3-none-any.whl`。核对双入口元数据、词表、示例和静态资源，在隔离的解包路径执行 `demo`、`status`、`priority_queue` 和 `exam_readiness`。PowerShell 解析、PyInstaller spec 语法、CI YAML 解析及 Python 3.11 语法检查通过。 |

`browser_wave1.py` 和 `bench_v5.py --browser` 需要已有的 Playwright 与 Chromium。若浏览器工具和后端位于不同环境，使用 `--python` 指向后端解释器。性能数据来自本机合成库的回环请求，包含客户端开销，不代表远程模型耗时。并发加测验证了持有写锁时，已完成索引的只读页面能读取上一份已提交的数据。

以 `d2a6258` 为基线，对相同的导航动作各发出 384 次请求，8 个并发客户端均无失败。单次对照中，吞吐量从 858.33 变为 861.27 次/秒，p95 从 14.43 变为 14.18 ms，p99 从 166.29 降到 16.45 ms，p50 从 1.35 升到 8.72 ms。尾部等待缩短，中位延迟有所增加。实际表现还取决于机器、并发度和资料规模。

## 五、遗留权衡与 Wave 2 注意事项

1. **发布验证边界**　未推送 GitHub，未在托管 runner 上实际执行矩阵。当前机器没有可用的 Python 3.11 运行环境或 PyInstaller，未安装额外工具。Linux、Python 3.11、CI 的 Node 22 和 Windows EXE 启动结果以推送后的 Actions 为准。语法检查、wheel 验证与 EXE 实跑分别记录。
2. **页面接线**　将健康状态、快照恢复、回收站、学习预测、个性化拟合和双档短时队列作为 Wave 2 的入口。恢复整库前明确显示影响范围，完成后清理页面级旧课程状态与未提交草稿引用，重新拉取课程目录。展示并保留 `undo_snapshot_id`。课程重命名后同步更新选中课程和离线草稿键。
3. **内容正确性**　公式判分覆盖排版、空白、隐式乘法、简单分式和上下标，不执行用户表达式，也不承诺任意代数恒等判断。开放题前两步使用教材线索做局部核验，缺失标准答案时仍需人工判断。复杂旋转、扫描质量不佳和跨栏嵌套表格建议保留原页核对入口。
4. **模型与隐私**　外部视觉、向量和生成链路用可控响应验证协议、缓存、取消及回退。未向真实外部付费模型提交复习资料，未评估供应商在真实试卷上的识别率。界面需要区别本地自动发现和显式配置外部服务，说明资料发送范围。
5. **学习效果验收**　当前结果验证了机制和工程可靠性。没有真实学习者长期对照数据，不能据此宣称学习效果已超过 Anki、SuperMemo、Quizlet 或 ChatGPT Study Mode。建议在用户自愿且数据留在本机的前提下，对比同等复习时长下的 24 小时、7 天独立答对率、红牌复发率、校准误差和实际考试表现。

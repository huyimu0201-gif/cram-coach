# NaiWa Coach · Wave 2 交接报告

本轮以 [Wave 1 接口交接](WAVE1_HANDOFF.md) 和 `05c6bfe` 为基线。桌面从「今日学习」进入本次计划，手机从「今日任务」进入可离线评分的题包。课程、备份和恢复统一在「课程与数据」。随包前端已重建，复现方式和测试数据见下文。

- [English](../README.md) · [中文首页](../README_CN.md) · [使用手册](../使用手册.md) · [智能体接入](../AGENT_GUIDE.md)
- [GitHub 仓库](https://github.com/huyimu0201-gif/NaiWa-coach) · 发行包与主命令 `naiwa-coach` · 兼容命令 `cram-coach` · Python 包 `cram_coach`
- 所有验收仅使用独立临时库、内置 Orbit 和合成资料。未迁移真实数据，未向模型供应商发送测试资料，未提交、推送或发布。

## 1. 改动地图

以下前端路径以 `web/src/` 为根，Python 文件以 `cram_coach/` 为根。各项参数含义、调度规则和历史兼容性沿用 Wave 1，下面列出实际使用位置与增补点。

| 入口 | 主要文件 | 行为及契约 |
| --- | --- | --- |
| 两套外壳 | `App.tsx`、`DesktopWorkspace.tsx`、`components/Workspace{Frame,Panels}.tsx`、`lib/{workspaceStore,dialogFocus,useJobController}` | 路由、主题和后台任务留在根层。桌面延迟加载。顶层工具统一由可空的 `panel` 状态选择，引用原页可在当前上下文核对，关闭后恢复焦点。考试或表单已打开时缩窄窗口会保留现场。 |
| 阅读和反馈 | `styles/{themes,workspace,study,pocket}.css`、`components/{DynamicIsland,StudyPrimitives}.tsx`、`components/ui/NumberFlow.tsx`、`lib/prismMotion.ts` | 四套主题共享表面、正文、强调色、边界和焦点语义。评分、留存、连续学习天数按数值变化反馈。任务、倒计时和阶段完成提示局部更新，答题中不循环播放动画。 |
| 今日学习 | `views/DashboardView.tsx`、`components/today/`、`lib/today.ts`、`srs.py` | `priority_queue`、`panorama`、`exam_readiness`、`srs_optimize`、复习连胜。日常、15 分钟最小必胜包、3 分钟救急包、可进一步缩短预算。可查排序依据、间隔、容量、考前优先、顺延和考期外时长。 |
| 教学与练习 | `views/{TutorView,PracticeView}.tsx`、`components/{TutorOutline,TutorTranscript,PracticeControls,PracticeGrade,PracticeRadar,ClozeRecall}.tsx`、`lib/{studyFlow,useAttemptDraft,recallClock}.ts` | `lesson_start`、`tutor_state/reply/hint/reveal/next/followup`、`drill`、`practice_reveal`、`grade`、`review`。分步门控、变式、速通、辅助留痕、逐点评分、独立复测与挖空。 |
| 图谱与模考 | `views/{GraphView,MockExamView,VisionSolverView}.tsx`、`components/ExamSetup.tsx`、`mock_exam.py`、`service.py` | 薄弱链显示服务端汇总及路径证据。模考可选试卷和核分方式，默认本地文字核分，有计时、断点恢复、交卷和报告。照片转写单独授权。 |
| 查找与收录 | `components/{CommandPalette,QuickCapture,SourcePane}.tsx`、`lib/{api,types}.ts`、`capture.py`、`sprint.py`、`embeddings.py` | `Ctrl+K` 搜本课、跨课原文和命令，支持定位来源。`Ctrl+V` 在可收录的页面预览文字、PNG 或 JPEG，确认后入当前课程。输入框和闭卷模考保留原行为。 |
| 导入与设置 | `components/{SettingsDrawer,SearchAndImportModals}.tsx`、`components/preferences/`、`providers/__init__.py` | 本地规则导入、增量同步、分级、批量处理、扫描授权、封存试卷与答案分拆，展示识别统计。模型、角色与预算、连接及一般偏好分区管理。 |
| 课程与数据 | `views/LibraryView.tsx`、`lib/libraryState.ts`、`snapshots.py`、`time_machine.py` | `backup_health`、`snapshot_list/create/restore`、`course_rename/status/delete/trash/undo`、便携包与 ZIP。备份可重试，手动快照可创建、恢复和撤回。 |
| 口袋复习 | `components/MobilePocketShell.tsx`、`components/Pocket*`、`lib/offlinePwa.ts`、`mobile.py`、`web.py`、`web/public/sw.js`、`web/vite.config.ts` | 配对、课程目录、当日队列、T0、红牌、挖空与速查、离线草稿、滑动评分、待发撤销、幂等补交和异常记录导出。 |
| 品牌与发布 | `web/index.html`、`web/public/{theme.js,manifest.webmanifest,assets/}`、`web/package.json` 和两个锁文件、`cram_coach/static/` | 浏览器标题、安装名称、应用图标、欢迎页和可见产品名统一为 NaiWa Coach。同步两份 README、手册、接入指南及 `skills/cram-coach/SKILL.md`。移除 `.gitignore` 中对根目录接入指南的忽略，保留技能目录名、内部包路径、历史 API 契约和 QA 归档。 |

### 设计系统与依赖

- Alabaster 使用浅色中性纸面，Obsidian 使用深灰与薄荷色，Crystal 使用冷色表面，Parchment 使用暖调深色阅读面。Parchment 沿用 `warm` 存储值并兼容 `parchment`。首绘前应用主题。控件高度基准为舒适 40、紧凑 34 CSS px，触控优先区域增至至少 44 px。键盘使用可见焦点，支持跳转到正文、弹层内的 Tab 循环、Esc 返回和系统高对比设置。
- 桌面侧栏按可用宽度收窄，再切为菜单。回环地址下小于 768 px 默认显示口袋复习，允许回到桌面。局域网配对设备始终只进入口袋界面。工作台中可专注阅读，也可在次级面板按需展开排程原因与复习详情。
- 动效集中于短时位移、透明度和数值过渡。尊重系统减少动态效果和应用内开关。计时器与任务订阅隔离于整页渲染，响应完成或退出视图时清理。普通复习无需一直运转的绘制循环。
- **新增运行时及构建依赖均为 0**。复用仓库已锁定的 React、Motion 等，沿用现有组件和 CSS，桌面才加载 Motion 的全局配置。未引入外部代码仓库、受商业限制的组件、Konva、粒子效果或远程素材。浏览器验收和截图使用已有 Playwright 与 Chromium。

## 2. 关键行为与状态边界

### 从计划到判分

1. 包的分钟数服从服务端预算。只够起步时显示 `first_step_only`。拖动或键盘调整仅对本次同组任务生效，保护题和未完步骤的位置受限。`postponed_count` 与 `postponed_more` 区分明细上限和真实总数，顺延计划不改写 FSRS 的到期时间。
2. 用返回的 `question_id`、`concept_id` 或卡片 ID 直达实际任务。`review_queue` 可传 `focus_card_id` 定位对应课程的有效卡，`recall_target` 与 `choice_retest` 保留挖空目标和原始选项映射。按当题 `retest` 决定复测提示和洗牌。薄弱链使用服务端去重结果，避免把同一次失误重复相加。
3. 精讲按 `phase` 推进原理、设定、求解、变式和核分。仅在 `can_reveal_step` 允许时揭示本步。考前一天和当天以 `speedrun_available` 判断速通，提前查看后保留辅助标记。练习、复习或模考已落库时不重复上报 `t0_attempt`。冲刺排序不免除 T0 两次独立闭卷正确和至少四个实际小时的间隔。
4. 浏览器传递 IANA 时区。切到后台暂停作答计时。提交可带 `duration_ms` 和可选 `confidence`，不猜未填的把握程度。评分页并排呈现本人作答、参考答案和得分点，区分猜对、不确定及正式通过。分步文字草稿按课与会话状态匹配，照片和一次性授权不会跟着恢复。

### 必守的四条一致性边界

| 边界 | 实现与复验 |
| --- | --- |
| 空预测 | 预测缺失时显示破折号和设考期或积累记录提示，保留真实的零值。已练卡的当前留存、预计留存和以全部卡为分母的整套准备度分列，明确假设后续不再复习。校准偏差用百分点，正值为高估。拟合展示样本、验证和是否应用，只影响以后复习。 |
| 整库恢复 | 确认前说明将替换所有课程、学习记录和已入库媒体，清理相关未提交草稿。快照恢复与整库 ZIP 恢复都在写锁内先创建撤销点，成功后回传 `undo_snapshot_id`。页面关闭旧视图、丢弃旧任务回调、清除选课、课程缓存、草稿和旧题包，重新读取目录。撤回 ID 存入当前会话，可从恢复结果直接撤回。撤回数据库无法找回已清的浏览器草稿。 |
| 改名与回收 | 同步迁移当前选课、按课保存的本地键、会话草稿、IndexedDB 题包和待同步事件。同源其他标签页由 `BroadcastChannel` 通知。独立手机下次联网按 `scope_id` 核对。归档暂停学习写入，删除须完整输入课名，七天内可撤销。重名恢复拒绝覆盖。 |
| 模型与数据 | 自动发现只探测回环 Ollama，不下载模型。选用外部聊天、视觉、嵌入或 CLI 时展示可能发送的提问、片段、作答或图片。聊天设置不自动授权外部嵌入。命令面板本地检索传空 `embedding_destination`，外部请求须与运行时端点一致，换词或换范围重新确认。旧调用方省略该字段仍按既有配置执行。改端点不能沿用未重新绑定的密钥。 |

时间机器覆盖主机当天和前六个自然日，回收站从删除时计七天。二者相互独立。外部资料原件、凭证、配置和模型缓存不在整库恢复范围。不要自动重试返回 `409 jobs_active` 或 `423` 的写操作。应先结束冲突任务或考试，再检查页面状态。

### 导入、检索和本地收录

- `ingest/sync/index` 保留 `offline` 与 `recognize_scans` 选项。读取完成帧的 `scan_recognition`，区分待识别、缓存、识别和失败。拆卷传 `file_id` 与独立 `answer_file_id`。封存扫描卷需要显式允许识别。模考网页默认 `tier=local`、仅文字，恢复试卷后重新确认照片授权。
- `quick_capture` 接收 `course` 及 `text`、`answer`、`media_id` 的合法组合。图片只接受当前课已上传的媒体。正文进入本地 T1 虚拟资料页，选填答案产生「自测」题，答案不写入公开正文索引。按规范化内容与图片摘要去重，不把剪贴板当文件路径，不触发模型。
- 同一数据目录下的数据库、浏览器缓存、快照和导出包需按私人资料保管。离线流程使用本机资源。显式启用的外部模型、联网 CLI 和用户接入的 MCP 客户端仍有各自的数据边界。

## 3. 手机离线流程

1. 使用 `naiwa-coach serve --lan --cert chain.pem --key key.pem --port 8765` 和匹配访问地址、受手机信任的证书。通过桌面显示的六位 PIN 配对。手机通过 `/api/mobile/courses` 读取已授权课程目录，选课后等待应用和题包都显示就绪。保持协议、主机、端口和浏览器个人资料不变。
2. 构建期把版本号和资源清单写入 Service Worker。安装时完整缓存静态外壳，新版等旧页面退出后接管。API 响应、配对凭据、源资料和用户图片不进入 Cache Storage。只有目录请求的真实网络故障会转成离线信号，鉴权错误仍交给界面处理。
3. IndexedDB 单独保存当日题包、进度、草稿和待发事件。常规题进入 `daily_review`，T0 使用遮盖后的题面，避免与关联复习卡重复评分。手机先核对，再点按或左滑记未答出、右滑记答对。纵向滚动不提交评分。自评、挖空、精华和急救表都可在缓存可用时使用。
4. 评分在本地事务中推进进度，默认预留 10 秒再尝试自动发送，手动同步可提前发送。撤销和发送认领互斥，只有尚未发送的记录可撤销。`POST /api/mobile/sync-events` 按 `event_id` 去重，按 `occurred_at` 处理发生时间。网络中断或响应丢失沿用原 ID 重试。输入原文留在设备，补交仅发允许的标识、核对结果和计时等字段。
5. 课程改名保留身份。发生恢复、同名重建、课程缺失或旧记录身份不明时，先隔离待发事件，保留导出路径。避免旧评分进入新库。离线手机无法实时得知电脑新设的考试锁，联网后按目录和服务器校验处理。升级前先同步，遇到异常先导出，避免清理站点数据导致丢失。

普通局域网 HTTP 为明文，仅支持已打开页面临时断网续练。离线关闭再重开依赖可信安全上下文、完整静态缓存和浏览器仍保留站点数据。测试中的回环域具有安全上下文能力，真实手机仍需可信 HTTPS。

## 4. 截图对比与可读性自检

改动前在隔离的 Orbit 示例库中截取了 1440 × 960 桌面、390 × 844 手机的 Alabaster 与 Obsidian，以及精讲、练习、图谱、截图解题和模考。改造后在相同视口复查。旧版对照仅用于本地检查，公开文档只放新版示例。

| 观察位置 | 改造前 | 改造后 |
| --- | --- | --- |
| 桌面浅色与深色 | 顶部多组工具并排，学习区要在多张概览卡间找下一步。 | 导航和低频工具移入侧栏，首个操作直接开始当前计划。队列、可用时间和留存率在同一屏，顺延和拟合按需展开。 |
| 精讲与批改 | 目录、内容、动作与辅助信息抢占相同空间。 | 当前步骤、提示、答题区按阅读顺序排列。批改将本人作答与标答并置，分离得分、把握程度、原文及再练入口。 |
| 手机 | 示例课有三道常规任务，但默认的 T0 区为空。 | 默认能见三道今日任务。状态、进度、撤销保留在上端，核对和评分靠近拇指。测试纵向滚动、横滑和单击互不重复计分。 |

### 可复现的七张图片

使用 [截图脚本](../tests/capture_readme.py) 另起后端和新浏览器上下文，以 2 倍像素密度生成 WebP，再用浏览器解码核对尺寸。桌面平均用时与校准偏差来自向示例课写入的两条合成复习记录，时长为 124 秒和 146 秒。手机图在断网状态下拍摄。逐张检查无个人课程、系统路径、配对 PIN、密钥或浏览器地址栏。七图合计 1,178,770 字节。

| 图片 | 像素 | 核对重点 |
| --- | --- | --- |
| [今日学习](assets/shot-cockpit.webp) · [Today](assets/shot-today-en.webp) | 2880 × 1888 | 中英文、本次 15 分钟计划、留存与计时 |
| [Obsidian 救急包](assets/shot-obsidian.webp) | 2880 × 1984 | 3 分钟预算、两项顺延、日期和原因 |
| [Crystal 练习](assets/shot-practice.webp) | 2880 × 2080 | 实际答错的 0 分、选项映射、参考答案和解析 |
| [Parchment 精讲](assets/shot-tutor.webp) | 2880 × 2000 | 当前步骤、原题图、提示及辅助记录 |
| [离线选择](assets/shot-pocket.webp) · [核对与评分](assets/shot-pocket-review.webp) | 780 × 1688 | 手机浅深主题、待发数、选项和底部评分热区 |

### 对比度、布局和键盘

[多视口脚本](../tests/browser_surfaces.py) 在四套主题各检查 26 个状态，合计 104 个。桌面宽度分别使用 1440、1180、1024、900 px，另测平板 768 px 和手机 390、375、430、320 px。跨状态累计检查 7,974 个文字样本与 2,378 次控件布局，未触发对比度、页面横向溢出、可见按钮缺名或控件越界断言。

| 主题 | 文字样本 | 最低对比度 | 控件观察次数 |
| --- | ---: | ---: | ---: |
| Alabaster | 2,167 | 5.04∶1 | 594 |
| Obsidian | 2,191 | 5.98∶1 | 597 |
| Crystal | 1,811 | 5.05∶1 | 597 |
| Parchment | 1,805 | 5.91∶1 | 590 |

另一套主流程检查共 2,021 个文字样本，最低 4.85∶1。两套有重叠。脚本按浏览器计算的 sRGB 前景和逐层合成的纯色底计算，普通文字阈值 4.5∶1，大字 3∶1。禁用、隐藏、渐变底及无法可靠合成的透明容器不计入。配合截图、键盘和减少动态效果实测，尚未做完整的无障碍认证。

## 5. 工程验收

验证环境为 Windows、Python 3.12.3、Ruff 0.12.0、Node 24.15.0、Bun 1.4.4、Vite 6.4.6。浏览器脚本由独立的 Python 3.13 环境驱动 Chromium 156.0.8078.4，后端使用项目虚拟环境。正式构建的静态文件由 Python 本地服务提供，另单独启动 Vite 开发服务器与 Python 后端联调。

### 构建、测试与发布检查

| 命令或检查 | 实测 |
| --- | --- |
| `ruff check .`、`git diff --check` | 通过。另在隔离目录检查新增源码和文档的空白问题。 |
| `python -m pytest -q --tb=short` | 工作树和仅含待发布文件的独立副本各 567 项通过，均为 0 失败，分别为 302.13 秒与 303.80 秒。 |
| `web/` 下 `bun test` | 18 个文件、130 项通过、0 失败、1,723 次断言，1.59 秒。 |
| `web/` 下 `bun run build` | `tsc --noEmit` 和 Vite 生产构建通过，2,282 个模块，Vite 构建 10.06 秒。最后两次构建的 144 个文件逐一比对，内容一致。 |
| 资源完整性 | 68 个原样复制的公开资源与源文件相同。检查 114 个静态引用，未发现缺失。74 个构建生成的 JS 与 CSS 块均有引用且在离线清单内。离线外壳预缓存 103 个不同地址，原始文件共 2,971,953 字节。 |
| `python tests/audit_release.py` | 工作树扫描 611 个路径，干净副本扫描 574 个文件，均为 37 张应用 WebP、0 个问题。最大 JS 为 `katex-C5jXJg4s.js`，261,329 字节。 |
| Vite 开发联调 | 独立端口的 Vite 与 Python 服务，首页、救急包、直达练习、检索和切换口袋界面通过，0 个页面或控制台错误。 |
| 安装包 | 在隔离临时目录构建并解包 `naiwa_coach-5.0.0-py3-none-any.whl`，3,451,370 字节，共 218 项，其中 144 个静态文件与工作树相符。核对新旧命令均为 `cram_coach.cli:main`，运行示例、优先队列和空预测检查通过。 |
| 文档 | 六份文档的 77 处本地链接和图片引用全部有效。用 Markdown 解析器与本地样式在 Chromium 的 1032 和 390 px 宽度下检查，标题、表格、代码块和图片均可渲染，未访问远程站点。将 70 行以 `naiwa-coach` 开头的示例交给正式 CLI 参数解析器，解析通过。未批量执行文档中的写操作。 |

### Chromium 端到端检查

| 脚本 | 实测结果 |
| --- | --- |
| [browser_wave2.py](../tests/browser_wave2.py) | 日常、15、3 和自定义 1 分钟预算，受保护排序、考点直达与指定复习卡。覆盖空预测、设考期、拟合入口、两种密度、专注、图谱、文字与图片粘贴、搜索授权失效、闭卷刷新续考、窄屏、交卷和报告。改名、归档、删除、回收、整库恢复与撤回通过，核对另一个标签中的草稿和口袋状态。 |
| [browser_study.py](../tests/browser_study.py) · [browser_wave1.py](../tests/browser_wave1.py) | 两次提示后只揭本步、答案防剧透、原页、变式、考前速通、计时、时区、把握程度、练习续做、逐项评分、不确定撤销、键盘复习、挖空。未逐题拉取整批掌握度。 |
| [browser_settings.py](../tests/browser_settings.py) | 连接地址与密钥绑定、回环探测、扫描授权与统计、离线导入、追加和同步、封存卷与答案独立授权、学期预览和双课导入、课程 ZIP、便携包及整库 ZIP 撤销点。外部模型路径采用受控响应。 |
| [browser_pocket.py](../tests/browser_pocket.py) | PIN 配对、四主题、44 px 触控区、手势与撤销、断网冷启动、跨标签页、丢失首次确认再补交。3 个事件 ID 对应 3 条 SQLite 复习记录，重放仍去重，私有输入未出现在发送记录。另测红牌、挖空、精华、急救表、远端改名、恢复隔离、导出及考试锁。 |
| [browser_surfaces.py](../tests/browser_surfaces.py) | 104 个状态通过，含抽屉、快捷键、减少动态效果、平板与小屏。样本范围见上一节。 |

本轮浏览器验收未观察到页面异常、控制台错误、CSP 违规或意外外站请求。粘贴测试使用 Chromium 剪贴板事件，未读取系统剪贴板。正式功能走本机真实 HTTP 与 SQLite，服务商授权和失败分支使用可控替身或模拟断线。

### 性能与静止帧

- [bench_v5.py](../tests/bench_v5.py) 在首页、精讲、图谱各连续观察 3 秒，rAF 回调均为 0。欢迎页可见、移出视口、再次可见各观察 1.4 秒，均为 0。10 次滚轮事件内同步读取样式 0 次。主流程另有 18 个状态在反馈结束后各采样 1.1 秒，全部 0 次。口袋、练习和设置的静止断言也通过。
- 模考从 1:29:58 计至 1:29:54。切走后继续检查首页、精讲和图谱。四个主视图在各计时窗口内新增渲染均为 0，点击精讲提示时记录到 2 次更新。修正了原测量中预加载边界和视图共用回调时彼此覆盖上次记录的问题。对照实验中两者身份均未变化，旧计数仍由 8 增至 12，新计数保持 5，实际点击后增至 7。现按视图与组件类型记录，并有主动交互校验，静止阈值保持为零。
- 对比 `index.html` 中直接引用或 `modulepreload` 的 JS，改造前 8 个文件共 801,072 字节，改造后 5 个文件共 398,806 字节，减少约 50.2%。逐文件 gzip 最高压缩级别之和从 246,932 降至 120,486 字节。该口径不含后续动态加载与 Service Worker 安装。
- 另用空白 Chromium 上下文阻止 Service Worker，仅测页面自身请求。临时库打开后等首个队列或题卡出现，再等 1.3 秒，按 Resource Timing 的 `decodedBodySize` 汇总。桌面 15 个 JS 共 637,496 字节，手机 10 个 JS 共 477,542 字节。手机没有请求桌面工作台、Motion 或图谱分块。正常安装离线应用时，后台还会缓存完整分块。
- 桌面交替切换 3 与 15 分钟计划 20 次。以 DOM 点击触发为起点，检测到匹配分钟数和新队列为终点。中位 6.1 ms，p95 7.2 ms，最大 9.2 ms。此段 PerformanceObserver 未记录 50 ms 以上长任务。这个计时包含本地接口往返，不含下一帧呈现，不能推算所有真机帧率。

回环基准每类 50 次请求，包含客户端开销。单位为毫秒。

| 动作 | 中位 | p95 | 最大 |
| --- | ---: | ---: | ---: |
| `home_summary` | 1.15 | 1.45 | 1.62 |
| `overview` | 0.93 | 1.17 | 1.39 |
| `dashboard` | 0.96 | 1.15 | 1.37 |
| `tree` | 0.72 | 0.87 | 0.88 |
| `graph` | 0.86 | 1.04 | 1.06 |
| `lesson_start` | 2.86 | 3.35 | 3.39 |
| `ingest_preview` | 22.74 | 30.05 | 34.28 |

8 个客户端同时访问时，两组各成功 400 次。导航组每秒 914.4 次，p95 为 13.71 ms，p99 为 15.82 ms。Wave 1 读取组每秒 824.0 次，p95 为 16.19 ms，p99 为 17.38 ms。以上均为同机示例库结果。

## 6. 复现顺序

在已安装开发依赖的工作树执行。`bun run build` 会重新生成 `cram_coach/static/`。浏览器脚本自建临时库和随机端口，不需要连接已有学习服务。若 Playwright 与后端分属两个 Python 环境，用前者运行浏览器脚本，追加 `--python` 指向后端解释器。截图输出请选择独立的空目录。

```sh
ruff check .
python -m pytest -q --tb=short
cd web
bun test
bun run build
cd ..
python tests/audit_release.py
git diff --check
python tests/bench_v5.py --samples 50 --clients 8 --browser
python tests/browser_wave1.py
python tests/browser_wave2.py
python tests/browser_study.py
python tests/browser_settings.py
python tests/browser_pocket.py
python tests/browser_surfaces.py
python tests/capture_readme.py --output ./gallery
```

发布前要纳入所有新增源码、图标、测试、接入指南、文档图片及完整重建的静态目录，并移除被替代的旧哈希文件。工作树审计也会读取原索引中已删除的旧文件，所以统计数与干净副本不同。不要将临时库、旧图、调试日志或截图工作目录纳入发行包。

## 7. Wave 3 注意事项

1. **手写与图像遮挡**　本轮未引入 Konva。下一阶段把笔迹、撤销历史与图层绑定到稳定的课程身份、题目和媒体版本，区分草稿与评分事件。改名、整库恢复、同名重建、闭卷锁和离线积压都要覆盖。避免把答案层或草稿默认发给视觉服务。
2. **真机与离线升级**　继续用真实 Android、iOS 主屏应用及可信局域网证书验证软键盘、返回手势、后台回收、弱网重连、低存储和系统清理。保持 IndexedDB 迁移可重试，保留旧事件 ID，验证安装中断后旧壳可用。明文 HTTP 的临时续练和 HTTPS 的冷启动分别测试。
3. **隐私和正确性**　保留回环自动发现、显式外部目的地、封存试卷独立确认及密钥换址检查。本轮没有调用真实商业服务，也没有测复杂扫描卷的真实识别准确率。公式等价与开放题部分分仍需保留原页和人工核对入口。
4. **验证范围**　当前结论覆盖 Windows 本机和 Chromium。未运行托管 CI、其他操作系统、物理手机和 Windows EXE。建议补充屏幕阅读器、200% 文字缩放、超长题面与数万题课程的长会话数据。实际学习效果需在自愿、数据留本机的条件下比较等时复习后 24 小时及 7 天的独立答对率、红牌复发率与校准误差。工程验收不代表已取得长期学习效果优势。

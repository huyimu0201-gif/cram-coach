# NaiWa Coach

[English](README.md) · [使用手册](使用手册.md) · [智能体接入](AGENT_GUIDE.md) · [GitHub](https://github.com/huyimu0201-gif/NaiWa-coach) · [MIT 许可](LICENSE)

**打开课程，先做今天最值得做的一题。** NaiWa Coach 把自己的讲义、真题和错题整理成每天的学习计划。卡住时可以只看一步提示，答完再对照标答和原页。平时在电脑上精讲、练习和模考，通勤时用手机离线复习，回家再同步进度。

不需要注册账号。导入、全文检索、基础判分、排程和备份都能在本机完成。

![NaiWa Coach 浅色工作台，展示 Orbit 示例课的 15 分钟必胜包、考前留存率和作答耗时](docs/assets/shot-cockpit.webp)

## 先用示例课试一次

准备 Python 3.11 或更高版本和 Git，建议在虚拟环境中运行。安装包已包含网页、PDF、DOCX 和 PPTX 支持。

```sh
python -m pip install "git+https://github.com/huyimu0201-gif/NaiWa-coach.git"
naiwa-coach serve --demo
```

打开[本机工作台](http://127.0.0.1:8765)，选择 **Orbit → 15 分钟必胜包 → 开始练习**。`--demo` 只补齐缺少的示例课，保留已有同名课。需要独立体验时，给启动命令加 `--data-dir ./demo-library`，后续每次操作使用同一目录。

- 日常启动用 `naiwa-coach serve`。默认仅监听本机。端口被占用时加 `--port 0` 自动选取，`--no-open` 可以关闭自动打开浏览器。
- 已有源码可在仓库根目录运行 `python -m pip install .`。升级前另存一份学习库，再运行 `python -m pip install --upgrade "git+https://github.com/huyimu0201-gif/NaiWa-coach.git"`。
- 主命令为 **`naiwa-coach`**，保留 `cram-coach` 兼容别名。原有脚本仍可调用 `python -m cram_coach`。重新安装后两个命令都指向同一套程序。

## 从今天的第一题开始

| 想做什么 | 打开哪里 |
| --- | --- |
| 只有三分钟 | 在「今日学习」选 **3 分钟救急包**。整题放不下时只做第一步。展开「顺延」看剩余工作量、复测时间，以及哪些任务已排到考后。 |
| 安排一周的复习 | 填考试日期和每日可用时间，查看跨课分配与日历。计划结合考频、来源、题分、遗忘风险和重复失误排序。可在同一优先组内调整顺序。 |
| 想懂思路，又怕看到答案 | 在「分步精讲」先说直觉，再列条件、求解、做变式。提示只针对当前一步。考试前一天和当天可切速通，变式仍留给自己。 |
| 总是把猜对当作会了 | 在「刷题与复习」先标把握，再对照自己的作答、标答和原页。猜对、看过提示、开卷或提前揭晓都会影响独立回忆记录。 |
| 错题反复出现 | 从「知识图谱」查看薄弱前置、T0 红牌与记忆卡遗忘记录，沿关联路径回到原文。用速查表导出 A4 索引。 |
| 想完整演练一次考试 | 在「模拟考试」选择开卷或闭卷，计时、标记和续答。闭卷屏蔽学习辅助。交卷默认本地批改文字，照片转写和模型辅助需另行选择。 |

![Obsidian 深色工作台展示 3 分钟救急包与顺延原因](docs/assets/shot-obsidian.webp)

### 读懂自己的数据

**考前预计留存率**估算的是从现在到考试不再复习时，已练卡片还能记住多少。整套准备度还把未练卡计入分母。没有可用预测时显示「—」。和覆盖量放在一起看，才能判断该拓展新题还是回头巩固。

**校准偏差**等于作答前把握减去实际正确率。正值表示容易高估自己。结合平均用时与样本数，可以区分「会做但慢」和「答得很快却经常出错」。本机 FSRS 拟合只在训练和验证结果都有改善时启用，保留原评分。

**红牌清除**要求连续两次独立闭卷答对同一道 T0 原题，复测至少间隔 4 个实际小时。跨午夜或切换冲刺模式都不会缩短间隔。符合条件的选择题复测会重排选项，再映射回原标答判分。

| Parchment 分步精讲 | Crystal 作答核对 |
| --- | --- |
| [![只显示当前提示的分步精讲](docs/assets/shot-tutor.webp)](docs/assets/shot-tutor.webp) | [![周长题中自己的作答、参考答案与校准偏差](docs/assets/shot-practice.webp)](docs/assets/shot-practice.webp) |

## 导入讲义与真题

点击「导入」预览目录，检查遗漏、重复、加密或损坏的文件，再确认课程与优先级。真题和必考范围标为 T0，普通讲义标为 T1，补充阅读标为 T2。题卷和答案卷可以分别选择。封存试卷只有显式选择识别后才交给视觉模型。

```sh
naiwa-coach ingest_preview ./notes
naiwa-coach ingest ./notes -c Workshop --template stem_formula --mode closed
naiwa-coach issues -c Workshop
naiwa-coach sync -c Workshop
naiwa-coach search "面积" -c Workshop
naiwa-coach priority_queue -c Workshop --energy minimum --json
naiwa-coach cheatsheet -c Workshop --mode open --format html > study-sheet.html
```

理工公式可用 `stem_formula`，规则流程可用 `domain_anchor`。支持 PDF、DOCX、PPTX、Markdown、TXT、CSV、JSON。多目录可用 `ingest lectures exercises -c Workshop`。同步保留历史引用，对课内相同内容去重。`--verify-hash` 逐文件复核。默认跳过超过 50 MiB 的文件和不足 300 字符的短日志。

只导入有权处理的资料，资料目录与学习库分开。可参照 [Orbit 题库](cram_coach/demo/Orbit/questions.md) 编写 Markdown，原文旁还可以放配套的分页图片。

```md
## 第 8 页
锚点：面积 = 长 × 宽
题目：3 × 4 = ?
答案：12
解析：数三排，每排四个单位格。
```

临时遇到好题，在输入框外按 **Ctrl+V**，先预览文字或 PNG/JPEG，再确认收录到当前课程。填写参考答案可以同时生成自测题。剪贴板不会在后台被轮询。需要识图时单独选择「截图解题」。

## 在手机上离线刷题

<table>
<tr>
<td width="28%"><img src="docs/assets/shot-pocket.webp" width="260" alt="手机离线选择题，已有一条待同步"></td>
<td width="28%"><img src="docs/assets/shot-pocket-review.webp" width="260" alt="揭晓后对照标答，底部单手评分"></td>
<td valign="top">

1. 电脑运行 `naiwa-coach serve --lan`。在「手机配对」中查看地址和六位 PIN，手机连接同一可信网络后打开。
2. 选择课程，等今日题包保存完成。作答后揭晓，用下方按钮评分，或左滑记未答出、右滑记答对。尚未发送的记录可撤销。
3. 回到同一局域网，打开口袋复习并检查待同步数归零。重传用 `event_id` 去重，电脑只记一次。

</td>
</tr>
</table>

**离线关页后重新打开，需要可信 HTTPS。** 用 `naiwa-coach serve --lan --cert chain.pem --key key.pem` 启动。证书需受手机信任并匹配访问地址。固定协议、地址、端口和浏览器，联网打开一次并检查离线准备状态。普通局域网 HTTP 只能让已打开的页面在断网后继续使用，传输也未加密。

题包、作答和待传进度保存在设备浏览器中。同步传送核对结果、时间、把握和关联标识，输入的原文留在手机上。同步前请保留站点数据。整库恢复可能让待传进度失去对应关系，遇到隔离记录可先从手机导出留存。

## 学习库与隐私

- **存储位置**　新用户默认使用 `~/.naiwa-coach`。新目录还没有 `study.sqlite` 且原 `~/.cram-coach` 存在时沿用旧库。两边都有库时优先新库，可用 `--data-dir` 指定。SQLite、缓存、配置和课程导出未加密，请妥善保管。
- **课程与数据**　可以改名、归档或在删除后 7 天内撤销。时间机器保留主机当天及前六个自然日的快照。恢复整库会替换**所有课程**并清理旧草稿，完成后可一键撤回。先同步手机，另存异盘备份。
- **资料带走**　支持课程包、整库备份、Anki 牌组与 Obsidian 笔记库。导入时先检查是单课还是整库。备份不包含模型配置和缓存。
- **判分边界**　主观题按要点比对，可能漏掉同义改写、复杂否定或部分正确。遇到争议请回看原页，核验生成的解释和变式。留存率无法替代考试成绩。

### 选择模型与检索方式

基础学习可保持离线。在「设置 → 模型与隐私」查看角色和数据去向，在「连接」中配置服务。`naiwa-coach doctor` 可以检查本机命令。主动测试连接可能访问选定服务。

| 选择 | 数据去向 |
| --- | --- |
| 全文检索、本地判分、FSRS 拟合 | 在本机完成，无需外部模型。 |
| 自动发现本机 Ollama | 仅探测回环地址上的已安装模型，不会自动下载。 |
| 兼容 API | 显式填写端点、模型和所需密钥。密钥与端点绑定。启用的任务可能发送提问、作答、课程片段或所选图片。 |
| 本机 CLI | 终端程序可能把内容转发到登录的服务。使用可信程序，核对账号和权限。 |
| 外部嵌入服务 | 需单独指定嵌入模型。搜索面板每次单独授权，查询词、范围或地址改变后失效。外部检索可能涉及课程片段。只用全文检索可关闭嵌入。 |

只在自己的可信设备上使用工作台。避免将桌面接口暴露到公网。`NAIWA_COACH_*` 环境变量按字段优先于兼容的 `CRAM_COACH_*`。

## 快捷键与外观

**Ctrl+K** 搜索课程、原页或命令，输入 `> ` 只查命令。**Alt+1–6** 切换主视图，**Esc** 关闭当前层，支持的输入框用 **Ctrl+Enter** 提交。刷题时用空格推进或翻面，揭晓后按 **0–5** 自评。「外观与偏好」可切换四套主题、舒适或紧凑密度、提示音和动效。

## 接入智能体与本地开发

通过 `naiwa-coach mcp` 启动本地 stdio 服务。[智能体指南](AGENT_GUIDE.md) 提供门控、排程和写入示例，[配套技能](skills/cram-coach/SKILL.md) 沿用原目录。

```json
{"mcpServers":{"naiwa-coach":{"command":"naiwa-coach","args":["mcp"]}}}
```

在仓库根目录安装开发依赖，重新构建随 Python 包分发的静态资源，运行验收。

```sh
python -m pip install -e ".[dev]"
cd web
bun install --frozen-lockfile
bun test
bun run build
cd ..
ruff check .
python -m pytest -q
python tests/audit_release.py
```

在装有 Playwright 和 Chromium 的环境中运行 `python tests/browser_wave2.py`、`python tests/browser_pocket.py`，不同后端解释器可用 `--python` 指定。`python tests/capture_readme.py --output ./gallery` 使用临时学习库和内置示例课生成 2 倍分辨率截图。接口与实测记录见 [Wave 1](docs/WAVE1_HANDOFF.md) 和 [Wave 2](docs/WAVE2_HANDOFF.md)。

## 致谢

视觉参考包括 [Obsidian Prism](https://github.com/RMvdesi/obsidian-prism)、[Codex Prism](https://github.com/XiGuaOhh/codex-prism) 与 [Transitions.dev](https://transitions.dev/)。四套配色、界面层级与动效均独立实现。

[ZhehanLiu0916](https://github.com/ZhehanLiu0916/final-exam-review-skill) 提供学情摸底、精讲、微测和分阶段时间表的设计参考。[asukaneko](https://github.com/asukaneko/university-final-review-skill)（MIT）启发了跨学科讲解、考频分级与主动回忆。[Fy1ng](https://github.com/Fy1ng/FinalExam-Reviewer-SKILL) 仅参考先修排序、完整性检查与置信度分级的抽象思路。三者均未复制源码、模板或提示词。离线公式使用 [KaTeX](https://katex.org/) 0.19.1（[MIT 许可](cram_coach/static/vendor/katex/LICENSE)）。

教学设计借鉴 [ZeKaiNie/universal-examprep-skill](https://github.com/ZeKaiNie/universal-examprep-skill)（MIT），引导式学习与配置交互参考 [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor)（Apache-2.0）。前端参考与署名见 [NOTICE](NOTICE)。本项目使用 [MIT](LICENSE) 许可。

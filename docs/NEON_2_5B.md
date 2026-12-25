# Neon 接入速查表

模块位于 `web/src/lib/`。React 组件在 `WorkspaceProvider` 下使用 `const { study } = useWorkspace()`，仅在显示数据的叶子组件调用 `useStore(study.redCards)`。下表中的 `course` 是课程名。

| 模块 | 导出及调用 |
| --- | --- |
| workspaceStore | `await study.refreshTiers(course)` → `await study.setFileTier(course, fileId, 'T0')`，失败自动回滚。用 `study.ingestPreview(path)` 获取预测分层。 |
| workspaceStore | `study.setCram24h(true)` → `await study.refreshMastery(course)`。严格通关读 `mastered`，当前模式读 `green` 和 `pass_rate`。红牌总数读 `red_card`，推荐最多 100 条。 |
| api | `studyApi.home({ minutes: 60 })`、`studyApi.dashboard(course)`、`studyApi.weakChains(course)`、`studyApi.searchEvidence(course, query)`、`startDoctorJob({ onDone })`。 |
| api | `study.filters.set({ only_mistakes: true, min_stars: 2 })` 后用 `studyApi.next(course, study.drillOptions())`。同一组参数可传给 `practice(course, id, options)` 和 `reviewQueue(course, options)`。 |
| api | `downloadExamKit(course)`、`downloadCoursePackage(course)`、`importCoursePackage(course, file)`。默认不替换同名课程。透镜使用 `studyApi.exportLenses(id)` 与 `studyApi.importLenses(bundle)`。 |
| api | `const ctl = new AbortController()`，`const job = attachJobStream(jobId, { onStatus, onDelta, onDone, onError }, { course, signal: ctl.signal })`。断线轮询同一任务。`ctl.abort()` 取消任务，`job.close()` 仅停止监听。新任务用 `startModelJob(task, params, callbacks, options)`。 |
| queryCache | `prefetchRouteData('tutor', course)` 预热模块和只读数据。受保护数据回放前校验闭卷锁。`new QueryCache().peek(key)` 同步读取自有缓存。写后可用 `clearStudyCache(course)` 清理 API 缓存。 |
| queryCache | `await optimisticUpdate('favorite', store, prev => !prev, save)`。复用稳定的 `createStore(false)`，更新函数须纯，保存失败须抛错。支持 `file-tier / mistake / stars / favorite / fsrs / todo`。 |
| renderCache | `const read = createRenderCache<string>(128)`，`read.read(source, () => parse(source))`。每条流独立创建 `const split = createBlockStream()`，传累计全文给 `split(fullText)`，仅重算 `tail`。 |
| antiFakeMastery | `const test = prepareRetest(options, recommendation)`。展示 `test.options`，提交 `test.toOriginal(input)`，回显 `test.toDisplay(answer)`。保留同一题的映射。含相对指代或格式不明的选项保持原序，手写图片须写选项内容。 |
| antiFakeMastery | `scoreChecklist(splitScoringPoints(reference), checkedIds, 10)` 返回分数、`perfect`、`missedCore`、`redCard`。编号从 0 开始，文本不足三点时不补造内容。仅独立闭卷自测使用 `study.attempt(course, { qid, correct, closed_book: true })`。已由 grade、review 或模考记录的结果禁止重复提交。 |
| codeHighlight | `highlightCode(source, 'sql', [2])` 返回行号、可疑行标记和文本 token。 |
| focusAudio | 用户手势内 `const audio = createFocusAudio()`，`await audio.play('rain')`，结束调用 `audio.stop()`。支持 `brown`、`soft`。`focusTimer.start(25)` 或 `start(50)`，订阅 `focusTimer.store`。 |
| shortcuts | `const unbind = bindShortcuts({ 'Mod+K': open })`，卸载调用 `unbind()`。Alt+1–6 切页，Mod+K 或 Mod+/ 打开命令面板，Esc 关闭顶层浮窗。闪卡空格翻面，1–4 直接评同名等级，模考用方括号切题。 |
| friendlyErrors | `const { message, actionId } = friendlyError(error)`。 |
| clozeEngine | `const deck = buildClozeDeck(cards, 'stem_formula', 20)`。显示 `fragments`，闭卷提交后用 `scoreCloze(item, responses)` 核分。 |

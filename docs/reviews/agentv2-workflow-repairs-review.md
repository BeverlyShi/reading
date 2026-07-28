# Review: worktree-agentv2-workflow-repairs

f2a7530...HEAD（6 commits）· 32 files, +1678/-456 · 2026-07-28 · sonnet, 单会话定向精读（未并行分派子 agent）

对照文档：`docs/agentV2-问题修复计划.md`（P0/P1/P2/P3 逐项方案与验收标准）

## 审查方式说明

本次 diff 规模（32 files / +1678-456）已越过常规「暂停确认批次」阈值，但鉴于：
1. 调用方已完成侦察并给出逐提交拆解、具体怀疑点与输出路径，本质上是已定好范围的单批审查；
2. appEntry.ts 被六个提交中的四个连续改动，`resume`/`summary`/`terminal` 三条链路相互依赖，人为切分成多批会直接破坏「整体读一遍找缝合处矛盾」这个审查目标本身要求的连续性；

审查采用**直接精读 + 交叉验证**，未做常规的「四路子 agent 并行派发」。所有下述发现均由本人逐文件通读源码、手工推导数据流后确认，多数附带对现有测试的检查以确认「测试是否真的堵住了这个洞」。测试/文档类文件（约 965 + 219 行）以行为核对为主，未逐行精读。

## 发现

### 1. `appResume.ts` 缺少 appEntry 同款的「终态事件缺失」兜底，续跑队列可整体挂死 `BLOCKER`

**位置**：`src/services/agentV2/appResume.ts:135-229`（对照 `src/services/agentV2/appEntry.ts:437-455`）

**问题**：`workflowMachine.ts` 的 `failing`/`cancelling` 状态若在 `persistTerminal` invoke 内命中残余错误路径——`terminalActor.ts:23` 的 `services.repository.loadTask(input.taskId)` 抛错（发生在 `saveTerminalState` 之前，函数直接 throw，不会走到任何 `emitRuntimeEvent`）——状态机仍会经 `onError` 落到 `failed`/`cancelled` 终态，但**没有任何 `AgentRuntimeEvent` 被发出**。`appEntry.ts:441-455` 为此专门加了 `controller.subscribe` + `setTimeout` 兜底（P0-2 批次的产物），确保这种情况下 Promise 仍会 resolve。

`appResume.ts` 的 `resumeOneTask`（135-229 行）只注册了 `terminalSink`（靠事件驱动 `deliverFinal`/`persistThenSettle`），**没有实现等价的 subscribe 兜底**。一旦某个被恢复的任务命中上述残余错误路径，`terminalSink.emit` 永远不会被调用，`settle()` 永远不会执行，`await terminalPromise`（第 228 行）将永久挂起。

**后果**：`resumeUnfinishedAgentTasks` 对 `listUnfinishedTasks()` 返回的任务是**串行 `for...of` + `await resumeOneTask(...)`**（appResume.ts:85-99）。只要其中一个任务命中这条残余错误路径，该 `await` 永久不 resolve，**队列中排在它后面的所有未终结任务与挂起决策卡都不会被处理**——不报错、不超时、静默卡死，且 `App.tsx` 里是 `void resumeUnfinishedAgentTasks()`（fire-and-forget），没有任何上层能感知或重试；只有下次应用重启（`hasResumed` 重置）才会重新尝试，届时同一批任务再次按相同顺序卡在同一点。

**建议**：`resumeOneTask` 需要与 `appEntry.ts` 相同的 `controller.subscribe` + `setTimeout` 兜底；或至少给单任务恢复加超时保护，避免一个任务拖死整个恢复批次。

---

### 2. 滚动摘要「增量 vs 重建」判据用错范围，长会话下增量路径实质不可达 `BLOCKER`

**位置**：`src/services/agentV2/summary/maintenance.ts:65-104`（新文件，P1-6 接线核心）

**问题**：`runMaintenance` 的判断顺序是：
```
80: if (existing && isSummaryStale(existing, olderTurns)) { ...rebuild... }
96-103: 否则才计算 evictedTurns（排除 existing.coveredThroughMessageId 之前的部分）→ 增量 update
```
`isSummaryStale(existing, olderTurns)` 的语义（见 `summarizer.ts:39-41`、`computeSourceHash` 头注释）是「拿当前传入的 `coveredTurns` 重新算哈希，跟摘要落库时的 `sourceHash` 比对，不等即视为内容被编辑/删除」。但这里传入的 `olderTurns` 是**本次调用时刻**「不在逐字保留窗口内」的全部消息——随着会话继续，`trimRecentTurns` 保留窗口（`TOKEN_BUDGET.recentMax=2000` token，近似固定条数）向前滑动，`olderTurns` 会持续纳入新被挤出窗口的消息，**在没有任何编辑/删除的正常情况下，这个集合本身就会随会话增长而变化**。

结果：只要摘要创建后会话再往下走几轮（新消息被挤出保留窗口），下一次 `maintainRollingSummary` 调用时 `olderTurns` 已经比上次多出若干条，`computeSourceHash(olderTurns)` 必然与落库的 `sourceHash` 不同 → `isSummaryStale` 恒为 `true` → 走 80-94 行的**重建**分支，而不是 96-120 行本该走的**增量**分支。而 `rebuildRollingSummary`（summarizer.ts:126-138）以 `prev: null` 调用 `updateRollingSummary`——**旧摘要的全部累积状态（userProvidedContext/constraints/decisions/referents/priorAnswers/openThreads/corrections）被整体丢弃**，只从这次 `loadRecentTurns(conversationId, 60)`（`MAINTENANCE_LOAD_LIMIT=60`）加载到的窗口内重新生成。

**后果**：对任何持续增长的长会话，「增量打补丁」路径实质上永远走不到（只有摘要刚创建、会话恰好不再增长的一次性场景能碰上），每次维护都退化成「用最近 60 条消息重建」，超出这个窗口、原本已经被之前摘要正确归纳进 `referents`/`priorAnswers` 的更早内容会在下一次触发时被**永久丢弃**——这恰恰是 P1-6「激活长期记忆与远距离召回」要解决的问题本身，被这处判据错误反向抵消。

**验证**：`summaryMaintenance.test.ts` 只覆盖了「无既有摘要→增量」「既有摘要+人为篡改已覆盖消息内容→重建」两种场景，缺少「既有摘要 + 会话自然继续增长（无编辑）→ 应该走增量」这一测试，这个回归没有被任何测试挡住。

**建议**：`isSummaryStale` 的比对范围应限定为 `existing.coveredThroughMessageId` 之前已覆盖的那部分（即 96-103 行 `idx` 切分之前先算出来，两处共用同一个切分结果），而不是当前的全量 `olderTurns`。

---

### 3. P0-2 的「终态事件缺失兜底」路径未落记忆，重现 P1-4 已修复过的悬空对话 `MAJOR`

**位置**：`src/services/agentV2/appEntry.ts:437-455`（P0-2/857dd3a 引入）vs `appEntry.ts:341-356`（P1-4/17b8faf 引入的 `persistThenSettle`）

**问题**：正常路径下 `task_blocked`/`task_failed`/`task_cancelled` 三个事件都经 `persistThenSettle`（347-356 行）先 `saveAgentTurn` 落一条 assistant 终态说明、再 `settle`，这是 P1-4 专门修的「终态非 completed/partial 时记忆分叉」。但 P0-2 引入的 `setTimeout` 兜底（当终态事件本身缺失时触发，443-454 行）：
```js
if (state === 'failed') {
  settle(() => callbacks.onError(new Error('任务已失败（终态事件缺失）')));
} else {
  settle(() => callbacks.onDone(CANCELLED_MESSAGE));
}
```
直接 `settle`，**没有调用 `saveAgentTurn`**。这条兜底路径是在 P1-4 之前（857dd3a 早于 17b8faf）就写好的，P1-4 落地时只改了正常事件路径，没有回头把这条兜底也接上 `persistThenSettle` 的语义。

**后果**：当这条兜底真正触发时（即发现 1 描述的残余错误场景），用户在 UI 上会看到「任务已失败」/「本次任务已取消」，但 `agent_messages` 里这轮对话没有任何 assistant 记录——下一轮 probe 看到的是「用户问了、无人应答」的悬空对话，正是 P1-4 的验收标准明确要防止的现象，在这条相对生僻但确实存在的兜底路径上原样复现。

**建议**：把 443-454 行也改成调用与 `persistThenSettle` 等价的「先落一条说明文案再 settle」，两条兜底路径应共用同一落库口径。

---

### 4. `agentDecisionStore` 单卡位被恢复编排与新消息静默互相顶掉 `MAJOR`

**位置**：`src/services/agentV2/appResume.ts:220-227`、`src/services/agentV2/appEntry.ts:436`、`src/stores/agentDecisionStore.ts:57`

**问题**：`agentDecisionStore` 是全局单例，`bind()` 无条件执行 `set({ controller, pending: null, ... })`（agentDecisionStore.ts:57）。存在两条会互相踩踏的路径：

- **多个恢复任务同时需要决策卡**：`resumeUnfinishedAgentTasks` 对 `awaiting_clarification`/`awaiting_restricted` 任务是「bind → present → 立即 return，不等待」（appResume.ts:220-227），紧接着 for 循环处理下一个任务。若前后两个任务都停在待决策状态，第二个任务的 `bind()` 会把第一个任务的 `pending`/`controller` 直接清空，`present()` 再盖上第二个任务的卡片——**第一个任务的决策卡在本次会话里彻底不可见**，其 controller 引用也从 store 里丢失（任务本身仍在后台等待，未被取消，只是用户再也够不着它，需等下次应用重启重新被扫描到）。
- **恢复进行中用户发新消息**：`App.tsx:78` 是 `void resumeUnfinishedAgentTasks()`，不阻塞 UI；用户完全可能在恢复扫描/续跑仍在进行时就打开某本书发问。`sendMessageV2`（appEntry.ts:436）的 `decisionStore.bind(controller)` 在 `startAgentTask` 后立即无条件调用，同样会顶掉此刻正显示着的、来自某个恢复任务的决策卡。

**后果**：两种场景都不会报错，用户体验是「决策卡莫名消失」，且没有任何日志/提示——被顶掉的任务会一直停在 `awaiting_*` 状态直到下次应用重启的恢复扫描重新捞到它。

**建议**：至少需要一个轻量的等待队列（同一时刻只处理一个待决策任务，其余排队展示），或者在 `bind()` 顶掉「非当前」pending 前给出提示/日志，避免静默丢失。

---

### 5. P0-1 新增的「已知未接线能力」小节被本分支自己的后续提交打脸 `MAJOR`

**位置**：`docs/architecture/agent-v2.md:132-141`

**问题**：commit `857dd3a`（P0-1，本批第一个提交）新增「已知未接线能力（2026-07-28 核实）」小节，如实记录当时状态：
- 第 136 行：「`resumeAgentTask` 仅测试调用，无启动恢复编排」
- 第 137 行：「滚动摘要 summary/ 模块生产零调用」

但本分支后续提交 `88b6caa`（P1-6，摘要接线）和 `58f92d4`（P2-7，恢复编排）恰好就是把这两件事接上生产的提交——这两条现在已经是**假话**：`appResume.ts` + `App.tsx:78` 已经在生产接了 `resumeAgentTask`（经 `resumeUnfinishedAgentTasks`）；`appEntry.ts:224-232` 的 `triggerSummaryMaintenance` 也已经在生产接了 `maintainRollingSummary`。第三条（`answer_stream` 无发射方）仍然属实，未受影响。

**后果**：这正是 P0-1 本身要修复的失效模式——「带假前提的地图会污染后续所有会话的判断」——在同一个分支内部原地复现：六个提交里没有一个回头去更新/删掉这两条已经不成立的记录。下一个读这份文档的会话会得到关于 P2/P1-6 现状的错误结论。

**建议**：删除或改写第 136/137 行，只保留第 138 行（`answer_stream`），并在小节标题的核实日期上体现最终状态（当前日期仍标 2026-07-28，但内容对应的是提交 857dd3a 时刻的状态，不是 HEAD 状态）。

---

### 6. P0-2 验收标准要求的两类测试，只落地了一半 `MAJOR`

**位置**：`src/services/agentV2/__tests__/terminalActor.test.ts`、`src/services/agentV2/__tests__/appEntryTerminalPersistence.test.ts`

**问题**：`docs/agentV2-问题修复计划.md:30` 对 P0-2 的验收标准明确写了两点：「桩仓库 `saveTerminalState` 抛错时……」与「`loadTerminalState` 抛错同理」。当前测试只覆盖了前者：
- `terminalActor.test.ts` 只桩了 `saveTerminalState` 抛错（对应 workflowMachine 的 `failing`/`cancelling` 状态发终态事件的兜底）；
- `appEntryTerminalPersistence.test.ts` 只验证「正常事件到达后」assistant turn 落库（对应问题 4），压根没有触发过 `deliverFinal` 内部 `loadTerminalState`/`loadOperation` 抛错的分支；
- 更关键的是，appEntry.ts 里真正对应「事件根本没到达」这条防线的 `controller.subscribe` + `setTimeout` 兜底（437-455 行），全仓库搜不到任何测试触发过它。

**后果**：发现 3（兜底路径未落记忆）这类缺陷之所以能潜入，直接原因就是这条代码路径从未被任何测试执行过——验收标准写了要测，实现时漏了。

**建议**：至少补一条测试：`controller.subscribe` 收到 `failed`/`cancelled` 但从未收到对应 `AgentRuntimeEvent`（模拟 `loadTask` 在 persistTerminal 内抛错的场景），断言 Promise 最终 resolve 且落一条 assistant 说明。

---

### 7. `saveMessage` 的整会话 stale 标记范围过宽，「重新回答」会连带关闭本轮摘要注入 `MINOR`（预置行为，非本次改动，但本次接线后果已激活）

**位置**：`src/services/agentV2/persistence/conversationStore.ts:41-67`（本文件未被本次 diff 改动）+ `src/services/agentV2/context/probeContext.ts:118`（`isSummaryUsable` 要求 `status==='current'`）

**问题**：`saveMessage` 只要撞到已存在的消息 id（`existing.length > 0`），无论内容是否真的变化、无论这条消息是否曾经被摘要覆盖过，都会把该会话**全部**摘要标记为 `stale`（61-64 行）。`useChatStream.ts` 的「重新回答」路径会用同一个 `userMessageId` 幂等重写一遍完全相同内容的 user 消息（appEntry.ts:433），这本质是空操作，却仍会触发这次全局 stale 标记。

**后果**：`isSummaryUsable`（probeContext.ts:118）要求 `status === 'current'` 才会把摘要注入 probe payload、启用远距离召回；结合发现 2（增量路径不可达 → 每次维护都重建），「重新回答」造成的这次 stale 标记短期内不会被下一次维护及时纠正为 `current`（除非恰好触发了一次成功的 rebuild）。计划文档 P3-9 明确把这处标记为「P1-6 落地后即有意义，无需改动」——但从这次实际接线的行为看，这个假设站不住：它的触发范围（任意 id 撞库覆盖，而非「被摘要覆盖的历史消息被编辑」）比设计意图宽得多。

**建议**：`saveMessage` 的 stale 标记应该只在被覆盖的消息 id 确实落在某个摘要的覆盖范围内（如 id 对应的 `createdAt` 早于等于 `coveredThroughMessageId` 对应的时间）时才触发；至少应重新评估 P3-9 里「无需改动」的结论。

## 验收对照（P0-P3）

- P0-1（文档修复）：内容与代码基本对得上（状态机图、接线状态描述准确），但**过程性副作用未清理**——见发现 5。
- P0-2（终态挂起兜底）：`workflowMachine.ts` 的 `failing`/`cancelling` onError、`terminalActor.ts` 的落库失败降级、`appEntry.ts` 的 `deliverFinal` try/catch 均已按方案实现；**但 appEntry 的 setTimeout 兜底遗漏落记忆（发现 3），且验收要求的测试未完整覆盖（发现 6），appResume.ts 未同步这条兜底（发现 1，且严重级别更高——appEntry 至少 UI 会 resolve，appResume 是整批队列挂死）**。
- P1-3/4/5（记忆写入面三修）：`userMessageId` 过滤、`turnIds` 复用/upsert、旧任务兼容均已正确实现（`probeContextLoader.ts` 对缺省字段的兼容处理正确，`saveMessage` upsert 语义符合预期），未发现问题。
- P1-6（摘要接线）：接线点、fire-and-forget、in-flight 去重均按方案落地；但**核心的增量/重建判据存在方向性错误（发现 2，blocker），且与预置的 stale 标记机制交互后果比计划文档预估的更差（发现 7）**。
- P2-7（断点恢复编排）：72h 过期、单任务失败隔离、bind-before-present 顺序均正确；但**遗漏终态事件缺失兜底（发现 1，blocker）、多任务/新消息与决策卡单卡位的冲突未处理（发现 4）**。
- P3-8（真流式）：未承诺范围内改动，未见相关代码变化，符合方案「不在本计划内承诺」的表述。
- P3-9（死代码清理 + 元数据对齐）：`hasBlockingIssue`/`codeValidation.ts`/`AnswerValidation`/`passedValidation`/`failedValidation` 均确认无引用方，清理彻底；`answerActorsV2.ts` 的 `finalizeAnswer`/`fallbackAnswerV2` attempt 元数据已按方案改为 `probeAttempt`，与 id 后缀一致。摘要 stale 标记「无需改动」的结论存疑，见发现 7。

## 未发现问题的角度

- **记忆写入面（P1-3/4/5）核心正确性**：`buildFrozenTask`/`persistThenSettle`/`useChatStream.ts` 的 turnIds 生成与复用、`probeContextLoader.ts` 的 userMessageId 过滤，逐行核对未发现逻辑缺陷；旧任务（无 `userMessageId`）恢复重放路径的兼容性处理正确。
- **死代码清理完整性**：全仓 grep 确认 `hasBlockingIssue`/`answer/codeValidation.ts` 全部导出、`protocol/answer.ts` 的 `AnswerValidation`、`testing/fixtures.ts` 的 `passedValidation`/`failedValidation` 均无遗留引用方。
- **schema 版本兼容**：`AGENT_V2_SCHEMA_VERSION` 未因新增 `userMessageId` 可选字段而 bump，`taskStore.ts` 的 `rowToTask` 对旧数据的降级逻辑不受影响，符合「可选字段新增不需要迁移」的预期。

## 总结

Blocker 2 处（appResume 缺失终态兜底可致整批恢复队列挂死；滚动摘要增量判据方向性错误导致长期记忆持续被重建丢弃），Major 4 处（P0-2 兜底路径未落记忆的回归、decisionStore 单卡位冲突、P0-1 文档被本分支自己的后续提交打脸、P0-2 验收测试未完整覆盖），Minor 1 处（saveMessage stale 标记范围过宽，P3-9 结论存疑）。P1-3/4/5 记忆写入面三修与 P3-9 死代码清理这两块实现质量扎实，未发现问题；P1-6 摘要接线与 P2-7 恢复编排两块**方案本身合理但实现存在会直接抵消预期收益的缺陷**，建议在合并前修复发现 1、2，其余可作为后续小修跟进。

---

## 复审 fd85849

`git show fd85849`（12 files, +617/-46）针对上述 7 条发现的修复轮。逐条判定如下；判定前均已对照当前 HEAD 源码重新精读，并跑过受影响测试（`vitest run` 相关 6 个文件 41/41 通过，全量 `agentV2` 目录 484/484 通过）与 `tsc --noEmit`（无新增类型错误）。

### 逐条判定

**发现 1（appResume 缺失终态事件缺失兜底）—— `FIXED`**

新增 `terminalFallback.ts` 把 `controller.subscribe` + `setTimeout` 兜底抽成 `attachTerminalFallback(controller, handlers)` 共用实现，`appResume.ts:249-253` 在“非 awaiting、进入串行等待终态”分支接入。`appResume.test.ts` 新增的 `LoadTaskThrowsInPersistTerminalRepository` 用例是**真实端到端**验证：真实 `workflowMachine`/真实 `resumeAgentTask`/真实 `persistTerminalState`，第二次 `loadTask` 命中残余错误路径抛错、事件从未发出，断言 `resumeOneTask` 仍靠兜底 resolve、`nextTask` 不被拖死（`result` 为 `{resumed:2, expired:0, failed:0}`，`answerDirect` 确实为 `nextTask` 调用过一次）。这是我上一轮点名要求的确切场景，测试质量达标。

**发现 2（`isSummaryStale` 判据范围错误，增量路径不可达）—— `FIXED`**

`maintenance.ts:86-99` 改为先用 `existing.coveredThroughMessageId` 把 `olderTurns` 切成「已覆盖段 `coveredSegment`」与「新移出段 `evictedTurns`」，`isSummaryStale` 只拿 `coveredSegment` 比对（101 行），不再拿会随会话增长而持续变化的全量 `olderTurns`。手工推导两轮维护的数值流验证：第二轮 `coveredSegment` 恰好等于第一轮落库时用于算 `sourceHash` 的那份 `olderTurns`（内容未变 → hash 相同 → 不 stale），增量分支正确触发，`evictedTurns` 只含新增部分。新增回归测试「既有摘要 + 会话自然增长（无编辑）→ 增量路径」直接断言 `prev` 非 null、`evictedTurns.length === olderGrown.length - olderTurns.length`，测试本身能在旧代码上失败（旧逻辑下这个场景会被判 stale 走重建、`prev` 会是 `null`）——是有效回归用例，非同义反复。

Off-by-one 检查：`idx = olderTurns.findIndex(coveredThroughMessageId)`，`coveredSegment = slice(0, idx+1)`（含该消息本身，正确——它是「已覆盖到」的边界，含义是闭区间）、`evictedTurns = slice(idx+1)`（不重不漏）。`idx < 0`（`coveredThroughMessageId` 已滑出本次 60 条加载窗口）时的选择是保守方向：`coveredSegment` 留空 → 因 `coveredSegment.length > 0` 的守卫而跳过 stale 判断（不重建），`evictedTurns` 退化为全量 `olderTurns`（可能把已覆盖过的部分重新喂给生成器，浪费一点 token，但 `applySummaryPatch` 各数组字段都做了去重 upsert，不会因此损坏摘要状态）——是「精度 vs 安全」的合理取舍，且原有 stale-重建测试（篡改已覆盖消息内容）核对过仍然通过，未被这次改动破坏。

**发现 3（P0-2 兜底路径未落记忆）—— `FIXED`**

已随发现 1/6 的 `terminalFallback.ts` 统一实现一并解决：`appEntry.ts:448-455` 的 `onFailed`/`onCancelled` 均改为调用 `persistThenSettle(...)`（先落一条同口径的 assistant 说明再 settle），不再是裸 `settle(...)`；`appResume.ts:251-252` 同理接入本文件自己的 `persistThenSettle`（局部版本，签名少一个 UI 回调参数，但同样先落库再 settle）。`appEntryTerminalFallback.test.ts` 与 `appResume.test.ts` 的新增用例都断言了「落库文案 === 兜底交付文案」，覆盖到位。

**发现 4（decisionStore 单卡位клобber）—— `PARTIAL`**

`appResume.ts` 侧：新增 `decisionPresented` 标志 + `resumeOneTask` 第四参数 `allowPresentDecision`，本轮恢复扫描内多个 `awaiting_*` 任务只有第一个会 `bind`+`present`，其余保持后台运行、不碰 decisionStore（新增测试验证 taskB 仍在 `awaiting_clarification`、未被取消、只是没弹卡）——**这个子场景（同一次恢复扫描内的相互顶卡）已经解决**，且方式合理：跳过而非静默丢弃或强行排队，任务本身不受影响，下次启动扫描会重新有机会弹卡。

但发现 4 原文还点出了第二个子场景：`resumeUnfinishedAgentTasks()` 是 `App.tsx` 里 `void` 掉的 fire-and-forget，扫描/续跑期间用户完全可能对**另一本书**发一条新消息，`sendMessageV2`（appEntry.ts:444）的 `decisionStore.bind(controller)` 依然是无条件执行——如果此刻某个恢复任务的决策卡正显示着，会被新消息的 `bind()` 顶掉，行为未变，只是 `agentDecisionStore.ts` 新增的 `bind()` 顶卡逻辑现在会 `console.warn` 记一笔（可观测性提升，不改变结果）。这正是提交信息里坦率写的「TODO」，也是复审要求里点名要判断的「appResume 只 present 首个 awaiting」——按其字面只解决了 appResume 内部的多任务竞争，跨模块（恢复中 vs 新消息）的竞争仍是已知、已记录的遗留项，不构成新问题，但不能算 `FIXED`，判 `PARTIAL`。

**发现 5（文档自我打脸）—— `FIXED`**

`agent-v2.md:132-141` 按预期改写：删除已失实的第 1/2 条，保留仍属实的 `answer_stream` 一条，标题与正文都加了「resume/滚动摘要已于本分支接线」的说明并指回计划文档。核对当前 HEAD 状态，三条里唯一还成立的确实只剩 `answer_stream`，改写准确。

**发现 6（P0-2 验收测试覆盖不全）—— `FIXED`（appResume 端到端）+ 一处已知取舍需裁决**

`appResume.test.ts` 的新增用例是真实端到端（见发现 1 判定），完整覆盖了「`loadTask` 在 `persistTerminal` 内抛错 → 事件缺失 → 兜底 resolve」这条此前全仓库零覆盖的路径。

`appEntry` 侧（`appEntryTerminalFallback.test.ts`）确认了协调者披露的偏离：桩掉 `../controller`（`startAgentTask`），让 `subscribe` 直接推送 `'failed'`/`'cancelled'` 状态、全程不调用 `eventSink.emit`，验证 `sendMessageV2` 走 `attachTerminalFallback` → `persistThenSettle` 的口径正确。**这个取舍可以接受**，理由：

1. `sendMessageV2` 内部硬编码 `new SqlAgentRepository()`（appEntry.ts:295），没有像 `resumeUnfinishedAgentTasks` 那样的 `overrides.repository` 注入口——要在 appEntry 侧复刻 appResume 那种「真实状态机 + 造一个第二次调用抛错的仓库」的端到端测试，需要先给 `sendMessageV2` 加一个当前不存在、也未被计划要求的仓库注入参数，属于范围外的架构改动，不应为了测试而顺手加。
2. 真正「事件缺失」的**触发根因**（`persistTerminalState` 内 `loadTask` 残余错误路径 → `workflowMachine` `onError` 到达 final 但不发事件）是 `terminalActor.ts`/`workflowMachine.ts` 的共享机制，与调用方是 appEntry 还是 appResume 无关，且已经被 `appResume.test.ts` 用真实组件端到端验证过一次——不需要在两个调用点各验证一次「根因触发」，appEntry 侧只需验证「收到不含事件的终态通知后，wiring 是否正确」，这正是它测的东西。
3. `attachTerminalFallback` 是**同一个共享实现**（`terminalFallback.ts`），不是 appEntry/appResume 各自维护一份逻辑——appResume 那侧的真实验证已经覆盖了这个共享实现本身在真实 xstate/repository 交互下的正确性；appEntry 侧的桩测试补的是「调用方接线对不对」这个正交问题，两者合起来测试面是完整的，没有交叉盲区。

综合来看这不是偷工减料，是在一个有明确架构约束（无注入口）的调用点选择了语义等价、风险可控的替代验证方式。**判定 `FIXED`，取舍可接受**；如果后续要做得更彻底，可以给 `sendMessageV2` 加一个非必需的 `overrides.repository` 参数（对齐 appResume 的模式），但这是锦上添花，不是本次必须。

**发现 7（`saveMessage` stale 标记范围过宽）—— `FIXED`（主要场景）**

`conversationStore.ts:58-66` 现在读出既有内容比对 `contentChanged`，只有内容确实变化才标全会话摘要 stale；同 id 同内容的幂等重写（「重新回答」路径最常触发的那种）不再连带失效。新增 `persistence.test.ts` 用例直接验证「同 id 同内容→不 stale；同 id 异内容→stale」，边界覆盖清楚。

上一轮指出的更宽泛的点——「即使内容确实变了，只要那条消息本身从未被摘要覆盖过（比如常规重新回答改写的是最新一轮助手消息，几乎总在逐字保留窗口内、根本没进过摘要），依然会把整个会话摘要标 stale，直到下一次成功维护把 status 重置回 current」——这次修复**没有**处理（需要在 `saveMessage` 里知道摘要的 `coveredThroughMessageId` 边界才能做精确判断，成本明显更高）。但这部分本来就是「自愈」性质：只要 `triggerSummaryMaintenance` 在同一轮结束后成功跑过一次（增量或重建），`saveRollingSummary` 落库时 `status` 恒被置回 `'current'`（`patch.ts:172`），影响窗口很短且不产生数据损坏，原始严重级别定的也是 minor。**判定 `FIXED`**（覆盖了实际发生频率最高、代价最不合理的那个场景），残留的窄化空间记为已知、可接受的范围收敛，不追加为新发现。

### 修复本身是否引入新问题

- **`attachTerminalFallback` 的 settle 幂等与退订时序**：`fired`（订阅层）与调用方的 `settled`（业务层）双闸门，`setTimeout(0)` 把最终决定权留到宏任务、让同一 tick 内所有微任务（含正常事件路径的 `persistThenSettle` 内部 `await saveAgentTurn` → `settle()`）先跑完，复核过时序不会与正常事件路径产生重复落库或重复 settle——`settle()`/局部 `settle()` 本身也都有 `if (settled) return`，三层防护，未发现竞态。退订：`unsubscribe()` 只在兜底真正触发时调用（与改动前行为一致），任务正常走事件路径完成时订阅靠 `controller.stop()`（`actor.stop()`）自然终止，不是本次改动引入的新行为。
- **maintenance 切分逻辑 off-by-one**：见发现 2 判定内的详细验算，`slice(0, idx+1)`/`slice(idx+1)` 边界正确，`idx<0` 分支选择保守（增量优先于精确重建），不产生数据损坏。
- **appResume 新签名对既有调用/测试的影响**：`resumeOneTask` 从 `Promise<void>` 变 `Promise<boolean>`、新增第四参数 `allowPresentDecision`，是模块内 `function`（未导出），唯一调用方 `resumeUnfinishedAgentTasks` 已同步更新；`vitest run` 全量通过，未发现遗漏的调用点。有一处极窄的行为细节：`allowPresentDecision=true` 分支里，即使 `repository.loadPendingDecision(task.taskId)` 返回 `null`（数据不一致：状态是 `awaiting_*` 但库里没有对应 `PendingDecision`），函数仍 `return true`，会把单卡位「占用标记」计给一个实际没有弹出任何卡片的任务——这是修复前就有的既有行为（`bind()` 本就无条件执行），不是本次改动新引入的问题，且触发条件（数据不一致）本身概率极低，仅作记录，不算新发现。

### 结论

7 条发现：**5 条 FIXED（1/2/3/5/7），2 条 PARTIAL（4/6 中 appEntry 测试取舍已裁定为可接受，故 6 视为 FIXED；4 仍为 PARTIAL）**。修正后合计：**FIXED 6 条（1/2/3/5/6/7），PARTIAL 1 条（4）**。未发现修复引入的新 blocker/major 级问题。两个原 blocker（发现 1、2）均已用真实端到端测试验证修复有效，可以认为本轮修复已经把上一轮报告里最严重的两处风险清除。

剩余的 PARTIAL 项（发现 4 的跨模块顶卡场景）已被实现者明确标注为 TODO 且不改变现有行为下限（不会静默丢任务、只是决策卡可能被顶掉），可以作为后续小修跟进，不建议作为本次合并的阻塞项。

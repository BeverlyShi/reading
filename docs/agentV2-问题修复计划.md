# Agent V2 工作流问题修复计划

> 依据:2026-07-27 两轮代码检查(本仓库 main @ f2a7530)。外部审查的 7 条指控核实 6 条属实、1 条过时(v1 恢复分流不一致,BEV-375 已随 v1 链路删除),另新发现 3 个问题。
> 优先级原则:先修「会让后续所有修复踩坑的」(地图)和「用户可感的死等」(挂起),再集中修记忆正确性(4 个问题同属 `agent_messages` 层,应打包成一个批次),最后做能力补齐与卫生清理。

---

## P0 — 立刻修(低成本、高杠杆)

### 1. 架构文档失真:先修地图

**问题**:[docs/architecture/agent-v2.md](architecture/agent-v2.md) 标注"最后核实 2026-07-26",却仍写"当前尚未接入生产 UI、startAgentTask 无调用点、DecisionCard 只 import 类型";[docs/architecture/services-ai.md](architecture/services-ai.md):96、161 仍写"尚未接管生产链路"。实际上 `appEntry.ts`(BEV-366)已把 V2 设为默认链路。状态机图还画着已删除的 v1 answering/reviewing/repairing 分支。这两份是仓库自定的"改前必读地图",带假前提的地图会污染后续所有会话的判断——本次外部审查第 1 条过时指控就是这么产生的。

**方案**:
- agent-v2.md:重写「定位与接线状态」节(V2 已是默认,入口 `appEntry.sendMessageV2`,回退开关 `localStorage['agent.chain']='v1'`);状态机图替换为现行 BEV-376 的 v2 作答闸门链路;补一节「已知未接线能力」如实记录 resume/滚动摘要/流式的现状(即本文档 P1/P2/P3 各项),修一项划一项。
- services-ai.md:96、161 两处口径同步改为"V2 已接管生产,V1 保留回退开关"。

**验收**:文档描述与 `appEntry.ts` / `workflowMachine.ts` 现行代码逐条对得上;「最后核实」日期更新。

### 2. 终态持久化失败 → UI 永久挂起

**问题**:`sendMessageV2` 的 Promise 只靠 eventSink 终态事件 resolve,而事件在 `saveTerminalState` 成功之后才发。两个漏洞:
- [workflowMachine.ts](../src/services/agentV2/workflowMachine.ts) 的 `failing`(:403)与 `cancelling`(:410)状态 invoke `persistTerminal` **没有 onError**——DB 写入一失败,事件不发、xstate 错误无人接、聊天界面永久转圈;
- [appEntry.ts:300](../src/services/agentV2/appEntry.ts) `void deliverFinal()`:内部 `loadTerminalState`/`loadOperation` 抛错即成未捕获 rejection,同样永久挂起。

**方案**:
- `failing`/`cancelling` 补 onError:目标仍为对应 final 状态,并在 action 里直接经 eventSink 发降级终态事件(`task_failed`,message 注明"终态落库失败")——落库失败不该连"告诉用户失败了"都做不到。`completing`/`blocking` 的 onError 已指向 `failing`,不动。
- `deliverFinal` 内部整体 try/catch,失败走 `settle(() => callbacks.onError(...))`。

**验收**:新增测试——桩仓库 `saveTerminalState` 抛错时,`sendMessageV2` 的 Promise 必须 resolve 且 `onError`/`onDone` 之一被调用;`loadTerminalState` 抛错同理。

---

## P1 — 记忆正确性批次(同属 `agent_messages` 层,建议一个分支内完成)

> 现状:实际长期记忆 = 最近 20 条原文,且这 20 条里还有重复、悬空和污染。修复顺序:先把写入面修干净(3/4/5),再接摘要(6)——否则摘要器会把脏数据固化进摘要。

### 3. 当前问题重复进入 Probe 上下文

**问题**:[appEntry.ts:349](../src/services/agentV2/appEntry.ts) 先落库 user 消息,probe actor 随后在 execute 内 `loadRecentTurns`——刚存的这条已在其中;[buildProbeContext](../src/services/agentV2/context/probeContext.ts:155) 又把 `task.userMessage` 单独注入 `task` 块,无任何去重。当前问题双份进上下文,浪费预算、抬高指代判断噪声。

**方案**:appEntry 落库时记下本轮 user 消息 id,写进 `FrozenTask.request`(新增可选字段 `userMessageId`);`loadProbeContext` 从 `recentTurns` 中过滤该 id。不采用"延后落库"方案——落库前置是刻意的(任务崩溃也不丢用户输入),不动。

**验收**:probe payload 的 `recentTurns` 不含本轮问题;多轮会话下上一轮问答仍完整在场。

### 4. 终态非 completed/partial 时记忆分叉

**问题**:`deliverFinal` 只在 `task_completed`/`task_partial` 落 assistant turn;`task_blocked` 的受阻文案、`task_cancelled` 的取消文案只进 UI 侧聊天库,`task_failed` 走 onError,三者都不写 `agent_messages`。下一轮 agent 看到"用户问了、没有任何回应"的悬空对话,无从得知上一问已失败过。

**方案**:appEntry 的 `task_blocked`/`task_cancelled`/`task_failed` 分支在 settle 前补 `saveAgentTurn(conversationId, 'assistant', <终态说明文案>)`(与交付给 UI 的文案同源;失败不阻断交付,同 deliverFinal 现有 catch 口径)。

**验收**:blocked/cancelled/failed 任务结束后,`agent_messages` 里该会话最后一条是 assistant 终态说明;下一轮 probe 的 recentTurns 可见。

### 5. 「重新回答」污染会话记忆

**问题**:`regenerateLast`(useChatStream)复用 `runTurn` 重走 `sendMessageV2`,appEntry 每次都以随机 UUID 落一条 user 消息、成功后再落一条 assistant。UI 上是"就地重出",`agent_messages` 里却累积:同一问题 N 条 user + 新旧 N 条 assistant 并存。20 条窗口被挤占,且被用户否掉的旧回答继续喂给后续探测。

**方案**:利用 `saveMessage` 现成的按 id upsert 能力(conversationStore.ts:41,撞 id 覆盖内容并自动把摘要标 stale):
- `SendMessageV2Options` 新增 `turnIds?: { user: string; assistant: string }`;
- useChatStream 为每轮问答生成稳定 id 对,重出时传同一对——user 覆盖为同内容(幂等),assistant 覆盖为新回答;
- 与问题 3 的 `userMessageId` 共用同一个 id,顺手解决。

**验收**:重出 3 次后,`agent_messages` 该轮仍只有 1 条 user + 1 条 assistant,内容为最新版。

### 6. 滚动摘要基础设施接线(激活长期记忆与远距离召回)

**问题**:`summary/` 模块(summarizer/patch/summaryStore)完整且有测试,但生产零调用:`loadRollingSummary` 恒 null → 摘要注入、`recallTurns` 远距离召回(完全依赖 `summary.state.referents`)两条链路全死。实际记忆退化为最近 20 条。

**方案**(触发/回落/失效语义按 BEV-362 §3 既有设计,不重设计):
- 接线点:appEntry `deliverFinal` 落完 assistant turn 后,fire-and-forget 触发一次摘要维护(不 await、不阻塞交付;失败仅 console.warn+落 `failed` 状态,沿用"摘要绝不阻塞提问"底线):
  1. `loadRecentTurns(conversationId, 大 limit)` + `loadRollingSummary`;
  2. 摘要存在且 `isSummaryStale` → `rebuildRollingSummary` 全量重建;
  3. 否则 `shouldTriggerSummary(近期原文)` 超阈值 → 计算移出轮(超出 recentMax 预算的最旧若干条),`updateRollingSummary` 增量打补丁;
  4. 成功 → `saveRollingSummary`。
- 并发防护:同一 conversationId 的维护任务用模块级 in-flight Map 去重,后来者直接跳过(下轮再触发,摘要允许滞后)。
- 依赖:必须排在 3/4/5 之后——否则重复问题/悬空对话会被固化进摘要 referents。

**验收**:长会话(超 `TOKEN_BUDGET.summaryTrigger`)跑若干轮后 `agent_rolling_summaries` 有 current 行;下一轮 probe payload 含 summary 块;含远距离指代的问题能命中 `recalledTurns`。补一条走真组装链路(桩 LLM)的集成测试。

---

## P2 — 断点恢复生产编排

### 7. resumeAgentTask 未被生产使用

**问题**:[controller.ts:108](../src/services/agentV2/controller.ts) 的 `resumeAgentTask` 与整套 `deriveRecoveryPlan`(含 v2 闸门断点镜像)只有测试在调。应用重启后:进行中任务静默消失、未 resolve 的 `agent_pending_decisions` 永远不会再弹卡、用户看到的上一轮对话没有下文。

**方案**(最小可用编排,不求全):
- 新增 `agentV2/appResume.ts`:应用启动(ChatPanel 挂载或 App 初始化)时执行——
  1. 查无终态任务:`agent_tasks` LEFT JOIN `agent_terminal_states` 取 terminal 为空的 task(需 repository 补一个 `listUnfinishedTasks()`;按 createdAt 设上限,如只恢复 72h 内,更旧的直接落 cancelled 终态,避免陈年任务复活);
  2. 对每个任务组装与 sendMessageV2 同款的 services + eventSink,调 `resumeAgentTask`;
  3. `awaiting_clarification`/`awaiting_restricted` 状态 → `loadPendingDecision` 重新 `decisionStore.present(pending)` 并 bind controller;
  4. 其余进行中状态 → 静默续跑,终态事件到达后按 deliverFinal 同款逻辑落 assistant turn(UI 若不在该会话,只落记忆不弹消息)。
- UI 交付面:恢复任务的结果如何回到聊天界面需要 useChatStream 侧配合(恢复时该轮占位消息已不存在)。第一期可收窄为:**结果只落 `agent_messages`,用户重新打开会话时可见**——比静默消失前进一大步,流式上屏留到后续。
- 前置:P0-2 必须先修——恢复的任务更容易命中终态落库边角,不能再引入新的挂起面。

**验收**:任务进行中杀掉应用重启:挂起决策卡重新出现、选择后任务续跑到终态;研究中任务重启后续跑(幂等重放不重调已完成的模型阶段);终态结果在会话历史可见。

---

## P3 — 能力补齐与卫生(不阻塞上述任何项)

### 8. 回答真流式

**问题**:协议(`answer_stream`)、trace、appEntry handler 三端就位,但全仓无发射方——最终答案一次性交付。属体验缺口,非缺陷。

**方案**:在 `finalizeAnswer` 渲染完成后按段切片发 `answer_stream` 是伪流式,意义不大;真流式要求 `renderFinalAnswerV2` 前置的正文在 LLM 生成阶段(researcherLoop 的 submit_answer 或 repair)边生成边外发,涉及作答闸门"先验后发"的结构性矛盾(闸门可能打回已上屏的内容)。建议方向:低风险路径(gate `low_risk` 判定后的 finalize)不流式意义有限,**优先把 blocked/fallback 等长等待场景的 `research_progress` 事件做细**(当前 UI 只有 onToolCall 转圈),收益更高、成本低。真流式单独立项评估,不在本计划内承诺。

### 9. 死代码与元数据卫生

- **死代码**:`answer/issueSeverity.ts` 的 `hasBlockingIssue`、`answer/codeValidation.ts` 整文件(v1 compose/review 链下线后无调用方)——确认 `blockingChecksV2` 等仍存活的导出后拆分删除;连带清理 `protocol/answer.ts` 中仅被它们消费的 `AnswerValidation` 类型与 `testing/fixtures.ts` 的 passedValidation/failedValidation。
- **attempt 元数据错位**:[answerActorsV2.ts](../src/services/agentV2/answerActorsV2.ts) `finalizeAnswer`(:345 id 用 probeAttempt、:351 attempt 传 repairCount)与 `fallbackAnswerV2`(:377/:383)同病。幂等键是 id,不影响正确性,但落库 attempt 与 id 后缀矛盾会误导排障——统一改为与 id 一致(probeAttempt)。
- **摘要 stale 标记**:`conversationStore.saveMessage` 的置 stale 逻辑在 P1-6 接线前是维护不存在之物;P1-6 落地后即有意义,无需改动,此处仅记录勿删。

---

## 依赖关系总览

```
P0-1 文档 ──────────────(独立,最先)
P0-2 挂起兜底 ──┬───────(独立)
                └→ P2-7 恢复编排(前置)
P1-3 去重 ─┬→ P1-5 稳定id(共用 userMessageId)
P1-4 终态落记忆 ─┤
                 └→ P1-6 摘要接线(写入面干净后再接)
P3-8 / P3-9 ────(随时,独立)
```

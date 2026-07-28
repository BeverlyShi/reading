# Agent V2（探测 / 研究环）

> 最后核实：2026-07-28（对照代码逐一核实接线状态与状态机图后） · 本文是 `src/services/agentV2/` 的地图。**改 agentV2 的会话先读这份，再按「阅读指引」精准读源码，不要整目录通读。**

## 定位与接线状态

V1 阶段链（`src/services/aiChatService.ts` + `aiChatPhases/`）的替代者。**V2 已是生产默认链路**（BEV-366，`src/services/agentV2/appEntry.ts`）：`useChatStream.ts` 按 `activeAgentChain()` 二选一，缺省即 V2；回退开关——`localStorage['agent.chain'] = 'v1'` 或 `window.__agentChain = 'v1'`（运行时临时覆盖，优先级最高）——两者都不设时恒走 V2。`appEntry.sendMessageV2` 内部调用 `startAgentTask` 建 xstate actor、把 `AgentRuntimeEvent` 翻译成 V1 回调（onToken/onDone/onError/onCitations）；`DecisionCard` 经 `agentDecisionStore.bind(controller)` 已实际接线（clarify/restricted 决策卡片走它弹出、`resolveDecision` 回填）。数据层完全隔离：`agent_*` 表（migration v50，BEV-362），与 V1 无迁移、无双写，V1 保留仅作退役前的回退兜底。

作答环（`answer/`，BEV-364：`createAnswerService` 装配 answerDirect/compose/review/repair/finalize 五方法）中 answerDirect/finalize 两个方法接入生产（`answering_direct`/`finalizing_answer` 状态）；compose/review/repair 三个方法本身仍在（供 v1 遗留恢复路径读老 operation 用），但生产路由不再经它们编排答案草稿——现行研究收口统一走 BEV-376 v2 终端作答闸门（见下节状态机图），不存在"answering/reviewing 分支只在测试里跑通"的情况。

## 总体结构

xstate 状态机编排的多阶段工作流。每个阶段 = 一次幂等 operation（落 `agent_operations`）+ 一个纯 LLM 服务（不查库、只吃组装好的上下文）。以下按 `workflowMachine.ts` 现行状态如实重画（`routing` 的路由目标覆盖全部可恢复状态，图中只画主干转移；`summarizing_evidence`——不带 v2 后缀——只服务遗留 v1 研究结果的恢复，`researcherLoop` 装配后的新任务不会路由到它）：

```
routing（按 recovery.ts 推出的 recoveryState 路由到任意下方状态）
  │
  └─ probing
       │
       ├─(direct)────────────────────────→ answering_direct ──→ completing
       │
       ├─(investigate)→ researching
       │        ├─(answer_submitted)→ validating_answer  ←── v2 终端作答闸门，见下 ──┐
       │        ├─(cancelled)       → cancelling                                    │
       │        └─(blocked/error)   → blocking                                      │
       │                                                                            │
       ├─(还要再问一次，attempt+1 < MAX_PROBE_ATTEMPTS)→ persisting_decision         │
       │        ├─(clarify)   → awaiting_clarification ─┐                           │
       │        └─(restricted)→ awaiting_restricted    ─┤(DECISION.RESOLVE)         │
       │                          resolving_decision ←───┘                          │
       │                            └→ probing（probeAttempt + 1）                   │
       │                                                                            │
       └─(attempt+1 >= MAX_PROBE_ATTEMPTS)→ blocking（EXHAUSTED_PROBE）              │
                                                                                     │
  ┌──────────────────────────────────────────────────────────────────────────────────┘
  │  BEV-376 v2 终端作答闸门（researching 收口的唯一目标；同名不带 v2 后缀的
  │  summarizing_evidence 只服务遗留 v1 数据恢复，两条链路 operation 命名空间互不相交）
  │
  validating_answer
       ├─(no_evidence_blocked)                          → blocking
       ├─(fallback)                                      → summarizing_evidence_v2
       ├─(mechanical_fail)                                → repairing_answer
       ├─(repairCount≥1 且残留 blocking codes，强制复审)   → reviewing_answer
       ├─(low_risk)                                       → finalizing_answer
       └─(needs_review，首次)                              → reviewing_answer
              │
              reviewing_answer
                ├─(degraded，两次尝试仍不可用)             → summarizing_evidence_v2
                ├─(无 blocking issue)                     → finalizing_answer
                ├─(repairCount < 1)                       → repairing_answer
                │        └→ validating_answer（repairCount=1，回到上面重验）
                └─(blocking 撑过唯一一次 repair)           → summarizing_evidence_v2

  finalizing_answer ──────────────────────→ completing
  summarizing_evidence_v2 ────────────────→ completing
  summarizing_evidence（遗留 v1 研究结果恢复专用）─→ completing

completing ──(coverage='partial')──→ partial
          └─(其余)──────────────→ completed
blocking   → blocked
failing    → failed
cancelling → cancelled

终态（xstate final）：completed / partial / blocked / failed / cancelled
（先经 completing/blocking/failing/cancelling 落 agent_terminal_states 行、再发终态事件，见下）
CANCEL 事件在上图所有执行态（probing…summarizing_evidence_v2）均可达，直接切到 cancelling。
```

- probe 最多 `MAX_PROBE_ATTEMPTS` 次（`probeAttempts.ts`），问到上限收 `blocked`（EXHAUSTED_PROBE），不无声转圈。
- review 按 issue 严重度分流（BEV-366，`answer/issueSeverity.ts`），不再"任何 issue 都失败"：**blocking**（忠实性：`unsupported_claim`/`missing_citation`/`scope_expansion`/`misused_evidence`）才挡；**advisory**（质量：`missing_finding`/`overstated_coverage`/`requirement_violation`）永不致命，只随 review operation 落库供观测。`reviewing_answer.onDone`：无 blocking issue（无 issue 或只剩 advisory）→ 照常 `finalizing_answer` 交付；有 blocking issue 且还有额度（`repairCount < 1`）→ 一次 `repairing_answer`；blocking issue 撑过 repair、或两次尝试后仍解析失败（degraded）→ 转 `summarizing_evidence_v2` 走纯代码确定性证据摘要兜底（BEV-364，`answer/fallbackSummary.ts`，不调模型）：有可展示的 finding（含带结论或带证据的 inconclusive）→ 恒 `coverage: 'partial'` 交付，进 `completing`；findings 全不可展示但 evidenceLedger 非空 → 退一步交付"已查到的证据"清单，同样 `partial`；两者都拿不出东西 → 经 `fallbackFailure()` 以 `validation_failed`（retryable，message 如实说明没有可摘证据）进 failed。
- CANCEL 事件在所有执行态可达，经 `cancelling` 落终态。
- 终态持久化失败兜底（agentV2-问题修复计划批次A）：`terminalActor.ts persistTerminalState` 对 `failed`/`cancelled` 两种 kind 把 `saveTerminalState` 包 try/catch——写库失败也照常发终态事件（message 追加"终态落库失败"提示），不让 UI 因为等不到事件而永久挂起；`completed`/`partial`/`blocked` 三种终态仍保留抛错（outputRef 是读取回答内容的唯一路标，落库失败必须硬失败）。`failing`/`cancelling` 两个状态的 invoke 也各补了 `onError`，兜 `loadTask` 等残余抛错路径，保证状态机总能到达 final。

## 目录地图

| 路径 | 职责 |
|---|---|
| `controller.ts` | 对外入口：`startAgentTask` / `resumeAgentTask` → 建 xstate actor，暴露 `getState/subscribe/resolveDecision/cancel` |
| `workflowMachine.ts` | 状态机本体（上图）；context 只放路由要用的最小字段 |
| `workflowMachineHelpers.ts` | BEV-364：从 workflowMachine.ts 拆出的 context 类型与 `actorInput`/`fallbackFailure` 小工具（400 行约束逼近后的纯搬运） |
| `workflowActors.ts` | probe/persistDecision/resolveDecision/research/persistTerminal 五个 actor + `freezeContract`（探测后把 resolvedQuestion/scope/来源约束冻进任务契约）；作答相关 actor 见 `answerActors.ts` |
| `answerActors.ts` | BEV-364：作答阶段 actor——answerDirect/compose/review/repair/finalize（从 workflowActors.ts 拆出）+ 新增 `summarizeEvidence`（调 `answer/fallbackSummary.ts` 纯代码兜底，不经 AnswerService） |
| `workflowActorShared.ts` | BEV-364：`workflowActors.ts`/`answerActors.ts` 共用的 `WorkflowActorInput` 类型与 `taskFor`/`completed`/`call`/`withPhaseEvents` |
| `services.ts` | 全部 Service 接口 + `AgentRepository` 接口 + `AgentWorkflowServices` 装配点。各阶段入参形态（context 还是 task+decision）的取舍理由都注释在这里 |
| `operation.ts` | `operationId(taskId, phase, attempt)` + `runIdempotentOperation`（claim → execute → validate → complete；重放命中 completed 直接返回，running 抛 `OperationInProgressError`） |
| `recovery.ts` | `deriveRecoveryPlan`：从库里的 operations/decision/terminal 推出该从哪个状态续跑；含 `summarizing_evidence`/fallback 操作前后两态的推导（BEV-364） |
| `probeAttempts.ts` | 探测次数上限与 EXHAUSTED_PROBE 常量 |
| `runtimeEvents.ts` / `traceAdapter.ts` | 运行时事件外发（`AgentEventSink`）/ 接到 trace 系统 |
| `tokens.ts` | token 估算与 `clampText` 截断；`TOKEN_BUDGET.answerQuoteMax` 是作答环 payload 引文截断预算（BEV-364） |
| **protocol/** | 协议层：类型 + `assert*` 校验器（`validation.ts`）。`shared.ts`（schema 版本、AgentPhase、Scope）、`probe.ts`（ProbeDecision/PendingDecision）、`research.ts`+`researchProcess.ts`（Evidence/ResearchState/预算）、`answer.ts`（AnswerDraft/AnswerValidation/FinalAnswer，本期未改动）、`refs.ts`（`book:`/`chapter:`/`message:` 等 ref 构造与解析，**一律走本模块不许裸切前缀**）、`runtime.ts`（事件与 PersistedOperation） |
| **context/** | 纯 Builder：`probeContext.ts`（滚动摘要 + 近期轮次 + 会话约束）、`probeContextLoader.ts`（读库组装，actor 在 execute 内调用）、`researchContext.ts`（base/planner/supervisor 三种上下文） |
| **probe/** | 探测环（BEV-361/362）：`probeService.ts`（调模型 + 一次修复重试，非法输出绝不兜底成 direct）、`systemPrompt.ts`、`payload.ts`、`normalize.ts`（归一 + 剔除编造 ref）、`refIndex.ts`（合法 ref 索引与校验）、`recall.ts`（远距离指代按 message id 召回原文） |
| **research/** | 研究环主循环（BEV-363），见下节 |
| **answer/** | 作答环（BEV-364），见下节 |
| **summary/** | 会话滚动摘要：`summarizer.ts`（触发条件/生成）+ `patch.ts`（增量 patch 应用） |
| **persistence/** | 每表一个 store（conversation/task/operation/decision/research/summary/terminal）+ `sqlAgentRepository.ts` 拼成 `AgentRepository`；`agentDb.ts` 连接与工具 |
| **testing/** | `InMemoryAgentRepository` + `fixtures.ts`（frozenTask/各阶段决策的标准桩） |

## 研究环（research/researchService.ts）

`Plan → 执行一批检索 → Supervisor 督导 → 再规划`，最多 `MAX_SUPERVISOR_ROUNDS` 轮，对状态机只暴露一个 `ResearchPhaseResult`（迭代细节不上浮，守 BEV-367 边界）。要点：

- **断点续跑**：`researchSessionId = operationId`（确定性派生）；每轮把变过的问题状态（dirty 集）与证据落库（`researchStore`），重启后 `hydrateSession` 还原、空批次督导重新起势。粗粒度幂等靠 `runIdempotentOperation`，细粒度靠这里。
- **两条腿**：`tools/searchBooks.ts`（向量检索，走 Rust `search_similar_chunks`）+ `tools/searchWeb.ts`。web 中途不可用会被摘除来源；两条腿都没了以 `tool_unavailable` 收口，不谎报「查不到」。
- **预算**：`limits.ts` 的 `DEFAULT_RESEARCH_BUDGET`（searchCalls + timeMs），每批按剩余预算截断。
- **真值校验不进模型上下文**：`planValidation.ts` / `decisionValidation.ts` 拿代码持有的问题全集、真实 resultRef、可用来源校验模型输出（Planner/Supervisor 的入参里 `researchSessionId`/`allowedSources` 就是为此单独传的）。
- **证据**：Supervisor 登记 → `evidenceFactory.buildEvidence`（web 证据会 `readWebpage` 取全文）→ `registerEvidence` 落库；id 确定性派生，去重靠 Set。
- 一条证据都没有且无问题收口 → 如实 `blocked`（budget_exhausted / required_material_missing）。

Planner/Supervisor 各有独立 service + systemPrompt + payload builder，模型输出经 `research/parse.ts` 解析。

## 作答环（answer/，BEV-364）

`Compose → Review(代码校验+一次语义审查) → (至多一次 Repair) → Review → Finalize`，Repair 后仍不通过转纯代码兜底（见上图 `summarizing_evidence`）。`answer/answerService.ts` 的 `createAnswerService` 装配出 `AnswerService` 五方法：

- **引用标记走别名，不走真实 Evidence ID**：真实 ID 形如 `ev:<questionId>:<resultRef>`（含冒号/URL，逗号分隔语法解析不了）。`citations.ts` 按 `ResearchOutput.evidenceLedger` 数组顺序确定性派发别名 `ev_1…ev_n`；模型只见别名、只输出 `[[cite:alias,...]]`，finalize 时才由代码把别名换回真实 ID 写入 `FinalAnswer.evidenceIds`。
- **Review = 代码校验 + 一次整篇语义审查，合并一份 AnswerValidation**：`codeValidation.ts` 判标记语法/别名存在性/sourceConstraint/冲突双方引用齐全（纯代码，六项协议 issue code 里的 `misused_evidence`/`requirement_violation`/`overstated_coverage` 部分）；`reviewService.ts` 再跑一次语义审查模型调用（另外六项检查，见 `reviewSystemPrompt.ts`），两边 issues 合并、`passed = issues.length === 0`。代码校验发现问题时语义审查照跑不省。语义输出走 **verdict-first**（BEV-366）：模型对六项检查各输出一条 `{ code, verdict: ok|violation, analysis, ... }`，逐项推理写进 `analysis`，`reviewParse.ts` 只收 `verdict=violation` 的项、`ok` 项连同 analysis 丢弃——把"检查过程漏进 issues"从脏字符串启发式变成结构上不可能。语义 issues 再过一道规则 3 机械收口：研究环无 supported/contradicted finding 时，任何 `missing_finding` 都必然违规（inconclusive 如实说"未找到"即算覆盖），直接丢弃并 warn。`passed` 仍表示"零 issue"，但状态机分流改看 blocking/advisory（见流转段）。
- **服务内「一次修复重试」只管输出形态**：compose/repair 输出空文本、review 输出 JSON 非法时重试一次，再失败抛 `ProtocolValidationError`；引用语义是否站得住不在这里重试，那是 Review→Repair 编排层的事。
- **兜底摘要不调模型**：`fallbackSummary.ts` 把可展示的 finding（`supported`/`contradicted`，以及带结论或带证据的 `inconclusive`）纯代码渲染成摘要，引用口径与 finalize 一致（结论行尾 `[C n]` 角标 + 结构化 `evidence`），恒交付 `coverage: 'partial'`（即使研究覆盖是 complete——两次没过审的降级摘要不能冒充完整回答）。findings 全不可展示时退一步列 evidenceLedger；连证据都没有才返回 `null`，由 `answerActors.ts` 的 `summarizeEvidence` 抛 `NoFallbackEvidenceError` 转成失败信号。
- **finalize 不调模型**：`renderAnswer.ts` 是机械转换——别名换成按正文首次出现顺序编号的 `[C n]` 角标、已引用证据结构化进 `FinalAnswer.evidence` 交 UI 渲染（BEV-366，正文不再拼来源区块）、`coverage='partial'` 时追加"证据边界"区块（未解决问题/空白/局限性）。
- **answerDirect 是最小实现**（决策五）：单次模型调用（`directService.ts`），不共享 compose/review 的 prompt 或引用管线，产出 `evidenceIds: []`、`coverage: 'complete'`。
- **模型路由**：`answerComposer`/`answerReviewer` 用 PRO（长文综合、判断"证据是否真正支持主张"），Repair 复用 `answerComposer`；`answerDirect` 用 FLASH。

## 横切约定

- **幂等三件套**：所有阶段结果都是 `agent_operations` 的一行；`operationId` 确定性派生；恢复 = `deriveRecoveryPlan` 路由 + claim 时 `recover` 放行。**上下文组装必须在 `execute` 闭包内**（重放命中时不白跑查询，读失败不把可恢复任务搞成硬失败）。
- **协议校验**：模型输出一律过 `protocol/validation.ts` 的 assert；非法 → 服务内一次修复重试 → 仍非法抛 `ProtocolValidationError` → `failureFrom` 判为 `invalid_phase_output`（不可重试）进 failed。绝不静默兜底。
- **纯服务边界**：LLM 服务不依赖 `FrozenTask`/eventSink/仓库；需要发事件的（ref 被剔、研究进度）由 actor 传闭包（`onRefRejected`/`onProgress`/`onRound`）。
- **模型路由**：`src/services/llm/models.ts` 按角色配置（如 `probe` → DeepSeek flash、关 thinking、maxTokens 700）。
- 历史决策的「为什么改成这样/为什么改回来」以 `[BEV-36x]` 注释形式留在 `services.ts` 与各调用点，属工作约束（不物理删除），查历史先看那里。

## 已知未接线能力（2026-07-28 核实）

V2 已是生产默认链路（见「定位与接线状态」），但下面三处仍是半成品或未接线，不要凭直觉假设它们在跑：

1. **`resumeAgentTask` 仅测试调用，无启动恢复编排**：`controller.ts` 导出的 `resumeAgentTask(services, taskId)` 全代码库唯一调用点在 `__tests__/`（跑恢复场景单测）——生产没有任何地方在 App 启动/重连时调它。当前"恢复"只发生在同一次 `sendMessageV2` 内（`startAgentTask` 首次创建任务，中途失败不会有人再调 `resumeAgentTask` 续跑）；App 重启后半途而废的任务不会被自动捡回来继续跑，只会停在库里等下一次同 conversationId 提问时被冷启动逻辑（如果有）发现，否则永久停滞在中间状态。
2. **滚动摘要 summary/ 模块生产零调用，记忆退化为最近 20 条**：`summary/summarizer.ts` 导出的 `updateRollingSummary`/`rebuildRollingSummary` 全代码库唯一调用点在 `__tests__/summary.test.ts`——没有任何生产代码触发摘要生成或更新。`context/probeContextLoader.ts` 确实会 `repository.loadRollingSummary(conversationId)` 读摘要，但既然从未写入，读到的恒是 `null`；探测环上下文实际只有 `persistence/conversationStore.ts` 的最近 `limit = 20` 条原始轮次（见 `loadRecentTurns`），超出这个窗口的更早对话内容对模型不可见——远距离召回（"我们上周聊过的那个……"类问题）在长会话里会死链，不是探测/召回逻辑的 bug，是滚动摘要这条链路整个没有被触发过。
3. **`answer_stream` 无发射方，非流式**：`protocol/runtime.ts` 定义了 `answer_stream` 事件类型，`appEntry.ts`/`traceAdapter.ts` 也都有消费它的 `case`，但全代码库搜不到任何 `emit({ type: 'answer_stream', ... })` 的生产发射点——`answerActors.ts`/`answerActorsV2.ts` 里的 finalize/direct 等 actor 都是一次性拿到完整 `FinalAnswer` 后返回，UI 侧的"流式打字机"效果是不存在的，最终答案一次性交付（`appEntry.ts` 头注释里也写了这点）。

三处的修复路径与优先级见 `docs/agentV2-问题修复计划.md`，本文件只如实记录现状，不代为规划修复。

## 阅读指引（按任务定位，别通读）

| 要改什么 | 读什么 |
|---|---|
| 状态流转 / 新增阶段 | `workflowMachine.ts` + `workflowActors.ts`/`answerActors.ts`（对应 actor）+ `recovery.ts` |
| 探测行为 / prompt | `probe/systemPrompt.ts` + `payload.ts` + `normalize.ts`；上下文错就再看 `context/probeContext*.ts` |
| 研究循环逻辑 | `research/researchService.ts` 单文件即闭环；具体环节跳 planner/supervisor/scheduler/evidenceFactory |
| 作答行为 / prompt / 引用规则 | `answer/composerSystemPrompt.ts` + `reviewSystemPrompt.ts`；引用别名机制看 `citations.ts`；渲染/兜底看 `renderAnswer.ts` + `fallbackSummary.ts` |
| 协议字段增删 | `protocol/` 对应文件 + `validation.ts` + 受影响 store 的序列化 |
| 落库 / 续跑 bug | `persistence/` 对应 store + `research/sessionState.ts`（hydrate）+ `recovery.ts` |
| 测试 | `__tests__/` 按名对应模块；桩用 `testing/` 的 fixtures 与 InMemoryAgentRepository |

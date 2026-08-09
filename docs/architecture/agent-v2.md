# Agent V2（探测 / 研究环）

> 最后核实：2026-08-09（条件式 Evidence Sufficiency Gate 已接入 relevance 研究环，专用 trace 已在测评平台展示） · 本文是 `src/services/agentV2/` 的地图。**改 agentV2 的会话先读这份，再按「阅读指引」精准读源码，不要整目录通读。**

## 定位与接线状态

V1 阶段链（`src/services/aiChatService.ts` + `aiChatPhases/`）的替代者。**V2 是唯一生产链路**
（BEV-366 接管、**BEV-379 起 V1 整体退役删除**，`src/services/agentV2/appEntry.ts`）：
`useChatStream.ts` 只调 `appEntry.sendMessageV2`，原 `localStorage['agent.chain']` /
`window.__agentChain` 运行时回退开关已随 V1 一并移除，不再有二选一。`sendMessageV2` 内部
调用 `startAgentTask` 建 xstate actor、把 `AgentRuntimeEvent` 翻译成 V1 同形回调
（onToken/onDone/onError/onCitations，UI 侧零改动）；`DecisionCard` 经
`agentDecisionStore.bind(controller)` 已实际接线（clarify/restricted 决策卡片走它弹出、
`resolveDecision` 回填）。数据层完全隔离：`agent_*` 表（migration v50，BEV-362），与 V1 的
`ai_conversations`/`chat_evidence` 不迁移、不双写、不读取。

`answer/answerService.ts` 现只剩 `answerDirect`/`finalize` 两方法（接入 `answering_direct`/
`finalizing_answer` 状态）；v1 的 compose/review/repair 三方法连同其实现文件已随 BEV-375/
BEV-368 review 删除，不是"仍在但只供恢复读"。现行研究收口统一走 BEV-376 v2 终端作答闸门
（见下节状态机图与「作答环」节），不存在"answering/reviewing 分支只在测试里跑通"的情况。

## 总体结构

xstate 状态机编排的多阶段工作流。每个阶段 = 一次幂等 operation（落 `agent_operations`）+ 一个纯 LLM 服务（不查库、只吃组装好的上下文）。以下按 `workflowMachine.ts` 现行状态如实重画（`routing` 的路由目标覆盖全部可恢复状态，图中只画主干转移；曾只服务遗留 v1 研究结果恢复的 `summarizing_evidence`——不带 v2 后缀——已随 P2-9 清理删除）：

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
  │  BEV-376 v2 终端作答闸门（researching 收口的唯一目标）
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
                ├─(repairCount < 2，BEV-360 总额度 2)      → repairing_answer
                │        └→ validating_answer（repairCount+1，回到上面重验）
                └─(blocking 撑过全部 repair 额度)          → summarizing_evidence_v2

  finalizing_answer ──────────────────────→ completing
  summarizing_evidence_v2 ────────────────→ completing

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
- review 按 issue 严重度分流（BEV-366，`answer/issueSeverity.ts`），不再"任何 issue 都失败"：**blocking**（忠实性：`unsupported_claim`/`missing_citation`/`scope_expansion`/`misused_evidence`）才挡；**advisory**（质量：`missing_finding`/`overstated_coverage`/`requirement_violation`）永不致命，只随 review operation 落库供观测。`reviewing_answer.onDone`：无 blocking issue（无 issue 或只剩 advisory）→ 照常 `finalizing_answer` 交付；有 blocking issue 且还有额度（`repairCount < 2`，BEV-360 总额度 2）→ `repairing_answer`；blocking issue 撑过全部 repair 额度、或两次尝试后仍解析失败（degraded）→ 转 `summarizing_evidence_v2` 走纯代码确定性证据摘要兜底（`answer/fallbackSummaryV2.ts`，不调模型）：有已晋升 Evidence → 渲染证据摘要、恒 `coverage: 'partial'` 交付，进 `completing`；Evidence 表为空但会话里有 citable 候选 → 退一步从候选直接渲染（BEV-368 E3），同样 `partial`；两者都拿不出东西 → 经 `fallbackFailure()` 以 `validation_failed`（retryable，message 如实说明没有可摘证据）进 failed。
- CANCEL 事件在所有执行态可达，经 `cancelling` 落终态。
- 终态持久化失败兜底（agentV2-问题修复计划批次A）：`terminalActor.ts persistTerminalState` 对 `failed`/`cancelled` 两种 kind 把 `saveTerminalState` 包 try/catch——写库失败也照常发终态事件（message 追加"终态落库失败"提示），不让 UI 因为等不到事件而永久挂起；`completed`/`partial`/`blocked` 三种终态仍保留抛错（outputRef 是读取回答内容的唯一路标，落库失败必须硬失败）。`failing`/`cancelling` 两个状态的 invoke 也各补了 `onError`，兜 `loadTask` 等残余抛错路径，保证状态机总能到达 final。

## 目录地图

| 路径 | 职责 |
|---|---|
| `controller.ts` | 对外入口：`startAgentTask` / `resumeAgentTask` → 建 xstate actor，暴露 `getState/subscribe/resolveDecision/cancel` |
| `workflowMachine.ts` | 状态机本体（上图）；context 只放路由要用的最小字段 |
| `workflowMachineHelpers.ts` | BEV-364：从 workflowMachine.ts 拆出的 context 类型与 `actorInput`/`fallbackFailure` 小工具（400 行约束逼近后的纯搬运） |
| `workflowActors.ts` | probe/persistDecision/resolveDecision/research/persistTerminal 五个 actor + `freezeContract`（探测后把 resolvedQuestion/scope/来源约束冻进任务契约）；作答相关 actor 见 `answerActors.ts` |
| `answerActors.ts` | 现只剩 `answerDirect`（从 workflowActors.ts 拆出，BEV-364）；v1 的 compose/review/repair/finalize 与遗留恢复兜底 summarizeEvidence 已随 BEV-375/BEV-368 review/P2-9 删除，BEV-376 v2 终端作答闸门的等价 actor 在 `answerActorsV2.ts` |
| `answerActorsV2.ts` | BEV-376：v2 终端作答闸门五个 actor——validateAnswer/reviewAnswer/repairAnswer/finalizeAnswer/fallbackAnswerV2，只在 `services.researcherLoop` 装配时被状态机触达 |
| `workflowActorShared.ts` | BEV-364：`workflowActors.ts`/`answerActors.ts` 共用的 `WorkflowActorInput` 类型与 `taskFor`/`completed`/`call`/`withPhaseEvents` |
| `services.ts` | 全部 Service 接口 + `AgentRepository` 接口 + `AgentWorkflowServices` 装配点。各阶段入参形态（context 还是 task+decision）的取舍理由都注释在这里 |
| `operation.ts` | `operationId(taskId, phase, attempt)` + `runIdempotentOperation`（claim → execute → validate → complete；重放命中 completed 直接返回，running 抛 `OperationInProgressError`） |
| `recovery.ts` | `deriveRecoveryPlan`：从库里的 operations/decision/terminal 推出该从哪个状态续跑（BEV-376 起沿 answer_gate/answer_review/answer_repair/finalize/fallback 的 operation 链回放） |
| `probeAttempts.ts` | 探测次数上限与 EXHAUSTED_PROBE 常量 |
| `runtimeEvents.ts` / `traceAdapter.ts` | 运行时事件外发（`AgentEventSink`）/ 接到 trace 系统 |
| `tokens.ts` | token 估算与 `clampText` 截断；`TOKEN_BUDGET.answerQuoteMax` 是作答环 payload 引文截断预算（BEV-364） |
| **protocol/** | 协议层：类型 + `assert*` 校验器（`validation.ts`）。`shared.ts`（schema 版本、AgentPhase、Scope）、`probe.ts`（ProbeDecision/PendingDecision）、`research.ts`+`researchProcess.ts`（Evidence/ResearchState/预算）、`answer.ts`（AnswerDraft/AnswerValidation/FinalAnswer，本期未改动）、`refs.ts`（`book:`/`chapter:`/`message:` 等 ref 构造与解析，**一律走本模块不许裸切前缀**）、`runtime.ts`（事件与 PersistedOperation） |
| **context/** | 纯 Builder：`probeContext.ts`（滚动摘要 + 近期轮次 + 会话约束）、`probeContextLoader.ts`（读库组装，actor 在 execute 内调用）；旧 `researchContext.ts`（v1 base/planner/supervisor 三种上下文）已随固定阶段链下线删除——researcherLoop 的每轮上下文组装在 `research/loopMessages.ts` |
| **probe/** | 探测环（BEV-361/362）：`probeService.ts`（调模型 + 一次修复重试，非法输出绝不兜底成 direct）、`systemPrompt.ts`、`payload.ts`、`normalize.ts`（归一 + 剔除编造 ref）、`refIndex.ts`（合法 ref 索引与校验）、`recall.ts`（远距离指代按 message id 召回原文） |
| **research/** | 研究环主循环（BEV-363），见下节 |
| **answer/** | 作答环（BEV-364），见下节 |
| **summary/** | 会话滚动摘要：`summarizer.ts`（触发条件/生成）+ `patch.ts`（增量 patch 应用） |
| **persistence/** | 每表一个 store（conversation/task/operation/decision/research/summary/terminal）+ `sqlAgentRepository.ts` 拼成 `AgentRepository`；`agentDb.ts` 连接与工具 |
| **testing/** | `InMemoryAgentRepository` + `fixtures.ts`（frozenTask/各阶段决策的标准桩） |

## 研究环（research/，Researcher Loop，BEV-372/375）

**BEV-375 起 investigate 分支唯一路径是 researcherLoop**（旧 `research/researchService.ts`
的 `Plan → 执行一批检索 → Supervisor 督导 → 再规划` 固定阶段链已删除，不再有第二条编排路径，
`workflowActors.ts` 的 research actor 在 `services.researcherLoop` 缺失时直接抛错而非静默
回退）。现状是模型自由决定节奏的单一循环：`loopDriver.ts` 的 `run()`/`resume()` 每轮把工具
调用结果落 transcript 后回灌给模型，模型自行判断"还要不要继续检索"，直到调用
`submit_answer`（唯一收口出口，产出 `ResearcherLoopOutcome`）或被 Loop Guard 强制收口。要点：

- **断点续跑**：`researchSessionId = research:<taskId>`（`researchSessionIdFor`，确定性派生）；
  每轮 transcript 与候选材料落库（`persistence/registryStore.ts` / `transcriptStore.ts`），
  `run()` 内部创建会话/落种子轮都走幂等写入，故本身天然可重放；`resume()` 面向只剩
  researchSessionId、没有原始 investigate 决策的重启场景，靠 `registryRecovery.locateResumePoint`
  定位续跑点。粗粒度幂等靠 `runIdempotentOperation`，细粒度靠这里。
- **两条腿**：`tools/searchBooks.ts`（向量检索，走 Rust `search_similar_chunks`）+ `tools/searchWeb.ts`
  （联网检索 + `read_page` 翻页取正文）。web 中途不可用会被摘除来源；两条腿都没了以
  `tool_unavailable` 收口，不谎报「查不到」。
- **预算与强制收口**：`limits.ts` 的 `DEFAULT_RESEARCH_BUDGET`（searchCalls + readCalls）
  只是每次工具调用的静态上限（墙钟维度不在这里，唯一生效口径是下面的 `maxElapsedMs`）；真正兜底终止靠 `loopGuard.ts` 的 `createLoopGuard`（生产装配用
  `DEFAULT_LOOP_LIMITS`：8 轮 / 12 次检索 / 6 次翻页 / 180s 墙钟 / 连续 2 轮零新增候选），每轮
  结果落地后检查一次——命中任一维度：已有 citable 候选放行进强制收口轮（拿现有证据交差），
  一条都没有则直接 `blocked: no_usable_evidence`（继续检索也不会有更好结果，如实终止）。
  `turnProgress.ts` 从已落 transcript 的结构化结果区分真实语义零进展与可修复协议错误；后者不消耗
  普通 no-progress 预算，而由独立的连续协议修复上限收口。重复查询循环和协议修复耗尽分别落为
  `duplicate_query_loop` / `protocol_repair_exhausted`，不再统称 `no_progress`。
- **引用即晋升（BEV-373）+ 逐字验真（BEV-378）**：模型只在 `submit_answer` 正文用
  `[[cite:alias]]` 标记引用了哪些候选材料，只有被引用的候选才晋升为正式 Evidence
  （`citationPromotion.ts`，晋升幂等靠 `evidenceId = ev2_ + fnv1a(candidateRef)`）；BEV-378 起
  模型还必须交出 `citationQuotes`（逐字原文依据），`quoteVerification.ts` 在候选材料原文里
  重新定位校验，不直接采信模型声明的引文。
- **Probe V2 入口契约**：Probe 每轮恰好调用一个路由工具；首轮工具集只注册
  `answer_direct` / `request_clarification` / `report_restricted` / `begin_research`，不向 Probe
  暴露搜索工具。`begin_research` 对模型暴露扁平的 `refs` / `sourceMode`
  （required = `resolvedQuestion + refs + sourceMode + evidenceGoal + assessment`），内部协议对象
  `resolvedScope` / `sourceConstraint` 由 `probe/normalize.ts` 翻译产出——TaskContract、研究
  会话、持久化与恢复结构一概未变。`sourceMode` 枚举不含 `no_retrieval`：需要证据却被禁止检索
  只能走 `report_restricted`；缺字段、非法值、`no_retrieval` 一律协议打回，不静默回落。归一化
  器同时兼容旧外形 `resolvedScope.refs` / `sourceConstraint.mode`，供 Prompt Lab 用同一输入对
  新旧 Tool Definition 做 A/B；`allow_once` / `keep_restricted` 仍由代码钉死。
- **Turn 0 初始研究清单**：`begin_research.assessment` 由 Probe 建立，维度最小且完整，至少包含
  一个 required 项；全部维度 `status=missing`、`supportingAliases=[]`、`verdict=insufficient`。
  assessment 随 Probe operation 结果持久化，并在研究会话 Turn 0 的 `begin_research` assistant
  transcript 中重建，故无需数据库迁移，也不把内容型清单塞进 TaskContract。新 relevance 任务
  Turn 0 只有 `begin_research`，第一条实际搜索由 Researcher 在 Turn 1 发起；coverage 同一 Turn 0
  仍由代码执行结构 bootstrap，但 bootstrap 不携带也不改写 assessment。旧 operation 中已经
  持久化的 `initialSearchCalls` 仍按原语义恢复执行，只是不再由新 Probe 产生。
- **同一对话的记忆边界与复用**：当前用户消息是唯一 active goal；摘要中的历史 goal 只作背景。
  会话约束只有 `explicit_user + conversation + validated` 才能进入新任务，普通实体也不会再被当成
  待消解指代触发远程 recall。可信 prior answer 只能由代码在 `completed` + `finalize` +
  `complete` + 已物化 Evidence 且 assistant message 成功落地后写入，摘要模型提交的 provenance、validation
  与 task identity 会被剥离。`summary/taskIdentity.ts` 以冻结 TaskContract 的问题、scope targets、
  sourceConstraint、evidenceGoal 和 answerRequirements 生成确定性 identity；同一 conversation
  的 exact duplicate 会重新验证 summary → source task → terminal → finalize operation → assistant
  message 同源链，并直接复用已物化 FinalAnswer，跳过 research/review/repair。session-local `src_N`
  不跨会话复用，旧摘要缺可信字段时安全降级为不命中。
- **清单定义权唯一归 Probe，进度由代码归约**：`researchProgress.ts` 从 Turn 0
  `begin_research.assessment` 建立 canonical definition，再按已完成的 transcript tool result 和
  Registry alias 归约 `missing | supported | blocked`、attempts 与 lastUpdatedTurn。Researcher
  不得新增、删除、重排、重命名维度、降低 required 或删除既有 alias；普通提交也不能通过改写
  清单制造 complete。进度仍可从 transcript 重建，无新增数据库表，崩溃恢复与连续运行同口径。
- **研究进度增量协议（阶段 4）**：新 `search_books` / `search_web` schema 不再携带完整
  assessment，只保留 query、范围/时效参数和 gapId。`update_research_progress`
  只能在 CONTINUE 时与至少一个剩余缺口的检索同轮调用，不能单独或在终态调用；
  每轮最多一次，代码先验证 alias 和单调跃迁、落下更新结果，再执行同轮最多 3 个实际工具。
  终态直接由 `submit_answer` 的必填 assessment 原子记录完整进度。旧 transcript
  中搜索携带的 assessment 仅用于恢复兼容，不再是新运行时真值。
- **条件式 Evidence Sufficiency Gate**：`sufficiencyGate.ts` 用独立的
  `deepseek-v4-flash` JSON 调用判断当前候选是否已覆盖 Probe 固定清单；只在
  `evidenceGoal='relevance'`、目标书正文语言唯一且最近完成的搜索产生真实可引用 alias 时触发。
  `sufficiencyCheckpoint.ts` 从 canonical progress、最近搜索和 Registry 组装至多 18 条候选：
  判 `sufficient` 后下一次 Researcher 只看到普通 `submit_answer`，动态 handoff 固定
  `coverage=complete` / `assessment.verdict=sufficient_complete`，并把 canonical 已有 aliases 与
  Gate aliases 合并以保持进度单调；判 `insufficient` 后代码只允许 canonical 仍开放的 required
  gap，把新 query 映射回同 gap 原搜索的 tool/targetRefs，并经既有 `landTurn` 执行。Gate operation id
  固定为 `sufficiency_gate:<sessionId>:<sourceTurn>`，恢复重放不重复调用；模型/API/协议/映射失败
  全部 fail-open 回原 Researcher，不阻断任务。严格通过 `parseSufficiencyGateResult` 后，fresh
  operation 还会旁路记录 `sufficiency_gate_io`：包含 operation/source turn、verdict/reason、逐维
  aliases、nextQueries 和真实后续动作（`submit_answer_only | auto_search | continue_researcher`）；
  缓存恢复不重复发，原始模型文本仍独立保留在 `llm_output`。测评平台把该事件及标签
  「证据充分性判定」归到 source turn 对应的研究轮并渲染结构化卡片。常识补全只能影响语义
  判定，代码仍要求每个 `supported` 维度绑定本次可见的真实 alias。
- **研究轮次口径**：持久化 `turnCount` 仍是下一个 transcript `turnIndex`，保证恢复语义不变；
  guard 的 `maxTurns` 只计 Researcher 决策轮，不计 Probe 建立清单的 Turn 0。
- **canonical 强制收口交接**：guard 触发后，模型只能提交一次答案；required 全 supported 时只
  接受 complete，仍有开放 required gap 且已有证据时只接受 partial，并要求 limitations 覆盖这些
  gap；无可引用证据直接 blocked。模型在协议修复后仍不服从才进入 system fallback。
  `research_forced_closure` 同时记录 reason、turnIndex、canonical openGapIds 与 budgetSnapshot，
  summary trace 在异步任务启动时冻结 conversation/task/run correlation，避免跨任务串线。
- **gap 判重按研究轮（#10）**：`gapFingerprint(gapId + tool + targetRefs)` 成分不变，计数单位
  从「调用数」改为「占用过的不同 `turn_index` 数」（`registryAttemptStore.consumedGapFingerprints`
  返回轮次集合，执行器剔除当前轮后传给闸门，恢复重放因此与未中断执行判定一致）。同一 gap
  同一轮可以有多条互不重复的 query（多部分枚举题一轮多角度取证），跨轮最多占 2 轮，第 3 轮才
  `duplicate_evidence_gap`；完全相同的 query 仍由 `attemptFingerprint` 拦下。这是对「每个 gap
  只许一次」的有意放宽，由既有总搜索预算兜底；换工具/换 targetRefs 会得到新指纹（继承自旧
  语义的已知逃逸面，本次不修）。
- **证据目标**：Probe 把 `coverage | relevance` 冻结进 TaskContract（旧 JSON 缺省
  `relevance`）。coverage 首轮由代码通过既有 `search_books` 入口读取 TOC/引言/精确章节或
  短文全文，模型看过 bootstrap 结果后才能决定后续 query；章节 ref 在 gate、前端混合召回与
  Rust 向量/BM25 查询中始终保留精确 `chapter_chunk_id` 范围。
- **来源覆盖**：短文全文/章节完整读取按来源记录 `complete`，结构抽样和语义命中记录
  `partial`；完整来源的重复搜索以 `source_exhausted` 在预算 claim 前拒绝。单来源 complete
  只表示该来源已穷尽，不代表全局研究完成。
- 一条证据都没有且未强制收口 → 如实 `blocked`（`tool_unavailable` / `no_usable_evidence` 等，
  `normalizeBlockedReasonCode` 把自由 reasonCode 归一进封闭五元 union）。

Researcher 用单一 service + systemPrompt + payload builder（`researcherCall.ts` /
`researcherPrompt.ts` / `toolDefinitions.ts`），单轮模型输出经 `loopTurn.ts` 的
`callResearcherTurn` 归一 + 一次修复重试，落地渲染在 `loopLand.ts`（`landTurn`）。

## 作答环

**BEV-376 v2 终端作答闸门是唯一路径**（v1 `answer/answerService.ts` 的
`Compose → Review → Repair → Review → Finalize` 固定五方法链已随 BEV-375/BEV-368 review
删除——`composerService.ts`/`reviewService.ts`/`codeValidation.ts`/`reviewSystemPrompt.ts`
均已不存在，`answerService.ts` 现在只剩 `answerDirect` + `finalize` 两个方法）。流转细节见
顶部状态机图（`validating_answer → reviewing_answer → repairing_answer → finalizing_answer`
/ `summarizing_evidence_v2`）；本节补文件级实现细节：

- **草稿来源**：不再有独立 Compose 步骤从零综合——研究环 `submit_answer` 自带首版
  `answerDraft`（模型顶着 transcript 边研究边写）；`answer_gate.verdict` 非 `low_risk` 时
  才追加一次 `composeServiceV2.ts` 净室重写（BEV-360：只喂冻结契约 + 研究员草稿笔记 +
  **仅 citable 候选**的引文原文，非法别名在提示词层面就不存在）。
- **引用标记走别名 `src_N`**：`protocol/registry.ts` 的 `aliasFor`/`ALIAS_PREFIX='src_'`
  按候选晋升顺序确定性派发；模型只见别名、只输出 `[[cite:src_N,...]]`。BEV-373「引用即
  晋升」：只有被引用的候选才经 `research/citationPromotion.ts` 晋升为正式 Evidence；
  BEV-378 起模型还需交出 `citationQuotes`（逐字引文依据），`quoteVerification.ts` 校验后才
  采信。`answer/citations.ts` 提供标记解析/替换的纯函数（`parseCitationMarkers`/
  `replaceCitationMarkers`/`filterCitationQuotesToDraft`），供 gate/review/repair/finalize
  各处复用。
- **Gate（`answer/answerGate.ts`，纯代码零模型）**：终端闸门第一关——机械校验（会话状态、
  coverage/limitations 互斥必填、最少引用数、引用合法性、`web_required` 约束）全过后，再用
  一组代码信号（Risk Gate：答案长度/引用数/轮次等阈值，`limits.ts` 的
  `ANSWER_GATE_LOW_RISK_*` 常量）判定是否需要送语义复核。任一机械校验失败 → 直接
  `mechanical_fail`。
- **Review v2（`answer/reviewServiceV2.ts`，BEV-368 R2/R4 重设计）**：只跑代码判不了的语义
  七项（`protocol/answer.ts` `SemanticReviewCheckCode`，含 `unsupported_synthesis` 与
  `absence_handling`），沿用 verdict-first 输出（模型对
  每项输出 `{code, verdict: ok|violation, analysis}`，`reviewParse.ts` 只收 violation 项）。
  输出被截断（`finishReason='length'`）先重试一次；仍截断或解析/协议校验失败 → 不再向上
  抛错，返回 `{checks: [], degraded: true}`，路由到 fallback（BEV-368 事故复盘：旧版同错误
  路径会把整个任务判 `task_failed`，即便手里已有一份过闸答案）。
- **Repair v2（`answer/repairServiceV2.ts`）**：输入原草稿 + 一组结构化 blocking issue（Gate
  机械 issue 或 Reviewer violation）+ 允许引用的 alias→来源摘要 allowlist（会话内 citable
  候选）+ 冻结任务边界。硬约束：不新增事实性主张，只能删除/收窄/补引用 allowlist 内别名/
  降级 partial，不得引用 allowlist 外别名。BEV-360 起 repair 总额度 1→2（`recovery.ts`/
  `workflowMachine.ts` 同步）。`answer/salvageDraftV2.ts` 提供按 claimExcerpt 删句抢救整份
  草稿的兜底手法（避免一句有争议论断毁掉整份成形答案）。
- **答案语义边界与离线双评估**：compose/repair 对完整、部分与“检查范围内不存在目标内容”分别
  约束表达；absence 只能陈述已检查范围和证据边界，repair 只能单调删除/收窄，不得引入原草稿
  没有的新 alias。`src/services/__evals__/agentV2TraceEvaluator.ts` 只归约结构化 trace，按
  conversation/task/run 分别输出 ResearchTerminalEvaluation 与 FinalAnswerEvaluation；答案修复
  失败不会覆盖研究终态，旧 trace 缺字段统一为 `unknown`。
- **兜底摘要不调模型**：`answer/fallbackSummaryV2.ts` 把会话里已晋升的 `EvidenceV2Record`
  直接渲染成 `FinalAnswer`，恒 `coverage: 'partial'`（沿用 v1 决策三口径：降级摘要不代表
  研究完整）。完全没有已晋升 Evidence 时返回 `null`，`answerActorsV2.ts` 据此抛同文件的
  `NoFallbackEvidenceError`（供 `workflowMachineHelpers.fallbackFailure()` 统一识别；v1
  实现 `answer/fallbackSummary.ts` 已随遗留恢复链在 P2-9 删除）。
- **finalize 不调模型**：`answer/renderAnswerV2.ts` 机械转换——别名换成按正文首次出现顺序
  编号的 `[C n]` 角标、已引用证据结构化进 `FinalAnswer.evidence`，`coverage='partial'` 时
  追加「证据边界」区块。
- **answerDirect 是最小实现**（决策五）：单次模型调用（`answer/directService.ts`），不共享
  上述任何引用管线，产出 `evidenceIds: []`、`coverage: 'complete'`。
- **模型路由**（`llm/models.ts`，以该文件头注释为准）：2026-07-31 曾把全部任务收敛到 flash，
  2026-08-03 据 trace 实测撤销降档——`researcher` 与 `answerReviewer` 现为 **PRO** 档（flash 段
  researcher 基本丧失自主收口能力、reviewer 输出 token p50 跌到 7 形同虚设）；
  `answerComposer`/`answerDirect`/`probe` 仍为 FLASH（compose 有实测支撑，闸门 0 fallback）；
  条件式 `evidenceSufficiencyJudge` 是短 JSON 分类任务，固定 FLASH、`thinking=false`、temperature 0。

## 横切约定

- **幂等三件套**：所有阶段结果都是 `agent_operations` 的一行；`operationId` 确定性派生；恢复 = `deriveRecoveryPlan` 路由 + claim 时 `recover` 放行。**上下文组装必须在 `execute` 闭包内**（重放命中时不白跑查询，读失败不把可恢复任务搞成硬失败）。
- **协议校验**：模型输出一律过 `protocol/validation.ts` 的 assert；非法 → 服务内一次修复重试 → 仍非法抛 `ProtocolValidationError` → `failureFrom` 判为 `invalid_phase_output`（不可重试）进 failed。绝不静默兜底。
- **纯服务边界**：LLM 服务不依赖 `FrozenTask`/eventSink/仓库；需要发事件的（ref 被剔、研究进度）由 actor 传闭包（`onRefRejected`/`onProgress`/`onRound`）。
- **模型路由**：`src/services/llm/models.ts` 按角色配置（如 `probe` → DeepSeek flash、关 thinking、maxTokens 1600）。
- 历史决策的「为什么改成这样/为什么改回来」以 `[BEV-36x]` 注释形式留在 `services.ts` 与各调用点，属工作约束（不物理删除），查历史先看那里。

## 已知未接线能力（2026-07-28 核实；resume/滚动摘要已于本分支接线，见下方说明）

V2 已是生产默认链路（见「定位与接线状态」）。本节 2026-07-28 首次核实时记录了三处半成品/
未接线能力；同一分支的后续提交（`appResume.ts` / `summary/maintenance.ts` 接线）已经把其中
两条（断点恢复编排、滚动摘要生产接线）接上生产——原文对应记录已随之删除，不要再据其判断
现状，接线细节与验收标准见 `docs/agentV2-问题修复计划.md` P2-7 / P1-6。下面这条仍属实：

1. **`answer_stream` 无发射方，非流式**：`protocol/runtime.ts` 定义了 `answer_stream` 事件类型，`appEntry.ts`/`traceAdapter.ts` 也都有消费它的 `case`，但全代码库搜不到任何 `emit({ type: 'answer_stream', ... })` 的生产发射点——`answerActors.ts`/`answerActorsV2.ts` 里的 finalize/direct 等 actor 都是一次性拿到完整 `FinalAnswer` 后返回，UI 侧的"流式打字机"效果是不存在的，最终答案一次性交付（`appEntry.ts` 头注释里也写了这点）。

修复路径与优先级见 `docs/agentV2-问题修复计划.md`，本文件只如实记录现状，不代为规划修复。

## 阅读指引（按任务定位，别通读）

| 要改什么 | 读什么 |
|---|---|
| 状态流转 / 新增阶段 | `workflowMachine.ts` + `workflowActors.ts`/`answerActors.ts`（对应 actor）+ `recovery.ts` |
| 探测行为 / prompt | `probe/systemPrompt.ts` + `payload.ts` + `normalize.ts`；上下文错就再看 `context/probeContext*.ts` |
| 研究循环逻辑 | `research/loopDriver.ts`（主循环编排）；单轮落地看 `loopLand.ts`，模型调用+归一看 `loopTurn.ts`，消息组装看 `loopMessages.ts`，强制收口看 `loopGuard.ts` |
| 作答行为 / prompt / 引用规则 | `answer/composerPayload.ts` + `reviewSystemPromptV2.ts`；引用别名机制看 `citations.ts` + `research/citationPromotion.ts`；渲染/兜底看 `renderAnswerV2.ts` + `fallbackSummaryV2.ts` |
| 协议字段增删 | `protocol/` 对应文件 + `validation.ts` + 受影响 store 的序列化 |
| 落库 / 续跑 bug | `persistence/` 对应 store（研究会话见 `registryStore.ts`/`registrySessionStore.ts`/`transcriptStore.ts`）+ `research/registryRecovery.ts`（`locateResumePoint`）+ `recovery.ts` |
| 测试 | `__tests__/` 按名对应模块；桩用 `testing/` 的 fixtures 与 InMemoryAgentRepository |

# Agent V2（探测 / 研究环）

> 最后核实：2026-08-10（Research Agent 闭环重构六阶段完成：Policy + Runtime 直驱研究环，旧 Researcher 决策面已删除） · 本文是 `src/services/agentV2/` 的地图。**改 agentV2 的会话先读这份，再按「阅读指引」精准读源码，不要整目录通读。**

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
| **research/** | 研究环（Research Agent Runtime），见下节。主要文件：`loopDriver.ts`（Runtime facade：run/resume/cancel + 主循环）、`researchAgentPolicy.ts`（纯函数状态机路由）、`loopPhases.ts`（从持久化事实构造 Policy 输入）、`loopTypes.ts`（依赖形状 + AcquisitionAction）、`loopLand.ts`（单轮落地）、`loopGuard.ts`（预算/无进展兜底）、`researchStopReason.ts`（typed 终止原因）、`evidenceRevision.ts`（证据版本）、`sufficiencyGate.ts`（Evidence Decision Policy）、`sufficiencyCheckpoint.ts`（判官输入组装 + 意图→动作映射）、`coveragePolicy.ts`（Coverage Policy Gate）、`actionResolver.ts`+`actionResolverPrompt.ts`（可选换向）、`researchProgress.ts`（canonical progress 归约）、`researchOutcome.ts`（退出契约）、`toolExecutor.ts`+`tools/`（工具执行与七道闸） |
| **answer/** | 作答环（BEV-364），见下节 |
| **summary/** | 会话滚动摘要：`summarizer.ts`（触发条件/生成）+ `patch.ts`（增量 patch 应用） |
| **persistence/** | 每表一个 store（conversation/task/operation/decision/research/summary/terminal）+ `sqlAgentRepository.ts` 拼成 `AgentRepository`；`agentDb.ts` 连接与工具 |
| **testing/** | `InMemoryAgentRepository` + `fixtures.ts`（frozenTask/各阶段决策的标准桩） |

## 研究环（research/，Research Agent + Research Agent Runtime）

> 命名：领域主体叫 **Research Agent**，运行时叫 **Research Agent Runtime**。源码里的
> `Researcher*` 标识符（`ResearcherLoopService` / `ResearcherLoopDeps` / `researcherLoop`）
> 是历史名，阶段 6 只统一了注释/Trace/文案，没有做跨数十个文件的标识符改名。

**investigate 分支唯一路径是 researcherLoop**（BEV-375 起旧 `Plan → 执行 → Supervisor` 固定
阶段链已删除；`workflowActors.ts` 的 research actor 在 `services.researcherLoop` 缺失时直接
抛错而非静默回退）。

`docs/agent-v2-evidence-loop-redesign.md` 的六阶段重构完成后，研究环**不再有"模型自由决定
节奏"的循环**：语义判断收敛到唯一的 Evidence Decision Policy（Trace/UI 沿用 Sufficiency Gate
名称），状态迁移全部由纯函数 Policy 决定，工具动作由 Runtime 合成——**一轮里唯一的模型调用
就是判官**（意图映射不出动作时才额外问一次可选 Action Resolver）。

### 状态机（`research/researchAgentPolicy.ts` 定义，`loopDriver.ts` 执行）

```
PRECHECK
   │
   ├─ 有未评估 revision ─────────→ ASSESS_EVIDENCE
   ├─ 预算/来源耗尽 ─────────────→ PACKAGE_PARTIAL / BLOCKED
   └─ 其余 ───────────────────────→ ACQUIRE_EVIDENCE
                                        │
                     ┌──────────────────┴───────────────────┐
              新 revision                             无新 revision
                     │                                       │
                     v                                       v
              ASSESS_EVIDENCE                        CLASSIFY_NO_REVISION
                     │                              (empty / duplicate /
        sufficient ──┼── insufficient                protocol / failure /
             │       │        │                      source_exhausted)
             v       │        v                              │
      PACKAGE_COMPLETE│  RESOLVE_NEXT_ACTION            可换向 ─┴─ 已耗尽
                     │        │  （直接映射，             │        │
                     │        │   映射不出才问            v        v
                     │        │   Action Resolver）   PRECHECK  PACKAGE_PARTIAL
                     │        └──────→ PRECHECK                  / BLOCKED
                     └─ 预算耗尽 ─────→ PACKAGE_PARTIAL / BLOCKED
```

- 最短主路径是 `Acquire → Assess → sufficient → Exit`；"没有新证据"是显式失败边，不是裸
  `continue`——它要消费对应 streak 预算、禁止重放已消费动作，最终必须落到 partial 或 blocked。
- **最后一批新证据必须先评估再收口**：guard 判定预算/来源耗尽时，若还有未评估的 revision，
  PRECHECK 让位给 ASSESS（§3.12 故障矩阵第一行），判足即走正常提交路径（complete）。
- 出口只有三个：`PACKAGE_COMPLETE` / `PACKAGE_PARTIAL` / `BLOCKED`，全部由 Runtime 直接组装
  `submit_answer` 落地（`loopDriver.packageDirect`，`submissionOrigin='evidence_agent'`），
  answerDraft 是占位——**成文只由唯一的 Compose/Packager 做**。

### 角色分工

| 角色 | 唯一职责 | 不负责 |
|---|---|---|
| Probe | 固定 question / checklist / mode / source scope | 不执行检索、不判后续充分性 |
| Research Agent Runtime（`loopDriver.ts`） | precheck / acquire / assess / recover / exit 的确定性执行与 IO | 不重新解释证据语义 |
| Research Agent Policy（`researchAgentPolicy.ts`） | 纯函数路由：状态迁移、streak、退出矩阵 | 不查库、不调模型 |
| Evidence Decision Policy（`sufficiencyGate.ts`） | 对当前证据快照逐项评估 checklist，给 verdict + 支持别名 + 下一取证意图 | 不调工具、不写进度、不成文 |
| Action Resolver（`actionResolver.ts`，可选） | 意图无法映射 / 首次 no-revision 换向时补一个取证动作 | 不判充分性、不提交 |
| Tool Executor（`toolExecutor.ts` + `tools/`） | 执行工具调用与确定性门禁 | 不做语义判断 |
| Compose/Packager（`answer/composeServiceV2.ts`） | 依据 ResearchOutcome + citable 证据成文 | 不改 verdict/coverage/limitations |

### 关键机制

- **Evidence Revision（`evidenceRevision.ts`）**：Gate 的触发单位是"登记簿新增了可引用别名"，
  不是"发生了一次工具调用"。`search_books` / `search_web` / `read_page` 任一产生新 alias 就形成
  新 revision；空结果、被拒、完全重复的结果复用上一 revision，因此不会重复问判官。revision id
  从会话 + 契约哈希 + 别名集合确定性派生，崩溃重算必得同值。
- **Gate 幂等（§3.9）**：operation id = `sufficiency_gate:<sessionId>:<revisionId>:<contractHash>`
  （coverage 再加 `:<batchId>`）。恢复优先读已完成 operation，不重问模型、不伪造第二条 Trace。
- **Canonical progress 的唯一写入者是受校验的 Gate 判定**（`researchProgress.ts`）：`missing →
  supported` 单调，alias 只做并集；`blocked` 只来自结构化执行事实（来源耗尽 / 工具政策禁止 /
  单 gap 尝试上限）。`update_research_progress` 早已下架，模型没有写进度的权力。
- **取证意图 → 工具动作（`sufficiencyCheckpoint.ts`）**：Gate 的 `nextAcquisitions`
  （`search | expand_page`）不是调用授权。Runtime 复核 gap 是否仍开放、同 gap 有无检索模板、
  精读目标是否可读且预算够、动作是否已消费，才合成 `AcquisitionAction`（带结构化
  `origin: initial_bootstrap | gate_policy | coverage_policy | action_resolver` 与确定性
  `actionKey`，见 `loopTypes.ts` / `actionId.ts`），再过既有七道闸执行。
- **首搜由 Runtime 合成**：Probe 不再自带 relevance 首搜，Turn 0 只有 `begin_research`；
  Turn 0 的第一条检索由 `bootstrapSearchCalls` 从冻结契约确定性合成（query = resolvedQuestion，
  gapId = 入口清单第一个 required+missing 维度）。语言与目标资料明显不符时不合成，改由
  Action Resolver 起步。
- **Coverage 复合判定（§3.7，`coveragePolicy.ts`）**：`可以完成 = Semantic Gate 通过 AND
  Coverage Policy 通过`。Coverage Policy 是纯代码：从冻结 scope + 目录结构展开 required unit，
  按登记簿候选算 `unread | partial | complete`。语义已足但遍历未完时，由未覆盖单元确定性驱动
  下一次取证（`origin='coverage_policy'`）；候选按 `gap × coverageUnitRef` 分层选择并确定性
  分批，不再全局截前 18，骨架占位不算语义证据。
- **ResearchOutcome（`researchOutcome.ts`）**：退出时由代码组装 `status / assessment /
  evidenceAliases / limitations / submissionOrigin / packageTrigger`。`submissionOrigin`
  （evidence_agent / system_fallback / legacy_researcher）说的是"产物由哪条路径产生"，
  `packageTrigger`（gate_sufficient / guard_limit / protocol_fallback）说的是"为什么退出研究"，
  两者正交，Risk Gate 不得把正常的 `evidence_agent + gate_sufficient` 当成 fallback 加码复核。
- **断点续跑**：`researchSessionId = research:<taskId>`（确定性派生）；每轮 transcript 与候选
  落库，`run()` 内部创建会话/落种子轮都走幂等写入故天然可重放；`resume()` 面向只剩
  researchSessionId 的重启场景，靠 `registryRecovery.locateResumePoint` 定位续跑点。
- **两条腿**：`tools/searchBooks.ts`（向量检索，走 Rust `search_similar_chunks`）+
  `tools/searchWeb.ts`（联网检索 + `read_page` 取正文）。web 中途不可用会被摘除来源；两条腿
  都没了以 `tool_unavailable` 收口，不谎报「查不到」。
- **预算与强制收口**：`limits.ts` 的 `DEFAULT_RESEARCH_BUDGET` 是工具调用静态上限；真正兜底
  终止靠 `loopGuard.ts`（生产 `DEFAULT_LOOP_LIMITS`：8 轮 / 12 次检索 / 6 次翻页 / 180s 墙钟 /
  连续 2 轮零新增候选）。终止原因统一为 typed `ResearchStopReason`（`researchStopReason.ts`），
  guard 维度、blocked reasonCode 与 closureReason 三处映射同源，`duplicate_query_loop` /
  `protocol_repair_exhausted` / `no_new_evidence` 各自成因不再统称 no_progress。
- **系统代提交兜底**：打包落地被协议校验拒（`packageDirect` 的 catch）或恢复时读到历史"收口
  轮被全拒"的会话，都降级为 `systemForcedSubmit`——纯代码拼 partial 提交，走正常
  answerGate→review 链，保住 Evidence Summary / salvage 降级链。
- **引用即晋升（BEV-373）+ 逐字验真（BEV-378）**：终稿正文里 `[[cite:alias]]` 引用过的候选才
  晋升为正式 Evidence（`citationPromotion.ts`，幂等键 `ev2_ + fnv1a(candidateRef)`）；
  `citationQuotes` 由 `quoteVerification.ts` 在候选原文里重新定位校验。
- **Probe V2 入口契约与入口一致性校验**：Probe 每轮恰好调一个路由工具；首轮工具集只有
  `answer_direct` / `request_clarification` / `report_restricted` / `begin_research`。
  `begin_research` required = `resolvedQuestion + refs + sourceMode + evidenceGoal + assessment`，
  内部协议对象由 `probe/normalize.ts` 翻译产出。`evidenceGoal` 缺失或非法是协议错误，不再静默
  降级为 relevance；exhaustive 类作答要求 + 可解析 scope 会被要求 coverage，coverage 但 scope
  不可解析同样打回（阶段 5 入口一致性校验）。
- **Turn 0 初始研究清单**：`begin_research.assessment` 由 Probe 建立，维度最小且完整，至少一个
  required 项，全部 `status=missing`。它随 Probe operation 持久化并在 Turn 0 的 assistant
  transcript 中重建，无需数据库迁移。
- **gap 判重按研究轮（#10）**：`gapFingerprint(gapId + tool + targetRefs)` 计数单位是"占用过的
  不同 turn_index 数"，同一 gap 同一轮可多角度取证，跨轮最多占 2 轮，第 3 轮才
  `duplicate_evidence_gap`；完全相同的 query 由 `attemptFingerprint` 拦下。
- **来源覆盖**：短文全文/章节完整读取按来源记录 `complete`，结构抽样与语义命中记录 `partial`；
  完整来源的重复搜索以 `source_exhausted` 在预算 claim 前拒绝。
- 一条证据都没有且未强制收口 → 如实 `blocked`（`normalizeBlockedReasonCode` 归一进封闭 union）。

### Trace（§3.10）

- `research_agent_phase_started`（`traceSchemaVersion: 2`）逐相位发射：`precheck / acquiring /
  no_revision / assessing / packaging / blocked`，带 `acquisitionIndex`、`evidenceRevisionId`、
  `acquisitionOrigin`；历史 `research_turn_started` 语义原样冻结，只在真正执行取证的轮次发。
- `sufficiency_gate_io` 仍是判官专用事件，带 `evidenceRevisionId` / `batchId` 与 Runtime 实际
  动作 `action`：`package_complete | auto_search | auto_read_page | resolve_action`
  （阶段 6 改名，历史 NDJSON 里的 `submit_answer_only` / `continue_researcher` 仍可读）。
  跳过判定时发 `sufficiency_gate_skipped` 并带结构化 `skipReason`。
- 恢复/缓存命中不重复发相位与 IO 事件（发射点都在 operation 的 execute 闭包内，或按
  "恢复后第一轮不发"判重）。

### 迁移期遗留

- 旧 Researcher 决策面（自主取证轮、强制收口轮、submit/progress 工具面、单轮模型调用与修复
  重试）已在阶段 6 删除，生产链路零引用。**旧 transcript 的落地与重放仍完整保留**：
  `landSubmitAnswer` / `landProgressUpdates` 认得历史 `submit_answer` / `update_research_progress`
  轮，`submissionOrigin='legacy_researcher'` 仍是合法值——"新运行不产生、落地层认得"是长期契约。
- `research/researcherPrompt.ts`、`researcherCall.ts` 的两个 maxTokens 常量、
  `toolDefinitions.ts` 的 `researchPhaseTools` / `forcedClosureTools` 只剩 **dev-only** 消费方
  （Prompt 实验台 `services/__evals__/researchPromptLab.ts` 用它们重放历史研究轮），是冻结
  快照，不得被生产模块引用。

## 作答环

**BEV-376 v2 终端作答闸门是唯一路径**（v1 `answer/answerService.ts` 的
`Compose → Review → Repair → Review → Finalize` 固定五方法链已随 BEV-375/BEV-368 review
删除——`composerService.ts`/`reviewService.ts`/`codeValidation.ts`/`reviewSystemPrompt.ts`
均已不存在，`answerService.ts` 现在只剩 `answerDirect` + `finalize` 两个方法）。流转细节见
顶部状态机图（`validating_answer → reviewing_answer → repairing_answer → finalizing_answer`
/ `summarizing_evidence_v2`）；本节补文件级实现细节：

- **草稿来源：`composeServiceV2.ts` 是唯一成文环节**（阶段 4 收编 Packager 职责）。研究环
  退出时只交出结构化 `ResearchOutcome`（status/assessment/limitations/evidenceAliases）与
  citable 证据，`answerDraft` 是占位；净室 compose 依据这两样一次性写出终稿，
  coverage/limitations 由 Runtime 附加，compose 不得重判（`applyOutcomeDecision`）。历史
  `legacy_researcher` 出口的会话恢复时仍会带上要点大纲（`notes.answerDraft`），只作组织素材。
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
  `evidenceSufficiencyJudge`（Evidence Decision Policy）是短 JSON 分类任务，固定 FLASH、
  `thinking=false`、temperature 0；`researcher` 档位现在只服务 dev-only 的 Prompt 实验台，
  生产研究环已无 Researcher 模型调用。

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
| 研究循环逻辑 | 先看 `research/researchAgentPolicy.ts`（状态迁移与退出矩阵的唯一定义），再看 `loopDriver.ts`（执行与 IO）；单轮落地看 `loopLand.ts`，判官输入/意图映射看 `sufficiencyCheckpoint.ts`，预算兜底看 `loopGuard.ts` |
| 作答行为 / prompt / 引用规则 | `answer/composerPayload.ts` + `reviewSystemPromptV2.ts`；引用别名机制看 `citations.ts` + `research/citationPromotion.ts`；渲染/兜底看 `renderAnswerV2.ts` + `fallbackSummaryV2.ts` |
| 协议字段增删 | `protocol/` 对应文件 + `validation.ts` + 受影响 store 的序列化 |
| 落库 / 续跑 bug | `persistence/` 对应 store（研究会话见 `registryStore.ts`/`registrySessionStore.ts`/`transcriptStore.ts`）+ `research/registryRecovery.ts`（`locateResumePoint`）+ `recovery.ts` |
| 测试 | `__tests__/` 按名对应模块；桩用 `testing/` 的 fixtures 与 InMemoryAgentRepository |

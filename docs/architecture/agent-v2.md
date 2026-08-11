# Agent V2（探测 → agent 循环）

> 最后核实：2026-08-11（agent 化硬切完成：Gate / Compose / loopDriver 编排全部拆除，investigate
> 分支收敛为一次 agent 循环） · 本文是 `src/services/agentV2/` 的地图。**改 agentV2 的会话先读
> 这份，再按「阅读指引」精准读源码，不要整目录通读。**

## 定位

`src/services/agentV2/` 是应用唯一的问答链路。UI（`ChatPanel/hooks/useChatStream.ts`）只调
`appEntry.sendMessageV2`，它内部建 xstate actor、把 `AgentRuntimeEvent` 翻译成 UI 回调
（onToken / onDone / onError / onCitations / onProgress）。数据层独占 `agent_*` 表，与旧
`ai_conversations` / `chat_evidence` 不迁移、不双写、不读取。

**控制流在模型手里**：一次 investigate 就是一段持续累积的 messages——模型发 `tool_calls`、
运行时执行工具并登记证据、把结果回灌成 `tool` 消息、模型再决定继续还是收口；某一轮它不再发
`tool_calls`，那轮的纯文本就是最终答案。没有编排层替它判断"证据够不够""下一步搜什么"。

## 总体形态

```
用户问题
  └─ Probe（廉价前置分流，一次模型调用）
       ├─ answer_direct        → answering_direct（单次模型调用直答）
       ├─ request_clarification / report_restricted → 决策卡等用户
       └─ begin_research（携带 resolvedQuestion + 资源解析结果）
            └─ agent 循环（agent_running 状态，agentAnswerActor → runAgentLoop）
                 每轮：chatStream（边流边探测）
                   ├─ 出现 tool_call 分片 → 工具轮：护栏问询 → 执行 → 证据登记 → tool 消息回灌
                   └─ 纯文本增量        → 终局轮：逐字流式上屏，即最终答案
                 收口后：出口引用软校验（打标不拦截）→ 引用晋升 → 渲染 FinalAnswer
```

- **Probe 保留**：三类非研究路径不进循环，省成本省延迟。Probe 与 agent 的衔接物是
  `resolvedQuestion` + 冻结契约里的 scope / sourceConstraint。
- **没有 Gate、没有独立 Compose、没有 allowlist**：充分性判断变成模型"要不要再调一次工具"的
  隐式决策；答案在同一段对话里写出；模型全程看到全部原始工具结果，过滤失去意义。
- **护栏是拦截者，不是驱动者**：只做去重拦截、数预算、预算见底时逼一次收口（见下）。

## 状态机（`workflowMachine.ts`）

```
routing（按 recovery.ts 推出的 recoveryState 路由到任意下方状态）
  └─ probing
       ├─(direct)──────────────────────────→ answering_direct ─→ completing
       │                                        └─(复用旧答案验真失败)→ agent_running
       ├─(investigate)─────────────────────→ agent_running
       │        ├─(onDone: FinalAnswer)     → completing
       │        ├─(AgentRunBlockedError)    → blocking
       │        └─(其余错误)                 → failing
       ├─(还要再问一次)→ persisting_decision
       │        ├─(clarify)   → awaiting_clarification ─┐
       │        └─(restricted)→ awaiting_restricted    ─┤(DECISION.RESOLVE)
       │                          resolving_decision ←──┘
       │                            └→ probing（probeAttempt + 1）
       └─(attempt+1 >= MAX_PROBE_ATTEMPTS)→ blocking（EXHAUSTED_PROBE）

completing ──(coverage='partial')──→ partial
          └─(其余)──────────────────→ completed
blocking → blocked ／ failing → failed ／ cancelling → cancelled
CANCEL 在所有执行态可达，直接切到 cancelling。
```

`agent_running` 是 investigate 分支的唯一执行态：研究 + 成文在一个幂等 operation
（`<taskId>:agent:<probeAttempt>`）里跑完，产出直接是渲染好的 `FinalAnswer`，所以 onDone 直通
`completing`——没有 validate / review / repair / finalize 的往返。

## 目录地图

| 路径 | 职责 |
|---|---|
| `controller.ts` | 对外入口：`startAgentTask` / `resumeAgentTask` → 建 actor，暴露 `getState/subscribe/resolveDecision/cancel` |
| `appEntry.ts` | 应用侧入口 `sendMessageV2`：冻结 FrozenTask、装配生产 services、runtime 事件 → UI 回调（含 `progressEventFrom` 的中文进展文案） |
| `appEntryV2Assembly.ts` | 生产 agent 驱动器装配：流式模型调用 + 工具执行器 + `withLlmTrace`（label `Agent 循环`） |
| `appResume.ts` | 启动时的断点续跑编排；结果经 `resumeDelivery.ts` 原地上屏 |
| `workflowMachine.ts` / `workflowMachineHelpers.ts` | 状态机本体与 context 小工具 |
| `workflowActors.ts` / `answerActors.ts` / `terminalActor.ts` | probe / 决策 / answerDirect / 终态持久化 actor |
| `agentAnswerActor.ts` | **investigate 分支唯一 actor**：组包 → 跑循环 → 事件适配 → 引用晋升 → 渲染 FinalAnswer |
| `services.ts` | Service 接口 + `AgentRepository` + `AgentWorkflowServices` 装配点（`AgentDriverService` 在此） |
| `operation.ts` / `recovery.ts` / `probeAttempts.ts` | 幂等 operation、恢复路由、探测次数上限 |
| `runtimeEvents.ts` / `traceAdapter.ts` / `traceLlm.ts` | 运行时事件外发、trace 接线、LLM 调用 trace |
| **agent/** | **执行核**，见下节 |
| **probe/** | 探测环：`probeService.ts`（首轮工具集见 `research/toolDefinitions.ts` 的 `FIRST_TURN_TOOLS`）、`systemPrompt.ts`、`payload.ts`、`normalize.ts`、`refIndex.ts`、`recall.ts`、`priorAnswerReuse.ts` |
| **context/** | `probeContext.ts` / `probeContextLoader.ts`：探测用的滚动摘要 + 近期轮次组装 |
| **research/** | 硬切后只剩被 agent 复用的确定性件：`tools/searchBooks.ts`（多书语义检索 + 结构邻接扩展 + CFI）、`tools/canonicalUrl.ts`、`resourceResolver.ts`、`citationPromotion.ts`+`quoteVerification.ts`（引用晋升与逐字定位）、`queryFingerprint.ts`、`actionId.ts`、`limits.ts` |
| **answer/** | `directService.ts`（direct 分支单次调用）、`citations.ts`（引用标记纯函数）、`renderAnswerV2.ts`（终稿机械渲染：别名→`[C n]` 角标 + 证据结构化） |
| **protocol/** | 类型 + `assert*` 校验器；`refs.ts` 的 ref 构造/解析**一律走本模块不许裸切前缀**；`registry.ts` 的 `aliasFor`/`ALIAS_PREFIX='src_'` 是别名唯一来源 |
| **persistence/** | 每表一个 store（conversation/task/operation/decision/registry*/summary/terminal）+ `sqlAgentRepository.ts` |
| **summary/** | 会话滚动摘要（生成 / patch / 健康度 / 可信 prior answer） |
| **testing/** | `InMemoryAgentRepository` + `fixtures.ts` |

## 执行核（`agent/`）

全部零 IO：真实依赖由装配层注入，因此每个模块都能独立单测（`agent/__tests__/`）。

| 文件 | 职责 |
|---|---|
| `contextAssembly.ts` | `assembleTaskPacket`：产出**冻结任务包** `FrozenTaskPacket`——resolvedQuestion + 书上下文 + 最近一轮问答对 + 政策 + searchableBookIds + 会话 id。执行核只认这一个入参；`recalledMemories` 是分层记忆的空槽位 |
| `agentSystemPrompt.ts` | 带占位符的模板常量 + `resolveAgentPrompt`/`buildAgentSystemPrompt`。占位符：`currentDate`/`bookContext`/`toolList`/`sourcePreference`/`resolvedQuestion` |
| `tools.ts` | 三件工具的 OpenAI function schema + 政策裁剪（`buildAgentTools`） |
| `toolRuntime.ts` | 工具执行 + 证据登记（`createToolRuntime`）；出参一律是"给模型看的文本"，绝不抛错中断循环 |
| `guards.ts` | 去重键、预算计数、收口判定（`createAgentGuards`） |
| `limits.ts` | 上限常量：`MAX_ROUNDS=8` / `MAX_SEARCH_CALLS=12` / `MAX_PAGE_READS=6` / `TOKEN_HARD_CAP` / `ANSWER_BUFFER_CHARS=80`。**代码常量，不做用户设置项**，调参走 Agent Lab |
| `answerStreamProbe.ts` | 终局轮探测缓冲：文本增量攒够阈值或遇首个换行才当答案外流；期间出现 tool_call 分片则整段缓冲作废 |
| `agentDriver.ts` | `runAgentLoop` 循环本体 + `createStreamingModelCaller` 生产装配 |
| `exitCheck.ts` | 出口引用软校验（`checkAnswerCitations`），只打标 |
| `agentSession.ts` | 研究会话行的建立（幂等，id = `research:<taskId>`）与收口 |

### 循环（`runAgentLoop`）

每轮固定顺序：**问护栏要不要收口 → 发流式请求 → 回填 assistant 消息 → 发事件 → 若有
tool_calls 则串行执行工具**。三个终止条件：模型不再发 `tool_calls`（自然终局）、护栏强制收口
轮结束、模型调用彻底失败（返回 `kind:'error'` 形状 + 已登记证据，不产残渣摘要）。用户中止
（AbortError）原样上抛，那是取消不是失败。

- **每轮都走流式**：终局轮无法预知，而它恰是上下文最长、输出最长、最贵的一轮，"中间轮非流式 +
  终局轮重发"等于把最贵的一轮付两遍。
- **DeepSeek thinking 回路硬约束**：带 `tool_calls` 的 assistant 必须 `content:null`，且
  `reasoning_content` 原样回填，否则下一轮 400（见 `llm/types.ts`）。
- **收口轮无论模型吐什么都终止**：再放它调工具就等于护栏没触发过。

### 护栏参数与行为

| 机制 | 行为 |
|---|---|
| 精确去重 | 工具名 + 规范化参数命中过 → 不真调 API，`tool` 消息回一句"已执行过，结果同 src_X~Y，请换措辞或换工具"，不消耗预算 |
| 检索预算 `maxSearchCalls=12` | `search_book` + `search_web` 合计 |
| 读页预算 `maxPageReads=6` | `fetch_url` 单独计——一次读页吃掉几千字，混在一个池子里几次就能吃干检索额度 |
| token 硬顶 `tokenHardCap` | 最后防线，防"每轮都很肥"的极端题；日常碰不到 |
| 轮数 `maxRounds=8` | 达到即收口轮 |
| 收口 | 注入"预算已尽，基于现有证据作答，允许如实说找不到" + 本轮 `toolChoice:'none'`；只触发一次 |

护栏事件全部进 trace；`agentAnswerActor` 把四种收口类护栏（budget/round/page_reads/token_cap）
判为 `coverage='partial'`，并在正文末尾附一行统一说明——**不区分是哪种护栏触顶**，那是内部实现
细节，用户需要的只是"资料可能不完整"的信号。

### 工具层与证据登记

| 模型可见工具 | 底层 | 登记簿里的 tool 值 |
|---|---|---|
| `search_book` | `research/tools/searchBooks.ts`（多书 / 结构邻接扩展 / CFI） | `search_books` |
| `search_web` | `webSearchService.webSearch`（topic / freshness 由模型自填） | `search_web` |
| `fetch_url` | `webReadService.readWebpage`（截断如实告知模型） | `read_page` |

政策层：用户**显式** book_only → 联网两件工具根本不进工具列表；Probe **推断**的软偏好只写进
system prompt（"优先书内"），不删工具——"书内没有就该转网"的判断权留给模型。

每条结果进入模型上下文前先登记：`insertAttempt`（认领一次动作）→ `registerCandidate`（登记候选）。
**`src_N` 由登记簿分配的 `alias_ordinal` 决定，执行器不在内存里数数**——内存计数在崩溃恢复/并发
登记时必然与库错位，而 alias 是模型引用与作答渲染的唯一钥匙。`candidateRef` 按（会话, resultId）
派生，同一段材料被不同 query 搜回时幂等归回已有编号。

### 出口软校验与引用晋升

- `exitCheck.checkAnswerCitations`：解析正文里的 `[[cite:src_N]]`，产出 `zeroCitation` /
  `invalidIds` / `mismatchedAliases`（引用合法但所在句子在该证据语料里找不到 ≥16 字符逐字重合）。
  **只打标，不拦截、不重试、不 fallback**——引用对不上绝不该让用户拿不到答案。
- `research/citationPromotion.ts` 以 `soft: true` 运行：被引用过的候选晋升为正式 Evidence，
  晋升不了的不挡交付。`answer/renderAnswerV2.ts` 再把别名换成按首次出现顺序编号的 `[C n]` 角标，
  `appEntry` 翻成 UI 的 Citation / WebCitation（书内可跳 CFI，网页出 popover）。

## 事件与 trace

**runtime 事件 schema 在硬切中保持不变**，只是发射点换了人（`agentAnswerActor.adaptDriverEvent`
把驱动器事件翻成既有 kind），进度 UI 与评测采集器零改动：

| 驱动器事件（`AgentRunEvent`） | 落到哪里 |
|---|---|
| `round_started` | runtime `research_turn_started`（driver 的 round 从 1 起，turnIndex 从 0 起，减一对齐） |
| `model_call` | trace `research_transcript`（assistant 轮发了哪些工具调用；新管线不写 transcript 表，只借同一个壳） |
| `tool_result` | runtime `research_tool_finished` + trace `research_transcript` |
| 工具执行前（`onToolStarted`） | runtime `research_tool_started` |
| `guard`（收口类） | runtime `research_forced_closure` |
| 答案增量（`onAnswerDelta`） | runtime `answer_stream` |
| — | 循环开始时另发一条 runtime `research_loop_started` |

其余锚点：`answer_finalize`（含 answerBody 与 coverage）、`task_*`。Gate 专属 kind
（`sufficiency_gate_io` / `answer_gate_io` / `research_agent_phase_started` 等）已随管线删除。
LLM 调用 trace 的 label 是 `Agent 循环`（`appEntryV2Assembly.AGENT_LOOP_TRACE_LABEL`），
被 eval-platform 前端与 `scripts/agent-metrics-core.mjs` 的白名单硬编码识别，**改名要同步改那两处**。
离线评测归约见 `src/services/__evals__/agentV2TraceEvaluator.ts`（硬切阶段按 agent 事实重写）。

## UI 衔接

- **轻量进度行**：`appEntry.progressEventFrom` 把 `research_*` 事件翻成中文文案 →
  `callbacks.onProgress` → `useChatStream.progressLines`，ChatPanel 只显示最近 4 行，回答上屏即消失。
- **过程时间线**：同一串进展事件按 assistant 消息 id 存进 `useChatStream.researchTimelines`，
  `ChatPanel/researchTimeline.ts` 归约成"轮次 → 工具行（含命中数）/ 护栏行"，
  `components/ResearchTimeline.tsx` 在回答上方给一个默认折叠的「研究过程」视图。两者互补：
  进度行是"还活着"的即时提示，时间线是答案上屏后仍能回看的过程留痕。**都是 transient，不落库**
  （完整过程另有 trace NDJSON 归档）。
- **Agent Lab**（`src/pages/AgentLabPage/`，dev-only，`App.tsx` 的 `import.meta.env.DEV` 门控）：
  生产循环的观测壳，不是平行实现——`labRuntime.ts` 用生产 `runAgentLoop` +
  `createStreamingModelCaller('agentLab')` + `createToolRuntime`，只把登记簿换成内存桩（实验台
  不往真 DB 写研究会话，别名分配语义与登记簿一致）。面板里编辑的 prompt 就是生产模板
  （`agentSystemPrompt.AGENT_SYSTEM_PROMPT_TEMPLATE`），预设存 localStorage，经
  `AgentDriverDeps.systemPrompt` 覆盖注入。右栏时间线直接消费 `AgentRunEvent`，含完整 messages
  JSON 与证据快照——那是实验台的密度，不进产品面板。

## 模型路由

`llm/models.ts`：`agentResearch`（生产循环）与 `agentLab` 同为 flash 档；`probe`、`answerDirect`、
`summary` 亦为 flash。thinking 开关由装配层一处决定（`createStreamingModelCaller` 的 config）。

## 横切约定

- **幂等三件套**：每个阶段结果都是 `agent_operations` 的一行；`operationId` 确定性派生；恢复 =
  `deriveRecoveryPlan` 路由 + claim 时 `recover` 放行。**上下文组装必须在 `execute` 闭包内**。
- **协议校验**：模型输出（probe / direct）一律过 `protocol/validation.ts` 的 assert；非法 → 服务内
  一次修复重试 → 仍非法抛 `ProtocolValidationError` 进 failed。绝不静默兜底。agent 循环的答案是
  自由文本，没有协议闸，只有出口软校验。
- **纯服务边界**：执行核与 LLM 服务不依赖 `FrozenTask` / eventSink / 仓库；需要发事件的由 actor
  传闭包。
- **失败如实**：模型调用彻底失败 → `AgentRunBlockedError`（retryable，UI 出「重新回答」），文案
  如实说"检索中断"，不再有残渣摘要冒充答案。

## 阅读指引（按任务定位，别通读）

| 要改什么 | 读什么 |
|---|---|
| 循环行为 / 终止条件 | `agent/agentDriver.ts`；护栏看 `agent/guards.ts` + `limits.ts` |
| agent 的 prompt / 工具说明 | `agent/agentSystemPrompt.ts` + `agent/tools.ts`（参数说明书在 schema 里，不在 prompt） |
| 检索结果形态 / 证据登记 | `agent/toolRuntime.ts` + `research/tools/searchBooks.ts` + `persistence/registryStore.ts` |
| 注入 agent 的上下文 | `agent/contextAssembly.ts`（组包）+ `agentAnswerActor.ts`（书目与上一轮问答对的来源） |
| 引用渲染 / 跳转 | `exitCheck.ts` → `research/citationPromotion.ts` → `answer/renderAnswerV2.ts` → `appEntry.buildV1Citations` |
| 探测行为 / prompt | `probe/systemPrompt.ts` + `payload.ts` + `normalize.ts`；上下文错再看 `context/probeContext*.ts` |
| 状态流转 / 恢复 | `workflowMachine.ts` + 对应 actor + `recovery.ts` |
| 进度 / 过程视图 | `appEntry.progressEventFrom` → `ChatPanel/hooks/useChatStream.ts` → `ChatPanel/researchTimeline.ts` |
| 落库 bug | `persistence/` 对应 store（登记簿见 `registryStore.ts` / `registrySessionStore.ts`） |
| 测试 | `agent/__tests__/` 按名对应模块；桩用 `testing/` 的 fixtures 与 InMemoryAgentRepository |

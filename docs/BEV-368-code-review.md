# Review: BEV-368（Agent V2 自由 function-calling loop 重构）

`main...HEAD` · 120 files, +12911/-6018 · 2026-07-27 · sonnet/high（含直接源码核查 + 2 个后台 finder 子代理）

## 审查方式说明

本次 diff 规模（约 120 文件、+12911/-6018）远超单批直读上限。审查按用户给定的 6 个角度展开：
1. 上下文设计与前缀稳定性
2. 跨 issue 接缝一致性（ordinal/actionId/answerGate stats）
3. 并发与事务安全（alias_ordinal 分配、budget claim）
4. 状态机恢复与死代码残留
5. prompt 与代码闸门一致性
6. 硬闸顺序与终端作答闸门正确性

原计划 6 个方向各派一个后台 finder 子代理并行核查。其中「硬闸顺序与终端作答闸门」「prompt/工具描述一致性」两个方向的子代理成功返回，其发现已逐条对照源码复核。另外 4 个方向（上下文设计、跨issue接缝、并发与事务、状态机恢复/死代码）的子代理未能在等待窗口内交付可用结果，按指示改为审查者本人直接读源码核查——覆盖的文件见下方各节。

## 发现

### 1. answerGate 在会话尚未确认处于 `answer_pending`（含已终态）时就已写入 Evidence 表 `P0`

**位置**：`src/services/agentV2/answer/answerGate.ts:131-146`（`runAnswerGate`），根因写入点在 `src/services/agentV2/research/citationPromotion.ts:117-136`（`validateAndPromoteCitations` 内的 `insertEvidenceV2` 调用）

**问题**：`runAnswerGate` 在第 136 行算出 `structuralIssues(input)`（其中包含 `session.status !== 'answer_pending'` 时的 `invalid_session_state` 判定），但没有据此短路——第 138 行无条件接着调用 `validateAndPromoteCitations`。该函数只要 `answerDraft` 里的引用标记全部合法（走到 `unknown_alias`/`not_citable`/`source_forbidden`/`malformed` 判定之后仍全部通过），就会对每条被引用的候选调用 `deps.insertEvidenceV2`，把候选晋升写进 `agent_evidence` 表——这是一次真实的数据库写入副作用，发生在“这次调用要不要因为 `invalid_session_state` 被判 `mechanical_fail`”这一决定（第 166 行 `issues.length > 0` 判断）之前。

**失败场景**：`recovery.ts` 的 `recoverAnswerV2`（`src/services/agentV2/recovery.ts:296-299`）在崩溃恢复时，只要 `answer_gate` operation 尚未落库完成，就会把状态机重新路由到 `validating_answer`，再次调用 `answerActorsV2.validateAnswer`。若这段时间内会话已经因为别的原因（比如 loopDriver 的 `cancelDueToAbort` 或某次强制 `blocked`）转成了非 `answer_pending` 的终态，`requireSession` 读到的是终态会话，`runAnswerGate` 仍会照常跑一遍引用晋升——只要 `answerDraft` 引用的候选合法，Evidence 就会被真实写入一条已经终态的会话名下。这正是架构不变量第 6 条“终态 session 只读”要防的场景，只是落在 `registryEvidenceStore` 而非 `registryAttemptStore`。现有单测 `src/services/agentV2/answer/__tests__/answerGate.test.ts:167-176`（"session 非 answer_pending → mechanical_fail: invalid_session_state"）已经在断言最终 verdict 正确的同时，副作用地触发了这次不该发生的写入，只是测试没去断言 `insertEvidenceV2` 是否被调用过。

**修复建议**：在 `runAnswerGate` 里把 `structuralIssues` 中的 `invalid_session_state`（或全部 `structuralIssues`）判为非空时直接短路返回 `mechanical_fail`，不再执行 `validateAndPromoteCitations`；或者把会话状态检查前移到 `validateAndPromoteCitations` 调用之前单独 return。二选一都能在不改变对外行为（verdict 依旧是 `mechanical_fail`）的前提下消除这次多余写入。

---

### 2. system prompt 未告知模型 `submit_answer` 存在“零引用不可发布”的硬性闸门 `P1`

**位置**：`src/services/agentV2/research/toolDefinitions.ts:60-67`（`SUBMIT_ANSWER_DESCRIPTION`）、`src/services/agentV2/research/researcherPrompt.ts:16-29`（`RESEARCHER_SYSTEM_PROMPT`）；对照 `src/services/agentV2/answer/answerGate.ts:150-155`

**问题**：`answerGate.ts` 机械层硬性要求 `promotion.citations.length > 0`，否则判 `no_citations → mechanical_fail`（架构不变量第 3 条：“零引用的 retrieve 类回答不可发布”）。但 `SUBMIT_ANSWER_DESCRIPTION` 与 `RESEARCHER_SYSTEM_PROMPT` 都只讲了引用的**格式**要求（`[[cite:src_N]]`、`citable=false` 不可引、`coverage=partial` 必须给 `limitations`），从未出现“至少一条引用”这样的强制措辞。

**失败场景**：当检索全部落空或模型判断证据不足时，模型完全可能调用 `submit_answer(coverage='partial', limitations=[...])`，正文不带任何 `[[cite:src_N]]`——这在字面上完全符合两处 prompt 已述的所有规则。这份提交会在 `answerGate.ts` 被机械拒绝，消耗掉唯一一次 repair 额度（`repairServiceV2.ts`）；如果 repair 后 `allowlist` 仍为空（原本就没检索到东西），直接进入 `no_evidence_blocked`——本可以用 system prompt 里一句话规避的一整轮浪费（多一次模型调用 + 用户等待）。

**修复建议**：在 `RESEARCHER_SYSTEM_PROMPT` 或 `SUBMIT_ANSWER_DESCRIPTION` 里补一句明确的硬性要求，例如“答案正文必须至少包含一条合法 `[[cite:src_N]]` 引用，完全没有可引用证据时应如实通过 `coverage='partial'` + `limitations` 说明，而不是零引用提交”。

---

### 3. `RESEARCHER_SYSTEM_PROMPT` 的“每轮最多 3 个检索调用”未说明 `read_page` 与 `search_books`/`search_web` 共享同一并发上限 `P2`

**位置**：`src/services/agentV2/research/researcherPrompt.ts:25`；`src/services/agentV2/research/toolDefinitions.ts:52-58`（`READ_PAGE_DESCRIPTION`）；对照 `src/services/agentV2/research/loopLand.ts:150-156` 与 `src/services/agentV2/research/toolExecutor.ts:407-471`

**问题**：`toolExecutor.ts` 按调用在 `calls` 数组里的位置索引 `i >= MAX_BATCH_CONCURRENCY`（=3）直接拒绝第 4 个及以后的调用，`search_books`/`search_web`/`read_page` 三者共用同一批次的位置计数（`loopLand.ts` 注释已明确写出这一设计）。但 `RESEARCHER_SYSTEM_PROMPT` 只说“每轮最多发起 3 个检索调用”，字面上容易被理解为专指 `search_books`/`search_web`（与文中随后单独出现的“读取”`read_page` 措辞对立），`READ_PAGE_DESCRIPTION` 里也完全没提这个共享上限。

**失败场景**：模型在同一轮发起 2 个 `search_books`/`search_web`（自认为 ≤3，安全）+ 2 个 `read_page`（读取此前累积的 `citable=false` 别名），共 4 个调用。第 4 个调用会被硬拒（`concurrency_limit`），且这次拒绝发生在模型自认为遵守了“3 个检索调用”规则的情况下，容易被误判为随机故障而重复同样的批量组合。

**修复建议**：在 `RESEARCHER_SYSTEM_PROMPT` 里把“检索调用”明确改为“search_books/search_web/read_page 合计每轮最多 3 个”，或在 `READ_PAGE_DESCRIPTION` 里补一句共享上限说明。

---

## 已核实为干净的不变量

- **硬闸顺序 scope→source→capability→dedupe→budget（不变量 4）**：`research/tools/toolGate.ts` 的 `gateSearchCall` 函数体内 if/return 顺序与命名完全一致，无跳步、无提前判 budget/dedupe；全仓唯一实现，未发现分裂的第二套判定逻辑。（后台 finder 核实，审查者复核结论合理）
- **拒绝不扣预算（不变量 4）**：`registryAttemptStore.ts` 的 `deriveBudgetState`（`persistence/registryAttemptStore.ts:472-481`）显式 `AND status != 'rejected'` 过滤预算计数；`toolExecutor.ts` 的 `阶段 1` 循环里，`remainingSearchCalls -= 1` 严格发生在五道闸全部放行（`verdict.ok`）之后，所有拒绝分支（含并发上限）都不触碰预算变量，也不存在“先扣再回滚”的模式。
- **book_only 下 search_web 不会静默换源（不变量 4）**：`toolGate.ts` 对 `book_only` + `search_web` 直接 `reject('source_forbidden', ...)`；全仓未发现把被拒绝的 `search_web` 调用改写成 `search_books` 重新执行的 fallback 逻辑。
- **模型永不见内部 ID（不变量 1）**：`research/tools/toolResultView.ts` 的 `toModelCandidate` 与 `research/loopMessages.ts` 的 `renderSearchToolResult`/`assembleMessages` 全链路只暴露 `alias`（`src_N`）/`snippet`/`citable`/`source`/`locatorHint`/`budgetRemaining`，未发现 `candidateRef`/`evidenceId`/`actionId` 泄漏进模型可见文本；`researcherPrompt.ts`/`toolDefinitions.ts` 的说明性文案里也未出现这些内部标识词汇。
- **消息前缀严格稳定（不变量 5）**：`research/loopMessages.ts` 的 `assembleMessages` 只做 system + `buildContractSummary(session)` + transcript 逐条追加，不改写/重排历史；`buildContractSummary`（`research/researcherPrompt.ts:41-48`）是 `session.contract` 的纯函数，`session.contract` 在会话创建后冻结不变（`registrySessionStore.ts` 没有任何更新 `contract` 列的写入路径），故同一研究会话内每轮首条 user 消息逐字节相同，前缀缓存命中前提成立。
- **ordinal 约定跨模块一致（不变量 2 / 跨 issue 接缝）**：`research/loopLand.ts` 的 `withOrdinals`（`i+1`）、`research/actionId.ts` 的 `actionIdFor` 头注释、`research/registryRecovery.ts` 的 `resumeActionFor` 三处对“0=assistant，1..n=工具调用”的约定描述与实现完全一致，恢复重放能正确反推同一 `actionId`。
- **forced_closure 与 blocked 两种 `termination_reason` 编码互斥无歧义（跨 issue 接缝）**：`persistence/registrySessionStore.ts` 的 `markForcedClosure` 只在 `status='active'` 时写入 `forced_closure:<dimension>` 前缀（会话仍非终态）；`setSessionTermination` 写入 JSON 编码且伴随真正的终态迁移。二者不会同时存在于同一次读取里——`answerActorsV2.ts` 的 `forcedClosureOf` 只在 `outcome.kind==='answer_submitted'`（即会话处于/曾处于 `answer_pending`）路径下才被读取，此时 `termination_reason` 只可能是 `forced_closure:` 前缀或 `undefined`，不会是 JSON。
- **alias_ordinal 并发分配安全（不变量 2 / 并发）**：`persistence/registryAttemptStore.ts` 的 `registerCandidate` 采用“SELECT MAX+1 → INSERT，撞 `UNIQUE(session, alias_ordinal)` 就重取 MAX 重试（至多 5 次）”的显式退避策略，且 `candidate_ref` 幂等短路避免重放重复分配；`toolExecutor.ts` 的“阶段 1：串行门禁 + claim”循环是严格顺序 `await`，不存在同一批次内的预算 TOCTOU 竞态。
- **v1 下线后死代码引用清理干净（状态机/恢复）**：`grep` 核实 `plannerService`/`supervisorService`/`scheduler`/`researchService`/`evidenceFactory`/`decisionValidation`/`planValidation`/`composerService`/`reviewService`/`context/researchContext`/`actionDedup` 在非测试代码里只剩注释引用（历史背景说明），无任何 import/调用点；`services.ts` 确认生产装配只暴露 `researcherLoop`（无 v1 `ResearchService` 回退分支）；`workflowMachine.ts` 保留的 `finalizing`/`summarizing_evidence` 两个 v1 状态是有意保留（服务遗留 v1 数据恢复），`answering`/`reviewing`/`repairing` 三个真正下线的状态已被移除，与 `recovery.ts` 头注释描述一致。
- **v1/v2 恢复双链判定不会误判（状态机/恢复）**：`recovery.ts` 的 `recoverAfterResearch` 先 `assertResearcherLoopOutcome` 再退回 `assertResearchPhaseResult`；`protocol/validation.ts` 里 `assertResearcherLoopOutcome` 强制要求 `string(outcome.researchSessionId, ...)`，而 v1 `ResearchPhaseResult` 的 `blocked`/`completed` 形状均不含该字段，即使两者的 `kind` 枚举值有重叠（`'blocked'`），v1 数据也会在 `researchSessionId` 校验处稳定抛出 `ProtocolValidationError`，正确退回 v1 分支，不会误判。
- **Evidence 字段原样复制（不变量 3）**：`research/citationPromotion.ts:122-133` 写入 `insertEvidenceV2` 的 `sourceType`/`payload.quote`/`payload.sourceFacts`/`payload.aliasOrdinal` 全部直接取自 `candidate.*`，无重新计算或模型再加工；v2 路径的 `question_id`/`relation` 显式写 `NULL`（`registryEvidenceStore.ts:53`），不存在启发式推断成分。
- **取消不退预算（不变量 6）**：`loopDriver.ts` 的 `cancel()`/`cancelDueToAbort` 只调用 `setSessionStatusV2(..., 'cancelled')`，预算本身是 `deriveBudgetState` 现算（COUNT 查询），不存在可退的独立计数器，天然满足“取消不退预算”。
- **ProbeContext 当前用户消息重复注入（用户已知问题）**：`probe/payload.ts` 的 `taskBlock`（`task.userMessage`）与 `memoryBlock`（`memory.recentTurns`）确认同时存在，与已知基线问题描述一致；但 `context/probeContextLoader.ts`、`context/probeContext.ts`、`probe/payload.ts` 均不在本次 diff 的改动文件列表内（`probe/payload.ts` 本次唯一改动是无关的 3 行小改），首轮路由改造（BEV-369）未新增或放大这处重复——影响面与改造前一致，维持“已知、暂不在本次范围内修”的既有结论。
- **read_page 抽取的 passage 与检索 snippet 不构成冗余重复**：`research/tools/readPage.ts` 头注释 + `passageExtract.ts` 分工确认 `search_web` 只给短摘要（`snippet`），`read_page` 抽取的是全文中与研究问题相关的段落（新内容，非对 snippet 的重复渲染），未发现两者被同时冗余塞进同一条 transcript 消息的路径。

## 未覆盖 / 建议后续验证

- 本次「上下文设计」「跨 issue 接缝」「并发与事务」「状态机恢复/死代码」四个方向的后台 finder 子代理未能交付独立结果，相应内容改为审查者直接读源码核查（见上方“已核实”与发现 1），覆盖深度不如原计划的双人复核（finder + 验证）模式，建议后续如有余量可针对这四个方向再补一轮独立复核，尤其是 `toolExecutor.ts` 阶段 2（真正并发抓取阶段）的候选登记与 `answerGate.ts` 在 `repairCount ≥ 1` 分支下的 `fallback`/`no_evidence_blocked` 判定，本次未做逐行走查。
- `probe/normalize.ts`（本次改动量最大的文件之一，260+/146-）与 `probe/systemPrompt.ts` 的首轮路由细节本次只做了对照性抽查（工具描述一致性维度），未做逐分支正确性走查，建议单独一轮聚焦审查。

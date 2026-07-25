# BEV-362 上下文设计 — 实施规格（SPEC）

> 自包含开发文档。开发者仅凭本文件即可开工：涉及文件、接口签名、DB schema、
> 测试命令、验收步骤、明确不做项均已列出。
> 需求原文：Linear BEV-362「2. 上下文设计」（Agent V2 第 3/8 阶段：上下文与持久化基础）。

---

## 0. 本次需求的工作约束（硬规则，全程适用）

1. **禁止删除代码**：任何不再需要的代码一律**注释掉**，不得物理删除（含旧接口、旧字段、
   旧实现）。统一标记，便于 grep 与回溯：
   ```ts
   // [BEV-362 停用] <一句话原因>
   // <被停用的原代码……逐行注释>
   ```
2. **注释即记录**：每处注释停用，必须把「文件:行 + 被注释的原代码 + 原因」补到
   **BEV-362 的 Linear 评论区**（一处一条或合并成清单，但内容必须可追溯）。
3. 以上两条覆盖本 issue 全部改动；与常规「删无用代码」习惯冲突时，以本规则为准。

---

## 1. 定位与边界

BEV-362 被 BEV-367（已 merge：`src/services/agentV2/` 协议 + 状态机 + 恢复骨架）解锁，
**阻塞** BEV-361 探测环 / BEV-363 研究环 / BEV-366 退役。
职责 = 交付**上下文层数据结构 + 持久化 + Context Builder**，供后续两个环消费。

### ✅ 本 issue 做
- 上下文层 DB schema（迁移 v50）+ 持久化 store 层。
- DB 版 `AgentRepository`（现仅内存 testing 版），扩展新实体方法。
- 补全缺失协议类型：`RollingSummary` / `SummaryPatch` / `ResearchState` /
  `ProbeContext` / `PlannerContext` / `SupervisorContext` / `ResearchBaseContext` /
  `ConversationTurn` / `RecalledTurn` / `RefPreview` / `RefLabel` 等。
- Context Builder（**纯函数**）：`buildProbeContext` / `buildResearchBaseContext` /
  `buildPlannerContext` / `buildSupervisorContext`。
- 滚动摘要生成器 + 校验 / 失效 / 降级。
- 集中式确定性 token 估算工具 + 真实 usage 记录。
- Service 接口调整为「接收终态上下文」（见 §3）。

### ❌ 本 issue 不做（属别 issue / 需求 §7 后续讨论）
- 探测 / 研究 / 作答的**模型调用逻辑**本体（Probe/Planner/Supervisor/Answer 的
  Prompt 与推理）——BEV-361 / BEV-363。本 issue 只定义接口 + 上下文 + 纯 Builder，
  Service 实现可留最小可编译桩（或沿用 BEV-367 既有桩）。
- V1 `ai_conversations`(bookId) / `chat_evidence` 的数据迁移、双写、兼容读取、退役——BEV-366。
- 跨阶段字段交接细节、Token 预算**定值**、评测指标——需求 §7 明确后续讨论。
- 精确 tokenizer、阈值校准。
- UI 接线。

---

## 2. 现状（BEV-367 已建 vs 缺口）

**已建**（`src/services/agentV2/`）：
- `protocol/*`：`FrozenTask` `TaskContract` `ProbeDecision` `PendingDecision`
  `ResearchOutput` `Evidence`(book/web) `AgentTerminalState` `PersistedOperation`。
- `workflowMachine.ts` 状态机、`recovery.ts`（靠 operation log 幂等重放：
  `operationId(taskId, phase, attempt)` → completed result）、`services.ts`
  （`AgentRepository` 接口 + `ProbeService`/`ResearchService`/`AnswerService`）。
- `testing/InMemoryAgentRepository.ts`：**唯一**的仓库实现（仅测试用）。

**缺口**：
1. `AgentRepository` 只覆盖 task / operation / pendingDecision / terminal，**无生产持久化**。
2. 上下文层实体协议里**无存储**：conversation + 原始消息、`RollingSummary` + 指代索引、
   `ResearchState` + 工具结果、Evidence 落库（类型有、库无）。
3. 无 Context Builder；`services.ts` 的 `ProbeInput` 只有 `task`，缺 `focus`/`memory`。
4. 现有 `ai_conversations`(v14) 以 `book_id` 为界——正是本 issue 要旁路取代的（V1 不动）。
5. DB 已到 **v49**（`src/services/db.ts`，`MIGRATIONS` 数组 + `migrate()`）。新表从 **v50** 起。

---

## 3. Service 接口调整（`src/services/agentV2/services.ts`）

> 旧接口按 §0 规则**注释停用**，不删除，并记录到 Linear。

### Probe：完全接收终态上下文
```ts
export interface ProbeService {
  probe(input: PhaseCall & { context: ProbeContext }): Promise<ProbeDecision>;
}
```
- Builder 纯函数在**调用层**（Controller / workflow actor）组好 `ProbeContext`。
- `ProbeService` 只负责：`ProbeContext → 调模型 → 校验 → ProbeDecision`；
  **不再**接收 `FrozenTask` 后自查数据库 / 读历史 / 解析焦点。

### Research：循环编排器 + 每轮纯 Builder
```ts
export interface PlannerService {
  plan(input: PhaseCall & { context: PlannerContext }): Promise<ResearchPlan>;
}
export interface SupervisorService {
  supervise(
    input: PhaseCall & { context: SupervisorContext },
  ): Promise<ResearchSupervisorDecision>;
}
export interface ResearchService {
  research(
    input: PhaseCall & { task: FrozenTask; baseContext: ResearchBaseContext },
  ): Promise<ResearchPhaseResult>;
}
```
- `ResearchService` = 研究循环编排器：内部
  `buildPlannerContext(...)` → Planner → 执行工具、更新 `ResearchState` →
  `buildSupervisorContext(...)` → Supervisor，**每轮重新构建**。
- Planner / Supervisor 只收**终态**上下文；不得自拼 Prompt、查无关数据、把 DB 对象直接喂模型。
- **边界**：`ResearchState` 与迭代细节**不上浮**到 `AgentController` / 状态机
  （守 BEV-367 边界）。`ResearchPlan` / `ResearchSupervisorDecision` 本阶段可先定最小 shape，
  推理逻辑留 BEV-363。

---

## 4. 类型协议补全（新增 `src/services/agentV2/protocol/context.ts`）

对齐 `AGENT_V2_SCHEMA_VERSION`。关键类型（依需求 §3/§4/§5）：

- `RollingSummary`：严格按需求 §3 数据结构（`conversationId` `version` `schemaVersion`
  `summarizerVersion` `status: current|stale|rebuilding|failed` `coveredThroughMessageId`
  `sourceHash` `state{ activeGoal userProvidedContext constraints decisions referents
  priorAnswers openThreads corrections pendingDecisionRef }`）。
  **`state.referents` 内嵌于此**（不单独建表，见 §5 决策）。
- `SummaryPatch`：摘要模型（deepseek flash）唯一输出物，严格 Schema；模型**不得**生成资源 ID。
- `ConversationTurn` / `RecalledTurn` / `RefPreview` / `RefLabel`。
- `ProbeContext = { task, focus, memory }`（需求 §4 `ProbeInput` 结构）。
- `ResearchBaseContext`（共享基础：`resolvedQuestion` `resolvedScope` `sourceConstraint`
  + scope 内资源描述/预览/可用性 + 工具与预算）。
- `PlannerContext`（= 共享基础）；`SupervisorContext`（共享基础 + ResearchPlan 状态 +
  当前/依赖问题证据 + 标准化批次结果 + 紧凑 `attemptHistory` + 剩余预算）。
- `ResearchState`：研究**过程态**（per-question 状态、`attemptHistory`
  `useful|empty|irrelevant|failed`、标准化结果引用 `resultRef`/`evidenceId`）。
  ⚠️ 区别于已存在的 `ResearchOutput`（冻结产出）。

---

## 5. DB 迁移 v50（`src/services/db.ts` 追加 `MIGRATIONS` 条目）

新表全部新建 → `migrate()` 自动包事务，**无需**手写 `BEGIN`（仅 ALTER-重建类才需要）。
命名统一前缀 `agent_`（V1 表 `ai_conversations` 等保持不动）。

| 表 | 作用域 | 主要列 / 要点 |
|---|---|---|
| `agent_conversations` | conversation | `id`(PK, = conversationId) / `scope_kind`(book\|topic\|project) / `scope_id`(nullable) / `created_at` |
| `agent_messages` | conversation | `id`(PK) / `conversation_id` / `role` / `content` / `created_at`；键 conversationId，**非 bookId** |
| `agent_rolling_summaries` | conversation | `conversation_id`(PK) / `version` / `schema_version` / `summarizer_version` / `status` / `covered_through_message_id` / `source_hash` / `state`(JSON，含 referents) / `updated_at` |
| `agent_tasks` | task | `task_id`(PK) / `run_id` / `conversation_id` / `request`(JSON) / `contract`(JSON) / `created_at` |
| `agent_operations` | task | `operation_id`(PK) / `idempotency_key` / `task_id` / `run_id` / `phase` / `status` / `attempt` / `result`(JSON) / `updated_at`；recovery.ts 依赖 |
| `agent_pending_decisions` | task | `id`(PK) / `task_id` / `payload`(JSON) / `resolved_at`(nullable) |
| `agent_research_sessions` | research | `research_session_id`(PK) / `task_id` / `conversation_id` / `status` / `created_at`；Q ID 不跨研究复用 |
| `agent_research_state` | research | `research_session_id` / `question_id` / `status` / `attempt_history`(JSON) / `normalized_result`(JSON)；PK(session, question) |
| `agent_evidence` | research/conversation | `id`(PK) / `research_session_id` / `conversation_id` / `question_id` / `source_type`(book\|web) / `relation` / `payload`(JSON) |
| `agent_terminal_states` | task | `task_id`(PK) / `payload`(JSON) |

迁移注意：需求原文若沿用「已发布迁移不改号、未发布顺延」纪律（见 db.ts v19/v29 注释先例）；
本 issue 取 v50（v40 曾被跳过，无影响）。若合并期间被其它分支抢号，顺延取下一个可用号。

---

## 6. 持久化 Store 层（新增 `src/services/agentV2/persistence/`）

仿 `src/services/aiChatStore.ts` 风格：**纯 IO、无 Agent 逻辑、`isTauri()` 守卫、
try/catch 降级**。每实体一个 store 模块：
`conversationStore` `messageStore` `summaryStore` `taskStore` `operationStore`
`decisionStore` `researchStateStore` `evidenceStore` `terminalStore`。

- 新增 `SqlAgentRepository implements AgentRepository`（扩展后接口），委托各 store。
- **生产装配**改用 `SqlAgentRepository`；`InMemoryAgentRepository` 保留供测试。
  （若有旧装配点用内存版，按 §0 注释停用并记录，不删。）
- **删除级联**（需求 §2）：删会话 → 清 messages / summary / 指代索引（随 summary）/
  挂起任务 / 会话研究数据；**已提炼到画布的产物保留，来源标记降级**
  （复用 canvas 既有软删/降级机制，不物理删画布数据）。

---

## 7. Context Builder（新增 `src/services/agentV2/context/`，全部纯函数）

- `buildProbeContext(...)` → `ProbeContext`：
  - `task`：本轮原始问题 + 有效**会话级**约束；解 clarify/restricted 时附冻结原问题 + 本次决定。
  - `focus`：发送时冻结，仅当前选区/书/章/主题 + 本轮点名资源；**不注入**完整工作区目录。
  - `memory`：`recentTurns` 近期原文 ~1600–2000 est-token；`rollingSummary` 软上限 1000；
    `recalledTurns` **仅远距离指代**时 2–3 条带真实 ref。
  - **排除**：书籍索引状态、完整应用能力、ResearchPlan/State、SearchResult、Evidence、工具结果、完整工作区。
- `buildResearchBaseContext(...)` → `ResearchBaseContext`（共享基础，给 Planner）。
- `buildSupervisorContext(...)` → `SupervisorContext`（共享基础 + 增量，见 §3；每轮重建）。
- **作答无独立 builder**（需求 §6）：Answer 直接消费 `ResearchOutput`。仅定义装配：
  `Composer = ResearchOutput` / `Review = RO + AnswerDraft` / `Repair = RO + AnswerDraft + ValidationIssues`。

---

## 8. 滚动摘要生成器（新增 `src/services/agentV2/summary/`）

- 触发：近期逐字 > **est 2400** → 移出最旧完整轮 → 回落 est ~1800（不卡死上下界）→
  (旧摘要 + 移出消息) → `deepseek flash`(thinking=false, responseFormat=json) →
  `SummaryPatch` → **代码**做版本 / 去重 / 引用校验 / 覆盖关系 / 原子写。
  目标 ~700、软上限 est 1000（超限确定性裁剪）；**只处理已完成对话轮**。
- 模型经 `src/services/llm/models.ts` 的 category 体系接入（确认 flash 档位是否需新增 category）。
- **引用真值约束**：模型输出的 referent 必须满足 `targetRef` 存在于 Builder 提供的资源/消息
  引用集、`lastMentionMessageId` 是真实消息；否则整份 Summary 标 `stale`。
- 失效/降级：sourceHash 不一致 / 原消息变更 / 引用失效 / Schema 升级 → 标 `stale` → 从原始消息重建；
  **重建失败 → 不用摘要，只注入近期原文 + 当前焦点，必要时 clarify**。
  **摘要失败绝不阻塞用户提问，也不猜测远距离指代**。

---

## 9. Token 估算（新增 `src/services/agentV2/tokens.ts`，确定性、可替换）

- **不接 tokenizer**。集中式确定性估算，禁止业务代码散落 `text.length / 4`：
  ```ts
  export function estimateTokens(text: string): number;         // CJK≈1/字；英文按词/数字/标点；JSON 结构少量开销
  export function estimateConversationTokens(turns: ConversationTurn[]): number;
  export function estimateRollingSummaryTokens(summary: RollingSummary): number;
  ```
- 所有阈值判断只走这些函数，未来换 tokenizer 只改一处。
- 记录真实 usage 供后续校准（不影响正确性，仅影响摘要触发时机）：
  `estimatedTokens` / `actualPromptTokens` / `differenceRatio`。
- 阈值暂定：触发摘要 est>2400；裁剪目标 est~1800；Summary est>1000 触发确定性裁剪。

---

## 10. 测试（`pnpm test`，vitest）

- **迁移回归**：仿 `src/services/__tests__/canvasMigration.v28.test.ts`
  （`MIGRATIONS` 导出即为分步驱动测试而设）：升到 v49 → seed → 升 v50，校验新表结构。
- **Store round-trip**：各 store 写入→读出一致。
- **Repository 平价**：`SqlAgentRepository` 跑通 `recovery.ts` + 现有 workflow 测试
  同款用例（内存版已覆盖，SQL 版须等价，尤其 `deriveRecoveryPlan` 从 SQL 正确还原 state）。
- **Context Builder**：预算上限、排除项、recall 仅远距离触发、focus 冻结。
- **Summarizer**：SummaryPatch 校验、引用真值约束、stale→重建、重建失败降级、不阻塞提问。
- **Token 估算**：CJK/英文/JSON 用例确定性输出、阈值触发点。

---

## 11. 验收（端到端）

1. `pnpm test` 全绿（含新迁移回归 + repository 平价）。
2. 生产装配换 `SqlAgentRepository` 后，`workflowMachine` 现有测试全过（持久化契约兼容）。
3. 单会话全链路持久化 + 可断点恢复：
   写消息 → 触发摘要 → `buildProbeContext`（含摘要、排除 Evidence）→ 冻结 Task →
   research session 写 Evidence → 组 `ResearchOutput`；进程重启后 `deriveRecoveryPlan`
   从 SQL 读出正确 state。
4. V1 链路零改动：`ai_conversations`(bookId) 行为不变（不双写、不回填、不读取）。
5. `tsc && vite build` 通过（`pnpm build`）。
6. **§0 合规**：全 diff 无 `deleted:` 代码行（仅注释停用）；所有注释停用点已补到 BEV-362 评论区。

---

## 12. 建议实现顺序

A 类型协议 → B DB 迁移 v50 → C Store + SqlAgentRepository → D Token 估算 →
E Context Builder → F 滚动摘要 → G Service 接口调整 + 装配切换 → H 测试补齐。
（B/C 可先行，让持久化契约稳定；D 早做，E/F 依赖它。）

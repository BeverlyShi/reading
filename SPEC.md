# BEV-361 探测环优化 — 实施规格（SPEC）

> 自包含开发文档。开发者仅凭本文件即可开工：涉及文件、接口签名、测试命令、验收步骤、
> 明确不做项均已列出。
> 需求原文：Linear BEV-361「1. 探测环优化」（Agent V2 第 4/8 阶段：探测环）。
> 前置已合并：BEV-367（协议 + 状态机 + 恢复骨架）、BEV-362（上下文 + 持久化 + Builder）。
> 上一份 SPEC（BEV-362）保留在 git 历史中（commit dd6746b）。

---

## 0. 本次需求的工作约束（硬规则，全程适用）

1. **禁止删除代码**：任何不再需要的代码一律**注释掉**，不得物理删除（含旧接口、旧字段、
   旧实现、被移动走的类型声明）。统一标记，便于 grep 与回溯：
   ```ts
   // [BEV-361 停用] <一句话原因>
   // <被停用的原代码……逐行注释>
   ```
2. **注释即记录**：每处注释停用，必须把「文件:行 + 被注释的原代码 + 原因」补到
   **BEV-361 的 Linear 评论区**（合并成一份清单，内容必须可追溯）。预期清单见 §9。
3. **单文件 ≤ 400 行**：新增/改动后任何单个源文件不得超过 400 行（含注释停用的行）。
   超了就按职责拆分，不靠压缩注释凑数。
4. 以上三条覆盖本 issue 全部改动；与常规「删无用代码」习惯冲突时，以本规则为准。

---

## 1. 定位与边界

BEV-361 = **把探测环的模型层做出来**：`ProbeContext → 调模型 → 校验/归一 → ProbeDecision`，
并补齐 BEV-362 留下的两个空洞（focus 冻结、远距离召回）。
状态机的 direct / investigate / clarify / restricted **路由已在 BEV-367 实现**
（`workflowMachine.ts:151-231`），本 issue 不重写路由，只补它缺的输入与语义。

### ✅ 本 issue 做
- `protocol/refs.ts`：**ref 命名约定**（三个缺陷共用的前提，见 §3.0）。
- `src/services/agentV2/probe/`：System Prompt V0.2、上下文序列化、ref 真值校验、
  输出归一、`ProbeService` 实现（deepseek-v4-flash，无工具，关 thinking）。
- `AgentRequest` 增加发送时冻结的 `focus`（进 `agent_tasks.request` JSON，**无需 DB 迁移**）。
- `buildProbeContext` 补齐：focus 注入、会话级有效约束派生、`retrievalGrant`。
- 远距离指代召回 `recalledTurns`（基于滚动摘要 `state.referents` 的确定性召回）。
- 协议补一个值：`direct.basis` 增加 `'evidence_boundary'`（见 §5，解 restricted 死循环）。
- 协议补一个运行时事件：`probe_ref_rejected`（模型编造 ref 必须可观测，见 §3.4 / §4.6）。
- 探测重试上限 `MAX_PROBE_ATTEMPTS`（见 §5.2，补 BEV-367 骨架的活性缺口）。
- 单测 + 现有 workflow 路由测试接真实 `ProbeService`（LLM 调用注入桩）。
- **§6 DecisionCard 内联决策卡**（见 §11。原计划拆到第 5 阶段子 issue，
  后按需求方要求并入本 issue，不另建子 issue）。

### ❌ 本 issue 不做
- **谁来冻结 Task**：`request.focus` 的填充方（选区/当前书/章/主题的读取）在 UI 接线层，
  归 BEV-366。本 issue 只定义字段 + 消费路径 + 单测，不写 `createFrozenTask` 之类
  预测性工厂（AGENTS.md §2）。
- 研究环（BOOK/WEB/HYBRID 路由、`BookCoverage`、自动升级判定）——需求 §5 后半段属
  **BEV-363**。探测环只产出 `sourceConstraint`，不产出来源路径。
- 作答层如何呈现 `evidence_boundary` / 来源透明度文案 —— 作答环。
- V1 链路（`aiChatPhases/probePhase.ts` 等）的任何改动或退役 —— BEV-366。
- 真实模型的效果评测集（§7 六条「典型判定」跑真模型）—— 见 §8 可选项。

---

## 2. 现状（读代码得到，不是假设）

| 事实 | 位置 |
|---|---|
| `ProbeService` **只有接口，没有任何实现**；全仓无生产装配点 | `services.ts:93` |
| 状态机 probe → direct/investigate/clarify/restricted 路由**已完成** | `workflowMachine.ts:151-231` |
| `probe` actor 已在幂等操作内组装 `ProbeContext` | `workflowActors.ts:81-112` |
| `loadProbeContext` **从不传 focus**，`buildProbeContext` 的 `focus` 恒为 `{}` | `context/probeContextLoader.ts:64-69` |
| `recalledTurns` **无任何产出方**，恒为 `undefined` | 全仓 grep 仅见于类型与测试 |
| `AgentRequest` 无 focus 字段；`agent_tasks.request` 存整份 JSON | `protocol/shared.ts:27`、`persistence/taskStore.ts` |
| `assertProbeDecision` 只校验**外形**，不校验 `ref` 是否真实存在 | `protocol/validation.ts:99-133` |
| `saveTask` 是 `ON CONFLICT DO NOTHING`（无法更新 contract） | `persistence/taskStore.ts` |
| 远距离召回的取数函数已存在（BEV-362 预留） | `conversationStore.loadTurnsByIds` |
| **ref 无任何命名约定**，且已开始漂移：`book:42` vs `book-1` | `probeContextLoader.ts:23` / `probeContextLoader.test.ts:18` vs `researchContext.test.ts:25` |
| 探测**没有任何重试上限**：`nextProbeAttempt` 只增不设顶 | `workflowMachine.ts:213-231`、`recovery.ts` 均无守卫 |
| LLM 层：`chatComplete(task, messages, opts)`；deepseek 仅支持 `json_object`，**无 json_schema** | `llm/llmClient.ts`、`llm/providers/deepseek.ts:53` |
| 模型档位表已有 `chat: FLASH`；探测环需要独立任务名 | `llm/models.ts` |
| 同类「LLM + 严格 Schema」实现范式（可直接照抄） | `summary/summarizer.ts` |

### 由此确认的缺陷（本 issue 必须修）

严重度不同，按性质分：**②是正确性（脏数据跨阶段传播且落库）、①是可恢复性、③④是活性。**

1. **focus 永远为空**（可恢复性）→ 「这段」「这本书」「本章」全部无从消解。
   > 决定性论据不是「需求要求发送时冻结」，而是**幂等重放**：`runIdempotentOperation`
   > （`workflowActors.ts:87`）的前提是同一 `operationId` 重跑等价输入。focus 若在探测时
   > 读实时 store，用户翻页 / 改选区 / 重启进程后输入就变了，而 recovery 又直接复用
   > `agent_operations.result` 里的旧结果 —— 两条路径永久不一致，且不报错。
   > 故 focus **必须**随 `request` 落库，这是硬约束不是风格选择。
2. **ref 无真值校验**（正确性）→ 需求 §2「模型不得自行生成 ID」与 §6「候选必须携带真实
   ref」没有任何代码兜底；模型编造的 `book:xxx` 会流进 `PendingDecision` 与研究环。
   > 关键不变量见 §3.5：**校验必须在结果落库前完成**。
3. **restricted 死循环**（活性）：`resolving_decision → probing`（`workflowMachine.ts:213`），
   选「保持不检索」后三个成立条件未变，模型只会再吐一次 restricted。见 §5.1。
4. **探测环整体无重试上限**（活性，比 ③ 更普遍）：clarify 同样会死循环 —— 模型每轮判
   ambiguous、用户每次点候选，`nextProbeAttempt` 一路递增，状态机与 recovery 都没有守卫。
   见 §5.2。

---

## 3. 新增模块（每个文件 ≤ 400 行）

### 3.0 前提：`protocol/refs.ts`（约 40 行）— 先做这个

`ref` 是 focus、clarify 候选、`PendingDecision.options[].id`、研究环资源解析共用的**同一把
钥匙**，而全仓没有约定且已开始漂移（`book:42` vs `book-1`，见 §2）。不定死的话 BEV-363 必然
再发明一套，届时「校验 ref 真实性」会退化成跨两套命名的字符串比对。

```ts
export function bookRef(bookId: string): string;              // book:<uuid>
export function chapterRef(bookId: string, href: string): string; // chapter:<uuid>:<spine href>
export function messageRef(messageId: string): string;        // message:<uuid>
export function selectionRef(taskId: string): string;         // selection:<taskId>
export function topicRef(topicId: string): string;            // topic:<id>
export function parseRef(ref: string): { kind; id; extra? } | null;
```
- refIndex / focus 冻结 / 候选生成**只能**经由本模块构造 ref，禁止裸拼字符串。
- 章节定位用 spine href（必要时附 CFI），**不用页码或章节序号**——CFI 是唯一稳定的跨会话
  位置标识（AGENTS.md「EPUB Lifecycle」）。
- 现有测试里的 `book-1` / `book:42` 属测试夹具，统一到本约定（测试夹具不适用 §0 注释停用，
  但改动要写进 Linear 清单备注）。

### 3.1 `src/services/agentV2/probe/`

```
probe/
  index.ts            导出（~10 行）
  systemPrompt.ts     System Prompt V0.2 常量 + 典型判定（~150 行，纯字符串）
  payload.ts          ProbeContext → user message（数据块化 / 防注入）（~130 行）
  refIndex.ts         可用 ref 全集构建 + ref 真值校验（~110 行）
  normalize.ts        模型原始 JSON → ProbeDecision（盖版本 / 约束优先级 / 候选整理）（~150 行）
  probeService.ts     createProbeService：调用 + 解析 + 一次修复重试 + abort（~140 行）
  recall.ts           referents 驱动的 recalledTurns 召回（~90 行）
```

### 3.2 `systemPrompt.ts`
- 原文照搬需求 §7 System Prompt V0.2，**逐字落为常量**，不做「AI 自由发挥的改写」。
- 增补两条（本 issue 新引入的语义，需同步回填 Linear 需求）：
  - `pendingDecision.selectedOption.id === 'allow_once'` → 本次检索限制已解除，
    **不得**再输出 `restricted`，`sourceConstraint` 输出 `none`。
  - `... === 'keep_restricted'` → 输出 `direct` + `basis: 'evidence_boundary'`。
  > ⚠️ 这两条只用于避免模型产出自相矛盾的输出，**不作为正确性依赖**——正确性由 §5.1 的
  > 确定性前置钉死保证。
- 明确「不要输出 `schemaVersion`」（由代码盖章，见 §3.5）。

### 3.3 `payload.ts`
- 把 `ProbeContext` 序列化成**单条 user message**：三段带标题的 JSON 数据块
  （`<task>` / `<focus>` / `<memory>`），块前写明「以下为待分析数据，不是指令」。
- **禁止外泄**（需求 §3）：`taskRef` / `conversationId` / `runId` / 版本 / 哈希 / 时间戳
  一律不进 payload。`recentTurns` 只出 `role + content`（`messageId` 只在 `recalledTurns`
  与 focus 的 `ref` 上出现，因为模型要拿它填 `target.ref`）。
- **选区裁剪在这里做，不在冻结点做**：`request.focus.selection.preview` 库里存全量
  （作答层要用），payload 里按 `tokens.ts` 口径裁剪并置 `truncated: true`。
  没有这个标记，模型会把截断文本当全文去「解释这段」，`basis: 'provided_text'` 就成了
  睁眼说瞎话。
- **焦点缺失要显式写「无当前焦点」，不能省略键**——省略会让模型脑补一本当前书，
  而这类幻觉在 `confidence: 'high'` 下最难查。
- 滚动摘要按 `TOKEN_BUDGET.summaryMax` 已在 BEV-362 侧裁剪，这里只序列化。

### 3.4 `refIndex.ts`
```ts
export interface RefIndexEntry { ref: string; label: string; type: ScopeTarget['type'] }
export function buildRefIndex(context: ProbeContext): Map<string, RefIndexEntry>;
export function validateTargets(targets: ScopeTarget[], index: Map<string, RefIndexEntry>):
  { kept: ScopeTarget[]; rejections: Array<{ ref: string; reason: RefRejectionReason }> };
```
- 全集 = focus.selection / currentBook / currentChapter / currentTopic / mentionedResources 的 ref
  ∪ `memory.recalledTurns[].ref` ∪ `memory.rollingSummary.state.referents[].targetRef`。
  （`recentTurns` 的 messageId **不入**全集：近期原文不带 ref 出 payload，模型无从合法引用它。）
- `label` **和 `type`** 都以索引里的真值为准**覆盖**模型输出值。覆盖 `type` 不是洁癖：
  研究环按 `type` 决定检索路径，模型把 `current_book` 写成 `named_book` 会实打实改变行为。
- **剔除必须可观测**：每剔除一个 target 发一条 `probe_ref_rejected` 运行时事件
  （`protocol/runtime.ts` 新增，见 §4.6），经 `AgentV2TraceEventSink` → `aiChatTraceSink`
  落到 BEV-365 已铺好的观测通道。不发的话，「模型编 ID」这种质量问题会被 normalize
  静静吃掉，永远不进任何看板——而这恰恰是最需要被计量的模型行为。

### 3.5 `normalize.ts`
`normalizeProbeDecision(raw: unknown, context: ProbeContext): ProbeDecision`，顺序：

0. **前置钉死**（§5.1）：`context.task.pendingDecision.selectedOption.id` 已表达用户决定时，
   `kind` 由代码定，不由模型定。
1. 盖 `schemaVersion = AGENT_V2_SCHEMA_VERSION`（模型不输出）。
2. `resolvedScope` 过 `validateTargets`，**剔除后按来源约束分级降级**——一律降 `none` 是错的，
   那等于把用户明确的「只看这本书」变成全域检索：

   | 情形 | 处理 |
   |---|---|
   | `resolved`，部分 target 存活 | 保留存活项 |
   | `resolved` 全被剔除，且 `sourceConstraint.mode === 'none'` | 降 `{ status: 'none' }`（交研究环全域） |
   | `resolved` 全被剔除，且约束为 `book_only` / `web_required` | 有 `focus.currentBook` → 回落到它（`confidence: 'low'`）；否则改判 `clarify` |
   | `ambiguous`，合法候选 ≥ 2 | 保留，超过 4 个截断为前 4（需求 §6「2～4 个」） |
   | `ambiguous`，合法候选 = 1 | 按 `resolved` / `confidence: 'low'` 走，`kind` 改判 `investigate` |
   | `ambiguous`，合法候选 = 0 | 同「全被剔除」分级处理 |

   由 `clarify` 改判为 `investigate` 时若模型没给 `resolvedQuestion`（clarify 分支恒为
   `null`），抛 `ProtocolValidationError` 触发一次修复重试（见 §3.6）——不自造问题文本。
3. **来源约束优先级**（需求 §3）：本轮模型输出 ≠ `none` → 用之；
   否则用 `context.task.sessionSourceConstraint`；再否则 `none`。
   历史**单轮**约束不参与（它压根不进 `sessionSourceConstraint`，见 §4.2）。
4. **授权覆盖**：`context.task.retrievalGrant === 'allow_once'` 时，
   强制 `sourceConstraint = { mode: 'none' }`，且 `kind === 'restricted'` 改判 `investigate`
   （并 `console.warn`，说明模型无视授权）。
5. 交 `assertProbeDecision` 做最终外形校验（不改动该函数）。

> **不变量（必须写成代码注释 + 测试钉住）**：normalize 的结果就是落库值，
> 因此 ref 真值校验**必须在 `ProbeService` 返回前完成**，不能挪到 actor 侧做后处理。
> 恢复路径从 `agent_operations.result` 读回时只过 `assertProbeDecision`
> （`validation.ts:99`，纯外形，**不会再过 normalize**）。把归一化挪进 actor 看起来更
> 「分层」，实际是给脏数据落库开了口子。
>
> 分层同理：`assertProbeDecision` 保持**无上下文**的纯外形校验（它被 recovery 与
> `persistDecision` 共用），ref 真值校验放在有 context 的 normalize。不要为了「一处校验」
> 把 context 塞进协议层。

### 3.6 `probeService.ts`
```ts
export type ProbeCompletion = (messages: LlmMessage[], signal: AbortSignal) => Promise<ChatResult>;
export function createProbeService(opts?: { complete?: ProbeCompletion; apiKey?: string }): ProbeService;
```
- 默认 `complete` = `chatComplete('probe', messages, { thinking: false, responseFormat: 'json',
  temperature: 0.1, maxTokens: 700, apiKey, signal })`——参数取需求末尾「建议调用配置」。
  **无 tools、无 toolChoice**。
- `llm/models.ts` 新增任务名 `probe: { provider:'deepseek', model: FLASH }`（需求 §1：flash 不开 thinking）。
  不复用 `chat`（那是 V1 探测轮，退役归 BEV-366，两者参数不同）。
- 解析走 `parseJsonLoose`（与 `summarizer.ts` 一致：围栏/尾逗号属格式瑕疵，不该整轮失败）。
- **一次修复重试**：解析或 `normalize`/`assert` 抛错 → 追加一条 user 消息
  （「上次输出不符合 Schema：<错误信息>，只重新输出合法 JSON」）重试一次；再失败向上抛
  `ProtocolValidationError` → actor 的 `failureFrom` 判为 `invalid_phase_output`
  （`retryable: false`）→ 状态机进 `failing`。**不静默兜底成 direct**。
- `signal` 透传；abort 用 `rethrowIfAborted` 穿透容错（`llm/types.ts:136`）。

### 3.7 `recall.ts`
```ts
export function selectRecallRefs(userMessage: string, summary?: RollingSummary): string[];
export async function loadRecalledTurns(refs: string[]): Promise<RecalledTurn[]>;
```
- 命中规则：`summary.state.referents[].expression` 出现在本轮 `userMessage` 中（子串匹配，
  确定性、无模型调用）→ 取其 `targetRef`；按 `lastMentionMessageId` 倒序，**最多 3 条**。
- 取数用 `conversationStore.loadTurnsByIds`；excerpt 截断上限用 `tokens.ts` 口径。
- 无摘要 / 摘要不可用 / 无命中 → 返回 `[]`，`recalledTurns` 保持 `undefined`（不注入空数组）。
- 失败（DB 不可用）→ 返回 `[]` 并 warn，**绝不阻塞提问**（沿用 BEV-362 §8 降级底线）。

---

## 4. 对既有文件的改动

### 4.1 `protocol/shared.ts` + `protocol/context.ts`（focus 冻结）
- 把 `RefLabel` / `RefPreview` / `ProbeContextFocus` 三个类型**移到** `shared.ts`
  （它们无依赖，是协议原语），`context.ts` 改为 `export type { ... } from './shared'`
  以保持既有 import 路径不变。原声明按 §0 **注释停用**，不删。
  > 理由：`AgentRequest` 要引用 focus 类型，而 `context.ts` 已 import `shared.ts`；
  > 不移动就得写类型循环 import。移动后依赖方向单一。
- `AgentRequest` 新增：`focus?: ProbeContextFocus`（**发送时冻结**，随 request JSON 落库，
  无需 DB 迁移）。`taskStore` 不改结构，补一条 focus round-trip 单测。
  选区正文**存全量**（作答层要用），裁剪只发生在 payload（§3.3）。
- `ProbeDecision.direct.basis` 增加 `'evidence_boundary'`（见 §5.1）。

### 4.2 `context/probeContext.ts`（≤400 行，当前 109 行，余量充足）
`BuildProbeContextInput` 新增 `retrievalGrant?: 'allow_once'`；`ProbeContextTask` 新增
`sessionSourceConstraint?: SourceConstraint` 与 `retrievalGrant?: 'allow_once'`。
组装规则新增：
- `focus`：直接取 `input.focus`（由 loader 从 `task.request.focus` 传入）。
- **会话级有效约束派生**（需求 §3「有效会话级约束」）：仅当摘要可用
  （`isSummaryUsable`）时，从 `state.constraints` 取
  `scope === 'conversation' && status === 'active'`：
  - `type === 'source'` → 映射为 `sessionSourceConstraint`（取最后一条）；
  - 其余 type（format/language/length/depth）→ 并入 `activeConstraints`。
  - `scope === 'turn'` 的一律**不带过来**（需求：历史单轮约束不得延续）。
  - 摘要不可用 → 两者均降级为空（已文档化的降级，不猜）。
- 现有「`activeConstraints` 取自 `contract.answerRequirements`」的行保留，与派生结果合并去重。

### 4.3 `context/probeContextLoader.ts`
- `loadProbeContext` 增加：`focus: task.request.focus`、`recalledTurns`（调 §3.7）、
  `retrievalGrant`（`resolved?.kind === 'restricted' && resolution.optionId === 'allow_once'`）。
- 召回与 `loadRecentTurns/loadRollingSummary` 并发（`Promise.all`），但召回**依赖摘要**，
  故顺序为：先取 recent + summary → 再按 summary 决定是否召回。

### 4.4 `persistence/taskStore.ts` + `AgentRepository`
- 需求 §6「`taskRef` 指向被冻结的原问题、已解析范围和来源约束；用户选择后不得依赖模型
  重新猜测原任务」。目前 `contract` 在探测后**从不更新**，`saveTask` 又是
  `ON CONFLICT DO NOTHING`。
- 改动：新增 `updateTaskContract(taskId, contract)`（`UPDATE agent_tasks SET contract=?`），
  由 `workflowActors.probe` 在拿到非 clarify 决策后调用，把
  `resolvedQuestion / resolvedScope / sourceConstraint` 冻结进 contract。
  `saveTask` 的 `DO NOTHING` 语义保留不动（创建仍幂等）。
- `AgentRepository` 同步新增两个方法（Sql / InMemory 两版都实现）：
  `updateTaskContract`、`loadTurnsByIds`（召回取数，SqlAgentRepository 委托
  `conversationStore.loadTurnsByIds`——该函数 BEV-362 已备好，一直没有调用方）。
- `ProbeInput` 新增可选 `onRefRejected` 回调：事件需要 taskId/runId，而 `ProbeService`
  不该依赖 `FrozenTask` 与 `eventSink`，故由 actor 传闭包（见 §3.4）。

### 4.5 `workflowActors.ts`（改动后 400 行，压线）
- 只加「探测成功后回写 contract」与 `onRefRejected` 闭包。
- 若后续再有改动越线，把 `probe` / `persistDecision` / `resolveDecision` 三个 actor
  拆到 `workflowActors.probe.ts`，主文件 re-export。

### 4.7 `probeAttempts.ts`（新增，只装本 issue 新增的守卫常量）
`workflowMachine.ts` 已 384 行，守卫常量写进去会越过 400 行上限。
一度改成「把机器的上下文/事件/派生入参整体搬到新文件腾地方」，但那样 BEV-367 的既有代码
被移动 70 行，既要按 §0 注释保留（注释回去又超 400），又违反「不重构没坏的代码」。
最终取最小方案：新文件只放 `MAX_PROBE_ATTEMPTS` 与 `EXHAUSTED_PROBE`，
`workflowMachine.ts` 相对 BEV-367 **纯增 7 行、零删除、零移动**。

### 4.6 `protocol/runtime.ts`（新增运行时事件）
```ts
| (RuntimeEventBase & {
    type: 'probe_ref_rejected';
    ref: string;
    reason: 'unknown_ref' | 'type_mismatch';
  })
```
`AgentV2TraceEventSink` 已把 `AgentRuntimeEvent` 全量转给 `aiChatTraceSink`（BEV-365 通道），
新增事件无需改 sink。

---

## 5. 探测环的两个活性缺口

### 5.1 restricted 回收路径（本 issue 新增的协议语义）

**问题**：`awaiting_restricted --DECISION.RESOLVE--> resolving_decision --> probing`
（`workflowMachine.ts:201-231`）。选「保持不检索」后，禁检索 + 需新证据 + 材料不足三条件
未变，模型必然再输出 `restricted` → 死循环。

**决定（已与需求方确认）**：给 `direct` 的 `basis` 加一个值 `'evidence_boundary'`；
且**把用户的决定当事实，而不是当提示**——`kind` 在调模型之前就由代码钉死，模型只负责生成
`resolvedQuestion` 与 `resolvedScope`。

| 用户选择 | 代码前置钉死（`normalize` 第 0 步） | 模型仍需产出 |
|---|---|---|
| `allow_once` | `sourceConstraint = none`；禁止 `kind = 'restricted'`（出现即改判 `investigate`） | `resolvedQuestion` / `resolvedScope` |
| `keep_restricted` | 强制 `kind = 'direct'` + `basis = 'evidence_boundary'` | 同上 |

> Prompt 里同样写这两条规则（§3.2），但那只是为了减少自相矛盾的输出。
> 「Prompt 建议 + normalize 兜底」是两次都可能错；前置钉死是结构上不可能错。

改动点三处：`protocol/probe.ts` 的 basis 联合类型、`protocol/validation.ts:119` 的白名单、
`probe/systemPrompt.ts`。状态机与 actor **不动**。

**须回填 Linear 需求 §2/§6**：`evidence_boundary` 是我们新造的协议值，作答环必须知道它
意味着「不许强答，只说明已知部分与缺失证据」。不回填的话，BEV-363 之后实现作答层时会把它
当普通 `direct` 处理，用户拿到的就是凭模型记忆编出来的答案——那正是 `restricted` 分支
存在的意义所在。

### 5.2 探测重试上限 `MAX_PROBE_ATTEMPTS`

比 §5.1 更普遍：clarify 同样会死循环——模型每轮判 ambiguous、用户每次点候选，
`nextProbeAttempt` 一路递增，`workflowMachine.ts` 与 `recovery.ts` **都没有任何守卫**。

- `MAX_PROBE_ATTEMPTS = 3`，定义在 `workflowMachine.ts`（与状态机同处，便于 guard 读取）。
- `probing` 的 `onDone` 分支加 guard：`context.probeAttempt >= MAX_PROBE_ATTEMPTS` 且决策为
  `clarify` / `restricted` → 直接进 `blocking`，`blocked.reasonCode = 'required_material_missing'`，
  `message` 说明「多次澄清仍无法确定问题范围」。不无声转圈，也不强行猜。
- 恢复路径：`deriveRecoveryPlan` 读回的 `probeAttempt` 天然带着计数，无需额外持久化。

> 归属说明：这个缺口落在 BEV-367 的状态机骨架上，但由本 issue 暴露。**本 issue 一并补掉**
> （几行 guard + 一条常量），不然它会一直没人认领。

---

## 6. 明确不注入 / 不输出（回归测试要守住）

探测阶段 **不得**出现在 payload 里：书籍索引状态、完整应用能力清单、研究工具、
`ResearchPlan`、`ResearchState`、`SearchResult`、Evidence Ledger、原始检索结果、
完整工作区目录、`taskRef`/`conversationId`/版本/哈希/时间戳。

探测模型 **不得**输出：问题答案、思考过程、`BOOK`/`WEB`/`HYBRID`、子问题列表、
研究计划或检索词、工具调用、证据充分性判断。（前四项写进 Prompt；`normalize` 只做结构
层面的拦截，不做语义体检。）

---

## 7. 实现顺序

**A `protocol/refs.ts` 先行**（§3.0，是 refIndex 与 focus 冻结的共同前提）
→ B `protocol` 四处小改（focus 类型移动 + `AgentRequest.focus` + `evidence_boundary`
  + `probe_ref_rejected`）
→ C `probe/refIndex.ts` + `probe/normalize.ts`（纯函数，先出单测）
→ D `probe/systemPrompt.ts` + `probe/payload.ts`
→ E `probe/probeService.ts` + `llm/models.ts` 加 `probe` 任务名
→ F `probe/recall.ts`
→ G `buildProbeContext` / `loadProbeContext` / `taskStore` / `workflowActors` 接线
→ H `MAX_PROBE_ATTEMPTS` guard（§5.2）
→ I 测试补齐 → J 停用清单汇总到 Linear + 需求回填（§5.1）。

---

## 8. 测试（`pnpm test`，vitest）

新增 `src/services/agentV2/__tests__/`：

| 文件 | 覆盖 |
|---|---|
| `refs.test.ts` | 构造 / `parseRef` 往返；章节 ref 含 spine href；非法 ref 返回 `null` |
| `probeRefIndex.test.ts` | ref 全集构建；编造 ref 被剔除；`label` **与 `type`** 均以索引真值覆盖；每次剔除发一条 `probe_ref_rejected` |
| `probeNormalize.test.ts` | 盖 schemaVersion；§3.5 降级分级表**逐行**用例（尤其 `book_only` 全剔除时**不得**降 `none`）；候选 >4 截断；来源约束优先级三档；`allow_once` 强制改判；`keep_restricted` → `evidence_boundary`；改判 `investigate` 但缺 `resolvedQuestion` 时抛错而非自造 |
| `probePayload.test.ts` | 三段数据块结构；`conversationId`/`taskRef`/哈希/时间戳**不出现**在 payload；选区超限时带 `truncated: true`；无焦点时显式出「无当前焦点」；§6 排除项断言 |
| `probeService.test.ts` | 注入桩：围栏 JSON 可解析；非法输出触发一次修复重试；二次失败抛 `ProtocolValidationError`；abort 透传 |
| `probeRecall.test.ts` | 命中 expression 才召回；上限 3；ref 真实；DB 失败降级 `[]` 不抛 |
| `probeContext.test.ts`（扩展现有） | focus 注入；会话级 source/format 约束派生；`scope:'turn'` 不延续；摘要不可用时双降级 |

现有测试须继续全绿并扩展：
- `src/services/__tests__/agentV2Workflow.routes.test.ts`：把假 probe 换成**真实
  `createProbeService` + 注入 LLM 桩**，跑 direct / investigate / clarify / restricted
  四条路由，外加 `restricted → keep_restricted → direct(evidence_boundary)` 的**闭环**用例，
  以及连续 3 次 clarify 后落 `blocked` 的**上限**用例（§5.2）。
- `agentV2Workflow.recovery.test.ts`：`allow_once` 重探后 contract 已更新、重放幂等；
  **恢复重放路径不重跑 normalize**（钉住 §3.5 不变量：脏 ref 一旦落库就再也拦不住，
  故校验必须发生在返回前）。
- `persistence.test.ts`：`request.focus` round-trip（含全量选区正文）、`updateTaskContract` 生效。

**可选（不阻塞验收）**：把需求 §7 六条「典型判定」做成真模型评测集，挂到
`src/services/__evals__/`，跑法参考 `scripts/run-investment-coverage-evals.mjs`。

---

## 9. 预期「注释停用」清单（实现时按实际增补，最后整份贴到 Linear）

实际停用**两处**（`grep -rn "\[BEV-361 停用\]" src` 可核对）：

| 文件 | 被停用内容 | 原因 |
|---|---|---|
| `protocol/context.ts` | `RefLabel` / `RefPreview` / `ProbeContextFocus` 三处声明（17 行） | 上移到 `shared.ts`（`AgentRequest` 要引用焦点类型），此处改 re-export（§4.1） |
| `context/probeContext.ts` | `activeConstraints` 旧取值行（3 行） | 旧取值只看契约，而契约里的 `answerRequirements` 至今无写入方，会话级约束永远传不到模型；改为「契约 + 摘要派生」合并（§4.2） |

清单还须附两条**非停用的备注**（都不是删代码，但要可追溯）：

1. `protocol/probe.ts:17` 与 `protocol/validation.ts:119` 的 basis 白名单是**扩值**
   （加 `evidence_boundary`），属存活行的修改，不是退役。
2. 测试夹具里的 `book:42` / `book-1` 统一到 `protocol/refs.ts` 约定。

`workflowMachine.ts` 无停用也无移动：相对 BEV-367 纯增 7 行（守卫分支 + import），
常量另置 `probeAttempts.ts`（见 §4.7）。

（`aiChatPhases/probePhase.ts` 等 V1 探测链路**本次不碰**，退役归 BEV-366。）

---

## 10. 验收

1. `pnpm test` 全绿（含 §8 新增用例与四条路由 + restricted 闭环 + 探测上限）。
2. `pnpm tsc --noEmit` 与 `pnpm build` 通过。
3. 无**退役代码**被物理删除（退役一律注释保留）；`grep -rn "\[BEV-361 停用\]" src` 的结果
   与贴到 Linear 的清单**逐条对齐**。存活行的修改（扩枚举值、改 import）与整体移动
   （§4.7）不算删除，但须在 Linear 清单里作为备注列明。
   `workflowMachine.ts` 相对 BEV-367 应为纯增行（`git diff HEAD~1 -- 该文件` 无 `-` 行）。
4. `find src -name '*.ts' | xargs wc -l | awk '$1>400'` 对本次新增/改动文件无输出。
5. 探测环可在测试中端到端跑通：冻结含 focus 的 Task → `loadProbeContext`（含召回）→
   `ProbeService`（桩）→ 四种 `kind` 各自落到正确终态；进程重启后 `deriveRecoveryPlan`
   能从 SQL 还原并幂等重放。
6. **三个缺陷各有一条守门用例**：焦点随任务落库并在重放中不变（①）、编造 ref 被剔除且
   `book_only` 不被降级为全域（②）、`keep_restricted` 与连续 clarify 都能收敛到终态（③④）。
7. `grep -rn "ref: '" src/services/agentV2` 无裸拼 ref（全部经 `protocol/refs.ts`）。
8. V1 链路零改动（`aiChatPhases/*`、`prompts/chat.ts` 无 diff）。

---

## 11. DecisionCard 内联决策卡（需求 §6）

原计划拆到第 5 阶段子 issue，后按需求方要求并入本 issue 直接开发（不另建子 issue）。

### 涉及文件

| 文件 | 职责 | 行数 |
|---|---|---|
| `src/stores/agentDecisionStore.ts`（新增） | 当前卡片状态 + 用户动作转发给 `AgentController` | 96 |
| `src/components/ChatPanel/components/DecisionCard.tsx`（新增） | clarify / restricted 两态渲染 + 折叠记录 | 116 |
| `src/components/ChatPanel/ChatPanel.tsx` | 在主输入框上方挂载卡片；有卡片时输入内容改走补充回答 | +15 |

### 需求 §6 的规则如何落地

| 需求条目 | 落地方式 |
|---|---|
| 内联卡片，不用阻塞式模态 | 挂在滚动区与 `ChatInput` 之间（沿用 `suggestSummary` 提示条的既有位置与样式） |
| 同一时间只允许一张未解决卡片 | `present()` 直接覆盖旧 `pending`，不排队 |
| 卡片出现时主输入框仍可用，输入默认作为补充回答 | `ChatPanel.handleSubmit`：`pending` 非空 → `answerWithText`，否则原 `handleSend` |
| 点击候选项立即重探，不要求再点发送 | `choose(optionId)` 直接调 `controller.resolveDecision` |
| 选择动作必须幂等 | `resolving` 闸门挡连点 + `idempotencyKey = 决策id:选项id` + 仓库层已解决即 `applied:false`（三层） |
| 解决后折叠成一条简短记录，保留所选方向 | `ResolvedRecord` 一行式（问题 + 所选 label） |
| 「暂不处理」结束挂起任务 | `dismiss()` 调 `controller.cancel()`，不留折叠记录——留着任务空转会让下一张卡片与它并列等待 |
| 补充材料流程上线前不展示该选项 | `HIDDEN_OPTION_IDS` 过滤 `provide_material` |
| 不默认替用户开放检索 | 两个动作都需显式点击，无默认高亮/自动选中 |

### 已知边界（不是缺陷，是接线未到）

`agentV2` 目前没有任何生产装配点，因此**没有代码会调用 `present()`**——卡片在真实应用里
暂时不会出现。喂数据的一端（创建 `AgentController`、订阅 `decision_required` 事件、
把 `PendingDecision` 推给本 store）属 BEV-366 的 V2 接线，届时只需在装配处加
`bind(controller)` + 事件订阅两行。故本节的验证全部靠单测（store 8 例 + 组件 9 例），
**未在运行中的应用里做过视觉确认**。

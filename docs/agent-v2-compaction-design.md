# Agent V2 长上下文连续性方案

> 状态：讨论稿  
> 日期：2026-08-03  
> 范围：会话、研究与答案生成链路中的上下文压缩、阶段交接和长期状态管理  
> 不包含：Prompt 文案设计、Tool 定义调整

## 一句话说明

当一次对话或研究持续很久时，Agent V2 应在不打断用户的情况下，把已经完成的过程压缩成可继续工作的上下文快照，同时将不能丢失的约束、证据和任务状态保存在结构化事实中。

## 一、产品类比：一场分段接力赛

Agent V2 可以理解为一场由 Probe、Research、Generate 共同完成的接力赛。

- Probe 负责理解用户这次真正要解决什么；
- Research 负责围绕冻结目标寻找和判断证据；
- Generate 负责根据研究成果组织最终回答。

运动员交棒时，不需要把自己跑过的每一步重新讲一遍，只需要交付下一棒真正需要的信息。与此同时，同一名运动员跑得太久时，也需要把已经完成的过程整理成一张新的路线卡，再带着路线卡继续前进。

这里对应五种不同机制：

- **Transcript**：系统逐轮保存的原始过程记录，回答“之前具体发生了什么”；
- **Compaction**：同一上下文链过长时，将旧过程替换为新的连续性快照；
- **Working Note**：Agent 主动整理的假设、未解决问题和下一步，是可错、可改的工作记忆；
- **Authoritative State**：由代码和校验逻辑维护的约束、证据、预算等精确状态；
- **Handoff**：阶段切换时，将上游成果整理成下游可以直接消费的契约。

五者共同提供连续性，但不能混成一份通用摘要。

## 二、背景与问题

Agent V2 在一次用户请求中可能发生多次模型调用。随着交互持续，存在三类上下文增长：

1. 用户与 Agent 的多轮会话持续增长，Probe 需要理解较早的约束、纠正与指代；
2. Research 在同一次任务中反复检索、阅读和判断，研究 transcript 逐轮增长；
3. Generate、Review、Repair 之间可能产生多个草稿和审查结果。

如果把全部历史反复交给模型，会出现以下问题：

- 早期冗余内容挤占真正重要的信息；
- 输入成本和响应延迟持续上升；
- 模型更容易重复已经失败的方向，或忽略当前任务焦点；
- 上下文达到模型上限时，任务可能直接失败；
- 如果简单删除旧内容，又可能丢失用户约束、关键证据或未解决问题。

当前研究环虽然限制了轮数和单轮工具结果大小，但仍会在每轮模型调用中回灌完整 transcript。该限制控制了最坏规模，却没有保证实际 prompt 始终处于安全、聚焦的范围内。

## 三、产品目标

### 3.1 连续性

用户可以在同一个会话中持续追问。上下文被压缩后，Agent 仍能延续当前目标、有效约束和关键结论，不要求用户重新解释背景。

### 3.2 研究可靠性

长研究任务不会因为早期工具结果不断累积而失去焦点。已经找到的证据、搜索过的方向、来源覆盖和剩余预算在上下文切换后仍然准确。

### 3.3 阶段隔离

Probe、Research 和 Generate 只接收各自完成任务所需的信息。上游的探索过程不会无差别污染下游模型上下文。

### 3.4 无感运行

正常情况下，compaction 是系统内部行为：

- 不增加新的用户操作；
- 不产生独立的“正在压缩”对话轮次；
- 不改变最终答案的交付方式；
- 应用重启或任务恢复后仍能继续。

### 3.5 可审计和可恢复

Compaction 不删除原始记录。完整会话消息、研究 transcript、证据账本和阶段产物继续持久化，压缩结果只作为模型下一次调用的上下文投影。

## 四、核心产品原则

### 4.1 Compaction 跟随上下文链，而不是跟随整个 Agent

一个 Agent 内的多次模型调用不天然共享同一份上下文。只有持续追加、反复回灌的上下文链才需要 compaction。

Agent V2 有两条需要独立管理的增长链：

- 跨用户轮次增长的会话上下文；
- 单次研究任务内增长的研究执行上下文。

两者生命周期、保留内容和失效规则不同，不能使用一个全局 Agent 摘要。

### 4.2 阶段切换使用 Handoff，不使用全局摘要

Probe 进入 Research 时，交付冻结的任务目标、来源约束和证据要求；Research 进入 Generate 时，交付研究结论、证据和覆盖状态。

下游阶段不需要读取上游全部 transcript，也不应从一份跨阶段自然语言摘要中猜测权威状态。

### 4.3 Transcript 是过程真值，Compaction 是可重建快照

Compaction 允许有损压缩，适合保留任务连续性，不适合作为证据原文、预算、引用别名或冻结约束的唯一事实来源。

任何压缩快照都可以从原始记录重新生成。快照失效或生成失败时，系统不得把旧快照继续当作当前事实。

### 4.4 权威状态、工作笔记与压缩快照分离

必须机械准确的信息进入 Authoritative State，包括：

- 当前有效的会话级约束；
- 待处理决策；
- 远距离指代索引；
- 冻结任务契约；
- 研究预算与尝试记录；
- 候选证据、引用别名和来源属性；
- 来源覆盖和研究终止原因。

Agent 对当前工作的主观理解进入 Working Note，包括：

- 当前假设；
- 未解决问题；
- 已失败的推理方向；
- 下一步行动。

Working Note 属于 Anthropic 所称的 structured note-taking / agentic memory。它可以在里程碑或上下文切换前更新，但不能覆盖 Authoritative State。

用于让同一上下文链在旧历史不可见后继续工作的内容进入 Compaction，包括：

- 当前进展；
- 重要背景与阶段结论；
- 仍需继续处理的事项；
- 对下一窗口有用的连续性信息。

### 4.5 最近原文负责局部连续性

模型不应只看到压缩快照。每条上下文链都应在快照之后保留最近一段未经改写的原始内容，避免最新语气、修正和局部推理在压缩中失真。

保留范围由 token 预算决定，不采用固定消息条数作为正确性边界。

### 4.6 统一术语

为避免“Memory”同时指代 Notes 和精确数据库状态，本文不再单独使用 `Structured Memory`：

| 名称 | 本文定义 | 是否权威 |
|---|---|---:|
| Transcript | 模型和工具逐轮产生的原始过程记录 | 过程权威 |
| Compaction Snapshot | 对旧上下文的有损连续性快照 | 否 |
| Working Note | Agent 维护的假设、问题与下一步 | 否 |
| Authoritative State | 代码维护的当前有效状态 | 是 |
| Projection | Authoritative State 的模型可见视图 | 事实不改写 |
| Handoff | 阶段之间的结构化交付物 | 取决于其来源字段 |

## 五、产品流程

```text
完整会话历史
      │
      ├─ 超过会话预算 ─→ Conversation Compaction
      │                         │
      └──────────────→ 快照 + 最近原文 + 当前消息
                                │
                              Probe
                                │
                         Frozen TaskContract
                                │
                                ▼
                     Research 多轮执行上下文
                                │
              ┌─────────────────┴─────────────────┐
              │                                   │
       未超过研究预算                      超过研究预算
              │                                   │
         完整 transcript              权威状态投影 + Working Note
                                                  + 最近原文
              └─────────────────┬─────────────────┘
                                │
                  Findings + Evidence + Coverage
                                │
                             Generate
                                │
                         Review / Repair
                                │
                            最终回答
```

## 六、分阶段产品行为

### 6.1 会话 → Probe

Probe 的任务是理解当前用户意图，因此它接收：

- 当前系统规则；
- 会话 Authoritative State 的模型可见投影；
- 一份当前有效的会话 compaction；
- compaction 之后的最近原始消息；
- 当前用户消息和当前阅读焦点。

当会话再次增长到阈值时，系统基于“旧 compaction + 其后的新消息”生成新 compaction。最新快照替代旧快照承担连续性职责，但原始消息仍然保存在数据库中。

会话 Authoritative State 第一版只保留三类精确信息：当前有效的会话级约束、待决事项引用和有界的远距离指代索引。普通背景、历史回答、开放话题和纠正过程进入 transcript/compaction；纠正本身表现为对当前状态的替换，而不是无限增长的 corrections 数组。

### 6.2 Probe → Research

该边界不做会话摘要迁移。Probe 将本轮意图冻结为 TaskContract，Research 只接收与本次任务有关的目标和约束。

因此，用户较早的闲聊、澄清过程和无关历史不会进入研究上下文；仍然有效的会话约束应在冻结任务时明确写入契约，而不是依赖 Research 猜测。

### 6.3 Research 内部

Research transcript 是一次研究任务的原始过程记忆，记录每轮 assistant 决策和 tool result。它始终完整持久化，用于审计、恢复和幂等重放，但不等于适合无限回灌的当前研究状态。

Research 的 Authoritative State 已经存在于 FrozenTask、Research Registry、SearchAttempt、SearchCandidate、Evidence Ledger、预算和来源覆盖记录中。当研究 prompt 较小时，可以保留完整 transcript；当其接近预算时，模型看到的内容切换为：

- 冻结任务契约；
- 代码从 Authoritative State 确定性生成的研究状态投影；
- Research Working Note（仅在评测证明需要时启用）；
- 最近一至两轮原始 transcript。

研究事实投影必须完整呈现仍可引用的证据、已经尝试的方向、来源覆盖和剩余预算。模型不得依靠自由文本摘要还原这些信息。

Research Working Note 只保存当前假设、未解决问题、失败推理方向和下一步。它对应 Anthropic 所称的 note-taking，不保存证据原文、引用别名、预算或来源属性，也不能成为 findings 的权威来源。

### 6.4 Research → Generate

研究结束后，Generate 接收的是研究交付物，而不是研究过程：

- 任务目标与回答要求；
- findings；
- evidence ledger；
- 来源覆盖与冲突；
- 研究终止状态。

搜索顺序、中间猜测、冗余工具结果和已经解决的协议错误不进入答案生成上下文。

### 6.5 Generate → Review → Repair

生成链路使用当前状态替换，而不是不断追加全部版本：

```text
Generate：TaskContract + Evidence → Current Draft
Review：TaskContract + Evidence + Current Draft → Current Issues
Repair：TaskContract + Evidence + Current Draft + Current Issues → New Current Draft
```

正常情况下，该链路较短，不启用 compaction。旧草稿和旧审查结果可以保留用于审计，但不继续进入当前 prompt。

## 七、用户体验与降级

### 7.1 正常体验

用户无需知道 compaction 何时发生。长会话和长研究任务应像普通对话一样继续。

### 7.2 Compaction 生成失败

系统不能注入未完成或无法验证的压缩结果。应继续使用仍能安全装入窗口的原始内容，或在研究环达到安全边界时基于已有证据收口。

### 7.3 快照失效

当已被快照覆盖的原始内容发生修改，相关快照立即失效。失效快照不再进入模型上下文，只有从原始记录成功重建后才能恢复使用。

### 7.4 信息不足

Compaction 不得把“尚未找到答案”改写成确定结论。研究证据不足时，最终回答仍应如实呈现覆盖不足或材料缺失。

## 八、范围边界

### 本方案包含

- 会话上下文与研究上下文的独立预算管理；
- token 触发的会话 compaction；
- 研究 transcript 的模型可见投影；
- 会话与研究 Authoritative State 的模型可见 Projection；
- 可选、窄范围的 Research Working Note；
- 阶段间结构化 handoff；
- 原始记录保留、快照失效与恢复；
- 生成与审查链路的当前状态替换。

### 本方案不包含

- 修改 Probe、Research 或 Generate 的业务职责；
- 新增通用记事工具、任意文件系统记忆或跨任务知识库；
- 将证据原文、预算或引用别名交给模型摘要维护；
- 为了 compaction 改写搜索工具返回格式；
- 定义具体 compaction Prompt 文案；
- 仅为节省 token 删除原始消息或研究 transcript。

## 九、成功标准

### 连续性

- 长会话经过一次或多次 compaction 后，当前目标和有效会话约束仍能正确延续；
- 用户对早期内容的有效指代仍能通过索引或定向召回恢复；
- 最新修正不会被旧快照重新覆盖。

### 研究质量

- 研究上下文切换后，已有 `src_N` 引用、候选 snippet、来源属性和覆盖状态保持准确；
- Agent 不因压缩而重复已完成或已被拒绝的检索方向；
- Working Note 即使遗漏或判断错误，也不能改变研究权威状态；
- 最终答案只能引用登记簿中真实存在的证据。

### 预算与稳定性

- 每次模型调用在发出前都有可观测的实际或可靠估算 token 数；
- prompt 始终为输出和工具 schema 预留安全空间；
- 应用重启后能够从持久化状态恢复同一条上下文链；
- compaction 失败不会把任务恢复为错误的 current 状态。

### 阶段隔离

- Research 不读取完整会话 transcript；
- Generate 不读取完整研究 transcript；
- Review/Repair 不累计注入全部历史草稿和审查记录。

## 十、技术方案

### 10.1 总体架构

```text
Raw Conversation Messages ──→ Conversation Compaction ──→ Probe Context
            │                           │
            └── Conversation Authoritative State ────────┘

Frozen TaskContract ──→ Research Registry ──→ Research Prompt Projection
                              │                         │
Raw Research Transcript ──────┤                         │
Research Working Note ────────┴─────────────────────────┘

Research Result + Evidence Ledger ──→ Generate / Review / Repair
```

Transcript 负责过程真值和重建；Authoritative State 负责当前精确状态；Working Note 负责 Agent 的工作计划；Compaction/Projection 负责控制模型可见上下文。

### 10.2 会话 Compaction 数据结构

```ts
interface ConversationCompaction {
  conversationId: string
  version: number
  coveredThroughMessageId: string
  summary: string
  sourceHash: string
  status: 'current' | 'stale' | 'failed'
  createdAt: string
}
```

约束：

- `coveredThroughMessageId`、`sourceHash`、`version` 和 `status` 由代码设置；
- 模型只生成连续性内容，不决定数据库覆盖游标；
- 同一会话同时最多只有一个可注入的 `current` 快照；
- 新快照基于旧快照与新增未覆盖消息生成；
- `stale` 或 `failed` 快照不得进入 Probe prompt。

### 10.3 会话上下文切分不变量

对任一进入 Probe 的历史消息，它必须满足以下二者之一：

1. 已被当前 compaction 覆盖；
2. 作为 compaction 之后的近期原文注入。

两部分不得出现缺口或重叠。切分按稳定数据库游标分页，并按 token 预算决定 recent 区间，不使用固定 20 条或 60 条作为正确性边界。

### 10.4 会话 Authoritative State

会话层不再把所有历史语义都维护成不断增长的结构化摘要。第一版精确状态收窄为：

```ts
interface ConversationAuthoritativeState {
  version: number
  constraints: Array<{
    type: 'language' | 'format' | 'source' | 'depth'
    value: string
    sourceMessageId: string
  }>
  pendingDecisionRef?: string
  referents: Array<{
    expression: string
    targetRef: string
    label: string
    sourceMessageId: string
    lastMentionMessageId: string
    lastUsedAt: string
  }>
}
```

约束：

- 每种约束类型最多一个 active 值，新的有效约束直接替换旧状态；
- turn scope 的约束只进入当前 FrozenTask，不写入会话状态；
- pending decision 只保存权威决策实体的 ref，不复制完整内容；
- referent 必须引用真实 target，按数量上限和最后使用时间淘汰；
- 普通 decisions、priorAnswers、openThreads、userProvidedContext 和 correction 历史留在 transcript/compaction；
- correction 是状态转移，不单独形成无限增长的纠正历史数组。

Probe 调用前再从这份状态生成小型确定性 projection，只注入 active constraints、与当前消息相关的 referents，以及本轮确实相关的 pending decision。

### 10.5 研究 Authoritative State 与 Prompt Projection

研究层优先使用代码生成的结构化投影，而不是直接用模型摘要替换全部 transcript。

研究 Authoritative State 不新建一张总表，而由现有权威记录共同组成：

```text
FrozenTask / TaskContract
+ ResearchSession / BudgetState
+ SearchAttemptRecord
+ SearchCandidateRecord
+ Evidence Ledger
+ Source Coverage
+ Termination State
```

Prompt Projection 是以上状态的只读模型视图：

```ts
interface ResearchPromptProjection {
  researchSessionId: string
  coveredThroughTurnIndex: number
  budgetRemaining: {
    turns: number
    searchCalls: number
    pageReads: number
  }
  candidates: Array<{
    alias: string
    source: string
    snippet: string
    origin: 'book' | 'search' | 'read_page'
  }>
  attemptedDirections: Array<{
    query: string
    status: 'completed' | 'empty' | 'failed' | 'rejected'
  }>
  sourceCoverage: Array<{
    sourceRef: string
    coverage: 'partial' | 'complete'
  }>
  sourceHash: string
}
```

这些字段由 Research Registry、SearchAttemptRecord、SearchCandidateRecord 和预算状态确定性生成。Projection 不另建一份候选或预算真值。

### 10.6 Research Working Note（Note-taking）

只有无法从结构化事实中恢复的研究计划，才允许进入小型派生记录：

```ts
interface ResearchWorkingNote {
  currentHypothesis?: string
  unresolvedQuestions: string[]
  failedReasoningDirections: string[]
  nextActions: string[]
  coveredThroughTurnIndex: number
  sourceHash: string
  status: 'current' | 'stale' | 'failed'
}
```

Working Note 不得包含或修改：

- 冻结任务目标与来源约束；
- 预算；
- 证据原文与引用别名；
- 来源属性与覆盖状态；
- findings 的权威状态。

Working Note 的推荐更新时机是完成一个研究子目标、准备切换方向，以及旧 transcript 即将退出模型窗口之前。第一版不增加任意 `update_memory` 工具；若启用，优先由系统在 compaction 边界生成或刷新一次可重建的窄版 note。

如果评测证明结构化 Projection 加最近原文已经足够，Working Note 不实施。它是质量补偿层，不是上下文正确性的前置依赖。

### 10.7 研究上下文压缩策略

研究环不直接照搬会话层的纯叙事递归摘要。达到阈值后，旧 transcript 的模型可见职责由三部分接替：

```text
Authoritative State Projection  → 客观上现在是什么状态
Research Working Note          → Agent 当前怎么理解、准备怎么做
Recent Transcript              → 最近具体发生了什么
```

原始 transcript 继续完整落库。若 Working Note 未启用，则使用 Projection + Recent Transcript；只有评测证明仍缺少推理连续性，才加入 Working Note。

### 10.8 触发位置

Compaction 判断发生在对应 prompt 已组装、真正模型调用尚未发出时：

```text
加载权威状态
    ↓
组装候选 prompt
    ↓
计算 rendered input tokens
    ↓
未达到阈值 ─────────────→ 正常模型调用
    │
达到阈值
    ↓
生成/刷新 compaction、projection 或 working note
    ↓
重新组装并校验 prompt
    ↓
正常模型调用
```

上下文组装继续位于幂等 operation 的 `execute` 边界内。若 compaction 需要额外模型调用，它必须拥有独立、可恢复的 operation id，并在成功持久化后才能被主调用消费；不得把有副作用的压缩过程藏进纯 context builder。

### 10.9 各阶段策略

| 上下文链 | 触发条件 | 超限后的模型可见内容 | 生命周期 |
|---|---|---|---|
| Conversation → Probe | 预计 prompt 达到会话阈值 | 最新 conversation compaction + recent messages | 跨用户轮次 |
| Research Loop | 预计 prompt 达到研究阈值 | FrozenTask + authoritative-state projection + working note（如需要）+ 最近 1～2 轮 | 单次研究任务 |
| Generate / Review / Repair | 默认不启用 | 当前任务、证据、当前草稿、当前 issues | 单次答案生成 |

阈值不在方案阶段写死。应以模型上下文上限、tool schema、最大输出预算和真实 token telemetry 共同确定，并预留安全余量。

### 10.10 失效与恢复

```text
current
  ├─ 已覆盖原始内容变化 ─→ stale
  └─ schema/version 不兼容 ─→ stale

stale
  ├─ 从完整真值重建成功 ─→ current
  └─ 重建失败 ───────────→ stale / failed
```

规则：

- `stale` 不能作为增量压缩的前态；
- 只有完整重建成功才能重新成为 `current`；
- 无法验证覆盖区间时不得假定旧快照仍然有效；
- Research projection 可以随每轮从 registry 重建，不依赖自由文本 transcript 恢复预算或证据；
- 原始 transcript 与 registry 始终保留，供崩溃恢复和审计。

### 10.11 Telemetry

每次模型调用记录：

- 总 input tokens；
- system、contract、authoritative-state projection、working note、transcript、tool schema 各自估算占比；
- compaction 前后 token 数；
- compaction 次数与耗时；
- 当前 transcript 轮数；
- 是否因上下文预算提前收口；
- 恢复时使用的 compaction/projection version。

研究环首先补齐 telemetry，再根据真实第 5～8 轮数据决定是否启用 Working Note，避免为尚未出现的遗忘问题增加模型调用。

### 10.12 实施阶段

#### 阶段一：建立预算可观测性

- 为 Probe、Research、Generate、Review、Repair 记录分区 token telemetry；
- 增加模型调用前的总预算断言和输出预留；
- 建立长会话、最大研究轮次和多次 Repair 的评测样本。

#### 阶段二：修正会话 Compaction

- 用 token 分页替代固定消息条数窗口；
- 建立 covered/recent 无缺口、无重叠不变量；
- 将覆盖游标和 sourceHash 收回代码管理；
- 完成 stale 全量重建状态机；
- 将 Conversation Authoritative State 与叙事 compaction 分离。

#### 阶段三：研究上下文投影

- 从 registry 确定性生成预算、候选、尝试和覆盖投影；
- 在超过阈值后只保留最近一至两轮原始 transcript；
- 验证 alias、snippet、来源和预算在投影前后一致；
- 根据评测决定是否增加 Research Working Note。

#### 阶段四：生成链路收口

- 确认 Generate 只消费 TaskContract 与研究交付物；
- Review/Repair 只注入当前 draft 与当前 issues；
- 增加旧草稿和旧审查结果不进入当前 prompt 的断言。

### 10.13 验证矩阵

| 场景 | 必须验证 |
|---|---|
| 大量短会话消息 | recent/covered 无消息缺口 |
| 单条超长消息 | prompt 不超过预算且当前消息不被静默截断 |
| 多次 conversation compaction | 新快照继承旧快照中的有效状态 |
| 修改已覆盖消息 | 快照变 stale，重建前不再注入 |
| 研究达到最大轮次 | prompt 仍有安全输出空间 |
| Research projection 生效 | 所有可用 `src_N` 与 registry 一致 |
| 空结果与失败检索 | 不因投影而被当作未尝试方向 |
| Working Note 内容错误 | 不改变证据、预算、覆盖或 findings 权威状态 |
| 应用崩溃后恢复 | 从 transcript/registry 重建同一模型可见状态 |
| 多次 Repair | 只消费当前 draft 和当前 issues |

### 10.14 常见误区

最容易犯的错误是创建一份全局 `AgentCompaction`，把用户对话、研究工具结果、证据、草稿和审查意见一起压缩。这样做会让不同阶段互相污染，并把本应机械校验的事实交给自然语言摘要维护。

正确边界是：

```text
会话增长 → 会话 compaction
研究增长 → 研究 projection / compaction
阶段切换 → structured handoff
精确事实 → authoritative state
主观计划 → working note
短暂草稿 → 当前状态替换
```

## 十一、参考资料

- [Anthropic：Compaction](https://platform.claude.com/docs/en/build-with-claude/compaction)
- [Anthropic：Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [Anthropic：Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- [OpenAI：Compaction](https://developers.openai.com/api/docs/guides/compaction)

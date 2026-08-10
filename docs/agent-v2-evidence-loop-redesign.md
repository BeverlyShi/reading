# Agent V2 Research Agent 闭环重构方案

> 状态：Implemented（六个阶段全部落地，实施期决策见文末「十、实施决策记录」）
> 日期：2026-08-09（方案） / 2026-08-10（实施完成）
> 范围：Agent V2 研究环、Evidence Sufficiency Gate、研究进度与提交边界
> 相关文档：`docs/agent-v2-research-convergence-design.md`、`docs/agent-v2-sufficiency-gate-implementation.md`、`docs/architecture/agent-v2.md`

## 一、背景

可以把当前研究环想成一个“资料员兼主编”：Researcher 一边检索资料，一边判断资料是否已经足够，还要决定是否交稿。后来系统增加了 Sufficiency Gate，相当于又请了一位审稿人，但资料员仍然保留“是否交稿”的决定权。两个人都能决定研究是否结束，结果就容易出现职责重叠和结论不一致。

近期 Trace 暴露出的典型问题是：候选摘录在第一轮或第二轮已经包含答案，但 Researcher 仍继续搜索，或者相同证据在不同运行中得到不同的停止决策。例如：

- 因果题已经出现“皮质醇如何影响体重”的完整方向链，却没有及时提交；
- 枚举题已经出现 brainSHIFT 的五个组成项，却没有确认清单全部满足；
- 术语题已经在首次书内检索中出现定义，却继续调用工具；
- 相同的 Busy Brain 生理机制证据，一次被判定足够，另一次被判定不足；
- Query 与资料语言不同，导致后续检索改写不稳定。

条件式 Sufficiency Gate 已经验证了独立评估模型的价值，也补上了 Trace 可观测性。但当前 Gate 仍是 `loopDriver` 中的条件式前置钩子，而不是研究状态机中的正式环节；Researcher 的 Prompt 和工具协议仍承担充分性判断、进度更新和提交决策。因此，系统目前存在两个决策中心。

本方案的核心不是“再增加一次模型调用”，而是建立一个真正拥有目标、状态、行动选择和终止权的 `Research Agent`。Agent V2 Runtime 只负责把 Probe、Research Agent 和答案链连接起来；它是编排运行时，不是 Agent。Research Agent 内部以“取证 → Gate 决策”为核心循环，Gate 是它的 Evidence Decision Policy，Research Agent Runtime 负责机械执行状态迁移，工具是 Agent 的行动能力，Evidence Registry 是工作记忆。

## 二、产品方案

### 2.1 产品目标

1. 当现有证据已经完整回答问题时，稳定地尽早停止检索并进入答案整理。
2. 当证据不足时，清楚指出缺失的 checklist 项，并生成更精确、符合资料语言的下一条检索 query。
3. 消除 Researcher 与 Sufficiency Gate 对“是否足够”的重复判断。
4. 保证同一份证据在正常执行、重试和恢复后得到一致的路由结果。
5. 在测评平台中清晰展示每轮“取证 → Gate 决策”的闭环、无新证据恢复和退出原因。
6. 保留预算、工具权限、来源覆盖和安全约束，不让模型判定绕过确定性规则。

### 2.2 非目标

- 本阶段不重写 Review、Citation Repair 和 Salvage；但会让现有 Compose 收编证据包装职责，避免重复生成。
- 本阶段不为了“未来可能需要”引入新的通用工作流框架。
- 第一阶段不新增数据库表，优先复用现有 operation、transcript 和 evidence registry。
- 不把所有工具结果都交给 Gate；只有产生新的、可引用证据时才重新评估。
- 不将来源覆盖问题完全交给模型判断。

### 2.3 用户可感知行为

产品上的主体是 Research Agent；Agent V2 Runtime 只负责外部生命周期编排：

```text
Agent V2 Runtime / Orchestration

Probe / 固定清单
        |
        v
+--------------------- Research Agent ---------------------+
|                                                          |
|  ACQUIRE ---> Evidence Registry ---> Evidence Policy     |
|      ^                                      |             |
|      |        continue / insufficient       |             |
|      +--------------------------------------+             |
|                                             | finish      |
+---------------------------------------------|-------------+
                                              v
                                  Compose / Evidence Package
                                              |
                                              v
                                      Answer Gate / Review
```

具体规则：

- 每当 evidence registry 新增一批可引用证据，系统都应进入一次 Gate 评估；
- Gate 判定充分后，不再让旧 Researcher 决定是否提交，而是产出结构化 Research Outcome 并进入现有 Compose/答案链；
- Gate 判定不足时输出结构化 acquisition intent，可以建议继续搜索或精读已有候选页面；
- Runtime 能安全映射时直接执行，动作含糊、非法或首次 no-revision 时才调用可选 Action Resolver；
- 达到预算或轮次上限时，必须先评估最后一批证据，再决定 partial 或 blocked，不能先被 guard 强制收口；
- 空结果、被拒绝的工具调用、重复证据不会形成新的 evidence revision，也不会重复调用 Gate，但必须进入显式的 `CLASSIFY_NO_REVISION` 路由；
- 任何异常退出都必须保留 partial package、Evidence Summary 和下游 salvage，不能因为删除旧 Researcher 而丢失兜底能力。

### 2.4 角色重新划分

| 角色 | 唯一职责 | 明确不负责 |
|---|---|---|
| Probe | 识别问题范围、模式、固定 checklist 和来源约束 | 不执行检索，不判断后续证据充分性 |
| Research Agent | 以固定 task contract 为目标，持续观察证据、选择取证意图并决定结束 | 不直接绕过 Runtime 执行副作用 |
| Action Resolver（可选） | 在意图无法直接映射或首次 no-revision 时补全工具和目标来源 | 不参与常规轮次，不声明整体充分，不提交答案，不修改 checklist |
| Tool Executor | 执行工具调用和确定性校验 | 不做语义判断 |
| Evidence Decision Policy（Trace 中保留 Sufficiency Gate） | 对当前证据快照逐项评估 checklist，给出 verdict、支持引用和下一取证意图 | 不直接调用工具，不生成最终答案 |
| Research Agent Runtime | 根据 Policy、预算、no-revision 分类和工具规则进行确定性路由 | 不重新解释证据语义 |
| Compose / Packager | 将结构化 Research Outcome 写成 answer draft 和 citation quotes | 不改变 verdict、coverage、checklist 或 supporting aliases |
| Answer Gate / Review / Salvage | 审核并在失败时逐级降级 | 不重新开启无限研究循环 |

原有 Researcher 不再作为一个同时负责“检索 + 判断 + 提交”的模型角色。目标态中，Gate/Policy 输出 `nextAcquisitions`，Runtime 直接执行或交给可选 Action Resolver；循环退出后由现有 `composeServiceV2` 演进为唯一的 Packager。稳定的 `run/resume/cancel/findSession` service facade 可以保留，但阶段 4 必须彻底切断旧 Researcher 模型调用。

### 2.5 产品判定原则

Gate 沿用已验证的判定要求：

- 语义等价即可，不要求候选摘录逐字重复问题；
- 有限枚举题必须确认所有要求项均出现；
- 因果题必须确认问题所要求的方向链完整；
- 常识只能用于识别语义等价和理解非事实性的连接表达；不得补充 required 项要求的核心事实，不得把候选中没有出现的事实挂到某个 alias 上，也不得据此将 `missing` 提升为 `supported`；
- 所有 `necessity="required"` 项均为 `supported` 时才允许 `sufficient`；
- 证据不足时必须针对 required gap 生成下一取证意图：搜索 query 必须不同于已消费 query，精读意图必须引用真实候选 alias；
- query 使用 `resourceLanguage`，并保留书名、术语和专名。

### 2.6 成功指标

- 新 evidence revision 后 Gate 评估覆盖率接近 100%；
- 目标路径中 Researcher 自主充分性判断次数为 0；
- 首次命中完整答案后直接进入 packaging 的比例提升；
- 相同 gap 的重复检索率下降；
- guard 在最后一批证据未经评估前强制 partial/blocked 的次数为 0；
- 恢复或重放导致的重复 Gate 模型调用次数为 0；
- Gate fail-open 率可观测，并随着迁移完成降为只覆盖基础设施异常；
- S03 等已知案例与完整 Agent V2 回归集稳定通过；
- 真实模型评测覆盖无关领域、反事实候选、部分蕴含、诱导性 alias 和跨语言 query，而不是只验证已知题目；
- Gate 合成动作在 transcript 中的结构化 origin 覆盖率为 100%。

### 2.7 对评审意见的明确决策

本方案**不采纳**“把 Gate 降级为建议信号，并把是否继续检索或提交的最终决定权交还 Researcher”。

原因不是追求更多代码控制，而是要保持单一决策中心：

- Gate 已被定义为 checklist 语义充分性的唯一判官；
- Runtime 根据 Gate 结构化结果执行继续或退出，避免两个模型重复判断同一件事；
- 如果 Researcher 可以覆盖 Gate 的 verdict，系统会重新出现“证据已经充分但仍继续搜索”或“证据不足却主动提交”的双权威问题；
- Gate 建议采纳率可以作为实验指标，但不应成为生产控制流的最终仲裁方式。

评审意见背后的三项担忧仍然采纳：Gate 的语义判断必须严格依赖证据；Gate 合成动作必须有结构化 origin；Gate 生成的 acquisition intent 仍需经过 Runtime 的工具、预算与来源约束，Gate 本身不得产生副作用。

## 三、技术方案

### 3.1 目标状态机

将原“Researcher Loop”改为 `Research Agent`。正常路径仍只有 `ACQUIRE_EVIDENCE` 与 `ASSESS_EVIDENCE` 两个核心状态，但无新 revision 必须进入显式分类状态：

```text
PRECHECK
   |
   v
ACQUIRE_EVIDENCE
   |
   +-- new revision --------------------> ASSESS_EVIDENCE
   |                                          |
   |                               sufficient |--> PACKAGE_COMPLETE
   |                              insufficient|--> RESOLVE_NEXT_ACTION --> PRECHECK
   |                                          |--> exhausted: PARTIAL / BLOCKED
   |
   +-- no revision ---------------------> CLASSIFY_NO_REVISION
                                              |
                       protocol / duplicate / empty / failure / exhausted
                                              |
                          recoverable --------+-------- exhausted
                              |                            |
                     RESOLVE_NEW_ACTION             PARTIAL / BLOCKED
                              |
                           PRECHECK
```

`CLASSIFY_NO_REVISION` 是必要失败边，不是新的模型角色。最短主路径仍然是：

```text
Acquire -> Assess -> insufficient -> Acquire
                   -> sufficient   -> Exit
```

对应的控制逻辑必须显式处理无新证据，不能裸 `continue`：

```ts
for (;;) {
  const precheck = checkBeforeAction(loopState);
  if (precheck.type === 'close') return closeFromLatestAssessment(precheck);

  const acquisitionResult = await acquireAndMerge(nextAction);
  const revision = acquisitionResult.revision;

  if (!revision) {
    const recovery = classifyNoRevision(acquisitionResult, loopState);
    if (recovery.type === 'close') return closeFromLatestAssessment(recovery);
    nextAction = await resolveRecoveryAction(recovery);
    continue;
  }

  const assessment = await assessEvidence(revision);

  if (assessment.verdict === 'sufficient') {
    return packageCompleteEvidence(assessment);
  }

  if (budgetExhausted()) {
    return packagePartialOrBlock(assessment);
  }

  nextAction = await resolveNextAction(assessment.nextAcquisitions);
}
```

`resolveNextAction` 优先做确定性映射；意图含糊、动作非法或首次 no-revision 时，至多调用一次 Action Resolver。连续 no-revision 必须在现有 guard 阈值内收口。

状态迁移优先级必须固定：

1. 工具执行前检查权限、硬预算和安全约束；
2. 工具产生新证据后生成 evidence revision；没有新 revision 则分类失败类型并更新对应 streak；
3. 新 revision 必须先执行或恢复 Gate assessment，再检查是否因本次调用耗尽预算；
4. Gate 充分则进入 complete package；
5. Gate 不充分且预算允许时，将 `nextAcquisitions` 映射为下一次工具调用；
6. 没有新 revision 时复用同 revision assessment，但不能重放已经消费或失败的 action；
7. 无证据时 blocked，有证据且最新 assessment 不足时 partial；存在未评估 revision 时禁止收口。

这里最大的顺序变化是：**最后一次成功取证之后，Gate 必须先于强制收口 guard 执行。**

### 3.2 分层架构

```text
┌──────────────────────────────────────────────┐
│ Probe / Task Contract                        │
│ 固定 question、checklist、mode、source scope │
└──────────────────────┬───────────────────────┘
                       v
┌──────────────────────────────────────────────┐
│ Research Agent Runtime                       │
│ precheck / acquire / assess / recover / exit │
└──────────────────────┬───────────────────────┘
                       v
                ACQUIRE_EVIDENCE
                       |
             Tool Executor -> Registry
                       |
             +---------+----------+
             |                    |
         new revision         no revision
             |                    |
             v                    v
   Evidence Decision Policy   Classify Failure
         /          \          /           \
    continue        finish   recover        close
       |               |       |              |
       v               v       v              v
 resolveNextAction  Research  Action       Partial /
    |       |       Outcome   Resolver      Blocked
 直接映射 Resolver     |
    |       |           v
    +-------+    Compose / Packager
        |
        +----------------------> ACQUIRE_EVIDENCE
```

分层约束：

- Prompt 层只定义模型输入输出，不拥有状态迁移；
- Gate service 只进行一次证据评估，不决定具体工具能否执行；
- Runtime 只根据结构化结果路由，不复制 Gate 的语义推理，也不默认调用 Action Resolver；
- Evidence Registry 是引用事实来源；
- Checkpoint/operation 负责幂等恢复，不重新发明业务判定；
- Trace 是旁路观测，不反向影响生产决策。

### 3.3 Evidence Revision

当前 Gate 主要以最近一次 search source turn 作为输入边界，目标态应改为 evidence revision。这样 `search_books`、`search_web` 和后续 `read_page` 产生的新增可引用证据都能触发评估，同时避免空调用或重复证据造成无意义模型请求。

```ts
type EvidenceProducer = 'search_books' | 'search_web' | 'read_page';

interface EvidenceRevision {
  id: string;
  candidates: EvidenceCandidate[];
  producedBy: EvidenceProducer[];
  sourceTurnIds: string[];
  createdAt: string;
}

interface EvidenceCandidate {
  alias: string;
  sourceType: 'book' | 'web';
  excerpt: string;
  sourceRef: string;
  coverageUnitRef?: string;
  contentKind: 'body' | 'skeleton';
}
```

生成规则：

- registry 中新增至少一个可引用 alias 才创建 revision；
- candidate 以 registry 中的结构化记录为真值，按 alias 稳定排序并去重；
- revision id 从对话、任务和证据版本确定性派生；
- 空结果、拒绝结果、与 registry 完全重复的结果复用上一 revision；
- relevance 模式一个 revision 最多对应一次真实 Gate 调用；coverage 模式按确定性 projection/batch 幂等，每个 `{revisionId, batchId}` 最多调用一次；
- Checkpoint 和 Gate 不得再从展示文本、tool result 前缀或正则反解析 alias；展示文本只能由结构化 candidate 单向渲染。

### 3.4 Gate 输入输出契约

Gate 输入：

```ts
interface SufficiencyGateInput {
  question: string;
  checklist: ChecklistItem[];
  candidates: EvidenceCandidate[];
  currentQuery: string;
  resourceLanguage: string;
  evidenceRevisionId: string;
  taskContractHash: string;
}
```

Gate 输出：

```ts
interface SufficiencyAssessment {
  evidenceRevisionId: string;
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: SufficiencyDimension[];
  nextAcquisitions: NextAcquisition[];
}

interface SufficiencyDimension {
  id: string;
  status: 'supported' | 'missing';
  supportingAliases: string[];
  analysis: string;
}

type NextAcquisition =
  | {
      kind: 'search';
      gapId: string;
      query: string;
      queryLanguage: string;
      rationale: string;
    }
  | {
      kind: 'expand_page';
      gapId: string;
      targetAlias: string;
      rationale: string;
    };
```

运行时必须继续做严格校验：

- dimension id 与固定 checklist 完全对应；
- supporting alias 必须真实存在于当前 registry；
- verdict 与 required dimension 状态一致；
- sufficient 时 `nextAcquisitions` 必须为空；
- insufficient acquisition 必须对应开放 required gap；
- search query 必须不同于该 gap 已消费 query，且语言与 `resourceLanguage` 相符；
- `expand_page.targetAlias` 必须属于当前 registry、来源类型为 web，并且尚未成功读取对应页面；
- `supported` 的 required dimension 必须至少包含一个当前 revision 或 canonical registry 中真实存在的 supporting alias；
- 无法通过校验的模型输出不得直接改变 canonical progress。

### 3.5 Canonical Progress 的唯一写入者

充分性状态应由 Gate assessment 驱动，Researcher 不再调用 `update_research_progress`。

进度合并由代码完成，并遵循单调规则：

- required dimension 可以从 `missing` 变成 `supported`；
- 已确认的 `supported` 不因后续模型波动退回 `missing`；
- supporting aliases 只做去重并集，不做覆盖；
- checklist 的 id、necessity 和描述来自 Probe 的固定定义，后续模型不可修改；
- Gate 的 next acquisition 只服务于当前仍开放的 canonical required gap。

这使“研究进度”从 Researcher 的自我声明变为系统根据受校验 assessment 计算出的状态。

Runtime 每轮都应从同一个 reducer 生成 `CanonicalProgressSnapshot`，并把它作为结构化输入提供给 Gate、可选 Action Resolver 和 Compose/Packager。不能只让代码用 canonical progress 拒绝动作，却让模型继续依赖历史 transcript 自行重建状态。

```ts
interface CanonicalProgressSnapshot {
  dimensions: Array<{
    id: string;
    status: 'missing' | 'supported' | 'blocked';
    supportingAliases: string[];
    attempts: number;
    blockedReason?: ResearchStopReason;
  }>;
  openRequiredGapIds: string[];
}

type ResearchStopReason =
  | { kind: 'source_exhausted'; gapId?: string }
  | { kind: 'tool_forbidden'; gapId?: string; tool: string }
  | { kind: 'gap_attempt_limit'; gapId: string }
  | { kind: 'budget_exhausted'; dimension: 'turns' | 'search_calls' | 'page_reads' | 'elapsed_time' }
  | { kind: 'protocol_repair_exhausted' }
  | { kind: 'no_usable_evidence' };
```

`blocked` 必须来自结构化执行事实，例如目标来源耗尽、工具政策禁止或达到单 gap 尝试上限。Gate 判定 `missing` 只能说明证据不足，不能单独把 gap 标记为 blocked。若短期不接通这些事实，就不应在文档中宣称 blocked 三态已经可用。

### 3.6 下一取证意图、no-revision 与工具执行

Gate 的 `nextAcquisitions` 是 Research Agent 继续循环的输入，但不是工具调用授权。Runtime 按三条路径处理：

1. **搜索快速路径**：search intent 的 tool、targetRefs 可以从 gap 历史模板唯一且安全地确定时，直接进入 `ACQUIRE_EVIDENCE`；
2. **精读快速路径**：expand-page intent 的 alias 通过来源、URL、已读状态和预算校验时，转换为 `read_page`；
3. **可选解析路径**：意图含糊、非法、工具或来源不明确，或者第一次 no-revision 需要换方向时，交给 Action Resolver。

无论哪条路径，都必须经过现有工具门禁、目标来源约束、freshness/topic 规则和预算检查。Action Resolver 的输出仍然只是一个 `AcquisitionAction`，不会绕过主循环。连续 no-revision 不得无限调用 Resolver：默认只允许一次换向机会，随后按 duplicate、protocol、empty/failure 各自预算收口。

所有实际工具动作必须带结构化来源，不能依赖 `toolUseId` 前缀猜测：

```ts
type AcquisitionOrigin = 'initial_bootstrap' | 'gate_policy' | 'action_resolver';

interface AcquisitionAction {
  origin: AcquisitionOrigin;
  gapId: string;
  tool: 'search_books' | 'search_web' | 'read_page';
  input: Record<string, unknown>;
}
```

Transcript、Trace、恢复和评测共用这个 origin。Runtime 可以根据 Gate intent 合成 `gate_policy` 动作，但不得把它伪装成旧 Researcher 原始输出。

No-revision 的预算语义固定如下：

| 结果 | 工具调用预算 | 循环进展与下一步 |
|---|---:|---|
| 新 alias | 消耗对应工具预算 | 创建 revision，进入 Gate，重置 evidence no-progress |
| empty / timeout / search failure | 消耗对应工具预算 | 不调用 Gate；增加 no-revision streak，首次可换向 |
| 新 query 只返回 registry 已有 alias | 消耗对应工具预算 | 不创建 revision，不调用 Gate |
| exact duplicate / policy rejection | 不消耗真实工具预算 | 增加 duplicate 或 protocol streak |
| protocol shape error | 不消耗工具预算 | 只消耗 protocol-repair 预算 |

Assessment 必须绑定 `{evidenceRevisionId, taskContractHash}`。Registry revision 未变化时，上一 assessment 仍有效，但已经消费或失败的 action 不得重放；Registry 已产生新 revision 而 assessment 仍属于旧 revision 时，assessment 才是 stale，禁止用于路由、complete 或 partial packaging。

### 3.7 Coverage 模式

“证据语义上已经足够”与“要求的来源是否遍历完成”是两个不同问题。Coverage 任务采用复合判定：

```text
可以完成 = Semantic Sufficiency Gate 通过
        AND Coverage Policy Gate 通过
```

- Semantic Sufficiency Gate：模型判断 checklist 是否被证据支持；
- Coverage Policy Gate：代码判断 required sources、页段或指定目标是否满足遍历政策。

Relevance 模式通常只需要语义充分即可完成；Coverage 模式必须同时满足两者。这样既不会让模型伪造来源覆盖，也不会把“搜索过所有来源”错误等同于“问题已经回答”。

Coverage Policy 使用独立快照，不依赖 Gate 的有限候选视图证明遍历完成：

```ts
interface CoverageSnapshot {
  requiredUnits: Array<{
    ref: string;
    status: 'unread' | 'partial' | 'complete';
  }>;
}
```

Required unit 的定义必须确定性：精确 section 使用其成员章节，明确章节列表逐章，全书层级 TOC 优先使用 top-level part/section；扁平 TOC 必须定义稳定分桶或抽样政策。

现有全局 `MAX_CANDIDATES=18` 不能直接用于 coverage。Semantic Gate 只看与用户问题维度相关的正文候选，按 `gap × coverageUnitRef` 分层选择：

1. 每个已 supported required gap 保留至少一个 canonical alias；
2. 每个开放 gap 优先当前 revision 中的新正文证据；
3. 每个 coverage unit 每批最多一个内容型候选，骨架占位不算语义证据；
4. 必选代表超过输入上限时使用确定性批次，operation id 包含 revision 与 batch；
5. 各批 assessment 单调合并，只有 Semantic Gate 与 Coverage Policy 都完成才允许 complete。

Probe 冻结 task contract 前还必须做入口一致性校验：

- `evidenceGoal` 缺失或非法时返回协议错误，不再静默降级为 relevance；
- exhaustive/完整遍历类 answer requirement 与 resolved scope 明显要求 coverage 时，不能接受 relevance；
- coverage 但没有可解析 scope 时，必须重新探测或显式降级，不能静默继续；
- Gate 因模式或前置条件跳过时，Trace 必须记录结构化 `skipReason`。

### 3.8 Research Outcome、Compose/Packager 与退出矩阵

Research Agent 退出时先由代码形成结构化 outcome；不新增一个位于现有 Compose 之前的 Packager 模型调用：

```ts
interface ResearchOutcome {
  status: 'complete' | 'partial';
  assessment: SufficiencyAssessment;
  evidenceAliases: string[];
  limitations: string[];
  submissionOrigin: 'legacy_researcher' | 'evidence_agent' | 'system_fallback';
  packageTrigger: 'gate_sufficient' | 'guard_limit' | 'protocol_fallback';
}

interface EvidencePackage {
  answerDraft: string;
  citationQuotes: CitationQuote[];
}
```

现有 `composeServiceV2` 应收窄并演进为唯一 Compose/Packager：接收 `ResearchOutcome + citable evidence`，只输出 `answerDraft + citationQuotes`。coverage、assessment、supporting aliases、limitations 和 complete/partial 由 Runtime 附加，Compose 不得重新判定。这样不会形成 `Packager -> Compose` 两次成文调用。

`submissionOrigin` 表示产物由哪个路径产生，`packageTrigger` 表示为何退出研究，二者不能混为一个风险信号。Risk Gate 应将正常 `evidence_agent + gate_sufficient` 视为常规路径，而不是因为旧字段只能填 `system_fallback` 就强制增加一次 Review。

必须保留并显式命名退出矩阵：

| 条件 | Research Agent 出口 | 下游兜底 |
|---|---|---|
| 最新 revision 已评估且充分 | `PACKAGE_COMPLETE` | 正常 Answer Gate / Review |
| guard、来源耗尽且有部分证据 | `PACKAGE_PARTIAL` | Compose 生成部分答案并带 limitations |
| guard、工具不可用且无证据 | `BLOCKED` | no-evidence 终点 |
| Policy / Resolver 协议或基础设施失败且有证据 | deterministic partial outcome | Compose；失败则 Evidence Summary |
| Compose/Packager 失败 | fallback summary | `summarizing_evidence_v2` |
| Review degraded 或 Repair 耗尽 | 保留现有 salvage | Salvage -> Evidence Summary -> Candidate Summary -> no-evidence |

可以删除旧 synthetic `submit_answer` 和 `systemForcedSubmit` 的形式，但不能删除它们保护的 partial/fallback 语义，也不能删除下游 salvage。

### 3.9 幂等、恢复与持久化

第一阶段复用现有 `agent_operations`、transcript、registry 和 checkpoint，不新增数据库表。

- relevance Gate operation 以 `{evidenceRevisionId, taskContractHash}` 为幂等键；coverage 再加入 `batchId`；
- 已完成 assessment 与 next acquisitions 作为 operation output 持久化；
- 每个 AcquisitionAction 有稳定 action id 和 consumed 状态，恢复时不能重放已经失败或完成的 action；
- 恢复时优先读取已完成 operation，不再次请求模型；
- fresh execute 记录一次真实 `sufficiency_gate_io`；
- cached replay 不伪造新的模型调用 Trace；
- 路由状态应能从固定 task contract、registry revision、assessment 和 budget 恢复。

与恢复相关的现有缺口应在重构前修复：

- `web_required` 的 trusted prior answer 不得无限期复用；最安全的首版策略是禁止复用，若保留则必须有短 TTL 和 freshness 校验；
- prior answer 二次验真失败应抛出可识别的失效结果并回到正常研究路径，不能让任务直接失败；
- rolling summary 整行写回应使用 expected version/status 的 CAS，冲突后重新加载并有限重试，避免 maintenance、trusted prior answer 和 stale 更新互相覆盖。

后续如需持久化完整状态机快照，应先证明现有 operation/transcript 无法可靠恢复，再考虑 schema 变更。

### 3.10 Trace 与测评平台

Trace 应显式呈现 Research Agent 的核心阶段和失败边：

- `precheck`：预算、权限和恢复前置条件；
- `acquiring`：工具、query/alias、targetRefs、origin 与结果摘要；如调用 Action Resolver，则作为子事件展示；
- `no_revision`：empty、duplicate、protocol、failure、streak 与恢复动作；
- `assessing`：Gate input revision、verdict、dimensions、nextAcquisitions 和 action；
- `packaging`：循环退出后的 complete/partial、引用 aliases 和 limitations；
- `blocked`：无证据或不可恢复约束导致的退出原因。

现有 `sufficiency_gate_io` 继续保留为专用事件。目标态补充 `evidenceRevisionId`，并确保 UI 按 research turn 和 revision 关联展示。Trace 字段只使用经过转义的结构化渲染，不能将模型文本作为 HTML 注入。

不能重新解释历史 `research_turn_started`。新增 `traceSchemaVersion: 2` 的 `research_agent_phase_started`，携带 `phase`、`acquisitionIndex`、`evidenceRevisionId`；transcript `turnIndex` 继续只服务恢复和 action id。Evaluator 分别统计 transcript turn、acquisition、assessment、revision，并输出 `metricVersion`。v1/v2 指标按版本分组，不直接拼接趋势。

研究终止原因统一为封闭的 tagged union，例如 `ResearchStopReason`。Guard、session persistence、blocked terminal 和 Trace 复用同一个领域值；存储兼容映射必须使用 exhaustive switch，不允许未知值静默变成 `undefined` 或统一压成 `research_failed`。

### 3.11 Policy、Action Resolver 与 Compose Prompt

Action Resolver 的 System Prompt 应删除：

- “判断问题是否已经被充分回答”；
- “所有 required supported 时提交”；
- `CONTINUE / PARTIAL / BLOCKED` 的最终决策；
- 对 canonical progress 的写入；
- 生成最终 answer draft 的要求。

它只需要回答：在 Runtime 无法直接完成工具映射或首次 no-revision 需要换方向时，针对当前开放 gap 应执行什么取证动作，以及为什么。它不是 Research Agent 每轮必经的模型调用。

Compose/Packager 的 Prompt 应删除：

- 是否继续搜索的判断；
- checklist 状态更新；
- verdict 和 coverage 决策。

它只需要依据系统提供的 `ResearchOutcome` 和 citable evidence 生成 `answerDraft` 与 `citationQuotes`。现有 `composeServiceV2` 是该职责的演进起点，不再新增第二个 Evidence Packager service。

Evidence Decision Policy 的 Prompt 继续作为唯一语义判官，并保持 JSON-only、严格 checklist id、真实 alias、语言约束和短分析要求；Trace/UI 可以继续使用用户已熟悉的 Sufficiency Gate 名称。

Prompt 中原有“少数信息缺失可以靠常识补全”的规则必须在目标实现接线前删除或收紧为 2.5 节的判定原则。常识可以帮助理解表达，不能创造 evidence support。

### 3.12 迁移期契约与故障矩阵

工具注册暂不重构成 descriptor registry，但阶段 1 必须建立最低契约测试：

1. Probe 工具面保持精确；Action Resolver 不暴露 `submit_answer` 或 `update_research_progress`；Compose 不调用研究工具；
2. 每个暴露工具都有 validator 和 fresh/replay handler，每个 handler 都属于允许角色；
3. `book_only` 不得执行 web search 或 `read_page`，其他来源模式使用明确集合；
4. Action Resolver 伪造 verdict/submit、Compose 伪造 coverage/assessment 必须被忽略或拒绝；
5. 旧 transcript 的 submit/progress 可恢复，新运行不再产生；恢复不重复 Gate 或工具调用；
6. 阶段 4 生产装配不再构造旧 Researcher 模型服务，端到端调用计数为 0。

最小故障矩阵：

| 场景 | 期望 |
|---|---|
| 新 alias 恰好耗尽工具预算 | 先 Gate；充分 complete，不足 partial |
| 连续两次 empty、无既有证据 | Gate 0 次，blocked |
| 连续两次 empty、有既有证据/open gap | Gate 不重复，使用同 revision assessment 后 partial |
| 新 query 只返回 registry 已有候选 | 消耗调用预算，无 revision，Gate 0 次 |
| exact duplicate query | 不消耗真实工具预算，达到阈值后 duplicate loop 收口 |
| timeout/search failure | 消耗调用预算，有限换向后 partial/blocked |
| protocol invalid | 不消耗工具预算，只计 protocol repair |
| `read_page` 新 alias | 新 revision，Gate 恰好 1 次 |
| merge revision 后、Gate 前崩溃 | 恢复后只执行/读取该 Gate operation 一次，不能先被 guard 收口 |
| Gate 后、action 前崩溃 | Gate 不重复，恢复同一未消费 action |
| assessment R0、registry 已为 R1 | R0 stale，禁止 package 和路由，必须评估 R1 |

### 3.13 资源管理

本需求只涉及 TypeScript 状态机、模型协议、工具编排、Trace 和测评 UI，不涉及 3D 场景、图片、字体或静态大资源加载，因此没有新增资源加载与销毁策略。若测评 UI 后续增加图表，仍应复用现有 DOM 生命周期，不引入常驻渲染循环。

## 四、预计文件变更

### 4.1 建议新增

| 文件 | 职责 |
|---|---|
| `src/services/agentV2/research/researchAgentPolicy.ts` | 纯函数形式的 precheck/acquire/assess/no-revision/exit 路由 |
| `src/services/agentV2/research/evidenceRevision.ts` | 从 registry 增量派生 evidence revision |
| `src/services/agentV2/research/actionResolver.ts` | 无法映射 Policy intent 或首次 no-revision 时的可选解析调用 |
| `src/services/agentV2/research/actionResolverPrompt.ts` | Action Resolver 的单一职责 Prompt |
| `src/services/agentV2/research/gateCandidateSelector.ts` | 按 gap、revision、coverage unit 结构化选择 Gate candidates |

测试文件与生产模块一一对应，避免把所有状态迁移继续堆入 `loopDriver.test.ts`。

### 4.2 建议修改

| 文件 | 修改方向 |
|---|---|
| `research/loopDriver.ts` | 作为 Research Agent Runtime facade，调用显式 policy 并保留完整退出矩阵 |
| `research/loopTypes.ts` | 增加 acquire/assess/no-revision/exit、typed stop reason、action origin 与 revision 契约 |
| `research/sufficiencyGate.ts` | 演进为 Evidence Decision Policy；输出 search/expand-page intent，删除文本反解析和宽泛常识补全 |
| `research/sufficiencyCheckpoint.ts` | 幂等键和候选选择切换到 revision，覆盖 `read_page`，直接传结构化 candidates |
| `research/researchProgress.ts` | 只接受受校验 Gate assessment 的单调合并，并接通 blocked 事实 |
| `research/toolDefinitions.ts` | 拆分 Action Resolver 工具面；新运行不再暴露 submit/progress 工具 |
| `research/loopLand.ts` | 由代码组装 coverage、assessment 和提交状态；持久化 action origin |
| `research/loopMessages.ts` | 给 Policy、Action Resolver、Compose 提供同一 canonical progress snapshot |
| `research/loopGuard.ts` | 修复无变化 progress update 重置 no-progress；改用 typed stop reason |
| `research/turnProgress.ts` | 将 progress 协议错误正确归类为 protocol repair |
| `research/researcherPrompt.ts` | 迁移期缩减或最终删除，避免双重职责 |
| `probe/normalize.ts` | 增加 evidenceGoal 与 scope/requirement 的入口一致性校验 |
| `summary/taskIdentity.ts`、`probe/priorAnswerReuse.ts` | 为 web-required 复用增加禁用或 TTL/freshness 政策 |
| `answerActors.ts`、`workflowMachine.ts` | prior answer 二次验真失败时降级回研究路径 |
| `answer/composeServiceV2.ts`、`answerActorsV2.ts` | Compose 收编 Packager；接收 ResearchOutcome，保留 Evidence Summary 与 salvage |
| `answer/answerGate.ts` | 区分 submissionOrigin 与 packageTrigger，正常 Evidence Agent 路径不误判为 fallback |
| `persistence/summaryStore.ts` | rolling summary 改为 CAS 写入并处理冲突 |
| `appEntryV2Assembly.ts` | 注入 Policy、Research Agent Runtime、Compose 与可选 Action Resolver |
| `llm/models.ts` | 为拆分后的模型任务定义明确路由 |
| Trace sink / adapter / eval renderer / evaluator | 增加 Trace v2、revision、no-revision、origin 与分版本指标 |
| `docs/architecture/agent-v2.md` | 实现完成后同步状态机、职责和目录地图 |

具体文件名应以实施时现有目录结构为准，不为了完全匹配本表额外制造抽象。

## 五、实施顺序

每个阶段都应保持可独立提交、可回滚、可验证；不要一次性重写整个研究环。

### 阶段 0：冻结行为基线并修复独立正确性问题

目标：在重构前用测试固定关键成功和失败案例。

实施：

1. 补充“首次搜索已完整回答”的回归案例；
2. 覆盖枚举完整、因果链完整、术语定义、跨语言 query；
3. 覆盖最后一轮新证据必须先 Gate 再 guard；
4. 覆盖恢复时不重复调用 Gate；
5. 用同一 transcript 冻结 material/no-op progress、有无新 alias、三种证据终态和 fresh/resume 的新旧行为对比；
6. 第一小步只修复 no-op progress update 重置 no-progress；“任何 update 都不算 evidence progress”与阶段 3 原子切换；
7. 将 `multiple_progress_updates` / `invalid_progress_update` 正确归为 protocol repair；
8. 禁止 web-required 无限期复用，修复 prior answer 二次验真硬失败；
9. 为 rolling summary 引入 CAS，补充并发交错测试。

验证：现有实现下测试应准确暴露待修行为；修复后各项最小回归通过，并记录 S03、S04、S05、S09 等测评基线。

### 阶段 1：引入显式 Research Agent Policy

目标：先把状态和路由从 `loopDriver` 的条件分支中抽成纯函数，不改变模型职责。

实施：

1. 定义 `PRECHECK / ACQUIRE_EVIDENCE / ASSESS_EVIDENCE / CLASSIFY_NO_REVISION / PACKAGE_* / BLOCKED`；
2. 为 empty、duplicate、protocol、failure、source exhausted 定义独立预算和状态边；
3. 明确首次 no-revision 至多调用一次 Resolver，assessment/revision stale 规则和完整退出矩阵；
4. 建立纯路由 policy，并统一 typed `ResearchStopReason`；
5. 调整 guard 顺序，使新 revision 先评估再强制收口；
6. 把 `mainLoop` 按 precheck、acquire、assess、recover、exit 拆为可独立测试的流程函数；
7. 新增工具注册—解析—dispatch 完备性、角色权限和旧 transcript 恢复契约测试；
8. 引入 Trace v2 和 metricVersion，冻结旧 `research_turn_started` 语义。

验证：状态迁移单元测试覆盖正常、no-revision 和 salvage 每一条边；v1/v2 evaluator 指标不会混算；原有 Agent V2 测试保持通过。

### 阶段 2：从 source turn 升级到 Evidence Revision

目标：任何工具产生的新可引用证据都能触发一次且仅一次 Gate。

实施：

1. 实现 revision 派生；
2. 接入 `search_books`、`search_web`、`read_page`；
3. 空结果、重复结果不创建 revision；
4. checkpoint 和 operation 改用 revision 幂等；
5. candidates 全程使用结构化记录，移除 alias 正则反解；
6. Gate 输出 `search | expand_page` 结构化 intent，`read_page` 新证据会创建 revision 并再次触发 Gate；
7. Runtime 合成动作写入结构化 origin；
8. Gate 后执行 action 前崩溃时，恢复同一未消费 action，不重复 Gate。

验证：三类工具、重复证据、恢复重放和缓存命中测试通过；relevance 调用次数符合 revision 数，coverage 调用次数符合确定性 batch 数。

### 阶段 3：Gate 接管 Canonical Progress

目标：移除 Researcher 对 checklist 支持状态的写权限。

实施：

1. Gate 输出严格映射到 canonical progress；
2. 实现 `missing -> supported` 单调合并与 alias 并集；
3. 移除或禁用 Researcher 的 `update_research_progress`；
4. Gate、Action Resolver 与 Compose 共用 canonical progress snapshot；
5. 接通逐 gap blocked 事实和 `all_remaining_gaps_blocked`；
6. 非 canonical gap intent 继续 fail-safe 到解析路径；
7. 同 revision assessment 可复用，新 revision 使用旧 assessment 必须拒绝。

验证：模型波动不会让 supported 回退；伪造 alias、遗漏 dimension、错误 verdict 均被拒绝。

### 阶段 4：切换 Research Agent 并收编 Compose/Packager

目标：切断旧 Researcher 模型决策面，由 Policy + Runtime 驱动循环，并让现有 Compose 成为唯一 Packager。

实施：

1. Runtime 优先把 Gate `nextAcquisitions` 映射为工具动作；
2. 新建可选 Action Resolver，只在意图无法映射或首次 no-revision 时工作；
3. 将 `composeServiceV2` 收窄为唯一 Compose/Packager，只输出 draft 与 citation quotes；
4. 引入 `submissionOrigin=evidence_agent` 与正交的 `packageTrigger`，更新 Risk Gate；
5. 保留 complete/partial/blocked、Compose fallback、Evidence Summary 和下游 salvage；
6. 阶段验收前切断生产 `createResearcherCallService`，新运行不再产生 submit/progress；
7. 旧 transcript 仍可恢复重放；旧 Researcher Prompt 和模型工具面在确认零生产消费者后立即删除，不留到以后。

验证：常规 insufficient 路径无需 Resolver 即可继续取证；精读意图可产生 `read_page`；映射不明确或首次 no-revision 才调用 Resolver；生产 Researcher 模型调用计数为 0；答案只经历一次 Compose/Packager 生成。

### 阶段 5：完善 Coverage 复合 Gate 与异常策略

目标：将语义充分、来源覆盖和基础设施异常分开处理。

实施：

1. 增加确定性的 Coverage Policy Gate；
2. Probe 增加 evidenceGoal 与 scope/requirements 的入口一致性校验；
3. 建立 `CoverageSnapshot` 和 required coverage unit 定义；
4. Semantic Gate candidates 按 `gap × coverageUnitRef` 分层选择，骨架占位不作语义证据；
5. 超过输入上限时使用确定性批次 assessment，不能全局截前 18 或简单调大上限；
6. relevance 与 coverage 使用明确的复合策略；
7. Gate 输出异常时保留安全恢复路径，但不把判断权默默交还旧 Researcher；
8. 记录 skip/fail-open/fallback 的结构化原因和次数。

验证：coverage 未完成时即使语义充分也继续覆盖；relevance 充分时不做无意义遍历；异常路径无死循环。

### 阶段 6：清理与完整测评

目标：删除迁移期双轨逻辑，让代码、文档和 Trace 使用同一套语言。

实施：

1. 删除旧 Researcher 判断 Prompt、submit 工具面和条件式 Gate 钩子；
2. 统一领域命名为 Research Agent，运行时命名为 Research Agent Runtime；
3. 更新 Trace 阶段标签和测评卡片；
4. 同步 `docs/architecture/agent-v2.md`；
5. 删除确认无生产消费者的 assessment 兼容死代码；
6. 在确有新增工具需求时再建立 typed tool descriptor registry，避免为了本次单一循环提前泛化；
7. 跑完整 Agent V2、TypeScript、diff-check 和真实模型测评集。

验证：不存在第二个充分性写入点；完整回归通过；Trace 能从 revision 追到 assessment、带 origin 的 action 和 package；真实模型评测不只包含 S03/S05/S09。

## 六、验收标准

### 6.1 功能验收

- relevance 的每个新 citable revision 恰好触发一次 Gate assessment；coverage 的每个确定性 projection/batch 恰好一次；
- 所有 required 项 supported 后必然进入 `PACKAGE_COMPLETE`；
- Gate 不得用候选之外的常识补充 required 核心事实；
- evidence 不足时 acquisition intent 针对真实开放 gap；search 符合 resource language，expand-page 指向真实 alias；
- 常规 insufficient 路径由 Gate intent 直接驱动下一次取证，不额外调用 Action Resolver；
- Action Resolver 仅在映射不明确或首次 no-revision 时触发，且无权提交；Compose 无权更改 verdict；
- `read_page` 新证据可参与 Gate；
- 最后一轮证据不会被 guard 跳过评估；
- 无新 revision 不重复 Gate，但会经过分类、预算、换向或明确收口；
- revision 未变时 assessment 可复用，revision 已更新时旧 assessment 不可用于路由或 packaging；
- coverage 模式同时满足语义和来源政策才 complete；
- coverage candidates 不按 alias 全局截前 18，骨架占位不作为语义正文；
- partial 和 blocked 均有明确、可追踪的确定性原因；
- 正常 Research Agent outcome 不会被误标为 system fallback；答案只经过一次 Compose/Packager；
- Review、Repair、Salvage 和 Evidence Summary 降级链保持可达；
- web-required 旧答案不会被无限期重放，prior answer 失效可降级回研究；
- 无变化 progress update 不能重置 no-progress，协议修复错误不污染语义预算。

### 6.2 工程验收

- 路由 policy 可纯单元测试，不依赖模型或数据库；
- Gate 输入输出有严格运行时校验；
- Gate candidates、aliases 和 action origin 全程结构化传递，不从展示字符串反解；
- operation 恢复不重复请求模型；
- Trace 与生产状态一一对应，缓存重放不伪造调用；
- Trace v1/v2 指标分版本归约，turn、acquisition、assessment、revision 口径不混用；
- rolling summary 并发写入不会覆盖更新后的 prior answer 或 stale 状态；
- 没有新增不必要 schema 或通用框架；
- 旧 Researcher 判断代码在迁移结束后完全移除；
- `pnpm test`、`pnpm tsc --noEmit`、`git diff --check` 通过。

## 七、工程优雅度审计

### 7.1 单一职责

- Research Agent 拥有目标、状态、行动选择和终止权；
- Action Resolver 只在必要时补全取证动作；
- Evidence Decision Policy 只评估并表达下一取证意图；
- Runtime 只维护 precheck/acquire/assess/recover/exit；
- Compose/Packager 只成文一次；
- Registry 只保存可引用事实；
- Checkpoint 只负责幂等恢复。

Policy 可以建议 `search` 或 `expand_page` 意图，但实际工具权限、目标和预算只能由 Runtime 决定。任何模块如果同时拥有语义 verdict 和工具副作用，都应重新检查职责边界。

### 7.2 DRY

- checklist 只有 Probe 产出的固定定义；
- canonical progress 只有一套合并规则；
- Gate verdict 到状态迁移只有一个 Research Agent policy；
- alias 合法性只从 registry 校验；
- Trace 复用生产结构化结果，不重新解析模型文本。

### 7.3 防腐层

模型返回值必须经过 schema、checklist、alias、语言、action intent 和 verdict 一致性校验后，才能进入领域状态。任何 Prompt 文本或 provider 特有响应都不能直接泄露进 Runtime。

### 7.4 最大 Gotcha

不要只修改 Researcher 的 System Prompt。只改 Prompt 会让模型“理论上不负责判断”，但代码中的条件跳过、`read_page` 触发、coverage、Gate fail-open、forced closure 和 submit 工具权限仍然保留旧的决策结构。必须同时迁移状态机、工具面、canonical progress 和 guard 顺序，才能真正形成单一决策中心。

第二个 Gotcha 是不要对每次工具调用都触发 Gate。触发单位必须是“新增可引用证据”，否则空结果、重复结果和恢复重放会增加延迟、成本与判断抖动。

第三个 Gotcha 是不要让 Gate 自己调用工具。Gate 只返回判定和取证意图，由 Runtime 经过权限、预算与来源约束后执行；否则模型判断、副作用和恢复会重新耦合在一起。

第四个 Gotcha 是不要因为评审强调“agentic 主权”，就重新让 Researcher 覆盖 Gate verdict。可循环不等于允许多个角色争夺循环出口；优雅的循环需要一个语义判官和一个确定性 Runtime。

第五个 Gotcha 是不要把“没有新 revision”写成简单 `continue`。这条边必须消费明确预算、阻止旧 action 重放、必要时换向，并最终进入 partial 或 blocked。

第六个 Gotcha 是不要为追求组件数量再新增一个 Packager 模型。现有 Compose 已经承担成文职责，应收编而不是叠加。

## 八、约束与待确认事项

- 当前仓库指引引用的外部规范 `/Users/shiboyang/Desktop/AI_studio/.claude/rules/开发规范.md` 在本环境中不可用；实施时若该文件恢复，需要先核对是否存在额外约束。
- 本方案沿用现有 Sufficiency Gate 的 JSON-only、dimensions 和 alias 校验作为基线，但输出从 `nextQueries` 演进为 `nextAcquisitions`，并必须收紧“常识补全”规则。
- 模型选择、调用成本与延迟优化放在职责和正确性稳定之后，以真实 Trace 数据决定。
- 文档确认前不开始代码重构；现有条件式 Gate 与专用 Trace 继续作为过渡实现运行。

## 九、最终决策摘要

1. Agent V2 Runtime 只是编排；真正的主体是拥有状态、行动和终止权的 Research Agent；
2. Research Agent 正常闭环是 `Acquire ↔ Assess`，失败边必须经过 `CLASSIFY_NO_REVISION`；
3. Sufficiency Gate 是 Evidence Decision Policy，也是 checklist 语义充分性的唯一判官；
4. Gate 不充分时输出 `search | expand_page` acquisition intent，Runtime 验证后继续调用工具；
5. Action Resolver 只在意图无法映射或首次 no-revision 时介入，不是每轮节点；
6. Gate 以 evidence revision 触发，覆盖 search 与 `read_page`，并保证幂等和 assessment/revision 对齐；
7. coverage 使用“Semantic Gate + Coverage Policy”的复合判定，并采用分层/分批候选策略；
8. Research Agent 退出后由现有 Compose 演进为唯一 Packager，并保留完整 salvage 降级链；
9. Gate 可以将 canonical `missing` 提升为 `supported`，但只能基于结构化候选中的直接证据，常识不得创造支持；
10. 明确不采纳“Gate 只提供建议、Researcher 保留最终停止权”，以避免双重决策中心；
11. Trace 使用 v2 phase 事件与 metricVersion，不能改变历史 turn 指标语义；
12. 实施采用六个可验证阶段，先修正确性问题和冻结基线，再建立完整 Agent Policy、迁移职责，最后删除双轨逻辑。

## 十、实施决策记录

实施期发生的、与本文正文不完全一致或正文未覆盖的决策。每条：决策 / 理由 / 影响面。

### 10.1 `ResearchStopReason` 补第七元 `no_new_evidence`（WP-5，§3.5）

- **决策**：§3.5 的六元 tagged union 增加 `{ kind: 'no_new_evidence'; streak: ... }`。
- **理由**：`CLASSIFY_NO_REVISION` 收口时，六元里没有一个能如实表达「取证在跑、就是不出新
  证据」——硬塞 `source_exhausted` 会谎报来源耗尽，塞 `no_usable_evidence` 与「有证据但不足」
  的事实矛盾。缺这一元会让 partial 的归因失真，评测也分不出「查不动了」和「没得查」。
- **影响面**：`research/researchStopReason.ts` 的 union、guard 维度映射、blocked reasonCode
  映射、Policy 的 `classifyNoRevision` 出口；存储侧走既有 exhaustive switch，无 schema 变更。

### 10.2 首搜由 Runtime 从冻结契约合成（WP-13，§五-阶段4 补充）

- **决策**：切断旧 Researcher 后，Turn 0 之后的第一条检索由 `bootstrapSearchCalls` 确定性合成
  （query = `resolvedQuestion`，gapId = 入口清单第一个 required+missing 维度，工具/范围取
  `contractSearchTemplate`）；query 与目标资料语言明显不符时**不合成**，改由 Action Resolver
  起步。
- **理由**：Gate 只能评估已经取回的证据，checkpoint 还要求 transcript 里已有一条带 gapId 的
  检索作为 currentQuery 基线。旧通道靠模型发起第一条；不补这一步，新通道会在 turn 1 无证据可
  评、无意图可映射，直接空转收口。语言不符时硬合成只会撞上检索第 5 道闸的硬拒绝，白烧一轮。
- **影响面**：`loopDriver.bootstrapSearchCalls` 与 run() 的种子轮；origin 记
  `initial_bootstrap`，与 coverage bootstrap 同族。

### 10.3 无 Gate 会话不再回退旧通道，改为确定性收口（WP-13/WP-15）

- **决策**：判官不可用（未装配、checkpoint 不成立、模型/协议失败）时不再把控制权交回
  Researcher；本轮按「这批证据评不了」处理，走换向或 Policy 同一口径的确定性收口（有证据
  partial、无证据 blocked）。阶段 6 连同旧通道彻底删除。
- **理由**：fail-open 回旧通道等于保留第二个决策中心，与 §2.7 的单一决策中心冲突；而且旧通道
  一旦保留，它守护的 Prompt、工具面、模型调用面就永远删不掉。
- **影响面**：`loopDriver.assessEvidence` 的降级分支、`planResolveAction`、
  `appEntryV2Assembly` 不再装配 Researcher 模型服务；**史前会话**（冻结契约没有
  `resolvedQuestion`，只可能来自协议早于该约束的历史数据）也收敛到这条确定性收口，不丢已取回
  的证据、不空转。

### 10.4 Coverage 遍历政策：不留未触达单元（WP-14，§3.7 补充）

- **决策**：Coverage Policy Gate 通过的判据是「required unit 全部不为 `unread`」——只要还有
  未触达单元，即便 Semantic Gate 判足也继续遍历；`partial` 单元不再要求升到 `complete`。
- **理由**：coverage 任务的产品承诺是"要求的来源都被看过"，留下从未触达的章节等于承诺没兑现；
  但要求每个单元都 `complete` 会与既有的分层候选选择、检索预算硬闸互相打架，在长书上必然烧空
  预算。「不留未触达单元」是两者之间唯一自洽的确定性线。
- **影响面**：`research/coveragePolicy.ts` 的 `coveragePolicyPassed` / `nextCoverageUnits`，
  以及 Runtime 在「语义已足、覆盖未完」象限的取证驱动（`origin='coverage_policy'`）。

### 10.5 阶段 6 的两处保留（WP-15）

- **决策**：① 领域命名统一只改注释、Trace 标签与文案，**不做标识符改名**（`ResearcherLoop*`
  等历史名保留，在 `loopDriver.ts` / `loopTypes.ts` 头注释建立映射说明）；② 旧 Researcher
  Prompt、`researchPhaseTools` / `forcedClosureTools` 与两个 maxTokens 常量**不删**，标注为
  dev-only 冻结快照。
- **理由**：① 改名要动数十个文件的 import 与测试，风险收益不成比例，且落库字面量
  （`submission_origin='legacy_researcher'`）本就不能改。② 它们唯一的消费方是 Prompt 实验台
  （`services/__evals__/researchPromptLab.ts`，2026-08-09 刚上线的 dev 工具）——生产链路已零
  引用，删掉等于顺手拆掉一个刚建成的实验台，超出本次战场。
- **影响面**：`research/researcherPrompt.ts`、`researcherCall.ts`、`toolDefinitions.ts` 的三处
  头注释已显式标注 dev-only 与「不得被生产模块引用」；实验台若下线，这三处可直接删除。

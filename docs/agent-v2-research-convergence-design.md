# Agent V2 研究收口方案与实施顺序

> 状态：阶段 1 已实施并完成首轮诊断性评测，后续顺序已按 Trace 校准
> 日期：2026-08-09
> 基准分支：`agent-v2-probe-entry-contract`
> 范围：Probe → Researcher 研究任务建立、证据进度维护与停止研究
> 本期不包含：在线 Verifier、多 Agent Research、数据库迁移

## 一句话说明

把“研究什么”“研究到哪里”“找到了什么”“是否应该停止”拆成职责明确的状态；先修正任务入口、检索语言、coverage 路由和记忆边界，再通过受控状态与确定性校验让单 Researcher 正确收口，最后才用评测数据决定是否需要更复杂的 Verifier。

## 一、产品类比：论文题目、提纲与资料卡

一次研究任务可以类比为写一篇论文：

- **TaskContract** 是已经冻结的论文题目和交付要求；
- **Research Checklist** 是回答题目必须覆盖的提纲；
- **Research Progress** 是提纲各部分当前的完成状态；
- **Evidence Registry** 是资料卡片盒，保存搜索、候选材料和正式证据；
- **Stop Policy** 是交稿规则。

当前方案相当于要求研究员每查一次资料，都重新抄一遍完整提纲、更新资料卡片，并顺便判断论文是否已经完成。模型同时承担规划、记账和裁决，容易出现提纲漂移、过早停止或无限搜索。

本方案的核心不是增加一个更聪明的裁判，而是先把题目、提纲、进度和证据分开管理。

## 二、背景与当前问题

### 2.1 已有能力

当前分支已经具备以下基础：

- Probe 会冻结 `resolvedQuestion`、`resolvedScope`、`sourceConstraint`、`answerRequirements`、`evidenceGoal` 和 `complexity`；
- relevance 模式的 Turn 0 会给出初始 Evidence Assessment；
- 搜索、候选材料、Evidence、预算、来源覆盖和 transcript 都有持久化记录；
- `submit_answer` 后已有引用验真、Answer Gate、Review/Repair 和确定性兜底；
- 研究环已有最大轮数、搜索预算、重复查询和 no-progress 等 guard。

因此本次不需要重建整个 Researcher Loop，重点是修正状态职责和停止协议。

### 2.2 核心问题

#### 问题 A：Probe 与 Researcher 都拥有任务拆解权

Probe prompt 规定 relevance 的 Turn 0 建立初始 `answerDimensions`；Researcher prompt 又规定“首次看到材料时建立 answerDimensions”。同一个结构存在两个创建者，后续就无法区分：

- 维度变化是合法修正；
- 还是模型为了适应当前材料而改变了问题。

#### 问题 B：coverage 的 Turn 0 没有建立回答任务

coverage 当前由代码先执行空 query bootstrap，Probe 不输出 assessment。Researcher 看到 TOC 或正文后才建立回答维度，容易从“材料里有什么”反推“用户需要什么”。

coverage 确实需要先读取真实结构，但这只影响“要覆盖哪些来源单元”，不应该阻止系统先建立“要回答哪些用户问题”。

#### 问题 C：当前状态是最后一份模型 JSON，而不是受控状态迁移

`deriveLatestAssessment()` 从 transcript 中取最后一次工具调用携带的 assessment，形成 last-write-wins：

```text
当前研究状态 = 最后一次模型输出的完整 assessment
```

系统尚未跨轮硬性保证：

- dimension id、label、necessity 保持稳定；
- required 维度不能被静默删除或降级；
- `supported` 必须对应真实、合法且相关的 alias；
- 状态变更是基于新证据，而不是基于模型改口。

#### 问题 D：搜索工具与 runtime 的停止语义矛盾

Tool description 规定：只要调用搜索工具，就仍有 required+missing，`verdict` 必须是 `insufficient`。

但 runtime 又把已执行搜索调用中的 `sufficient_complete` 当成强制收口信号。模型无论遵守哪条规则，都会违背另一条规则。

#### 问题 E：每次搜索都重写完整自评，认知负担过高

单次 `search_books/search_web` 同时要求模型：

1. 选择查询；
2. 指定证据缺口；
3. 重写完整维度清单；
4. 更新所有维度状态；
5. 维护全部 supportingAliases；
6. 判断全局是否充分。

这不只是输出冗余，也会让局部搜索动作意外覆盖全局状态。

### 2.3 阶段 1 首轮 Trace 对原方案的校准

2026-08-09 使用《The Busy Brain Cure》在同一对话中完成了首轮诊断性运行。原计划为 20 题，实际留下 19 次任务运行、18 个不同问题：S17 重复执行，S14、S20 未执行。详细逐题结果见
[`docs/evals/agent-v2-research-stop-busybrain-v1.md`](./evals/agent-v2-research-stop-busybrain-v1.md)。

本轮不是统计意义上的稳定基线：每题只运行一次，也没有覆盖真正依赖历史指代的 follow-up。它足以发现协议级故障，但不能用于判断随机稳定性。

关键结果：

| 观察 | 数据 | 对方案的含义 |
|---|---:|---|
| Checklist 结构稳定 | 19/19 未发生 id/label/necessity 漂移 | 阶段 1 的“入口清单拥有定义权”方向有效 |
| Probe 协议修复 | 10/19（52.6%） | 同一输出强制 `begin_research + 1～3 个 search` 不自然，应拆成交接两步 |
| 搜索 Gate 拒绝 | 81/161（50.3%） | 入口 query、重复搜索与 gap 选择比停止判断更早失败 |
| 查询语言不匹配 | 15 次 | 必须把材料语言变成显式检索契约，而不是仅靠 prompt 猜测 |
| coverage 路由 | 19/19 均为 relevance | coverage 尚未真正接入，不能按原计划直接评估其收口能力 |
| Researcher 主动 `submit_answer` | 7/19 | guard 仍是主要收口器，阶段 1 只消除了语义冲突，没有解决自主停止 |
| 强制收口 | 11/19 任务、18 次事件 | Trace 必须记录确定原因，Researcher 也需要显式的 partial 交接协议 |
| 搜索调用声明 complete | 0 次 | 删除搜索内 complete 路径是正确的，该自评字段没有保留价值 |
| Answer Review 实质问题 | 35 个 | 停止正确性与答案生成正确性必须分开评测 |
| 总 token | 1,260,792 | 全量 assessment 与 repair 是明确的成本问题，不宜长期保留 |

据此，原方案需要三项调整：

1. **入口优先于收口**：先消除 Probe 双工具协议、coverage 误路由和 query language mismatch，否则 Researcher 收口评测的输入不可信。
2. **任务建立与搜索执行分权**：Probe 只创建 TaskContract 与 Checklist；Researcher 独占所有实际搜索，包括第一条搜索。
3. **记忆进入 TaskContract 前必须过边界校验**：同一对话未出现明显串题，但出现了会话级约束误提升、普通名词误召回和错误答案固化，已经可能污染后续任务入口。

## 三、目标与非目标

### 3.1 目标

1. relevance 与 coverage 都在 Turn 0 建立明确的回答任务。
2. TaskContract、研究任务、研究进度和证据账本各有唯一职责。
3. Researcher 能稳定区分继续研究、完整提交、部分提交和无证据阻塞。
4. Prompt 负责语义判断，代码负责可机械验证的不变量。
5. 每一阶段都能独立 A/B、回滚和验收。

### 3.2 非目标

- 本期不增加运行时 Verifier 模型调用；
- 本期不改成 Lead Researcher + Subagent 架构；
- 本期不把 Research Checklist 状态写入冻结 TaskContract；
- 在评测证明必要前，不新增数据库表或迁移；
- 不重构现有 Evidence Registry、Answer Gate 和引用验真链路。

## 四、目标状态模型

```text
用户问题
   │
   ▼
Memory Boundary
   ├── 当前轮显式约束
   ├── 已验证的历史答案
   └── 真正需要消解的指代
   │
   ▼
Probe
   ├── 冻结 TaskContract
   └── 建立 ChecklistDefinition（所有模式 Turn 0）
              │
              ▼
        ResearchProgress
        missing/supported/blocked
              │
              ▼
Researcher 选择一个 required+missing gap
   │
   ├── search_books / search_web / read_page
   │               │
   │               ▼
   │         Evidence Registry（追加事实）
   │               │
   └───────────────┘ 更新 progress
                   │
                   ▼
               Stop Policy
        ┌──────────┼───────────┐
        ▼          ▼           ▼
     continue   submit       blocked
                complete/
                partial
```

### 4.1 TaskContract：冻结任务边界

回答：**研究什么、允许查哪里、最终答案必须满足什么要求。**

继续保存：

- `resolvedQuestion`
- `resolvedScope`
- `sourceConstraint`
- `answerRequirements`
- `evidenceGoal`
- `complexity`

TaskContract 不保存 `missing/supported` 等动态进度。

### 4.2 ChecklistDefinition：冻结回答所需维度

回答：**要完成这个问题，哪些独立主张不可缺少。**

建议逻辑结构：

```ts
interface ChecklistDefinition {
  version: number;
  dimensions: Array<{
    id: string;
    label: string;
    necessity: 'required' | 'optional';
    origin: 'user_requirement' | 'probe' | 'coverage_structure';
  }>;
}
```

第一版不要求立即落成新 Type 或新表，可以先复用现有 `answerDimensions` wire format；但代码和 prompt 必须按这个职责解释它。

结构默认冻结。确需修正时必须走显式 amendment，并记录原因；不能在普通搜索调用中静默增删、重命名或降级 required 维度。

### 4.3 ResearchProgress：可变研究进度

回答：**每个维度当前是否有证据、由什么证据支持、是否已经无法继续。**

建议逻辑结构：

```ts
interface ResearchProgress {
  dimensions: Record<string, {
    status: 'missing' | 'supported' | 'blocked';
    supportingAliases: string[];
    attempts: number;
    lastUpdatedTurn: number;
  }>;
}
```

其中：

- `supported` 必须至少关联一个合法 alias；
- `blocked` 表示已经尝试且当前工具、范围或预算下无法继续获得证据；
- `attempts` 和 `lastUpdatedTurn` 优先从已有 attempt/transcript 事实推导，不要求模型自行准确记数。

### 4.4 Evidence Registry：追加式事实账本

继续沿用现有 registry，回答：

- 搜索过什么；
- 返回过什么候选；
- 哪些候选被引用并晋升为 Evidence；
- 来源和引用是否真实；
- 哪些来源已经覆盖或耗尽。

ResearchProgress 可以引用 Registry，但不能替代 Registry。

### 4.5 Memory Boundary：记忆是输入，不是任务真值

同一对话中的 `recentTurns`、`rollingSummary` 和 `recalledTurns` 可以帮助 Probe 理解省略与指代，但不能直接覆盖当前用户消息。进入 TaskContract 前必须遵守：

- 当前用户消息永远是 `activeGoal`；摘要里的目标只能标记为 `historicalGoal`；
- 只有用户明确表达“后续都……”“这个对话只……”时，约束才能提升为 conversation scope；
- “书中怎么说”“根据这本书”等表达默认只约束当前任务；
- referent recall 只处理“它、这个方法、刚才那一点”等待消解表达，不能因为当前问题包含“这本书”“维生素 D”等普通实体就召回旧轮次；
- 模型生成但未通过引用和 Answer Gate 的内容不得作为 validated prior answer 写入长期记忆；
- 每条长期约束或历史答案至少保留 `originMessageId`、`scope`、`validationStatus`；
- 裁剪优先级为：显式会话约束 → 已验证 prior answers → open threads → referents，不能让低价值实体先挤掉已验证答案。

记忆的职责类似索引卡：它可以告诉 Probe “过去可能相关的内容在哪里”，不能替用户修改这次题目。

## 五、Turn 0 统一设计

### 5.1 relevance

```text
Probe 冻结 TaskContract
  → 建立用户问题维度（全部 missing）
  → 仅调用 begin_research 完成交接
  → Researcher 选择 required+missing gap
  → Researcher 发起第一条搜索并根据结果更新状态
```

`begin_research` 单独出现必须是合法的 Probe 终态。Probe 不再被要求在同一响应中同时输出 1～3 个搜索调用；否则任务定义权和研究执行权仍然混在同一个模型回合里，也会继续触发本轮 52.6% 的协议修复。

### 5.2 coverage

coverage 使用两层任务：

```text
Turn 0 / 搜索前
  用户问题维度：Probe 建立
  例：核心主张、论证过程、结论、局限

bootstrap / 读取真实结构后
  来源覆盖目标：代码根据已解析 TOC/section/scope 建立
  例：chapter:2、chapter:3、chapter:4
```

这解决两个互相冲突的要求：

- Probe 不猜测书籍结构；
- Researcher 在看到材料前已经知道自己要回答什么。

coverage bootstrap 仍可由代码构造空 query，不要求模型为每个章节发起一次搜索；但 bootstrap 前必须已有用户问题层的 ChecklistDefinition。

coverage 的路由条件必须显式化：当用户要求全书、全部章节、完整枚举、按顺序复原长清单，或要求证明某内容是否存在于全书时，`evidenceGoal` 应为 coverage。普通跨章综合仍可为 relevance。代码至少要对 `resolvedScope` 与 `answerRequirements.exhaustive` 做一致性校验，避免模型把明显的 coverage 任务静默降成 relevance。

### 5.3 Retrieval Language Contract

用户语言与材料语言是两个独立概念。本轮用户使用中文提问，但书籍正文为英文，15 个初始调用因查询语言不匹配被拒绝。

`begin_research` 上下文应提供由材料元数据或正文检测得到的 `retrievalLanguage`。Researcher 生成 `search_books` query 时遵守材料语言，最终答案仍遵守用户语言。若 query language gate 拒绝调用，应返回目标语言和可修复提示；同一错误连续出现时不能继续消耗普通 no-progress 预算。

## 六、Researcher 的角色与停止规则

### 6.1 Researcher 的唯一职责

Researcher 是研究执行者和语义判断者，负责：

1. 读取冻结 TaskContract 和 ChecklistDefinition；
2. 选择一个尚未解决的 required gap；
3. 选择适当工具和查询；
4. 判断新材料是否真正支持对应维度；
5. 更新 ResearchProgress；
6. 在满足停止条件时调用 `submit_answer`。

第一条搜索也属于 Researcher。Probe 只把冻结后的任务交给 Researcher，不替 Researcher选择 query 或实际执行搜索。

Researcher 不负责：

- 重新解释或改写用户问题；
- 在普通搜索调用中重构 required 维度；
- 自行声明预算、alias 或来源覆盖等代码事实；
- 对最终答案做独立 Verifier 式复审。

### 6.2 停止规则

```text
CONTINUE
存在 required+missing；
存在明确、未重复且可能产生新证据的查询方向；
预算仍允许。

SUBMIT_COMPLETE
全部 required 维度都有合法证据支持。

SUBMIT_PARTIAL
已经有足以形成有用回答的证据；
但剩余 required 维度已由代码事实判定为 blocked/exhausted，或继续搜索的预期新增信息很低；
limitations 必须逐项说明未覆盖内容及原因。

BLOCKED
没有任何足以形成可靠回答的合法证据。
```

模型负责“材料是否在语义上支持维度”；代码负责“alias 是否存在、查询是否重复、预算是否耗尽、来源是否已经覆盖”。`blocked` 不能只由模型一句声明产生，应由 attempt、gate rejection、来源耗尽和预算事实共同推导。

guard 触发时不应直接跳到不可解释的 fallback。只要已有合法证据，runtime 应先发出一次结构化 closure instruction，要求 Researcher 在 `submit_answer` 中提交 partial 与 limitations；只有该交接仍失败时才进入 salvage/fallback。Trace 必须记录 `reason`，至少区分：

- `max_turns`
- `search_budget_exhausted`
- `duplicate_query_loop`
- `no_progress`
- `all_remaining_gaps_blocked`
- `protocol_repair_exhausted`

### 6.3 Tool Contract 原则

- 调用搜索工具本身就表示研究尚未完成，因此搜索调用不允许提交 `sufficient_complete`；
- `sufficient_complete/sufficient_partial` 只属于 `submit_answer`；
- `search_books/search_web` 的核心参数应聚焦于 `query + targetRefs + gapId`；
- 过渡期可以暂时保留完整 assessment 参数，但它不能继续作为无校验的 last-write-wins 真值；
- alias 合法性、维度结构稳定性、预算、重复查询和 no-progress 由代码校验。

## 七、为什么本期不引入 Verifier

当前失败首先来自协议不一致，而不是缺少第二个模型：

- 第二个模型读取同一份漂移的 assessment，也可能重复同样的错误；
- 在线 Verifier 会增加延迟、成本和新的重试/恢复状态；
- 当前尚未通过评测证明“独立判断”比“统一 prompt 与状态”有稳定收益。

本期只引入**离线 evaluator**：它用于比较版本，不参与用户请求的运行时停止决策。

只有同时满足以下条件，才重新讨论在线 Verifier：

1. Prompt、Tool Contract 和状态不变量已经统一；
2. 代表性评测仍反复出现语义性 premature stop 或 over-research；
3. 错误不能用确定性规则识别；
4. 独立模型评审在离线实验中显著改善最终结果，且收益覆盖延迟与成本。

## 八、实施顺序

每一阶段完成后都先跑评测并复盘，不默认进入下一阶段。

### 阶段 0：建立基线与可观测性

**目的：**先量化当前系统到底在哪里停止错误，避免凭少数对话改 prompt。

工作：

1. 建立 20～50 个代表性任务，至少覆盖：
   - single-point；
   - 多部分比较/枚举；
   - coverage；
   - 来源受限；
   - 无证据；
   - 只能部分回答；
   - 问题前提错误。
2. 每个任务至少运行 3 次，避免把随机路径当成确定结论。
3. trace 记录：
   - 每轮选择的 gapId；
   - 新增候选与新增有效 Evidence；
   - assessment 结构变化；
   - 停止原因，并区分各类 guard；
   - 总轮数、搜索数、token 和延迟。
4. 定义基线指标：
   - premature-stop rate；
   - over-research rate；
   - required dimension coverage；
   - citation groundedness；
   - source quality；
   - 平均工具调用与成本。

5. 把评测拆成三组，不能只用同一批独立问题：
   - **研究停止组**：问题彼此独立，测 premature stop 与 over-research；
   - **记忆隔离组**：连续切换主题，验证旧目标和旧约束不会污染新任务；
   - **记忆利用组**：使用“它、上一点、继续展开”等真实 follow-up，验证系统能正确召回。

实施注记（2026-08-09）：已完成一次 19-run/18-question 的诊断性运行，并发现入口、路由、收口、答案修复和记忆问题。尚未满足“每题至少 3 次”的稳定基线要求，也没有覆盖记忆利用组；因此阶段 0 是**部分完成**，不能把本轮比例直接当成版本稳定率。

验收：能够从一条失败 trace 判断是任务拆解、证据判断、状态漂移、停止决策还是 guard 导致。

### 阶段 1：先统一 Prompt 与停止语义

**目的：**不增加新状态层，先消除当前自相矛盾的行为指令。

工作：

1. 修改 Researcher system prompt：
   - Probe/入口清单拥有维度定义权；
   - Researcher 默认只更新状态；
   - 明确 complete/partial/blocked/continue 四种条件；
   - 使用通用停止条件，不在 System Prompt 中放具体题型示例。
2. 同步修改工具 description，因为 Tool Definition 也是 prompt 的一部分。
3. 搜索工具一律只接受 `insufficient` 语义；最终 verdict 只在 `submit_answer` 出现。
4. 删除或停用 `selfAssessedSufficientAmong(search calls)` 强制收口路径，避免 runtime 与 prompt 冲突。
5. 补协议测试和 Researcher Prompt Lab A/B。

实施注记（2026-08-09）：本阶段代码已完成。Researcher Prompt V2 已明确 Probe 拥有清单定义权，
Researcher 只更新 status 与 supportingAliases；缺少入口清单属于协议错误，Researcher 不再为
coverage 临时建立维度。Tool Description、搜索 verdict schema 与 runtime 收口语义已同步，并由
协议测试覆盖。

首轮评测结论：

- 正向：Checklist 结构 19/19 保持稳定；搜索调用没有再声明 complete，说明停止语义冲突已消除；
- 未达成：只有 7/19 任务由 Researcher 主动 `submit_answer`，11/19 仍依赖强制收口；
- 结论：阶段 1 可以视为“协议语义清理完成”，不能视为“Researcher 已能正确收口”。

验收：

- 搜索调用不再携带 complete verdict；
- required 全 supported 后 Researcher 主动调用 `submit_answer`；
- 还有明确可查 required gap 时不会过早提交；
- 与阶段 0 相比，premature stop 和 over-research 至少不恶化。

### 阶段 1.5：修复入口前置条件与 Trace 可信度

**目的：**先让送进 Researcher 的任务、检索语言和运行记录可信，再评价 Researcher 的停止能力。

工作：

1. 明确 `retrievalLanguage`，英文材料默认生成英文 `search_books` query；
2. 修复 coverage 路由规则，并为全书、完整枚举、长有序清单、absence-of-evidence 建立协议测试；
3. `research_forced_closure` 写入确定的 `reason`、turn、gapId 和预算快照；
4. 异步 summary 在启动时冻结 trace correlation，不能因下一任务开始而记到错误 task；
5. 把 gate rejection 分成“可立即修复的协议错误”和“真实 no-progress”，语言错误不应直接污染研究进度；
6. 为首轮发现的 10/19 Probe repair、15 次语言拒绝、19/19 relevance 建立回归测试。

验收：

- 预期 coverage 用例全部进入 coverage；
- query language mismatch 在固定测评中归零；
- 每次 forced closure 都能从单条 trace 定位原因；
- summary event 与实际 task 一一对应；
- 入口协议失败不再被统计成 Researcher 的语义性停止失败。

### 阶段 2：所有模式统一建立 Turn 0 Checklist

**目的：**解决 coverage 无任务启动，以及同批搜索重复携带全量 assessment 的问题。

工作：

1. 为 `begin_research` 增加唯一的初始 checklist/assessment 载体，并允许它作为 Probe 的唯一工具调用独立成功；
2. relevance 与 coverage 都由 Probe 在入口建立用户问题维度；
3. Probe 不再发出初始搜索；Researcher 从下一回合选择 gapId 并发出第一条搜索；
4. coverage bootstrap 后由代码建立来源覆盖目标，不改变用户问题维度；
5. 初始清单随 transcript/operation 持久化，优先避免数据库迁移。
6. 删除阶段 1 为 coverage 保留的 Researcher 建表例外。

验收：

- relevance 与 coverage 在任何材料返回前都能看到同一语义的用户问题清单；
- coverage 不猜 TOC，真实结构读取后也不改写用户问题；
- 崩溃恢复后能重建同一份初始清单；
- Probe 不再因缺少同响应搜索调用而进入 repair；
- 搜索职责只有 Researcher 一个 owner。

### 阶段 2B：修复同一对话中的记忆边界

**目的：**防止历史摘要在 Probe 冻结 TaskContract 前污染当前任务，同时保留真正 follow-up 的可用记忆。

工作：

1. 当前用户消息直接定义 current active goal；不再使用滚动摘要中的 activeGoal 覆盖它；
2. 会话级约束只接受用户显式声明，保存 origin、scope 和 validation status；
3. referent 抽取只保留待消解表达，不再把领域实体当作 referent；
4. recall 从字符串 `includes` 改为“当前问题存在未解析指代时才触发”；
5. 只有通过引用验真和 Answer Gate 的答案才能进入 validated prior answers；失败或 partial 答案必须携带状态；
6. exact duplicate task 优先复用已验证 Evidence Registry 与 prior answer，再决定是否需要增量搜索；
7. 调整摘要裁剪顺序，优先保留显式约束和已验证 prior answers。

验收：

- “书中怎么说”不会被提升成后续所有问题的 book-only 约束；
- 无指代的新问题不发生历史 recall；
- 错误答案不会成为无标记的长期事实；
- exact duplicate 不再完整重跑相同搜索；
- 记忆隔离组与记忆利用组都通过，避免用“完全不召回”伪造隔离成功。

### 阶段 3：把 last-write-wins 改为受控状态迁移

**目的：**让记录簿成为可靠状态，而不是最后一次模型声明。

工作：

1. 从 Turn 0 清单得到 canonical dimension ids/labels/necessity；
2. 后续 assessment/progress 只允许更新 status 和 supportingAliases；
3. 代码硬校验：
   - 禁止静默删除、重命名、降级 required；
   - `supported` 必须有合法 alias；
   - alias 必须存在于当前 session registry；
   - 普通搜索不能修改无关维度；
4. 如需修正原始拆解，定义显式 amendment 及 reason；第一版可直接拒绝 amendment，先观察是否真的需要。
5. 评估是否仍可从 transcript reducer 重建；只有恢复复杂度或性能证明不够时才新增持久化表。

验收：

- 任意跨轮维度漂移都会被测试捕获；
- resume 与未中断运行得到相同 ResearchProgress；
- 模型不能通过删除难题或降级 required 来制造 complete。

### 阶段 4：简化搜索工具参数

**目的：**在 canonical progress 稳定后，减少每次工具调用的认知和 token 负担。

目标形态：

```text
search_books(query, targetRefs, gapId)
search_web(query, freshness, gapId)
submit_answer(answerDraft, coverage, limitations, citationQuotes, finalAssessment)
```

ResearchProgress 的更新可以在每轮决策结果中单独表达，不能再寄生于每个搜索调用。

同时补充 guard 到 Researcher 的收口交接：当代码判断重复搜索、无进展或预算耗尽时，先要求 Researcher 提交一次结构化 partial/blocked；只有协议修复仍失败，才进入 salvage/fallback。

验收：

- 多条并行搜索可以服务同一 gap，不重复提交全局状态；
- 搜索调用参数体积下降；
- 最终 coverage、groundedness 和停止准确率不下降。

### 阶段 5：拆开研究停止与答案链路问题

**目的：**避免把“研究已经足够但 Answer Review/Repair 失败”误判成 Researcher 不会停止。

本轮 35 个 reviewer 实质问题包括 23 个 citation mismatch 和 12 个 fabricated fact。S18 还显示系统会把“书中没有自测题全文”错误转化为自行列题，属于 absence-of-evidence 的答案边界问题。

工作：

1. 评测分别记录 `research_terminal_quality` 与 `final_answer_quality`；
2. Answer Review 按 citation mismatch、fabrication、unsupported synthesis、absence handling 分类；
3. 对完整证据、部分证据和“内容不存在”分别提供回答模板与测试；
4. 答案修复不得改变 Research terminal 或伪造新的 Evidence alias；
5. 保持该工作流与 Researcher stop policy 分离，避免为修答案问题再次增加研究轮次。

验收：同一任务可以明确判断是研究终态错误、证据映射错误，还是答案生成/引用修复错误。

### 阶段 1.5～5 实施结果（2026-08-09）

- 阶段 1.5：完成结构化 forced-closure trace、异步 correlation 冻结，以及语义 no-progress / 可修复
  协议错误双预算；`duplicate_query_loop` 与 `protocol_repair_exhausted` 可独立归因。
- 阶段 2：relevance / coverage 都以单一 `begin_research` 建立 Turn 0 Checklist；Probe 不再发搜索，
  crash→resume 可重建同一入口清单。
- 阶段 2B：当前消息独占 active goal；只有可信代码验证的 complete finalize 可以进入 validated
  prior answers。exact duplicate 以 frozen TaskContract identity 命中并复用已物化 FinalAnswer，
  不跨 research session 伪造 `src_N` alias。命中前仍需一次 Probe 生成冻结契约。
- 阶段 3：`ResearchProgress` 改为 transcript + Registry facts 的 canonical reducer；禁止结构漂移、
  required 降级、alias 删除和 supported 回退，无新增数据库表。
- 阶段 4：搜索 schema 删除全量 assessment，新增每轮最多一次的
  `update_research_progress` 增量协议；forced closure 按 canonical progress 约束
  complete/partial/blocked 与 limitations。
- 阶段 5：Review 增加 `unsupported_synthesis` / `absence_handling`，compose/repair 建立完整、部分、
  内容不存在三类边界；离线 evaluator 按 conversation/task/run 独立输出研究终态和最终答案质量，
  不从自然语言正文猜测旧 trace 缺失字段。

本轮代码与离线自动化验收完成后，下一步回到 App 使用同一组题目重复运行并比较新旧 trace。
在重复评测证明仍存在稳定的语义性误判前，阶段 6 继续保持“不引入在线 Verifier”。

### 阶段 6：数据驱动决定是否需要 Verifier

本阶段只是决策点，不默认实施。

如果阶段 1～5 后仍存在稳定的语义误判，再用每题至少 3 次的离线实验比较：

```text
单 Researcher
vs.
Researcher + 仅在 submit 前触发一次 Stop Verifier
```

比较最终覆盖、groundedness、错误停止率、调用数、延迟和成本。Verifier 的输入必须是 canonical Checklist、ResearchProgress 与 Evidence Registry，不能读取一份未经校验的模型自评作为唯一真值。只有独立评审能稳定减少代码规则无法识别的语义性误判，且收益覆盖额外延迟和成本，才进入新的设计和实现文档。

## 九、依赖与顺序总览

```text
阶段 0：诊断评测与 trace（首轮已完成，重复运行待补）
        │
        ▼
阶段 1：Prompt + Tool Contract 语义统一（已完成）
        │
        ▼
阶段 1.5：入口路由、检索语言、Trace 可信度
        ▼
阶段 2：begin_research 单一入口 + Turn 0 Checklist
        │
        ▼
阶段 2B：记忆边界与历史复用
        │
        ▼
阶段 3：受控 ResearchProgress
        │
        ▼
阶段 4：简化搜索参数
        │
        ▼
阶段 5：研究终态与答案链路分离评测
        │
        ▼
阶段 6：是否需要 Verifier（数据决策，默认不做）
```

推荐按依赖推进。阶段 1.5 与纯 Trace 修复可以先行；阶段 2 与 2B 都影响 Probe 输入，完成后必须用同一对话序列共同回归，再进入阶段 3。阶段 3 建立 canonical progress 后，阶段 4 才安全删除搜索调用中的全量 assessment。如果反过来先改数据库或新增 Verifier，很可能把错误语义固化进更复杂的架构。

## 十、常见误区与风险

### 误区 1：`answerRequirements` 已经等于研究问题清单

`answerRequirements` 记录用户明确提出的结构、来源和表达要求；它不能替代根据具体问题拆出的 required evidence dimensions。

### 误区 2：冻结清单意味着 Researcher 不能适应新发现

冻结的是“必须回答什么”，不是“只能怎么搜索”。Researcher 仍可改变查询、工具、来源和研究路径。确有题目拆解错误时，应显式 amendment，而不是在普通搜索中悄悄改写。

### 误区 3：全部来源覆盖等于答案充分

coverage targets 表示指定来源单元已经读取；answer dimensions 表示用户问题所需主张已有证据。两者相关但不等价，必须分别记录。

### 误区 4：加一个 Verifier 就能解决停止问题

如果输入状态本身漂移，Verifier 只是在错误状态上进行第二次判断。先建立可靠状态和清晰准则，Verifier 才可能产生增量价值。

### 最大 Gotcha：不要让“模型声明 supported”自动等于“证据确实支持”

alias 存在只能证明材料真实存在，不能机械证明材料语义上支持对应维度。第一阶段可让 Researcher承担这项语义判断，但离线 evaluator 必须持续检查 groundedness；以后若引入 Verifier，也应重点审核“维度—证据”关系，而不是重新生成一份全局 assessment。

## 十一、外部设计依据

- [OpenAI Model guidance](https://developers.openai.com/api/docs/guides/latest-model)：精简 prompt、明确目标/约束/证据/停止条件，并在代表性任务上比较质量、调用数、成本和延迟。
- [OpenAI Graders](https://platform.openai.com/docs/api-reference/graders?api-mode=chat)：组合确定性、模型和多维 grader，而不是只依赖单一自评。
- [Anthropic: Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)：Agent 通过环境反馈循环工作，以最大迭代等 guard 保持控制；Evaluator-optimizer 只适用于评价标准清晰且迭代有可测收益的任务。
- [Anthropic: Multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)：研究计划、搜索执行、停止决策和引用处理职责分离；Prompt、effort budget、guardrail、trace 与 eval 联合治理无限搜索。
- [Anthropic: Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)：使用结构化笔记和外部状态保持长任务进度，避免把所有状态留在不断增长的上下文中。
- [Anthropic: Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)：研究 Agent 结合 groundedness、coverage、source quality 和人工校准进行评测。

## 十二、当前决策

1. 先不引入在线 Verifier。
2. 阶段 1～5 已按依赖完成代码实施与离线自动化验收；ResearchProgress 继续从 transcript 归约，
   不新增 Research Checklist 数据表。
3. 搜索调用不再携带全量 assessment；Researcher 通过独立增量工具表达维度—证据支持关系，代码
   保证结构、alias、预算和收口不变量。
4. Answer Review/Repair 与研究停止保持独立；答案链失败不得改写研究终态评价。
5. 下一步在 App 对既有 Busy Brain Cure 任务集做至少 3 次重复评测，比较停止原因、覆盖、引用、
   调用数与成本。
6. 只有重复评测仍显示稳定的语义误判，才进入阶段 6 的 Verifier A/B 决策。

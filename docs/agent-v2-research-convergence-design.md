# Agent V2 研究收口方案与实施顺序

> 状态：阶段 1 已实施，后续阶段待评测
> 日期：2026-08-09
> 基准分支：`agent-v2-probe-entry-contract`
> 范围：Probe → Researcher 研究任务建立、证据进度维护与停止研究
> 本期不包含：在线 Verifier、多 Agent Research、数据库迁移

## 一句话说明

把“研究什么”“研究到哪里”“找到了什么”“是否应该停止”拆成职责明确的状态；先通过 Prompt、Tool Contract 和确定性校验让单 Researcher 正确收口，再用评测数据决定是否需要更复杂的 Verifier。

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

## 五、Turn 0 统一设计

### 5.1 relevance

```text
Probe 冻结 TaskContract
  → 建立用户问题维度（全部 missing）
  → 生成 1～3 条初始搜索，分别指向明确 gapId
  → Researcher 根据搜索结果更新状态
```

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

## 六、Researcher 的角色与停止规则

### 6.1 Researcher 的唯一职责

Researcher 是研究执行者和语义判断者，负责：

1. 读取冻结 TaskContract 和 ChecklistDefinition；
2. 选择一个尚未解决的 required gap；
3. 选择适当工具和查询；
4. 判断新材料是否真正支持对应维度；
5. 更新 ResearchProgress；
6. 在满足停止条件时调用 `submit_answer`。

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
但剩余 required 维度已 blocked，或继续搜索的预期新增信息很低；
limitations 必须逐项说明未覆盖内容及原因。

BLOCKED
没有任何足以形成可靠回答的合法证据。
```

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
   - 停止原因；
   - 总轮数、搜索数、token 和延迟。
4. 定义基线指标：
   - premature-stop rate；
   - over-research rate；
   - required dimension coverage；
   - citation groundedness；
   - source quality；
   - 平均工具调用与成本。

验收：能够从一条失败 trace 判断是任务拆解、证据判断、状态漂移、停止决策还是 guard 导致。

### 阶段 1：先统一 Prompt 与停止语义

**目的：**不增加新状态层，先消除当前自相矛盾的行为指令。

工作：

1. 修改 Researcher system prompt：
   - Probe/入口清单拥有维度定义权；
   - Researcher 默认只更新状态；
   - 明确 complete/partial/blocked/continue 四种条件；
   - 给 single-point、多部分、coverage 各一个 canonical example。
2. 同步修改工具 description，因为 Tool Definition 也是 prompt 的一部分。
3. 搜索工具一律只接受 `insufficient` 语义；最终 verdict 只在 `submit_answer` 出现。
4. 删除或停用 `selfAssessedSufficientAmong(search calls)` 强制收口路径，避免 runtime 与 prompt 冲突。
5. 补协议测试和 Researcher Prompt Lab A/B。

实施注记（2026-08-09）：本阶段代码已完成。由于阶段 2 尚未把 coverage 的初始 checklist 接入
`begin_research`，暂时保留一个明确的过渡例外：仅当 transcript/上下文中完全不存在入口或历史
assessment 时，Researcher 在 coverage bootstrap 后建立一次“用户问题层”维度；不得把目录、章节
或 section 直接当成回答维度，建立后立即冻结。阶段 2 完成后删除该例外。

验收：

- 搜索调用不再携带 complete verdict；
- required 全 supported 后 Researcher 主动调用 `submit_answer`；
- 还有明确可查 required gap 时不会过早提交；
- 与阶段 0 相比，premature stop 和 over-research 至少不恶化。

### 阶段 2：所有模式统一建立 Turn 0 Checklist

**目的：**解决 coverage 无任务启动，以及同批搜索重复携带全量 assessment 的问题。

工作：

1. 为 `begin_research` 增加唯一的初始 checklist/assessment 载体；
2. relevance 与 coverage 都由 Probe 在入口建立用户问题维度；
3. relevance 初始搜索只引用 `gapId`，不再各自复制一份初始 assessment；
4. coverage bootstrap 后由代码建立来源覆盖目标，不改变用户问题维度；
5. 初始清单随 transcript/operation 持久化，优先避免数据库迁移。

验收：

- relevance 与 coverage 在任何材料返回前都能看到同一语义的用户问题清单；
- coverage 不猜 TOC，真实结构读取后也不改写用户问题；
- 崩溃恢复后能重建同一份初始清单；
- 同批初始搜索不再存在 assessment mismatch。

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

验收：

- 多条并行搜索可以服务同一 gap，不重复提交全局状态；
- 搜索调用参数体积下降；
- 最终 coverage、groundedness 和停止准确率不下降。

### 阶段 5：数据驱动决定是否需要 Verifier

本阶段只是决策点，不默认实施。

如果阶段 1～4 后仍存在稳定的语义误判，再用离线实验比较：

```text
单 Researcher
vs.
Researcher + 仅在 submit 前触发一次 Stop Verifier
```

比较最终覆盖、groundedness、错误停止率、调用数、延迟和成本。只有结果显著更好才进入新的设计和实现文档。

## 九、依赖与顺序总览

```text
阶段 0：基线评测与 trace
        │
        ▼
阶段 1：Prompt + Tool Contract 收口
        │  不达标则继续迭代本阶段
        ▼
阶段 2：Turn 0 Checklist 统一
        │
        ▼
阶段 3：受控 ResearchProgress
        │
        ▼
阶段 4：简化搜索参数
        │
        ▼
阶段 5：是否需要 Verifier（数据决策，默认不做）
```

推荐严格串行推进。阶段 1 会确定行为语义；阶段 2、3 才把已验证的语义固化成协议与状态。如果反过来先改数据库或新增 Verifier，很可能把错误语义固化进更复杂的架构。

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
2. **阶段 1 已实施**：Prompt、Tool Contract 与 runtime 停止语义已经统一。
3. 阶段 0 的系统化基线评测尚未由本方案实施；进入阶段 2 前应先用现有 trace/评测材料复盘阶段 1。
4. 阶段 2 负责把 coverage 的入口 checklist 正式接线，并删除阶段 1 的过渡例外。
5. 在阶段 3 证明 transcript reducer 不足前，不新增 Research Checklist 数据表。

# Agent V2 条件式 Evidence Sufficiency Gate 技术实施蓝图

> 制定日期：2026-08-09  
> 范围：Agent V2 `relevance` 研究环；不修改数据库 schema，不新增 UI 生产入口。  
> 输入 Prompt：以用户在 `prototype/evidence-sufficiency-gate-lab.html` 实测确认的“问题判官”版本为唯一文案基线。

## 1. 目标与成功标准

把“检索后是否已经足以回答”从 Researcher 的自由动作中拆成独立、条件式的语义检查。它像检索员交件后的质检台：质检通过就只允许提交；质检不通过则直接给出下一条更精确 query，不让检索员重新搜索已经解决的内容。

```text
Researcher / Gate query ──→ search_books / search_web ──→ 新候选
                                                        │
                                                        ▼
                                            Evidence Sufficiency Gate
                                             ├─ sufficient
                                             │    └─ Researcher 只可 submit_answer
                                             └─ insufficient
                                                  └─ 按 nextQueries 自动执行下一轮检索
```

成功标准：

1. S03：首轮 `src_1` 覆盖皮质醇→瘦素→过量进食/体重链，Gate 判 sufficient，下一次模型动作只能 `submit_answer`。
2. S09：首轮 `src_2` 含 SHIFT 五项，Gate 判 sufficient，不再执行第二次缩写检索。
3. S05：首轮只覆盖模式名称而未直接说明问题根源时，Gate 判 insufficient，仅为 `problem_analysis` 生成不同于旧 query 的英文 query。
4. Gate 解析失败、API 失败、目标语言不唯一、候选为空或无法安全复用检索范围时，回退原 Researcher Loop，不改变现有可用性。
5. crash/resume 对同一来源 turn 使用确定性 operation id；恢复时复用已完成 Gate 结果，不重复计费。

## 2. 架构分层

### 2.1 纯协议与 Prompt 层

`research/sufficiencyGate.ts` 只负责：

- 输入/输出 TypeScript 类型；
- 用户确认 Prompt 常量；
- JSON 解析与机械校验；
- `chatComplete('evidenceSufficiencyJudge')` 的可注入服务。

它不读数据库、不执行搜索、不修改 transcript。

### 2.2 上下文与编排层

`research/sufficiencyCheckpoint.ts` 只负责：

- 从冻结契约、canonical progress、最近完成的检索 turn 和 Registry 候选组装 Gate 输入；
- 把 `nextQueries` 映射为复用原 gap 的 tool/targetRefs/source 参数的确定性搜索调用；
- 生成给 submit-only Researcher 的 Gate 判定消息。

它不直接调用模型；模型服务由 `loopDriver.ts` 注入。

### 2.3 Researcher Loop 接线

`loopDriver.mainLoop` 在正常 Researcher 调用前检查最近一次已完成搜索：

1. 没有新增、可引用候选：维持原流程。
2. 有候选且满足 Gate 适用条件：以 `sufficiency_gate:<sessionId>:<sourceTurn>` 运行幂等 operation。
3. `sufficient`：普通 submit 工具描述 + named `submit_answer` tool choice；不能继续搜。
4. `insufficient`：若能安全映射 `nextQueries`，将其作为下一研究 turn 的 assistant 搜索调用交给现有 `landTurn`；否则回退原 Researcher。

Gate 不是新的 xstate phase，也不新增数据库表。它属于 research operation 内部的细粒度子步骤；现有 `agent_operations` 已足以承担幂等恢复。

## 3. 数据结构

```ts
interface SufficiencyGateChecklistItem {
  id: string;
  label: string;
  necessity: 'required' | 'optional';
}

interface SufficiencyGateInput {
  question: string;
  currentQuery: string;
  resourceLanguage: 'zh' | 'en';
  checklist: SufficiencyGateChecklistItem[];
  candidates: string; // src_N [book|web] + 原文摘录
}

interface SufficiencyGateDimension {
  id: string;
  status: 'supported' | 'missing';
  supportingAliases: string[];
  analysis: string;
}

interface SufficiencyGateNextQuery {
  gapId: string;
  query: string;
  queryLanguage: 'zh' | 'en';
  rationale: string;
}

interface SufficiencyGateResult {
  verdict: 'sufficient' | 'insufficient';
  decisionReason: string;
  dimensions: SufficiencyGateDimension[];
  nextQueries: SufficiencyGateNextQuery[];
}
```

机械校验：

- `dimensions` 必须与固定 checklist 的 id 一一对应，不得新增、遗漏、重复；
- `supported` 必须至少引用一个本次 Gate 可见的真实 alias；
- `sufficient` 必须满足全部 required supported 且 `nextQueries=[]`；
- `insufficient` 至少有一个 required missing，且至少给出一条指向 missing required 的 query；
- 新 query 经现有 query fingerprint 归一后不得等于该 gap 的 current query；
- `queryLanguage` 必须与唯一目标语言一致；明显 script 不符复用 `isQueryLanguageMismatch` 拒绝；
- 任一失败抛 `ProtocolValidationError`，编排层 fail-open 到原 Researcher，不阻断研究任务。

“少数信息可用常识补全”只影响模型的语义判断；代码仍要求 `supported` 至少绑定一个候选 alias，常识本身不能产生引用。

## 4. 候选选择与预算

Gate 不重放全 transcript。候选选择优先级：

1. canonical progress 已记录的 `supportingAliases`；
2. 最近完成搜索 turn 新返回的 aliases；
3. 会话内最近的其他 citable aliases，直到硬上限。

建议首版上限：最多 18 条候选、单条沿用 Registry 已冻结 snippet，不回查全文。若最近 turn 没有真实 alias、目标语言不唯一、`evidenceGoal='coverage'`，跳过 Gate。

资源管理：本功能没有 3D/媒体资产；模型调用使用现有 AbortSignal、LLM trace、token/timeout 机制。候选只在单次调用内组装，不进入额外内存缓存。

## 5. 文件变动清单

### 新建

- `src/services/agentV2/research/sufficiencyGate.ts`：Prompt、类型、解析校验、模型服务。
- `src/services/agentV2/research/sufficiencyCheckpoint.ts`：从 transcript/registry 派生输入，映射 nextQueries。
- `src/services/agentV2/__tests__/sufficiencyGate.test.ts`：协议与 Prompt 服务测试。

### 修改

- `src/services/llm/models.ts`：新增 `evidenceSufficiencyJudge`，固定 FLASH。
- `src/services/agentV2/research/loopTypes.ts`：给 `ResearcherLoopDeps` 增加可选 Gate 服务，测试与降级可不注入。
- `src/services/agentV2/research/loopDriver.ts`：主循环接入条件 Gate、幂等 operation、submit-only / 自动 next query 分支。
- `src/services/agentV2/research/toolDefinitions.ts`：导出普通 `submit_answer` 单工具集合，避免复用“预算强制收口”的 partial 措辞。
- `src/services/agentV2/appEntryV2Assembly.ts`：生产装配 Gate 服务。
- `src/services/agentV2/__tests__/loopDriver.test.ts`：S03、S05、S09、fail-open、operation replay、语言不唯一测试。
- `prototype/evidence-sufficiency-gate-lab.html`：默认 Prompt 与生产常量逐字同步。
- `docs/architecture/agent-v2.md`：更新研究环流程、模型路由和最后核实说明。

## 6. 通信与恢复链路

```text
latest completed search turn
  │
  ├─ derive canonical checklist + aliases + current query
  │
  ├─ runIdempotentOperation(sufficiency_gate:<session>:<sourceTurn>)
  │     ├─ completed → recover cached GateResult
  │     └─ fresh     → FLASH JSON call → assert result → complete
  │
  ├─ sufficient
  │     └─ append ephemeral Gate verdict message
  │        → Researcher named submit_answer
  │        → existing landSubmitAnswer / quote verification / answer gate
  │
  └─ insufficient
        └─ nextQueries → copy prior gap tool + targetRefs, replace query/language
           → deterministic toolUseId
           → existing landTurn / tool gate / registry / transcript
```

恢复要点：Gate 结果由 `agent_operations.output_json` 保存；自动生成的搜索调用一旦写入 assistant transcript，现有 `resume()` 会按未完成 tool result 补执行。Gate 输出本身不需要新表。

## 7. 原子任务与验证

1. 新增 Gate 类型、Prompt、解析器。  
   验证：S03/S09 sufficient、S05 insufficient、未知 alias/重复 query/语言错误全部被拒。
2. 新增 FLASH 模型服务与可注入完成器。  
   验证：请求使用 JSON mode、temperature 0、thinking false；解析失败 fail-open。
3. 新增 checkpoint 派生与候选预算。  
   验证：仅 relevance、唯一语言、最近 turn 有 alias 时触发；候选排序稳定。
4. 将 insufficient nextQueries 映射为确定性搜索调用。  
   验证：复用原 gap 的 tool/targetRefs，query 必须变化；无法映射时返回 undefined。
5. 接入 mainLoop 幂等 operation。  
   验证：同 sourceTurn 重放不二次调用 Gate；crash 后恢复同结果。
6. 接入 sufficient submit-only。  
   验证：Researcher 工具集中只有 `submit_answer`，不能继续搜索。
7. 更新 HTML Prompt 与架构文档。  
   验证：生产 Prompt 和 Lab 默认 Prompt 文本一致；文档描述与实现一致。
8. 收尾验证。  
   命令：相关 vitest、`pnpm tsc --noEmit`、`git diff --check`。

## 8. 工程优雅度审计

- **DRY**：复用 `runIdempotentOperation`、Registry alias、query fingerprint、语言检查、`landTurn`，不复制检索执行和恢复逻辑。
- **单一职责**：Gate 只判断；Checkpoint 只组装/映射；LoopDriver 只编排。
- **命名**：使用 `SufficiencyGateResult`、`deriveSufficiencyCheckpoint`、`searchCallsFromNextQueries` 等业务名，不使用泛化 `processData`。
- **防腐层**：DeepSeek 只通过 `chatComplete` 任务路由访问；业务模块不知道 URL、Header 和供应商响应外形。
- **最小 schema**：不新增迁移；Gate output 进入既有 operation JSON，搜索决定进入既有 transcript。
- **Gotcha**：不能把 Gate 的“常识补全”误解成允许伪造 citation；不能用 forced-closure 工具描述承载 sufficient，因为其 partial/limitations 语义不同。


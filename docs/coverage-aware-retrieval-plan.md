# Coverage-aware 书内检索方案

> 状态：待实施
>
> 目标分支：`codex/coverage-aware-retrieval`
>
> 背景问题：全书概述、章节概述和短文章全文命中目前仍被统一当作 query-first 语义搜索，导致跨章节误召回、重复搜索、错误章节归因和强制收口。

## 1. 结论

本方案不新增 `read_book_structure`、`read_short_article` 等模型工具。

保留现有书内检索入口，把底层检索改造成同时理解：

1. **证据目标**：`coverage`（覆盖目标范围）或 `relevance`（寻找最相关证据）；
2. **资源范围**：整本书、精确章节、主题中的多篇内容；
3. **来源覆盖状态**：`unread`、`partial`、`complete`。

目录、引言、精确章节读取和短文档全文直读是检索策略的内部行为，不要求模型额外选择工具。

## 2. 已确认问题

### 2.1 全书概述走宽泛语义搜索

问题“这本书主要讲了什么”在 turn 0 被改写为 `main content and key ideas ...`，随后以多个 query 搜索散落片段。模型没有先获得目录与引言，只能从相似片段反推全书结构。

### 2.2 章节范围在执行层丢失

问题“第三章主要讲了什么”经过多轮 query 猜测章节位置，最终把第二章附近的神经炎症/HPA 轴内容回答成第三章。

数据库中的 `books.toc` 已明确记录第三章为：

```text
3: Busy Brain Cure—One Size Does Not Fit All
href = 3.xhtml
```

章节 ref 在当前 `search_books` 执行路径中会退化为 bookId，未按 `chapter_href` / `chapter_chunk_id` 强制过滤。

### 2.3 短文档全文命中被误当成全局收口

短文档直读本身正确：内容低于阈值时返回全文，避免无意义的向量 Top-K。

但 `directRead` 当前主要按整批结果判断，并给模型“立即提交答案”的全局提示。该语义不适用于：

- 同一批次混有短文档全文和长文档片段；
- 主题库仍有其他来源未研究；
- 用户要求多来源比较或外部资料；
- 全文已读但文章本身不包含答案。

## 3. 核心模型

### 3.1 Evidence Goal

研究任务契约新增稳定字段：

```ts
type EvidenceGoal = 'coverage' | 'relevance';
```

典型映射：

| 用户问题 | resolvedScope | evidenceGoal |
|---|---|---|
| 这本书主要讲什么 | book | coverage |
| 第三章主要讲什么 | chapter | coverage |
| 这篇文章主要讲什么 | article/book | coverage |
| 作者为什么反对 X | book/chapter | relevance |
| 文中是否提到 X | article/book | relevance |

`evidenceGoal` 由 Probe 产出并冻结进 TaskContract。研究环和工具调用不得在后续擅自改变它。

### 3.2 Source Coverage

按来源记录覆盖度，禁止使用“整个搜索批次是否 directRead”代替：

```ts
type SourceCoverage = 'unread' | 'partial' | 'complete';

interface SourceCoverageState {
  sourceRef: string;
  coverage: SourceCoverage;
  reason:
    | 'full_text_loaded'
    | 'chapter_fully_read'
    | 'structural_sample'
    | 'semantic_hits';
  contentVersion?: string;
}
```

必须区分：

```text
sourceCoverage=complete
    ≠ answerSufficiency
    ≠ researchComplete
```

全文读完意味着该来源已经穷尽，不意味着文章一定包含答案，也不意味着其他来源无需继续研究。

## 4. 检索策略

### 4.1 Coverage：整本书

研究初始化由代码完成：

1. 读取 `books.toc`；
2. 定位并读取 Preface / Foreword / Introduction；
3. 建立主要 Part / Section / Chapter 地图；
4. 选择各主要结构的代表性内容；
5. 把正文候选登记为可引用 evidence；
6. 模型基于结构地图判断是否还需定向搜索。

目录用于定位和研究规划；最终内容性结论必须引用正文候选。

### 4.2 Coverage：章节

1. 从 TOC 标签解析用户所说的章节编号或标题；
2. 得到准确 `chapter_href`；
3. 映射到 `chapter_chunks.id`；
4. 复用 `readSectionService` 顺序读取该章；
5. 较短章节读取全文；较长章节按开头、中间均匀片段、结尾进行覆盖；
6. 后续检索必须带精确 chapter scope，并在 SQL / Rust 查询层强制过滤。

“第三章”匹配 TOC 标签 `3:`，不能按 TOC 数组下标或 `summary_order` 直接计数，因为封面、序言和引言会造成偏移。

### 4.3 Relevance：事实与观点问题

继续使用现有向量召回与 rerank，但必须：

- 保留并执行 book/chapter 精确范围；
- 对 chapter ref 使用 `chapter_chunk_id` 过滤；
- 不允许把 chapter ref 静默降级为整本书；
- 对已有 `sourceCoverage=complete` 的来源阻止重复检索。

### 4.4 短文档

单篇目标明确且全文能放入上下文时：

1. 跳过段落向量搜索；
2. 返回全文；
3. 登记正文候选；
4. 设置该来源 `coverage=complete, reason=full_text_loaded`；
5. 后续对同一来源的搜索在 gate 阶段以 `source_exhausted` 拒绝，且不消耗预算。

如果主题中有大量短文章，不一次性展开所有全文：

1. 先用标题、元数据或文档级向量选择候选文章；
2. 只展开入选短文章全文；
3. 长文章继续走段落级 relevance retrieval。

## 5. 研究流程

```text
Probe
  ├─ resolve scope
  ├─ determine evidenceGoal
  └─ freeze TaskContract
          |
          v
Research bootstrap
  ├─ coverage + book    -> TOC / intro / structural coverage
  ├─ coverage + chapter -> exact href / ordered chapter read
  ├─ short source       -> full text / source complete
  └─ relevance          -> current semantic retrieval
          |
          v
Researcher sees grounded evidence
  ├─ enough -> submit_answer
  └─ gap    -> scoped search_books
          |
          v
Answer gate evaluates answer sufficiency and overall scope,
not merely whether one source was fully read.
```

关键顺序：coverage bootstrap 结果必须先进入模型上下文，模型才能决定下一步；不得在同一轮并行生成结构读取和后续语义 query。

## 6. 实施范围

优先阅读并最小修改：

- `src/services/agentV2/probe/systemPrompt.ts`
- `src/services/agentV2/protocol/`
- `src/services/agentV2/research/loopDriver.ts`
- `src/services/agentV2/research/toolDefinitions.ts`
- `src/services/agentV2/research/toolExecutor.ts`
- `src/services/agentV2/research/tools/searchBooks.ts`
- `src/services/agentV2/research/tools/toolGate.ts`
- `src/services/agentV2/research/resourceResolver.ts`
- `src/services/semanticSearchService.ts`
- `src/services/readSectionService.ts`

实现前先依仓库要求阅读 `docs/architecture/agent-v2.md`，不得创建 overview 专用工具，不得顺便重构无关代码。

## 7. 验收标准

### 全书概述

- “这本书主要讲什么”被冻结为 `evidenceGoal=coverage`；
- 首批证据包含 TOC、引言和主要结构覆盖，不以宽泛 query 起步；
- 主要部分均有正文证据支持；
- 后续搜索只用于明确证据缺口。

### 章节概述

- “第三章”准确解析到 TOC 标签 `3:` 和对应 href；
- 所有正文证据来自该章；
- 不允许跨章节命中；
- 章节较短时能基于完整正文作答。

### 短文档

- 全文命中后仅该来源标记 `complete`；
- 再次搜索同一来源不消耗预算、不触发 no-progress；
- 单篇概述可直接提交；
- 多来源问题不会因一篇短文章完整读取而提前收口；
- 混合批次中的每个来源独立记录 coverage。

### 回归

- 普通概念、原因、数据问题继续走 relevance retrieval；
- 现有引用登记、候选去重、预算和恢复协议保持有效；
- 旧持久化记录缺少新字段时有确定性兼容策略；
- 定向 Vitest、`pnpm tsc --noEmit` 通过。

## 8. 必测场景

1. 英文书 + 中文问题“第三章主要讲什么”；
2. TOC 前含封面、Praise、Introduction，章节编号仍正确；
3. chapter ref 查询不会命中其他章节；
4. 单篇短文章全文直读后直接总结；
5. 短文章全文不包含被问事实时，允许回答“文中未提到”；
6. 短文章与长文章混合命中时分别记录 complete / partial；
7. 主题库多篇短文章时先筛文档、再展开全文；
8. 已完整读取来源再次检索被无预算拒绝；
9. 多来源任务不会因单一来源 complete 而全局 complete；
10. 普通 relevance 问题的召回结果不退化。

## 9. 非目标

- 不新增专门的结构读取模型工具；
- 不为每种内容类型创建独立研究链；
- 不在本次改动中预计算全书 AI 摘要；
- 不重构 Agent V2 无关状态机、UI 或持久化模块；
- 不修改原本存在的无关死代码。

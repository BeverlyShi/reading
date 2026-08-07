# Agent V2 检索与收口问题定义（2026-08-06 trace）

> 状态：问题定义稿，供修复方案讨论使用；本文不预设最终实现。
>
> 样本 trace：`chat-trace-2026-08-06T08-46-20-316Z.ndjson`
>
> 关联任务：全书概览 `ce7fb26f-76a4-48c3-95e0-5d1b0d8363b5`；概念定义 `ec9b2aa5-1542-42d9-aeae-96164a1d956d`

## 1. 目的与边界

本文综合分析以下两个真实问题：

1. 「这本书主要讲了什么内容」：`evidenceGoal=coverage` 的全书概览任务。
2. 「什么是 busy brain」：`evidenceGoal=relevance`、`complexity=single_point` 的概念定义任务。

目标是确认本轮需要修复的问题、影响和验收口径，为下一步讨论实现方案提供共同事实基础。

本文不做以下事情：

- 不直接决定只改 Prompt、改协议还是改检索管线。
- 不把单次 trace 中未经验证的现象推广成所有书籍的普遍结论。
- 不把「模型没有及时收口」简单归因于模型档位。
- 不修改已有的 coverage-aware 总体设计；相关背景见 `docs/coverage-aware-retrieval-plan.md`。

## 2. 一句话类比

当前流程像一名研究员已经从目录卡和正文索引中找到答案，但主管只告诉他「还可以再查几次」，没有给出「满足哪些证据条件就必须交稿」。研究员于是继续使用剩余查询额度；额度耗尽后，系统又把「没额度」误当成「证据不完整」，强制交出 partial 稿件。

## 3. 两个 trace 的事实还原

### 3.1 Trace A：全书概览

用户问题：`这本书主要讲了什么内容`

```text
Research Turn 0
  代码自动执行 coverage bootstrap
  → 完整目录
  → 18 条「章节标题 + 首段截断」候选

Research Turn 1
  模型并发执行 3 次 search_books
  → 中文 query：作者为什么写这本书 / 目标读者 / 核心论点 / Busy Brain
  → 英文 query：brainSHIFT acronym
  → 英文 query：8-week protocol overview
  → 已覆盖核心问题、核心框架、8 周方案

Research Turn 2
  模型再次搜索 SHIFT acronym
  → 与 Turn 1 的第二条搜索语义重复
  → 消耗最后一次 search 预算

Research Turn 3
  Guard 已要求强制收口
  → 模型仍调用 read_pages
  → research_closure_only 拒绝

Research Turn 4
  系统基于现有候选代提交 partial 草稿
  → 后续进入 compose / repair / review 多轮处理
```

### 3.2 Trace B：概念定义

用户问题：`什么是 busy brain`

```text
Research Turn 0
  Probe 同轮执行 search_books
  query = "What is Busy Brain definition"
  → 定义块、DMN 机制块、症状块已排在前三

Research Turn 1
  query = "Busy Brain neuroinflammation chronic stress burnout definition coined term"
  → 再次命中同一定义块

Research Turn 2
  query = "Busy Brain default mode network dysfunction definition"
  → 进一步命中 DMN 机制块

Research Turn 3
  submit_answer
```

首轮最终检索结果已经足以回答用户问题：

| 最终排名 | 主要内容 | cosine | rerank |
|---:|---|---:|---:|
| 1 | Introduction：Busy Brain 的直接定义与症状 | 0.635 | 0.993 |
| 2 | 默认模式网络功能异常与 Busy Brain | 0.601 | 0.986 |
| 3 | 慢性压力、神经炎症与症状 | 0.564 | 0.983 |

因此，Trace B 的主要失败不是「第一次没有召回答案」，而是「第一次已经召回答案后没有退出」。

## 4. 已确认的数据与代码事实

### 4.1 本书分块和上下文注释完整

本地数据库中《The Busy Brain Cure》的索引状态：

- `paragraph_chunks`：341 条。
- 非空 `context_text`：341 条。
- `chunk_embeddings`：341 条。
- 书籍语言：`en`。
- embedding 版本：`BAAI/bge-m3@ctx1`。

关键定义块 `pc_cc_11741a65_001_001` 的注释明确说明该段：

- 定义了 Busy Brain；
- 将其解释为慢性压力引起的神经炎症模式；
- 列出了注意力、焦虑和睡眠等核心症状。

关键机制块 `pc_cc_11741a65_006_008` 的注释明确说明该段：

- 解释默认模式网络；
- 将网络功能异常与 Busy Brain 联系起来；
- 列举 ADD、反刍焦虑和失眠等症状。

结论：本次 trace 不支持「上下文注释没有生成」或「定义/症状没有写进注释」的判断。

### 4.2 注释确实进入三路检索

当前索引和精排口径均为：

```text
context_text + 原始 chunk text
        │
        ├─ embedding / vector search
        ├─ FTS5 / BM25
        └─ reranker
```

相关实现：

- 注释生成：`src/services/contextAnnotationService.ts`
- 向量化拼接：`src/services/embeddingService.ts`
- 混合召回与精排：`src/services/retrieval/pipeline.ts`
- BM25 查询：`src-tauri/src/lib.rs::search_chunks_fts`

但注释在检索命中转换为 Agent V2 候选时被丢弃：`searchBooks.toResult()` 只把原始 `chunk.text` 的前 800 字写入 `snippet`，候选 `book.text` 同样只保存原始正文。Researcher 后续看到的是正文 snippet，而不是命中时参与 embedding/rerank 的 `paragraph_chunks.context_text`。

工具结果中另一个同名的 `SearchToolResult.contextText` 也不是该注释：它承载 coverage 目录、短文全文或相邻原始 chunk 等交付上下文，不应与数据库字段 `paragraph_chunks.context_text` 混淆。

### 4.3 Trace 与 Researcher 都没有展示实际参与检索的注释

`retrieval` trace 的 `hits[].preview` 当前只展示原始正文，不展示 `context_text`。Researcher 收到的候选也只展示原始正文截断。这会同时造成两类信息差：

- 从 trace 表面无法判断注释是否存在、写了什么、在哪一路召回中发挥作用；
- 检索器可能因为注释而把某块排到前面，但 Researcher 看不到「为什么相关」的定位说明，若关键句位于 800 字截断之外，就可能误判当前证据不足并重复搜索。

Trace B 的定义句恰好已经出现在正文 snippet 内，因此该样本的重复搜索不能只归因于注释未交付；但在其他任务中，这个信息不对称会直接削弱 P0-3 的充分性判断。

### 4.4 研究员使用的是 PRO 模型

两个任务的研究循环均使用 `deepseek-v4-pro`。因此，当前问题不能仅用「研究模型档位过低」解释；至少需要同时处理协议、Guard 和检索决策约束。

## 5. 本次要修复的问题

### P0-1：Coverage bootstrap 把随机首段暴露成模型可见、可引用候选

#### 现状

长书且目录信息量足够时，代码为每个正文章节生成：

```text
章节标题 + 章节第一段截断
```

单条可见 snippet 总长约 110 字符。第一段的 CFI 又被用于把该条目标记为 citable。

#### 问题

叙事型非虚构作品常以案例或轶事开章，首段并不概括章节主题。本书中因此出现：

- 睡眠章节候选显示柬埔寨故事开头；
- 数字排毒章节候选显示 Nancy 的故事开头；
- 营养章节候选显示不完整的 Hindi 短语。

这些残句既不能稳定支撑章节概括，又会进入候选注册表；系统强制代提交时还可能优先使用它们，继续污染草稿、引文和终端审查。

#### 期望修复后的性质

- 结构骨架和实质证据应有清晰边界。
- 模型不应把任意首段误认为章节摘要。
- 系统兜底不应使用无实质信息的截断首段生成答案。

### P0-2：Query 契约不能稳定产出自然、同语种、面向证据缺口的查询

#### 现状

Trace A 对英文书生成了一条中文 query；Trace B 生成：

```text
What is Busy Brain definition
```

它把疑问句 `What is X` 和关键词标签 `definition` 混成一句，不是自然英语，也不是干净的关键词短语。

#### 问题

现有工具描述同时允许「紧凑关键词串」和「短自然句」，但没有明确区分概念定义题应使用哪一种形态，也没有代码侧质量校验。语言一致性同样主要依赖模型服从，未形成闭环。

#### 期望修复后的性质

- Query 与目标书正文语言一致。
- Query 是自然短句或清晰短语，不混合两种语法。
- Query 描述当前尚缺的证据，而不是机械复述用户问题或堆叠相关名词。
- 定义题能稳定表达「书中如何定义该概念」；不得无依据扩展成多个不相关子问题。

### P0-3：缺少可执行的证据充分性判据

#### 现状

Prompt 只给出抽象原则：证据足够就 `submit_answer`。代码 Guard 只检查：

- 最大轮次；
- search/read 预算；
- 墙钟时间；
- 连续零新增候选。

只要近义查询仍返回新 chunk，Guard 就认为研究有进展，即使新增内容没有补充原问题所需的信息。

#### 问题

模型不知道「全书概览」和「概念定义」分别满足哪些证据维度即可退出，剩余预算因而容易被理解成待执行额度。

此外，检索器和 Researcher 的判断输入不一致：embedding、BM25 和 reranker 使用 `context_text + text`，Researcher 却只看到原始正文前 800 字及部分相邻原文。注释里已经概括出的「本段在定义什么、列举什么症状、解释什么原因」没有进入充分性评估上下文。

Trace A 在已获得核心问题、框架和方案后继续搜索；Trace B 在首轮已经获得直接定义、机制和症状后继续两轮。

#### 期望修复后的性质

- 证据充分性与问题类型对应，而不是统一用搜索次数代替。
- 定义题拿到直接定义及必要辨析后应立即进入提交。
- 全书概览覆盖核心问题、主要结构、核心框架后，应能结束研究；不要求为逐章细节耗尽预算。

### P0-4：Coverage 预算形状制造「尾部单次搜索」，并把预算耗尽等同于证据不完整

#### 现状

Coverage 的 search 预算是 5 次，但计数方式并非固定的「bootstrap 1 次」。`loopDriver.ts` 中
bootstrap 按 `coverageTargets.slice(0, 3)` 逐目标各消耗一次 search_books 调用，代码上限为 3
次；本文两个 trace 均为单书 scope，恰好只消耗 1 次，因此实际观察到的形状是：

```text
bootstrap 1 次（单书 scope，按目标数计） + 首批并发 3 次 + 剩余 1 次
```

多书或多章 scope 下 bootstrap 最多可消耗 3 次，留给模型的补搜预算相应只剩 2 次。
`limits.ts` 中「含 bootstrap 消耗的 1 次」这条注释是按单目标场景写的固定数字，在多目标 scope
下与代码行为不符，需要一并修正。

Trace A 中最后一次额度诱发了单独的第二轮 SHIFT 搜索。额度耗尽后 Guard 进入 forced closure，而 forced closure 又要求 `coverage=partial`。

#### 问题

- 预算形状与「每轮应并发 2–3 条」的 Prompt 不一致。
- 「达到预算边界」不等于「证据不足」。
- 已经充分的研究可能因预算耗尽被错误降级为 partial。
- 强制收口后模型不配合，会额外产生拒绝轮和系统代提交。

#### 期望修复后的性质

- Coverage 不应天然留下诱导串行试探的单次尾部额度。
- 系统应区分「停止继续搜索」与「证据只能 partial」。
- 已有材料充分时，即使不允许继续搜索，也应存在正常提交路径。

### P1-1：重复查询只按字符串指纹判断，无法识别语义重复

#### 现状

当前指纹只做 trim、空白折叠和小写化。以下两条因此被视为不同查询：

```text
brainSHIFT acronym meaning S H I F T explained
SHIFT acronym Sleep Hormones Inflammation Food Technology explained
```

#### 问题

模型可以通过改写措辞绕过 `duplicate_query`，但实际仍在重复解决同一个证据缺口。

#### 期望修复后的性质

- 去重对象应更接近「证据缺口/搜索目的」，不只是 query 原文。
- 同一缺口已被充分材料覆盖后，不应因换一种措辞再次消耗预算。

### P1-2：BM25 查询把全部 token 用 OR 连接，容易受停用词和词形影响

#### 现状

`What is Busy Brain definition` 会被转换为近似：

```text
"what" OR "is" OR "busy" OR "brain" OR "definition"
```

当前没有英文停用词过滤、短语保留或词形归一。`definition` 也无法字面命中注释中的 `defines`。

#### 影响

- 纯 BM25 的前排结果可能被 `what`、`is`、高频 `busy/brain` 污染。
- 当前 trace 最终结果正确，主要依靠向量召回和 reranker 修正。
- reranker 不可用或降级时，词法通路的风险会暴露。

#### 期望修复后的性质

- 自然语言 query 不应因停用词降低词法召回质量。
- 关键实体短语与关系词应比普通功能词拥有更强约束。
- BM25 的改动必须通过多语言回归验证，不能只针对 `Busy Brain` 写特例。

### P1-3：Retrieval trace 缺少上下文注释与分路排名，无法解释「为什么命中」

#### 现状

Trace 只记录最终 hit 的原文 preview、cosine 和 rerank，无法直接观察：

- `context_text` 内容；
- vector rank；
- BM25 rank；
- RRF fused rank；
- 命中来自向量、BM25 还是两者；
- 精排前后名次变化。

#### 影响

本次分析初看 trace 时会自然怀疑「注释没做好」，但数据库证明注释完整且直接命中定义/症状。当前 trace 无法独立支持或反驳这类判断，必须额外查库。

#### 期望修复后的性质

- 单看一份 trace 即可解释候选为何被召回和如何进入最终排名。
- 可区分 query 问题、注释问题、向量问题、BM25 问题和 reranker 问题。

## 6. 根因关系图

```text
不稳定的 query 契约
  ├─ 语言偶发不一致
  ├─ 自然句/关键词串混写
  └─ 近义改写容易重复
          │
          ▼
混合召回
  ├─ context_text 实际有效
  ├─ vector + reranker 能找到正确块
  └─ BM25 的 OR/停用词/词形仍有风险
          │
          ▼
缺少证据充分性状态
  ├─ 正确结果返回后仍继续搜索
  ├─ 字符串去重拦不住同缺口改写
  └─ 剩余预算被当成待执行额度
          │
          ▼
预算耗尽 / forced closure
  ├─ 充分证据也被标成 partial
  ├─ 停止原因与提交来源被压成同一个 forced 布尔值
  ├─ Gate / Compose / Repair 三层共同阻断 complete
  ├─ 恢复路径无法识别 system fallback
  ├─ 模型仍可能调用非提交工具
  └─ 系统兜底使用首段噪声候选
          │
          ▼
回答修复与审查轮次增加

另一路独立风险：
contextNote 若无 non-citable 边界或预算重定基
  ├─ 模型从注释抄 quote → quote_unverified → 修复环
  └─ 注释挤占正文 / 邻接上下文 → 充分性判断反而退化
```

## 7. 当前不应误判的问题

以下结论不符合本次数据：

1. **「这本书没有上下文注释」**：341 个 chunk 全部已有注释。
2. **「注释没有写 Busy Brain 的定义和症状」**：关键块注释已明确包含二者。
3. **「第一轮 RAG 没找到答案」**：Trace B 第一轮前三名就是定义、机制和症状，rerank 均高于 0.98。
4. **「只需换更强模型」**：研究环已经使用 PRO，问题仍发生。
5. **「只需再加一句『证据足够就退出』」**：现有 Prompt 已有同义要求，但缺少可执行判据和代码约束。

## 8. 推荐修复方案（评审修订稿）

本节记录截至当前讨论形成的推荐方向。它们是后续技术方案的输入，不代表代码接口和状态名已经最终冻结。

### 8.1 P0-1：分离「结构骨架」与「实质证据」

#### 设计原则

目录、section 和章节标题负责回答「这本书如何组织」；经过语义检索命中的正文负责回答「这些部分具体讲了什么」。任意章节首段不能同时充当章节摘要和兜底证据。

```text
Coverage bootstrap
  │
  ├─ structureContext
  │    └─ section / chapter title / 顺序 / href
  │
  └─ semantic evidence
       └─ Introduction、核心框架、明确缺口的正文命中
```

#### 推荐方案

1. Coverage bootstrap 的模型可见骨架只展示：

   ```text
   SECTION TWO — The Scientific Cause...
     ├─ 5: Sleep...
     ├─ 6: Hormones...
     └─ 7: Inflammation...
   ```

   不再拼接每章第一段的随机开头。

2. 将结构材料和正文候选显式区分：

   - 结构材料进入 `structureContext`，默认不作为事实性正文证据；
   - 正文命中继续进入候选注册表并分配 `src_N`；
   - 如后续确实需要引用「第几部分包含哪些章节」这类结构陈述，再讨论独立的 structural evidence 类型，不借随机首段伪装成结构证据。

3. Introduction/前言和核心框架不再用「首段」代替。Turn 0 后根据动态证据缺口执行定向语义检索，例如：

   - 本书试图解决什么问题；
   - 作者提出的核心概念；
   - 核心方案或框架如何定义。

4. 系统强制兜底候选必须过滤：

   - `reason='structural_sample'`；
   - 空正文；
   - 只有章节标题或不完整残句、无法支持事实性主张的条目。

5. 短期若不扩展协议，最低限度也应做到：模型可见 snippet 只显示标题；首段只保留为内部定位信息，且不进入系统代提交素材。

#### 暂不采用

- 让模型为每个首段生成章节摘要：成本高，且把 coverage bootstrap 变成全书批量摘要任务。
- 仅增加首段截断长度：更长的轶事仍不是章节摘要，只会扩大上下文。

#### 验收

- Trace A 的 Turn 0 不再出现柬埔寨、Nancy、Hindi 短语等章节开头残句。
- 目录仍完整保留，模型仍能识别三大 section 和章节顺序。
- 系统兜底不会使用结构样本撰写事实性答案。

### 8.2 P0-2：自然语义 Query 与词法 Query 分工

#### 设计原则

Researcher 负责生成面向语义检索和 reranker 的自然 query；检索层负责为 BM25 派生词法表达。不能为了适应 BM25，要求模型输出不自然的关键词垃圾串。

```text
用户问题（中文）+ 目标书语言（英文）
                │
                ▼
Researcher semanticQuery
How does the book define "Busy Brain"?
                │
       ┌────────┴────────┐
       ▼                 ▼
embedding/rerank      lexicalQuery
自然问句              实体短语 + 关系词
```

#### 推荐方案

1. 在冻结研究上下文中显式提供目标资源语言，不再只把语言要求埋在工具 description：

   ```json
   {
     "targetLanguage": "en",
     "targetLanguageLabel": "English"
   }
   ```

2. 收紧 Query 契约：

   - 定义、原因、观点、比较等语义问题使用完整自然短句；
   - 只有专名、数字、逐字出处定位允许紧凑关键词短语；
   - 禁止 `What is X definition`、`X meaning explained` 这类问句与标签词混写；
   - Query 必须与目标正文语言一致；
   - Query 必须对应当前未满足的证据缺口，不得罗列用户未要求的维度。

3. Search 工具参数补充可观测的意图信息，具体字段名待技术方案确定：

   ```json
   {
     "query": "How does the book define \"Busy Brain\"?",
     "queryLanguage": "en",
     "gapId": "definition",
     "intent": "definition"
   }
   ```

4. 工具闸门机械校验：

   - `queryLanguage` 与目标书语言一致；
   - `gapId` 必须来自当前 Evidence Assessment 的开放必需缺口；
   - query 为空、语言明显不符或 gap 非法时拒绝；
   - 自然度无法完全靠正则判断，协议错误允许一次模型修复，不为单一英文句式写脆弱特例。

5. BM25 lexical query 留在检索层处理，归入 P1-2：第一阶段只做 language port 与停用词过滤，
   短语保留和词形扩展等待 Rust/Node 镜像回归集后再做；P0-2 不把这些负担转嫁给 Researcher。

#### 示例

```text
不合格：What is Busy Brain definition
合格：How does the book define "Busy Brain"?

不合格：作者为什么写这本书 目标读者 核心论点 忙碌大脑是什么
合格：Why did the author write this book, and how does she define "Busy Brain"?
```

第二个合格示例只在「作者目的」与「定义」确实属于同一开放缺口时使用；否则应拆成与缺口一一对应的查询。

#### 验收

- 英文书不再出现中文 query。
- 定义题不再生成问句/关键词混合表达。
- 每条 query 都能映射到一个尚未满足的必需缺口。
- Query 改写后定义块仍稳定进入 Top 3。

### 8.3 P0-3：Turn 0 后动态建立 Evidence Assessment

#### 设计取舍

Probe 对书籍内容不了解，不应提前冻结内容型 Evidence Checklist。Probe 只冻结问题、范围、来源约束、回答意图和粒度；真实证据维度在 Turn 0 材料返回后，由 Researcher 基于「用户问题 + 真实材料」动态建立。

需要避免两个极端：

- 不能让 Probe 在没有证据时猜书里有哪些内容；
- 也不能让检索材料里偶然出现什么，就把什么都升级成回答必需维度。

正确的问题是：

> 回答用户原问题需要哪些维度，Turn 0 材料已经覆盖了哪些？

而不是：

> Turn 0 材料里出现了哪些维度？

#### 推荐流程

```text
Probe
  └─ resolvedQuestion / scope / source / answerIntent / requestedDepth
          │
          ▼
Turn 0 检索或 coverage bootstrap
          │
          ▼
同一次既有 Researcher 调用
  ├─ 建立 Answer Dimensions
  ├─ 生成 provisional claims
  ├─ 将 claim 映射到真实 src_N
  ├─ 找出 unsupported essential claims
  └─ 选择 submit 或针对缺口继续搜索
```

首版不增加独立 Judge 模型调用。充分性评估与下一步动作放在 Turn 0 后本来就会发生的 Researcher 调用中，因此不新增串行轮次。

#### 协议载体：只能进入静态工具参数

这里必须先确定载体，不能只给出一段理想 JSON。当前 Researcher 每轮必须返回非空 `toolCalls`，
且 `toolChoice='required'`；system prompt、冻结契约摘要和历史 transcript 又必须保持逐字节稳定，
这是幂等重放和服务端 prompt cache 的共同前提。因此：

- Evidence Assessment 的规则写入静态 Researcher prompt 和工具 description；
- Assessment 本身由模型随工具参数提交，不能作为自由正文，也不能逐轮动态注入 system prompt
  或冻结契约摘要；
- `search_books` / `search_web` 携带搜索前 Assessment、目标 `openGapId` 和继续搜索理由；
- `submit_answer` 携带最终 Assessment 与充分性 verdict；
- 代码对工具参数做机械校验，校验后的 gap 状态随正常 tool result 追加进 transcript；
- 首版不新增 `assess_evidence` 工具，避免引入同轮工具排序、额外幂等键和恢复语义。

```text
静态 prompt / tool description
        │ 定义评估规则
        ▼
Researcher 首次调用
        │
        ├─ search_books({ assessment, openGapId, query, ... })
        ├─ search_web({ assessment, openGapId, query, ... })
        └─ submit_answer({ assessment, verdict, ... })
                       │
                       ▼
              代码校验并持久化 transcript
```

Turn 0 本身没有模型调用，Turn 1 原本就是首次 Researcher 调用，因此这种结构化自评不会新增串行
模型调用；它只是扩展既有工具调用的参数契约。

#### 建议 Assessment 结构

```json
{
  "answerDimensions": [
    {
      "id": "definition",
      "label": "Busy Brain 的直接定义",
      "necessity": "required",
      "status": "supported",
      "supportingAliases": ["src_1"]
    },
    {
      "id": "mechanism",
      "label": "底层神经机制",
      "necessity": "optional",
      "status": "supported",
      "supportingAliases": ["src_2"]
    }
  ],
  "provisionalClaims": [
    {
      "claim": "Busy Brain 是慢性压力和倦怠相关的神经炎症模式",
      "aliases": ["src_1"],
      "supported": true
    }
  ],
  "unsupportedEssentialClaims": [],
  "verdict": "sufficient_complete"
}
```

建议 verdict 至少包含：

- `sufficient_complete`：回答用户要求所需的必需主张均有证据；
- `sufficient_partial`：可以给出有用回答，但存在无法继续补齐的真实边界；
- `insufficient`：仍有不可缺少且未被证据支持的主张。

#### 继续搜索的约束

选择 `insufficient` 时，模型必须同时给出：

```json
{
  "openGapId": "core_framework",
  "missingClaim": "作者提出的核心解决框架是什么",
  "whyEssential": "用户问全书主要内容，缺少解决框架会使概览失真",
  "existingEvidenceWhyInsufficient": "当前只有目录标题，没有框架定义正文",
  "query": "How does the author define the brainSHIFT Protocol?"
}
```

代码负责校验：

- `openGapId` 来自当前动态维度；
- 该维度是 `required` 且仍为 `missing`；
- supporting alias 必须真实存在、可引用；
- optional 维度不能单独触发新搜索；
- 已满足缺口不能通过改写 query 再次搜索。

#### 维度稳定性

首次 Turn 0 后建立维度集合；后续轮次主要更新 `supported/missing`，不得每轮重新发明研究方向：

- 可删除、合并或把 required 降级为 optional；
- 新增 required 维度必须说明为什么原拆解错误、为什么它对原问题不可缺少；
- 新增 required 维度设置小上限，具体阈值待评测；
- optional 维度不能消耗额外搜索预算。

#### 独立 Sufficiency Judge 的定位

独立 Judge 作为备选增强，不作为首版常规路径，按升级梯度逐级付费，不越级直接上常驻 Judge：

1. **确定性代码信号（零成本）**：模型对某 gap 声明 `insufficient`，但该 gap 名下已有 rerank
   分数高于阈值的候选 → 代码直接拒绝该判断或要求模型说明理由，不调用任何模型；
2. **条件触发的廉价 Judge**：仅在「模型提议继续搜索且该 gap `attempts>0`」时触发，输入为结构化
   gap 状态 + 候选摘要，不喂完整 transcript，可用低档位模型；
3. **常驻 Judge**：只有离线回放证明前两级仍拦不住「结构化自评后 Researcher 频繁提出无必要
   搜索」时才考虑，作为每轮固定调用。

是否需要升级到下一级由评测平台可测的量化指标触发，例如「insufficient 判定中事后被认定不必要
的比例」超过约定阈值；不满足该条件时停在当前级，避免为了阻止一次多余调用而固定增加一次模型
调用。

#### 验收

- Trace B 首轮获得 `src_1` 定义后，下一轮 `verdict=sufficient_complete` 并提交。
- Trace A 第一批补搜后，核心问题、结构、框架均被标记 supported，不再搜索 SHIFT 展开。
- 每次继续搜索都有唯一、必需、尚未满足的 gap。
- Evidence Assessment 在尚未实施 contextNote 分栏时也能独立运行和验收。
- Evidence Assessment 和状态更新进入 trace，可回放、可解释。

### 8.4 P0-3B：contextNote 与 evidenceText 分栏交付（独立工作包）

这项能力能增强充分性判断，但不与 Evidence Assessment 同批实施。它有独立的 schema 迁移、
transcript 预算重定基和 quote 修复环风险；与 P0-3 主体捆绑会让单批改动过大、难以归因。

#### 模型可见协议

每条书内候选同时交付上下文注释和原始证据，但必须明确分栏：

```text
- src_1 [book] 《The Busy Brain Cure》· Introduction

  context_note [non-citable]:
  This passage directly defines Busy Brain and lists its core symptoms.

  evidence_text [citable]:
  We don’t have to apologize for our drive...
  A Busy Brain is the term I coined...
```

```ts
interface ModelBookCandidate {
  alias: string;
  source: string;

  /** AI 生成的导航说明，只用于理解命中和评估充分性，不是原始证据 */
  contextNote?: string;

  /** 书籍原始正文；事实主张、citation quote 和逐字验证的唯一来源 */
  evidenceText: string;

  citable: boolean;
}
```

不能简单使用 `snippet = context_text + text`。这会让模型无法区分 AI 注释与作者原文，并稳定产生：

```text
模型从 context_note 抄 citation quote
        ↓
quote verification 只在 sourceFacts.text 原始正文中查找
        ↓
quote_unverified
        ↓
进入 compose / repair，额外消耗模型调用
```

#### 防误引必须同时落在三处

1. Researcher 静态 prompt：明确 `context_note` 是 non-citable 导航信息。
2. `search_books` 工具 description：禁止从 `context_note` 生成 `citationQuotes` 或事实主张。
3. tool result 渲染：显式输出 `[non-citable]` 与 `[citable]` 标签，不能只依靠字段名暗示。

硬性边界保持不变：

- `contextNote` 只帮助识别定义、症状、原因、方案等语义角色；
- `contextNote` 不得单独支撑事实性主张，也不得成为 citation quote 来源；
- alias 绑定 `evidenceText` 原始正文，不绑定注释；
- Evidence 晋升、Composer、Reviewer、Repair 和 quote verification 继续只信原始正文；
- 必须增加“模型从 note 抄 quote → 被机械拒绝且能正确修复”的专项回归测试。

#### 持久化：推荐 schema v65

当前 `agent_search_candidates` 没有独立注释字段。技术上可把注释塞进 `source_facts` JSON，但这会
混淆“可引用来源事实”和“不可引用导航注释”，并让类型、Trace 和后续消费方难以守住边界。

推荐沿用 `origin` 增列的方式追加 nullable 列：

```sql
-- schema v65（实施时以仓库实际最新版本为准，只能追加迁移）
ALTER TABLE agent_search_candidates ADD COLUMN context_note TEXT;
```

候选首次登记时保存当时用于交付的 note；恢复和重放只能读取该持久化值，不能临时回查
`paragraph_chunks.context_text`。否则注释重建或策略升级后，同一历史 tool result 会发生变化，破坏
transcript 前缀稳定性。

#### 交付预算必须整体重定基

当前单条 tool result 的模型可见上限是：

```text
TRANSCRIPT_CALL_MAX_CHARS = 4000
Σ candidates[].snippet + contextText ≤ 4000
```

加入 contextNote 后必须把口径改为：

```text
Σ evidenceText
+ Σ contextNote
+ coverage / adjacent contextText
+ 固定渲染开销
≤ 单调用上限
```

不能只给 note 加一个截断常量。若 6 个候选的注释实际接近 600 字符，注释本身就约 3600 字符，
会挤掉正文与既有交付上下文。实施前先统计真实书库注释长度的 p50/p90/p99，再共同决定：

- `TRANSCRIPT_CALL_MAX_CHARS` 是否上调；
- 候选数量、正文席位、note 席位和邻接上下文席位如何分配；
- 单轮并发调用的总 prompt 预算是否仍成立；
- 截断是否保持完整句，以及无注释旧书的预算如何回收给正文。

Trace 必须记录 note 的原始长度、持久化长度、实际交付长度和截断原因。注释的职责是解释“为什么
命中”，正文的职责是证明“答案是什么”，二者不能互相替代。

#### 验收

- 崩溃恢复前后，同一候选的 `contextNote` 和渲染文本逐字节一致。
- Researcher 能同时看到 note 与正文，但不会从 note 生成 citation quote。
- 6 候选高注释长度场景不会把所有正文或既有 `contextText` 挤空。
- 无注释旧书维持当前行为，不因 nullable 字段失败。
- Trace 可解释注释是否参与检索、是否交付以及交付时如何被截断。

### 8.5 P0-4：批次预算 + 中性收口状态

#### 设计原则

预算只回答「最晚什么时候不能继续搜索」，不回答「证据是否充分」。必须拆掉以下错误等式：

```text
预算耗尽 = forced closure = coverage 必须 partial
```

改为：

```text
预算耗尽 = 禁止继续检索
是否 complete/partial = Evidence Assessment 的语义判断
```

#### 批次预算

Coverage bootstrap 独立计量，不再与补搜共享一个会产生尾数的 `searchCalls=5`。bootstrap 按
coverage 目标数消耗，每目标 1 次、代码上限 3 次，整批不计入补搜预算：

```json
{
  "bootstrapBudget": "per-target, max 3",
  "supplementalSearchPolicy": {
    "maxBatches": 2,
    "maxQueriesPerBatch": 3
  }
}
```

单书 scope 下 bootstrap 恰好为 1 次，多书/多章 scope 下最多消耗 3 次；`bootstrapBudget` 不应
再写成写死的 `1`，避免重蹈 `limits.ts` 注释与代码脱节的问题。

推荐按 bootstrap 形态配置安全上限：

- 短文档全文直读：补搜批次为 0；
- 目录信息充分的长书：补搜批次上限 1～2；
- 目录信息不足的长书：补搜批次上限 2。

批次数是安全上限，不是待执行任务数。是否进入下一批由 P0-3 的开放必需缺口决定。

#### 模型可见预算

不再在每次结果中持续展示：

```text
budgetRemaining: searchCalls=1
```

模型只需看到本轮能力状态：

```text
searchAvailability: available
```

或：

```text
searchAvailability: closure_required
```

内部仍保留精确调用次数、轮次、读页数和墙钟预算，用于安全闸门、成本统计、恢复和 trace；只是不能把安全计数器作为模型的任务进度条。

将 `budgetRemaining` 改为 `searchAvailability` 会改变 tool_result 的渲染文本格式。旧会话的
tool_result 文本已经落库，重放读取的是持久化文本本身，不受渲染格式变更影响；渲染格式变更只作用
于新产生的会话。断言渲染文本内容的测试需要同步更新为新格式，但这属于测试维护，不构成
transcript 前缀稳定性障碍。

#### 收口事实拆成两个正交维度

单一三态枚举仍会混淆“为什么停止搜索”和“最后由谁提交”。例如协议校验失败也可能触发系统代提交，
却未必先发生预算收口。因此推荐分别持久化：

```ts
type ClosureReason =
  | 'semantic_sufficient'
  | 'search_budget'
  | 'read_budget'
  | 'turn_limit'
  | 'no_progress'
  | 'elapsed_time';

type SubmissionOrigin =
  | 'researcher'
  | 'system_fallback';
```

`closureReason=semantic_sufficient` 由谁判定、何时落库需要明确，因为 Guard 只有机械维度（次数、
轮次、墙钟），判不出「证据是否语义充分」；语义充分只存在于模型随工具参数提交的 Evidence
Assessment（见 §8.3）。因此该值只能来自以下两条落库路径之一，两者语义不同：

1. 模型直接 `submit_answer`，Assessment 随提交一并携带 → 提交时落
   `closureReason=semantic_sufficient`，属模型自愿收口；
2. 模型的 Assessment 显示全部 required 维度已 `supported`，却仍在 `search_books` /
   `search_web` 中请求继续搜索 → 工具闸门拒绝该调用并落 `closureReason=semantic_sufficient`，
   进入 submit-only 轮，属系统拦截而非模型主动收口。

两条路径必须在 Trace 中可区分（例如记录触发方 `researcher` / `gate`），不能共用同一条无来源
标注的 `semantic_sufficient` 记录，否则恢复和归因阶段无法分辨这次收口是模型自己判断的还是被
闸门拦下的。

```text
normal research
  │
  ├─ P0-3 判断证据充分
  │     └─ closureReason=semantic_sufficient
  │
  ├─ 达到预算/轮次/墙钟安全上限
  │     └─ closureReason=search_budget / turn_limit / elapsed_time ...
  │
  └─ 完全没有可引用证据
        └─ blocked

停止搜索但仍有可引用证据
  └─ 下一轮只开放 submit_answer
        ├─ 模型提交
        │    └─ submissionOrigin=researcher
        │         ├─ 可提交 complete
        │         └─ 可提交 partial + limitations
        │
        └─ 模型持续不配合 / 输出协议失败
             └─ submissionOrigin=system_fallback
                  └─ 系统代提交必须 partial
```

最终 coverage 策略只依据提交来源强制降级：

```text
submissionOrigin=researcher
  → 根据 Evidence Assessment 与证据校验接受 complete/partial

submissionOrigin=system_fallback
  → 强制 partial
```

`semantic_closure`、`budget_closure`、`system_fallback` 仍可作为 Trace 的展示标签，但应由上述两个
持久化字段派生，不能作为唯一业务真值。

#### 持久化与恢复是改 Gate 前的硬前提

当前 `termination_reason=forced_closure:<dimension>` 只能证明 Guard 曾触发，无法区分模型提交与系统
代提交。系统代提交的 `toolUseId='system_forced_submit'` 又没有在 `outcomeForAnswerPending` 恢复结果中
透传。若先放宽 Gate，崩溃恢复会把系统代提交误判成 Researcher 自判，从而错误允许 complete。

实施 P0-4 前必须先完成：

- 在 `agent_research_sessions` 或等价持久化记录中增加 `closure_reason` 与 `submission_origin`；
- Guard 决定停止搜索时先落 `closure_reason`，再进入 submit-only 轮；
- Researcher 正常 `submit_answer` 时原子地落 `submission_origin=researcher`；
- `systemForcedSubmit` 在切换 `answer_pending` 前落 `submission_origin=system_fallback`；
- `outcomeForAnswerPending` 和 `answerActorsV2` 从持久化字段恢复，不扫描 transcript 猜测来源；
- 老会话按保守兼容规则映射：存在 `system_forced_submit` 时视为 system fallback；只有旧
  `forced_closure:` 而无法确认来源时不得乐观放行 complete。

这两个字段必须在提交进入 `answer_pending` 前完成持久化，否则崩溃窗口仍会产生来源不明的答案。

#### Guard、Gate、Compose、Repair 必须同步调整

- Guard 命中预算维度时进入 `budget_closure`，而不是立即写入「证据不完整」。
- Closure 轮只注册 `submit_answer`；非提交调用继续由执行层拒绝，不能真实执行。
- `answerGate.ts`：删除“发生 forced closure 即拒绝 complete”的判断，改为只有
  `submissionOrigin=system_fallback` 时产生机械否决。
- `composeServiceV2.ts`：接口、system prompt 和动态 payload 不再使用 `forcedClosure=true ⇒ partial`；
  改为 `submissionOrigin=system_fallback ⇒ partial`。
- `repairServiceV2.ts`：不能无条件“不得把 partial 升级为 complete”。模型正常提交且 Evidence
  Assessment/证据校验支持 complete 时，允许修复阶段回升；系统代提交仍禁止回升。
- `answerActorsV2.ts`：不再从 `termination_reason` 前缀派生单一 `forcedClosure` 布尔值，而是读取并
  透传持久化的 `closureReason` 与 `submissionOrigin`。
- `no_usable_evidence` 仍然 blocked，不进入无引用提交。

这四处属于同一个原子行为变更。只改 Gate 会被 Compose 静默压回 partial；只改 Gate/Compose，
Repair 仍会阻断回升。

#### 与 P0-3 的职责边界

```text
P0-3：回答“资料够了吗？”
P0-4：回答“即使判断失误，最晚什么时候必须停？”
```

只修 P0-4 会更早停止，但不会让模型真正学会判断充分；只修 P0-3 仍缺少失控兜底和正确的预算收口语义。两者必须配合，不能用缩小预算替代充分性判断。

#### 暂不采用

- 仅把 coverage search budget 从 5 改成 4：会更早触发错误的 forced partial，只是隐藏 P0-3。
- 把「还剩一批」展示给模型：仍可能产生必须用完的暗示。
- 预算耗尽时直接系统代写：跳过模型对 complete/partial 的正常判断，继续放大首段噪声问题。

#### 验收

- Bootstrap + 首批三条搜索后不再天然留下单次尾部额度。
- 达到安全上限后，下一轮只开放 `submit_answer`。
- 预算耗尽不自动写入 partial 或「证据不足」限制。
- 模型可以在 `budget_closure` 中提交 complete。
- 只有 `system_fallback` 强制 partial。
- Trace 明确区分 `semantic_closure`、`budget_closure` 和 `system_fallback`。
- Gate、Compose、Repair 对同一 `submissionOrigin` 得出一致 coverage 策略。
- 在 `answer_pending` 前后制造崩溃并恢复，系统代提交不会被误判为模型自判。
- `closureReason` 与 `submissionOrigin` 可独立组合和恢复，不依赖扫描 transcript 猜测。

### 8.6 统一推荐实施顺序

为避免多项行为同时改动后难以归因，P1-3 的最小 Trace 基线必须排在全部行为修改之前，并统一按
以下顺序逐批回放两个真实 trace：

1. **P1-3a 最小 Trace 基线**：透传当前已有的 `directRead`、`fusedRank`、`rerankScore`、
   `contextText` 等字段，并修正 `ftsRank` 的失真注释；暂不扩展完整 lineage。
2. **P0-1**：去掉随机首段的模型可见与兜底污染。
3. **P0-2**：显式语言 + 自然 query 契约；gap 关联只预留协议位置，不先实现去重。
4. **P0-4 持久化前置**：迁移并接通 `closureReason + submissionOrigin`，先完成崩溃恢复测试。
5. **P0-4 收口语义**：同批修改 Guard、Answer Gate、Compose、Repair 和 answer actor，再切换批次
   预算并隐藏模型侧剩余数字。过渡规则：本步排在第 6 步（P0-3 Evidence Assessment）之前，但
   §8.5 的最终 coverage 策略最终依据「Evidence Assessment 与证据校验」判断 complete/partial。
   因此在 P0-3 落地前，`budget_closure` 中 `submissionOrigin=researcher` 的 complete 只按既有
   证据校验（引文逐字验真、citable 检查）接受；P0-3 落地后再叠加 Assessment 校验，不在
   Assessment 未就绪时提前放宽或收紧 complete 判定。
6. **P0-3 Evidence Assessment**：通过静态工具参数落地结构化自评，不新增模型调用。
7. **P0-3B contextNote 独立工作包**：单独完成 schema v65、交付预算重定基、防误引 prompt 和
   quote 修复环测试，不与 Evidence Assessment 同批。
8. **P1-2 第一阶段**：新增书籍语言 port，并实现确定性停用词过滤；短语语法延后。
9. **P1-1**：Evidence Assessment 稳定后接入 evidence-gap 去重。
10. **P1-3b 完整 lineage**：扩展 RRF/pipeline 类型，补齐两路原始 rank/score、matchedBy 和精排名次。
11. 离线回放仍不能稳定收口时，按 §8.3「独立 Sufficiency Judge 的定位」的升级梯度逐级引入：先
    加确定性代码信号，指标仍超阈值再上条件触发 Judge，最后才考虑常驻 Judge。

每一步都应保留可单独观察的 trace 字段，避免最终只能看到「轮次变少了」，却无法判断是哪条机制生效。

### 8.7 P1-1：用 evidence-gap ID 去重搜索目的

#### 推荐方案

不要把 query embedding 相似度作为第一道硬闸门。推荐让 Researcher 在每次搜索时同时声明一个稳定的
`evidenceGapId`，代码按「证据缺口 + 工具 + 目标范围」判断是否重复，query 原文只保留为检索表达和
诊断信息。

```ts
interface SearchAction {
  query: string;
  evidenceGapId: string;
  targetRefs: string[];
}

function attemptFingerprint(action: SearchAction, tool: string): string {
  return [
    action.evidenceGapId,
    tool,
    ...normalizeTargetRefs(action.targetRefs),
  ].join('|');
}
```

`evidenceGapId` 不是模型自由发挥的另一条 query，而应来自 Turn 0 的 Evidence Assessment。例如：

```text
definition
symptoms
causes
interventions
book_structure
```

后续模型只能：

- 选择一个尚未满足的 gap；
- 为该 gap 生成一次新 query；
- 在结果不足时说明本次搜索新增了什么、还缺什么；
- 只有目标范围或工具类型发生实质变化时，才允许对同一 gap 再搜索。

#### 状态更新

每个 gap 至少记录：

```ts
interface EvidenceGapState {
  id: string;
  status: 'open' | 'satisfied' | 'unresolved';
  attempts: number;
  supportingAliases: string[];
  missingDetail?: string;
}
```

工具结果落地后，由同一次 Researcher 判断更新 gap 状态，不新增独立模型调用：

```text
搜索前选择 open gap
        │
        ▼
执行 query ──→ 返回候选
        │
        ▼
评估是否补足该 gap
   ├─ 是 → satisfied，禁止继续搜索同一 gap
   └─ 否 → open/unresolved，并明确下一次搜索与本次的实质差异
```

#### 第二道软保护

字符串指纹仍保留，用来拦截完全重复调用。可以增加 query 相似度作为告警或请求模型自检，但第一版
不应据此直接拒绝，因为「定义」与「症状」的查询可能共享大量词汇，却对应不同证据目标。

如果同一 gap、同一工具、同一范围再次请求搜索，闸门返回结构化拒绝：

```ts
{
  code: 'duplicate_evidence_gap',
  evidenceGapId: 'definition',
  previousAttemptCount: 1,
  instruction: 'Use existing evidence, change scope/tool with justification, or submit.'
}
```

#### 边界与降级

- Coverage bootstrap 的结构读取使用系统保留 ID，例如 `coverage_bootstrap`，不与模型查询混用。
- 老会话没有 `evidenceGapId` 时，继续使用当前 query 指纹，保证断点恢复兼容。
- 同一 gap 从书内搜索切到网页搜索，只有来源约束允许且模型说明原因时才放行。
- `satisfied` 并不要求搜到很多材料，只要求已有材料足够支持该维度的回答。

#### 验收

- 两条措辞不同但都在解释 SHIFT 的 query，只消耗一次同范围书内搜索额度。
- 「Busy Brain 定义」与「Busy Brain 症状」不会因词汇相似而互相误杀。
- Trace 能显示 `evidenceGapId`、搜索前后状态、拒绝原因和关联候选别名。

### 8.8 P1-2：自然语义 Query 与 BM25 lexical query 分离

#### 推荐方案

Researcher 继续生成适合人读、适合 embedding 和 reranker 的自然 query；检索层在本地派生仅供 FTS5
使用的 `lexicalQuery`。不要要求模型输出诸如 `busy OR brain OR definition` 的关键词串。

```text
Researcher naturalQuery
       │
       ├──────────────→ embedding / reranker
       │
       └→ lexical normalizer → FTS5 BM25
                              │
vector candidates ────────────┴→ RRF → reranker
```

#### 第一阶段：纯前端 lexical normalization

当前 FTS 调用发生在 `loadChunksByIds` 之前，此时还拿不到命中 chunk 上附带的 `bookLang`。所以第一步
必须先为检索核心新增按 `bookId` 读取书籍语言的 port，再做确定性轻量规范化：

1. `RetrievalPorts` 增加 `getBookLanguage(bookId)`，产品适配器与 Node 评测适配器同步实现。
2. 根据目标书 `language` 选择规则，不能只看用户提问语言。
3. Unicode 归一、大小写和多余标点处理。
4. 英文移除有限功能词，如 `what/is/the/of`，但保留否定词。
5. 中文继续使用现有分词路径，不套英文停用词和词形规则。
6. 多书检索按书派生 lexical query，不能用一本书的语言规则覆盖整个批次。

示例：

```text
naturalQuery: What is Busy Brain definition
bookLanguage: en
lexicalQuery: Busy Brain definition
```

这个阶段只改变传给 FTS 的自由文本；embedding 和 reranker 继续使用自然 query。它能删除 `what/is`
等噪声，但不承诺 `"busy brain"` 的 FTS5 短语语义。

#### 第二阶段：短语保留与有限关系词扩展

实体短语不能只靠前端加引号实现。Rust `search_chunks_fts` 会重新分词，把每个 token 独立加引号后
用 OR 连接；前端传入的引号会被转义，无法形成 FTS5 短语。`scripts/rag-eval-node-ports.mjs` 又手写
镜像了同一 MATCH 构造，二者必须同时修改并由同一回归集锁定。

第二阶段才考虑：

- 保留连续实体短语，如 `"busy brain"`、`"brainSHIFT"`；
- 对少量关系词做显式扩展，例如 `definition → define OR defines`；
- 修改 Rust MATCH 表达式构造；
- 同步修改 Node RAG eval 镜像，保证离线评测与产品行为一致；
- 不引入通用 stemming，避免破坏书名、专有概念和跨语言输入。

#### 失败与降级策略

- `lexicalQuery` 生成后为空：跳过 BM25，只走向量召回，不把空查询交给 FTS5。
- 无法确认书籍语言：使用 Unicode token 的保守路径，不做语言特定词形扩展。
- 多书且语言不同：按书生成 lexical query，不能用一本书的语言规则覆盖整个检索批次。
- 当前 Rust 会把 MATCH 语法错误降级为空结果而非抛给前端，因此第一阶段不能宣称前端可识别语法
  失败并重试。第二阶段若引入短语语法，Rust 返回契约必须增加 degraded/error 元信息，前端才能
  区分“合法零命中”与“FTS 语法/表状态异常”，再决定 OR query 或 vector-only 降级。

#### Trace 字段

```ts
{
  naturalQuery,
  queryLanguage,
  bookLanguage,
  lexicalQuery,
  lexicalRulesApplied: ['unicode_normalize', 'stopwords_en'],
  lexicalFallback?: 'or_query' | 'vector_only',
}
```

#### 验收

- `What is Busy Brain definition` 的 BM25 查询不再包含 `what` 和 `is`。
- 中文定义题、英文定义题和中英跨语言提问均进入正确的语言路径。
- 多本不同语言的书在同次查询中各自使用正确的 lexical query。
- 产品检索与 Node RAG eval 对相同输入产出相同的 lexical token/MATCH 行为。
- 第二阶段完成后，注释中的 `defines` 可被 `definition` 意图召回，且 `"busy brain"` 的短语约束
  强于单独出现的 `busy` 或 `brain`。
- 关闭 reranker 后，目标定义块仍稳定进入融合候选 Top 3。

### 8.9 P1-3：记录完整的召回谱系，并区分模型实际可见内容

#### 推荐方案

Trace 不应只记录最终候选，而应为每个进入融合池的 chunk 记录一条紧凑的 retrieval lineage。它类似
快递的物流轨迹：不仅知道包裹最终到了，还能知道它从哪一路进入、在哪一站升降名次、最后给模型看了
哪一部分。

但需要拆成两期，不能把完整 lineage 低估成两个透传点。

#### P1-3a：先透传当前已有字段，建立行为修改前基线

当前已有字段主要在两处被收窄：

1. `semanticSearchService.hitFromCore()` 逐字段复制核心 hit；
2. `aiChatTraceSink.sinkRetrieval()` 用白名单重建最终 trace hit。

第一期只透传已经存在的 `directRead`、`fusedRank`、`rerankScore`、书籍语言和 context preview，并：

- 保留 `directRead: true` 现有字段，新增 `matchedBy: ['direct_read']` 时与它并存，不能替换，避免破坏
  现有下游消费者；
- 修正 `SemanticSearchHit.score` 与 `ftsRank` 的失真注释；
- 明确记录 reranker 是否执行、是否降级；
- 增加 `researcher_delivery` 事件，记录模型实际收到的 alias、正文/context 长度与截断状态。

这一步改动小，适合排在全部检索行为变更之前作为基线。

#### P1-3b：扩展 RRF/pipeline，补齐完整 lineage

当前 `rrfMerge` 只返回 `chunkId + rrfScore`，pipeline 又只保留 vector score、融合名次，以及一个语义
失真的 `ftsRank`。因此完整 lineage 还必须修改 `retrieval/rrf.ts`、`retrieval/ports.ts` 和
`retrieval/pipeline.ts`，显式保存两路原始 rank/score、RRF score、命中来源和精排前后名次。

```ts
interface RetrievalTraceHit {
  chunkId: string;
  bookId: string;
  chapterChunkId?: string;

  vectorRank?: number;
  vectorScore?: number;
  bm25Rank?: number;
  bm25Score?: number;
  fusedRank: number;
  rrfScore: number;
  rerankRank?: number;
  rerankScore?: number;
  finalRank?: number;
  matchedBy: Array<'vector' | 'bm25' | 'direct_read'>;

  contextPreview?: string;
  evidencePreview: string;
  contextDeliveredChars: number;
  evidenceDeliveredChars: number;
}
```

这里需要修正当前字段语义：`ftsRank` 不应再承载“BM25-only 命中的 RRF 分数”。rank、原始 score、
RRF score 是三种不同量，Trace 和内部类型都应分别命名，避免排查时把分数误认为名次。只有完成
P1-3b 后，才能宣称 Trace 支持 vector-only、BM25-only 和双路命中的完整归因。

#### 两层事件

建议拆成两个紧凑事件，而不是把所有原文塞进一个巨大对象：

1. `retrieval_pipeline`：记录查询变换、各路候选 ID/名次/分数、融合和精排变化。
2. `researcher_delivery`：记录最终给 Researcher 的 alias、`contextNote`/`evidenceText` 长度、截断状态。

```text
natural query
  ├─ vector rank ─┐
  └─ BM25 rank ───┤→ fused rank → rerank rank → delivered alias
                  │                                ├─ context note
                  │                                └─ evidence text
                  └──────────── Trace ────────────────┘
```

这样可以直接区分：

- 检索层使用了注释，但交付层漏掉了注释；
- 候选在向量路没命中，是靠 BM25 进入的；
- 候选融合时靠前，但被 reranker 降序；
- 正确 chunk 已经进入最终候选，只是正文截断导致模型没看到关键句。

#### 体积与隐私控制

- 默认只保留候选池 Top N 的排名数据，未入池候选只记录数量和分数分布。
- `contextPreview`、`evidencePreview` 分别截断，记录原始长度与交付长度。
- Trace 默认不复制整段书籍正文；需要全文排查时通过 `chunkId` 在本地数据库定位。
- 生产日志继续遵守本地原文暴露限制，不因可观测性需求上传整段内容。
- 降级、异常和空结果也必须产生 pipeline 事件，否则只能看到结果消失，无法知道哪一路失败。

#### 验收

- P1-3a 上线后即可观察现有 direct-read、融合名次、精排分数、context preview 和交付截断。
- 新增 `matchedBy` 不删除或改义现有 `directRead`，现有下游消费者行为不变。
- `ftsRank` 不再以 rank 名义保存 RRF score；历史兼容字段有明确迁移或废弃说明。
- 仅凭单份 Trace 能回答「定义块为什么被召回、经过了哪些排序、模型最终看到了什么」。
- 能明确区分 vector-only、BM25-only、双路命中和 direct-read。
- 能观察精排前后名次变化以及 reranker 降级。
- 能发现 `context_text` 参与检索但未交付、或正文关键句被截断的情况。

## 9. 仍待讨论的修复决策

以下问题需要在实施前明确取舍：

### 9.1 Query 由谁负责规范化？

- **当前推荐：**Researcher 生成自然 semantic query，并在静态工具参数中声明 `queryLanguage`、
  `intent` 与 `gapId`；检索层按书籍语言派生 BM25 lexical query。
- 工具闸门只机械校验语言、空值、gap 合法性和协议结构，不用脆弱正则判断全部自然度。
- Prompt 示例负责约束“自然短句、同书语种、面向开放缺口”，不让模型输出 BM25 关键词串。

仍需确认：明显语言不符的检测阈值、一次协议修复的触发条件，以及多书不同语言时 Researcher 的
queryLanguage 应表达目标语言还是由检索层逐书覆盖。

### 9.2 Coverage 骨架应如何表达？

- 模型只看 section/章节标题，首段留在后台；
- 引入独立的 structural evidence 类型；
- 保留首段，但不标为 citable；
- 对 Introduction 和核心章节使用定向语义检索，而不是统一取首段。

讨论重点：结构引用如何定位、兜底答案可用性、是否需要协议扩展。

### 9.3 证据充分性由模型判断还是代码判断？

- **当前推荐：**Researcher 在既有工具参数中提交动态 Evidence Assessment，代码只做结构、alias、
  gap 状态和必要性等机械校验；不新增常驻 Judge 调用。
- Assessment 规则写入静态 prompt/tool description，不逐轮改写 system prompt 或冻结契约摘要。
- `search_books/search_web` 携带搜索前 Assessment 与 open gap，`submit_answer` 携带最终 Assessment。
- 停止搜索后允许 Researcher 自判 complete/partial；Guard 继续兜底，但预算耗尽不自动意味着 partial。
- 离线回放仍频繁误搜时，再评估只在“提议继续搜索”场景触发的独立 Judge。

仍需确认：Assessment 的最小字段、工具参数重复体积、gap 状态随 transcript 保存是否足以支持恢复，
以及新增 required 维度的上限。

### 9.4 如何识别语义重复？

- **当前推荐：**为每次搜索附加稳定的 evidence-gap ID，并使用 gap 的 `open/satisfied/unresolved`
  状态约束后续行为；完整字符串指纹只做第二道保护。
- query embedding 相似度第一版只做观测和自检，不直接硬拒绝。
- 老会话缺少 gap ID 时，降级使用当前字符串指纹。

仍需确认：gap 状态是否需要持久化为独立字段，还是先随 Researcher turn payload/transcript 保存；
断点恢复必须能重建同样的 gap 状态。

### 9.5 BM25 修到什么范围？

- **当前推荐：**将自然语义 query 与 lexical query 分离；第一版新增书籍 language port，只做
  Unicode 归一和有限停用词过滤。
- 实体短语和关系词扩展放到第二阶段，届时必须同时修改 Rust MATCH 构造与 Node RAG eval 镜像。
- 暂不引入通用 stemming、LLM query rewrite 或复杂查询规划器。
- 当前 Rust 将 FTS 异常吞成空结果；在返回契约提供 degraded/error 元信息前，不宣称前端能区分
  零命中与语法失败并执行二次降级。

仍需确认：英文停用词表的最小范围，以及多书不同语言时 lexical query 的缓存和 language port 调用
位置。中文 jieba 路径不能被英文优化破坏，实施前必须先建立多语言检索回归集。

### 9.6 Trace 增加哪些字段？

**当前推荐：**先做 P1-3a 透传现有字段并建立基线，再做 P1-3b 完整 lineage；事件仍拆分为
`retrieval_pipeline` 与 `researcher_delivery` 两层。完整集合为：

```ts
{
  chunkId,
  bookId,
  evidencePreview,
  contextPreview,
  vectorRank,
  vectorScore,
  bm25Rank,
  bm25Score,
  fusedRank,
  rrfScore,
  rerankRank,
  rerankScore,
  finalRank,
  matchedBy,
  contextDeliveredChars,
  evidenceDeliveredChars,
}
```

P1-3a 不承诺一次产出全部字段；完整 rank/score 需要扩展 RRF 与 pipeline，而不只是修改
`hitFromCore` 和 sink 白名单。仍需确认：候选池默认记录 Top N 的 N 值、preview 字符上限，以及生产
环境能否默认展示 preview。无论如何都必须控制 trace 体积和本地原文暴露范围。

### 9.7 收口状态如何持久化？

- **当前推荐：**不落单一三态枚举，而是持久化 `closureReason` 与 `submissionOrigin` 两个正交字段。
- coverage 的强制降级只看 `submissionOrigin=system_fallback`；预算、轮次或墙钟收口本身不等于 partial。
- 两个字段必须在进入 `answer_pending` 前落库，恢复路径直接读取，不扫描 transcript 猜测。
- Gate、Compose、Repair 和 answer actor 必须在同一批改动中切到新语义。

仍需确认：字段落在 `agent_research_sessions` 还是独立 submission 记录，以及旧会话只有
`termination_reason=forced_closure:*` 时采用何种保守兼容值；此外，工具闸门拦截路径（Assessment
已全部 supported 但模型仍请求继续搜索）触发的 `closureReason=semantic_sufficient` 应给模型什么
拒绝文案，以及该轮是否需要保留一次修复机会而不是直接压成 submit-only。

### 9.8 contextNote 如何持久化和分配预算？

- **当前推荐：**作为独立工作包追加 schema v65 nullable `context_note`，不塞进 `source_facts`。
- 候选首次登记时保存交付 note，恢复时禁止临时回查当前 `paragraph_chunks.context_text`。
- 先统计真实注释长度 p50/p90/p99，再共同重定正文、note、邻接上下文和单调用总预算。
- 静态 prompt、工具 description 和渲染标签共同声明 note non-citable。

仍需确认：单候选 note 上限、单调用总上限、完整句截断策略，以及生产 Trace 的 note preview
暴露范围。

## 10. 修复后的验收口径

### 10.1 全书概览题

- Bootstrap 不向模型展示无意义的章节开头残句。
- 首批补搜覆盖核心问题、主要结构、核心框架后，下一轮进入提交。
- 不出现语义重复的 SHIFT 查询。
- 不出现尾部单条试探查询。
- 材料充分时不因搜索预算边界被迫标记为 partial。
- 不出现 `research_closure_only` 后再由系统用噪声候选代提交。

### 10.2 概念定义题

- Query 是目标书语言下的自然短句或明确短语。
- 首轮包含直接定义证据时，下一轮提交答案。
- 本样本总搜索次数目标为 1，保守上限为 2。
- 不用近义 query 重复获取同一定义块。

### 10.3 检索质量与可观测性

- 定义块继续稳定进入 Top 3。
- Reranker 降级时，BM25/向量融合仍能召回关键块。
- Trace 能显示 context annotation 是否参与命中以及各阶段名次。
- Trace 分别显示自然 query 与实际执行的 lexical query。
- 同一 evidence gap 的近义改写不会重复消耗同范围、同工具的搜索额度。
- 不同 evidence gap 即使 query 词汇高度相似，也不会被误判为重复。
- Trace 能区分「检索实际使用的内容」与「Researcher 最终收到的内容」。
- 中文书、英文书、无注释旧书均有回归用例。

### 10.4 收口、恢复与 contextNote 安全性

- `closureReason=search_budget + submissionOrigin=researcher` 可以通过完整证据校验后提交 complete。
- 任何 `submissionOrigin=system_fallback` 路径都只能产生 partial。
- Gate、Compose、Repair 对同一提交来源不会出现互相矛盾的 coverage 决策。
- 在 submit 前、进入 `answer_pending` 后和 Answer Gate 前分别模拟崩溃，恢复结果保持提交来源不变。
- 模型从 `contextNote` 复制 citation quote 时被机械拒绝，并能在 Repair 中改用原始正文或删除论断。
- 高长度 note 场景不会挤空全部正文；恢复前后模型可见 tool result 逐字节一致。

## 11. 常见误区与风险

- **只优化最终答案，不观察研究过程**：答案可能被后续 compose/review 修好，但多余搜索和错误收口仍然存在。
- **把预算调小等同于会更快收口**：预算只会更早触发 forced closure，不会自动产生正确的充分性判断。
- **只修改 Answer Gate 的 forced 规则**：Compose 仍会把终稿压回 partial，Repair 也会阻断回升；
  三层必须与持久化提交来源同步修改。
- **把停止原因和提交来源压成一个三态枚举**：系统 fallback 不一定由预算触发，两者必须正交记录。
- **动态注入 Evidence Assessment**：逐轮改写 system prompt 或冻结契约会破坏 transcript 前缀稳定和
  幂等重放；结构化自评必须进入静态工具参数。
- **交付 contextNote 却只靠字段名防误引**：模型可能从注释复制 quote，稳定触发
  `quote_unverified` 修复环；Prompt、工具 description 和渲染标签必须同时设防。
- **用语义相似度粗暴拦截所有近义 query**：不同证据角度可能措辞相近，必须避免误杀。
- **为 BM25 强迫模型输出关键词垃圾串**：自然 query 更适合向量和 reranker；词法归一应由检索层承担。
- **在前端给 query 加引号就声称支持 FTS 短语**：Rust 会重新分词并转义引号；短语能力必须同步
  修改 Rust MATCH 构造与 Node 评测镜像。
- **因本书注释质量好就认定所有书都好**：本次只证明该样本不是注释缺失，仍需跨书抽样评测。
- **修改注释策略但不升级索引版本**：`context_text` 策略变化若影响 embedding，必须同步考虑存量重建与 `EMBEDDING_MODEL` 版本。

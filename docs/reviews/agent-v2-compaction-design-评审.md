# 评审:Agent V2 长上下文连续性方案

> 评审对象:`docs/agent-v2-compaction-design.md`(2026-08-03 讨论稿)
> 评审日期:2026-08-04
> 评审方式:两个代码调查 agent 分别核对研究环与会话链路现状,评审人基于事实独立判断
> 核心问题:五种机制(Transcript / Compaction / Working Note / Authoritative State / Handoff)是否有必要并存

## 总评

方案的**概念区分是对的,但作为实施计划被自己的分类法撑大了**。对照代码现状,五种"机制"里有三种已经存在且基本达标,真正要新建/改造的只有两件事;而其中研究侧那件,以当前的硬预算和缓存经济学看,必要性存疑,应降级为"遥测数据说了算"。

## 一、先对齐事实:五种机制的代码现状

| 方案中的机制 | 现状 | 证据 |
|---|---|---|
| Transcript | **已存在**。研究 transcript 逐条落库(`agent_research_transcript`),会话消息双写 `agent_messages`,崩溃恢复(`locateResumePoint`)已实现 | `persistence/transcriptStore.ts`、`research/registryRecovery.ts` |
| Authoritative State(研究侧) | **已存在且完整**。FrozenTask/TaskContract、SearchAttemptRecord、SearchCandidateRecord、Evidence Ledger(`src_N` 别名)、SourceCoverage、派生 BudgetState(明确"不落库、按需 COUNT 现算")、终止原因——方案 10.5 列的清单与代码一一对应 | `protocol/registry.ts`、`protocol/shared.ts:123-142` |
| Handoff | **已存在且已经干净**。Probe→Research 只传冻结契约(`research/` 目录对会话历史零引用);Research→Generate 只传 outcome + registry,作答链对 `loadTranscript` 零调用;Review/Repair 已经是"当前 draft + 当前 issues"替换语义(`repaired ?? composed ?? outcome`),封闭复审只带 violation 不带旧草稿 | `loopMessages.ts`、`answerActorsV2.ts:82-96, 337-346, 441-448` |
| Compaction(会话侧) | **已存在**,即滚动摘要:`current/stale/rebuilding/failed` 状态机、`sourceHash`、`coveredThroughMessageId`、增量 patch + stale 全量重建、注入前三道闸,方案 10.2 的字段几乎就是现状的重述 | `summary/` 目录、`protocol/context.ts:48-113` |
| Working Note | 不存在,方案自己也标注"可选、评测证明需要才做" | — |
| Compaction(研究侧) | 不存在。全目录 grep compaction 零命中,研究环每轮全量回灌 transcript | `loopMessages.ts:16-40` |

所以这份方案实际的净新增工作是:**① 会话滚动摘要的修缮与拆分(阶段二);② 研究侧超阈值后的 projection 切换(阶段三)**。其余章节(6.4、6.5、阶段四)基本是给已实现的行为补断言和命名。

## 二、核心问题:五种机制有没有必要?

**区分有必要,五个并列的"机制"没必要。** 分三层:

### 1. "模型改写的内容不做权威真值"是硬需求,代码库已用 bug 证明了它

现状滚动摘要里,`corrections`、`decisions`、`referents`、`userProvidedContext` 和 active constraints **永不被 `trimState` 裁剪、无上界单调增长**(`summary/patch.ts:76-92`,corrections 甚至不去重),而且超预算的 state 会原样落库、原样注入 Probe。这正是"把该机械维护的事实交给模型摘要维护"的失败样本——方案 10.4 的收窄(9 个字段 → 3 类)诊断准确,是全文最有价值的部分。**Compaction 与 Authoritative State 必须分开,这两种成立。**

### 2. Transcript 和 Handoff 不是"机制",是既有事实的命名

它们已经实现且干净,方案里对应的工作只剩"加断言防回退"。把它们与待建事物并列成五种机制,会让读者(包括未来执行的 agent)误以为有五件事要建。建议在文档里把它们降为"术语表 + 现状确认",实施清单里只留断言项。

### 3. Working Note 建议从 v1 直接删除,而不是"可选"

三个理由:

- 研究环有 `maxTurns=8` 的硬顶,一条 8 轮的链谈不上"推理连续性遗忘";
- 方案自己规定它不能装任何权威内容,那它能装的(假设、下一步)在"projection + 最近 1~2 轮原文"里天然存在——最近一轮 assistant 消息本身就是模型自己写的 next actions;
- 它却要配一整套 `coveredThroughTurnIndex/sourceHash/status` 失效机制,是五种机制里**成本/收益比最差**的一个。

文档已经把它挂在评测门后,建议更进一步:移入"本方案不包含",等遥测真的出现第 5~8 轮遗忘证据再单独立项。

### 归纳

五分法可以收敛成**一条原则加两条链**——"每条增长链 = 代码维护的精确态 + 模型生成的叙事态 + 最近原文;阶段间靠既有契约"。会话链和研究链各自套这个模板,五种机制就坍缩成两处实现,心智负担小得多。

## 三、独立质疑:研究侧 compaction 本身的必要性

这是方案最应该被挑战的地方,文档没有做这笔账:

### 1. 研究环的全量回灌是刻意设计,不是欠账

`loopMessages.ts` 头注释明写"前缀逐字节稳定、只在尾部追加、绝不改写历史",目的是命中 DeepSeek 服务端前缀缓存,且有测试断言这条不变量。方案 10.7 的"达到阈值后切换为 projection + 最近原文"意味着**前缀一次性全部失效**:切换那一轮要以缓存未命中价格重付整个新前缀,还破坏现有测试约束。方案需要明确切换的语义是"一次性 rebase 出新的稳定前缀"(之后继续追加),并把缓存失效成本算进触发阈值的权衡里——有可能"继续回灌 + 缓存命中"比"压缩 + 缓存重建"更便宜。

### 2. 最坏规模有硬顶,而真正的洞不在方案清单里

8 轮 × 单轮上限的最坏 prompt 约 25 万字符,看着吓人,但其中一半来自一个具体 bug:`enforceTurnBudget` 只统计候选 snippet,**不统计 `contextText`**(每次 `search_books` 另有独立的 8000 字符交付预算 `TOTAL_DELIVERY_BUDGET_CHARS`,并发 3 路),单轮实际可达 32K 字符而账面只有 8K。先把 contextText 计入轮预算(或降低交付预算),最坏规模立刻砍半以上——这是一行级别的修复,应该进方案的阶段一/二,而它目前不在任何阶段里。

### 3. 建议调整阶段三的定位

先做阶段一遥测(方案这一步排序完全正确,现状确实没有任何"组装完的 prompt 总 token"断言,连 Probe 侧也没有)+ 堵 contextText 的洞,然后**用真实分布决定 projection 是否立项**。典型任务 3~4 轮、1~2 万 token,可能根本触不到需要 compaction 的水位。projection 的设计本身是好的(从 registry 确定性生成、不另建真值),留作图纸即可。

## 四、其他核对与修正

1. **"固定 20 条或 60 条"的表述不准确**:Probe 实际窗口是 min(20 条, ~2000 token) 两级裁剪(`conversationStore.ts:88-91` 默认 limit=20 + `trimRecentTurns` 按 `TOKEN_BUDGET.recentMax=2000` 裁剪),60 是摘要维护路径的加载窗口(`summary/maintenance.ts:42` `MAINTENANCE_LOAD_LIMIT`)。但方案指出的问题方向没错——那个 60 条窗口有真实缺陷:`coveredThroughMessageId` 滑出窗口后 stale 判定恒为 false(`maintenance.ts:106-110`),老会话编辑早期消息将无法通过 hash 路径发现。阶段二的"stale 全量重建状态机"应把这个盲区列为验收项。

2. **方案漏了一个相邻的正确性/隐私问题**:UI 的"删除对话"只清 V1 表(`aiChatStore.clearConversation` 只删 `ai_conversations`),`agent_messages` 和滚动摘要原样保留,用户以为删掉的记忆下一轮照常注入 Probe;而真正会连带清理的 `conversationStore.deleteConversation` 在生产代码里无调用方。这与方案 7.3"快照失效"同属一个主题,建议并入阶段二。

3. **10.4 的拆分可以更省**:会话侧的 constraints/referents 终究也是模型从对话里抽取的(只是有 schema 与 ref 校验),叫 "Authoritative" 比研究侧(纯代码计数)名不副实。拆分的实质收益是"有界 + 可替换 + 校验",这不一定需要两条记录、两套失效状态机——先在现有 `RollingSummaryState` 内部做"精确区(有界、替换语义)/叙事区(有损)"的分区加校验,成本低得多,效果等价。

4. **一处文档漂移**:`docs/architecture/agent-v2.md` 说研究模型"全部收敛到 flash",但 `models.ts` 现状 researcher 是 PRO 档(2026-08-03 撤销了降档)——这直接影响本方案的成本测算,建议同步。

## 结论

方案的原则层(4.1~4.4、10.14 的边界表)是对的,值得留;实施层建议收敛为:

- **阶段一**(遥测 + contextText 补洞)→ **阶段二**(滚动摘要修缮:trimState 补全上界、60 条盲区、删除口径、token 分页)照做;
- **阶段三**降级为"遥测驱动、图纸备用";
- **Working Note** 移出范围;
- **阶段四**缩减为纯断言。

五种机制作为词汇表保留,作为待建清单只剩两项——这样这份方案从"建一套体系"变成"修两条链",和它自己 10.11 节"避免为尚未出现的遗忘问题增加模型调用"的审慎精神才真正一致。

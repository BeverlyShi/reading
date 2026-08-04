# 评审:Agent V2 长上下文连续性方案

> 评审对象:`docs/agent-v2-compaction-design.md`(2026-08-03 讨论稿)
> 评审日期:2026-08-04
> 评审方式:两个代码调查 agent 分别核对研究环与会话链路现状,评审人基于事实独立判断
> 核心问题:五种机制(Transcript / Compaction / Working Note / Authoritative State / Handoff)是否有必要并存
>
> 2026-08-04 二次补充:并入独立代码巡检新发现——5.2 第 4 问题(长会话必然性误判 stale 与记忆丢失)、P0-2 验收项扩充、第四节第 5 条(研究环外围小问题四则)。同日另一会话并入第六节(transcript/evidence/attempt 六论断复核)。
>
> 2026-08-04 三次核实:三个代码调查 agent 对本文全部可核实论断逐条复核——**全部属实、无一已被修复**;修正四处定性/成本判断并补充新发现的相邻问题(第七节),文末新增实施计划(第八节)。**第八节的修复排序取代 6.2 与 5.4 的实施切分**(理由见 7.1)。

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

### 4. 研究侧的正确定位:预算治理优先,projection 带重启条件封存

把上面三点收拢成一条完整的决策链:

**(a) 分歧不在机制设计,在承诺级别。** 方案 10.7 名义上也是"接近预算才切换",但它把 projection 列为阶段三的确定交付物——机制先建好等着被触发。正确的定位是把它从"承诺要建"降为"数据说了算再建",否则执行时会照着阶段三直接开工。

**(b) 修预算统计直接消解 compaction 的"保命"理由。** compaction 只有两个可能的存在理由:保命(prompt 撑爆窗口、任务失败)和省钱。当前最坏 ~25 万字符的尾部风险,一多半是 contextText 记账漏洞制造的;把它计入单轮预算后,最坏情况回落到约 8 万字符以内,离窗口上限有充足余量,"保命"理由基本消失。"省钱"理由又被前缀缓存削弱(缓存命中约一折计费,全量回灌的边际成本 = 新尾部全价 + 旧前缀一折)。两个理由都站不住,机制自然不该现在建。

**(c) 尾部兜底复用现成机制,不需要 projection。** 研究环已有 forced_closure(预算耗尽时基于已有证据强制收口作答)。最便宜的兜底是:调用前加"渲染后 token 超安全线 → 触发提前收口"的断言,复用现有收口语义——极端任务提前交卷,而不是压缩续跑。代价(极端长任务答案质量打折)恰好是遥测要回答的问题:因上下文超限提前收口的占比接近零,projection 就永远不用建;占比可观再立项,且那时有真实样本可评测。

**(d) 给 projection 设明确的重启条件,"不做"要有出口。** 建议写死:遥测显示研究 prompt P95 超过窗口安全线的 X%、或因上下文超限提前收口的任务占比超过 Y%、或产品把 maxTurns 从 8 上调(全量回灌的账要重算)——满足任一条件才重开立项,否则图纸封存。避免"备用策略"变成永远挂着的技术债讨论。

**四步固化:修账 → 断言兜底(复用收口)→ 遥测 → 带重启条件封存 projection。**

## 四、其他核对与修正

1. **"固定 20 条或 60 条"的表述不准确**:Probe 实际窗口是 min(20 条, ~2000 token) 两级裁剪(`conversationStore.ts:88-91` 默认 limit=20 + `trimRecentTurns` 按 `TOKEN_BUDGET.recentMax=2000` 裁剪),60 是摘要维护路径的加载窗口(`summary/maintenance.ts:42` `MAINTENANCE_LOAD_LIMIT`)。但方案指出的问题方向没错——那个 60 条窗口有真实缺陷:`coveredThroughMessageId` 滑出窗口后 stale 判定恒为 false(`maintenance.ts:106-110`),老会话编辑早期消息将无法通过 hash 路径发现。阶段二的"stale 全量重建状态机"应把这个盲区列为验收项。**(2026-08-04 补充:这只是 60 条窗口缺陷的一半——漏报侧。更严重的误报侧见 5.2 问题 4:窗口滑动导致长会话必然性误判 stale、每轮全量重建并永久丢弃累积记忆。)**

2. **方案漏了一个相邻的正确性/隐私问题**:UI 的"删除对话"只清 V1 表(`aiChatStore.clearConversation` 只删 `ai_conversations`),`agent_messages` 和滚动摘要原样保留,用户以为删掉的记忆下一轮照常注入 Probe;而真正会连带清理的 `conversationStore.deleteConversation` 在生产代码里无调用方。这与方案 7.3"快照失效"同属一个主题,建议并入阶段二。

3. **10.4 的拆分可以更省**:会话侧的 constraints/referents 终究也是模型从对话里抽取的(只是有 schema 与 ref 校验),叫 "Authoritative" 比研究侧(纯代码计数)名不副实。拆分的实质收益是"有界 + 可替换 + 校验",这不一定需要两条记录、两套失效状态机——先在现有 `RollingSummaryState` 内部做"精确区(有界、替换语义)/叙事区(有损)"的分区加校验,成本低得多,效果等价。

4. **一处文档漂移**:`docs/architecture/agent-v2.md` 说研究模型"全部收敛到 flash",但 `models.ts` 现状 researcher 是 PRO 档(2026-08-03 撤销了降档)——这直接影响本方案的成本测算,建议同步。

5. **(2026-08-04 补充)研究环/作答环外围小问题四则**——与长上下文主题无直接关系,但同一轮代码巡检发现,记录在此避免丢失(另注:`agent-v2.md` 状态机图的 repair 额度漂移已由 P2-8 文档纠偏修正,不再列入):

   - **`DEFAULT_RESEARCH_BUDGET.timeMs = 120_000` 是死常量且语义矛盾**(`research/limits.ts:22`):注释自称"整轮研究的墙钟上限",但 v2 实际生效的墙钟是 `loopGuard.ts` 的 `maxElapsedMs = 180_000`,会话 `budgetLimits` 也只落 searchCalls/pageReads、不落 timeMs。两个"墙钟上限"数值还不一致(120s vs 180s)。建议删除或改注释指向 loopGuard。
   - **systemForcedSubmit 可能被自家闸门打回模型**(`research/loopDriver.ts:196-215`):系统代提交的引文依据取 `candidate.snippet.slice(0, 200)`,候选 snippet 归一化后不足 16 字符时会撞 `quote_too_short`(`quoteVerification.ts` `MIN_VERIFIABLE_QUOTE_CHARS`)→ gate mechanical_fail → 又去调 repair 模型,违背 P0-1"模型不配合就不再花模型调用"的升级初衷;`slice(0,200)` 还可能切断 UTF-16 代理对。建议拼装时过滤掉过短候选、按码点截断。
   - **`LoopGuardStats.lastTurnNewCandidates` 是死参数**(`loopDriver.ts:263/363` 认真维护并传入,`loopGuard.ts` `createLoopGuard` 完全不读,从持久化现算):且两套"新增候选"口径不一致——land 侧计数含复用旧候选,持久化侧只算新登记。建议删掉传参,免得后人以为它参与无进展判定。
   - **toolExecutor 并发上限按批内位置判定**(`toolExecutor.ts:620/663` `i >= MAX_BATCH_CONCURRENCY`):一批调用里前面的即便全被闸门拒绝或是终态重放,也占用"并发"名额,第 4 个必吃 `concurrency_limit`——拒的是"位置"不是"实际并发"。影响轻微(模型下一轮可重发),但语义与拒绝文案("本轮并发检索数量已达上限")不符。

## 五、附:现有滚动摘要(会话 compaction)实现的专项评审

补充调查了滚动摘要的完整运行逻辑(`summary/summarizer.ts`、`summary/patch.ts`、`summary/maintenance.ts`),这是方案阶段二要修缮的对象,值得单独评审。

### 5.1 实际运行逻辑

- **触发**:assistant 轮成功落库后异步检查,最近消息(维护路径加载 60 条)逐字估算超过 **2400 token** 才动手;
- **切分**:从最新往回按 **2000 token** 划出逐字保留窗口,装不下的旧段被"挤出"(evicted);
- **模型调用**(deepseek-v4-flash,temperature=0,JSON mode,无 system prompt):输入 = 旧 state JSON + **仅新挤出段的完整原文**(增量,已覆盖段不重复喂);输出 = 一个 `SummaryPatch`(setActiveGoal 替换 / addConstraints+supersede / upsertReferents / addCorrections 等);
- **合并**:代码接管 version/sourceHash/status;referents 的目标 id 做真值校验,编造的整条拒收;state 超 1000 token 软预算时部分裁剪;
- **失效**:已覆盖消息被编辑 → 写侧置 stale + hash 兜底;stale 期间不注入,优先全量重建;摘要失败只降级为"只用近期原文",不阻塞主链路。

### 5.2 评审:七分对、三分险

**值得保留的**:结构化 state + 增量 patch(优于业界常见的"叙事摘要递归改写",信息不会逐轮失真);增量喂料的成本模型;代码接管元数据;故障降级不阻塞。分层思想和失效状态机不需要推翻。

**四个真问题(互相放大)**:

1. **Prompt 没有给输出 schema**。prompt 只说"输出严格 JSON 的 SummaryPatch",但十几个字段名和嵌套结构没写进 prompt,flash 模型靠猜命中 `addConstraints`/`upsertOpenThreads` 这类精确字段名;而下游校验只查"数组必须是数组",元素内部零校验——**字段名猜错就静默丢失,丢了也不知道**。prompt 里"旧回答摘要及其 E/W ID"这类未定义的内部术语模型也不可能可靠理解。
2. **覆盖游标交给模型输出,代码原样采信**。`coveredThroughMessageId` 是失效检测与增量切分的锚点,代码明知正确值却让模型"抄一遍"。抄错成段内其他 id → 误判 stale、白做一次全量重建(自愈但浪费);输出不存在的 id → stale 检测永久失灵,且覆盖段与保留窗口之间出现**缺口或重叠**——方案 10.2/10.3 对此的批评成立,应列为修缮最高优先级(修法一行:游标由代码取值,忽略模型输出)。
3. **入口不设防、中间不验货、出口不兜底**。挤出段原文逐字喂入且无截断(一篇粘贴长文即可让摘要调用自身 prompt 爆掉);constraints/priorAnswers 的来源 id 不做真值校验(只有 referents 校验);state 超限只裁三类字段,corrections 不去重、永不裁。
4. **(2026-08-04 补充)长会话下窗口滑动导致必然性误判 stale → 每轮 prev=null 全量重建 → 累积记忆永久丢失**。这不需要模型犯任何错,是确定性发生的系统性路径:
   - 增量更新时 `sourceHash` 对**当时全部 olderTurns**(60 条加载窗口内被挤出保留窗的旧段)计算(`updateRollingSummary` 的 `coveredTurns: olderTurns`);
   - 会话每轮问答增长 2 条消息;总数超过 `MAINTENANCE_LOAD_LIMIT=60` 后,已覆盖段的最旧消息滑出加载窗口,而 `coveredThroughMessageId` 仍在窗口内;
   - 此时 `coveredSegment = olderTurns.slice(0, idx+1)` 只是当年 hash 覆盖集的**真子集**,hash 必然对不上 → `isSummaryStale` 误判 stale(`maintenance.ts:112`);
   - 走 `rebuildRollingSummary(prev: null)`(`summarizer.ts:125-138`)——**丢弃全部累积 state,只基于窗口内 ~40 条重建**;且窗口每轮都在滑,**此后每次维护都重演一次**。

   净效果:约 30 轮问答之后,"长会话记忆"事实上已坏——每轮多付一次全量重建模型调用,早期会话级约束/决定/纠正(`deriveSessionConstraints` 的数据源)无声蒸发,且**不自愈**(rebuild 是 prev=null,丢的东西回不来)。`maintenance.ts:106-110` 只处理了游标**整个滑出**窗口的分支(idx<0,即第四节第 1 条的漏报盲区),恰恰漏掉"部分滑出、边界还在"这个长会话**常态路径**。P0-2 的链式 hash 恰好能顺带修掉它(失效检测不再回读历史窗口),但必须把这个失败模式写进验收项,否则修缮可能只对着"漏报"验收而放过"误报"。另外"rebuild 以 prev=null 起步"本身也应单列修缮——即便未来真需要重建,也不该把窗口外已归纳的状态直接扔掉。

**一处语义别扭**:`upsertOpenThreads` 按 text 全文匹配做 upsert,模型两次措辞稍有不同就匹配不上,产生重复线程;自然语言全文不适合当主键。

### 5.3 修缮清单(全部落在阶段二范围内,无需新机制)

- prompt 内联完整 SummaryPatch schema,或改用 structured output 强约束;
- `coveredThroughMessageId` 收回代码计算;
- 补 patch 元素级校验 + 挤出段输入截断;
- corrections 去重加上限;openThreads 匹配键改为稳定 id 或放弃 upsert 语义。

再次印证总体结论:这套架构缺的是**工程严谨性**,不是**新的抽象层**。

### 5.4 工程优化清单(按优先级)

#### P0:正确性修复

1. **覆盖游标收回代码**(约一行改动):`applySummaryPatch` 不再采信模型输出的 `coveredThroughMessageId`,由维护流程直接传入挤出段末条 id;`summarizerVersion` 同理。模型的这两个字段降级为"仅校验、不采信"(不一致时打点,作为摘要器质量信号)。验收:任意多次 compaction 后"覆盖段 + 保留窗口"对全量消息**无缺口、无重叠**(即方案 10.3 不变量)。
2. **stale 检测摆脱 60 条窗口**:hash 改为**链式**——每次增量更新 `newHash = hash(prevHash + 本次挤出段)`,失效检测不再需要回读历史,60 条窗口盲区自然消失;"编辑消息写侧置 stale"通道保留为主路径。验收:老会话(>60 条)编辑早期消息 → stale → 停止注入 → 重建后恢复。**(2026-08-04 补充验收项,对应 5.2 问题 4 的误报侧:① >60 条的正常长会话、无任何编辑,连续多轮维护结果恒为 `updated` 而非 `rebuilt`,早期写入的会话级 constraints 在 state 中持续存在;② 即便未来触发合法重建,重建也不得以 prev=null 起步丢弃窗口外已归纳状态——重建范围之外的既有 state 需保留或显式迁移。)**
3. **删除口径统一**(接线问题):UI"删除对话"改为调用已存在但无调用方的 `deleteConversation`(连带删 `agent_messages` + 滚动摘要)。验收:删除后重新提问,Probe 的 memory 块为空。

#### P1:质量下限修复

4. **输出结构强约束**:prompt 内联完整 SummaryPatch schema + few-shot 示例;落库前做**元素级校验**,非法元素单条丢弃并计数(不再静默吞);清理 "E/W ID" 等未定义术语。
5. **引用真值校验推广到全部字段**:现有 validator 复用到 `addConstraints[].sourceMessageId`、`addPriorAnswers[].messageRef`、`addCorrections[].supersededRef`。
6. **输入侧截断**:挤出段单条消息超 ~800 token 用现成 `clampText` 截断;整段超预算分批增量。防止粘贴长文炸掉摘要调用本身。

#### P2:增长兜底与匹配键

7. **trimState 补全上界**:corrections 去重(键 `sourceMessageId + supersededRef`)+ 保留最近 N 条;referents 加数量上限 + 按 `lastMentionMessageId` LRU 淘汰(与方案 10.4 一致);decisions/userProvidedContext 加上限;最后加**硬兜底**——裁完仍超 1000 token 继续从最旧裁,绝不超限落库。
8. **openThreads 匹配键**:改为模型输出 `resolveThreadSourceIds`(引用 `sourceMessageId`),文本匹配降级为兜底。自然语言全文不再当主键。
9. **观测**(并入方案阶段一):摘要调用记输入/输出 token、耗时、patch 各字段命中数、元素拒收数、rebuilt/updated/skipped/failed 计数。

#### 实施切分

两个 PR 走 `/ship`:**PR1 = P0 三项 + 不变量测试**(纯正确性,风险低收益确定);**PR2 = P1/P2 + 遥测**。所有验收项均可落成 vitest 单测(摘要模型用桩,现有测试已有此模式),worktree 内 `pnpm test` 即等价 CI 预检。全部改动不需要新表、新机制或数据迁移——是对 `summary/` 三个文件加持久层一处接线的修缮。

## 六、附:transcript/evidence/attempt 开发审查六论断的复核

开发人员对研究环 transcript/evidence/attempt 代码提出六条缺陷论断,逐一对代码复核后:**六条全部属实**,其中两条的机理描述与建议修法需要修正,复核另挖出两个连带问题。

### 6.1 逐条判定

**#1 候选跨 attempt 复用 + 崩溃重放丢候选 —— 属实,修法可行,损害定性需修改**

- 事实链成立:candidate 表只有单个 `action_id`(无关联表);复用路径有**两条**(跨轮复用 + 同轮两个调用命中同一 chunk);attempt settle 与 transcript 落库之间是真实的秒级崩溃窗口。
- **定性修正**:不是"transcript 前缀漂移"——该窗口的定义就是 tool_result 尚未写入,前缀稳定性不破。真正损害是**重放写出的 tool_result 候选整体丢失**,模型看不到那批 `src_N`,后续引用/晋升缺料。
- **修法确认**:`candidateByResultId(sessionId, resultId)` 已存在且已注入依赖,在终态重放里按 raw_result 顺序重建即可,顺序/notice/contextText 均可同源复原,无 schema 变更;"直接用 raw_result 渲染"的捷径不存在(raw_result 无 alias)。
- **补充两个部分重放漂移源**(修完 #1 仍在):`enforceTurnBudget` 按整批 snippet 总长裁剪,恢复时批次变小、裁剪结果不同;同轮"短书全文只附一次"的去重状态每次执行新建,部分重放时落到另一个调用头上。应记入同一 issue。

**#2 32 位 FNV 当全局主键 —— 属实,但修法需重排:复合主键优于换哈希,只加读侧校验堵不住**

- 事实无误:三个 id 均为 32 位 FNV(输入含 sessionId,碰撞为纯生日问题);`attemptById/settleAttempt/candidatesByAction/candidateByRef/evidenceByCandidateRef` 均无 session 谓词;candidate 行累积最快,本地库 10 万量级时碰撞概率达数十个百分点。
- **修正一:碰撞第一现场在写入层**。`insertAttempt` 的 `ON CONFLICT DO NOTHING` 静默丢弃新行,调用方不检查返回值照样推进,随后 `settleAttempt`(无 session 约束)**改写另一个会话的行**。只加读侧 scope 校验,只是把"读到别人的"变成"读不到自己的",写污染照旧。
- **修正二:换 128 位摘要有升级兼容代价**。恢复逻辑靠重算 actionId 比对老库,换算法后已完成 attempt 被误判重试(重复检索、重复扣预算),老会话 repair 长出重复 evidence 行。**复合主键 `(research_session_id, action_id)` 不改哈希输入,幂等恢复不受影响**,是更优解;代价为 SQLite table-rebuild 迁移(candidate 的 FK 一并重建)。
- 修法优先序:复合主键 + 全部读写加 session 谓词 + insert 返回值检查(碰撞抛错);128 位哈希降为可选。零迁移止血版:返回值检查 + 查询加谓词,把静默串号变成显式报错。

**#3 contextText 不计入单轮预算 —— 属实,两个修法方向采纳其一、否决其一**

在 `enforceTurnBudget` 里计入 contextText 无时序障碍(预算执行时它已在 result 上),超限时**优先整体丢弃/收缩 contextText**(展示层、非引用锚点),再退回裁 snippet。**不建议"渲染后统一截断"**:渲染产物是行式结构,尾部硬截会切掉 `budgetRemaining` 行和正文半句,且威胁"确定性渲染"这条前缀稳定性约束。

**#4 loadTranscript 只 parse 不校验 —— 属实,后果定性下调(P2→P3)**

`assertTranscriptEntry` 存在且全仓零调用属实;但坏行的实际后果是恢复**立刻抛错失败**(`NaN !== NaN` 使过滤恒空,报错文案误导),不是静默算错;且坏行只能来自外部改库/迁移事故。修复照做:读取后逐条 assert,坏行记日志 fail closed。

**#5 同轮 toolUseId 不校验唯一 —— 属实,后果比原审查更多两项**

除恢复误判外:重复 toolUseId 的两条调用 ordinal 不同 → 两个 actionId → **两次真实扣预算**;transcript 会发出两条相同 `tool_call_id` 的 tool 消息,对 OpenAI 兼容协议非法。修法:断言处加 Set 大小比对。

**#6 insertEvidenceV2 返回值语义假 —— 属实,当前零影响**

改 `Promise<void>` + 修注释即可。注意其兄弟问题:`insertAttempt` 返回值语义正确却被 toolExecutor 忽略——这是 #2 写污染链条的一环,应并入 #2 修,不按 #6 的"不急"处理。

### 6.2 修复顺序(微调原排序,按止血快慢分三批)

1. **第一批(小改动、零迁移)**:#3 预算计入 contextText、#5 toolUseId 断言、#2 止血版(insert 返回值检查 + 查询加 session 谓词)、#4/#6 顺手;
2. **第二批**:#1 终态重放重建候选 + 组合测试(含两个部分重放漂移源);
3. **第三批(唯一需迁移)**:#2 完整版复合主键,单独成 PR,迁移脚本单独验证。

### 6.3 测试缺口确认

"复用与终态重放各有用例、无组合用例"属实:复用测试只断言 alias 一致,重放测试的 fixture 都是候选挂在本 attempt 名下,崩溃矩阵甚至刻意用两个不同 resultId 避开复用。补一条 `{ q1: [hit('c1')], q2: [hit('c1')] }` + settle 后不写 transcript 再重放的用例即可稳定复现 #1。

总体认同原审查结论:数据分层是对的,是候选复用关系、确定性 ID、最终文本预算三处不变量没守住——不是架构问题,是工程严谨性问题,与本评审对滚动摘要的结论同构。

## 七、三次核实(2026-08-04):修正与新发现

三个独立代码调查 agent 分别复核了第五节(滚动摘要 9 项)、第六节(研究环 6 论断)、第三/四节(外围问题与遥测现状)的全部论断:**逐条属实,无一已被代码修复**。遥测空白确认:`estimateTokens` 在 `research/` 目录零调用,组装侧对 prompt 总量零记录零断言;`withLlmTrace`/`traceAdapter` 基础设施完备,打点可直接复用不必新建。以下是需要修正的判断与新挖出的问题。

### 7.1 四处修正(不推翻结论,但影响实施)

1. **#1 与 #3 必须合并成一个改动**——两者都落在 `toolExecutor.ts` 的 `enforceTurnBudget` 及邻域(#3 要让它多算 contextText,#1 要让它对「恢复时批次变小」稳定),6.2 把它们排进两个批次会互相推翻。这是第八节重排批次的直接原因。
2. **#2 完整版成本被低估**:`agent_search_candidates.action_id` 是单列 FK 指向 `agent_search_attempts(action_id)`;attempts 改复合主键后 SQLite 要求 FK 父列必须是 PK 或 UNIQUE,**candidates 表必须连带重建**(含 `UNIQUE(research_session_id, alias_ordinal)`、sessions FK、v57 后 ALTER 加的 `origin` 列)。当前 DB 版本 64,新迁移落 v65,范式可仿 `v36_v50.ts:433-438` 的整表重建。止血版没有这个包袱——「止血先行、完整版单独 PR」的理由更重了。
3. **P1-4(5.2 问题 1)的后果定性反了**:非法 patch 元素不是「静默丢失」而是**静默写入**——`patch.ts:119-162` 把元素原样 push 进 state 落库(仅 referents 有拒绝路径),缺字段/非法值会污染 state 并流入 `deriveSessionConstraints`。修法不变,但校验方向是「拒收防污染」而非「防丢失」。
4. **#4 的定性是两半**:JSON 解不开的坏行被 `safeParse` **静默丢弃**——丢 assistant 行才在 `registryRecovery.ts:75` 下游抛错;丢 tool_result 行则静默重跑该调用;**能 parse 但形状错的行完全无人拦截**,直接流进 `assembleMessages` 拼出畸形消息。优先级维持 P3,修法须覆盖三种情况。

### 7.2 核实新挖出的相邻问题

滚动摘要侧(已并入第八节对应批次):

- **`status='stale'` 标记在维护路径是死代码**:`conversationStore.ts:61-68` 编辑消息时写 stale,但 `runMaintenance` 只用 hash 判据从不读它;该标记只让注入侧停用摘要,状态可能永久卡死。这恰是 P0-2a 漏报的现成补救通道,链式 hash 修复时应一并接上。→ 并入 A1
- **`markSummaryFailed` 用 UPDATE,新会话首次失败是空操作**(`summaryStore.ts:128-131`),连续失败无持久化痕迹。→ 并入 A3
- **P0-2a 的 `idx<0` 分支会重复摘要**:已覆盖消息连同 prev 再喂一次模型,去重靠文本比对,喂大 P2-7 的无界增长。链式 hash 自然消解。→ A1 验收项
- 现有 `summaryMaintenance.test.ts:97` 的 stub 忽略 limit 参数,**60 条窗口场景零测试覆盖**——A1 须先修桩再写验收用例。
- 小项记录:`applySummaryPatch` 恒写 `status:'current'`(四态实际三态);维护 `inFlight` 持续 skipped 无观测信号;`buildPrompt` 未导出、真实生成路径(prompt 措辞/parseJsonLoose/chatComplete 参数)是测试盲区。

研究环侧:

- `insertAttempt` 返回值被 8 个调用点全部忽略(`toolExecutor.ts` 4 处 + `readPage.ts` 4 处)——#2 止血版的具体清单。
- contextText 实际比 6.1 #3 说的还能更高:预算是「加之前判」,最后一块可超出;短书全文分支(上限 6000 字符)完全不受预算门控。→ B1 修 #3 时一并收口。
- systemForcedSubmit 的同款码元截断在 `fallbackSummaryV2.ts:85` / `answer/limits.ts:26` 各有一份。→ C1 一并修。
- P0-3 补充:UI 侧键是 `conversationKey`(`book:xxx`),agent 侧是 `conversationId`,两者不同——接线前先确认映射。

## 结论

方案的原则层(4.1~4.4、10.14 的边界表)是对的,值得留;实施层建议收敛为:

- **阶段一**(遥测 + contextText 补洞)→ **阶段二**(滚动摘要修缮:trimState 补全上界、60 条盲区、删除口径、token 分页)照做;
- **阶段三**降级为"遥测驱动、图纸备用";
- **Working Note** 移出范围;
- **阶段四**缩减为纯断言。

五种机制作为词汇表保留,作为待建清单只剩两项——这样这份方案从"建一套体系"变成"修两条链",和它自己 10.11 节"避免为尚未出现的遗忘问题增加模型调用"的审慎精神才真正一致。

## 八、实施计划(先做什么、后做什么、哪些并行)

> 本节取代 5.4 的"实施切分"与 6.2 的三批排序,依据是三次核实的文件重叠分析。

### 编排原则

- **会话摘要链(`summary/` + summaryStore)与研究环(`research/` + registry*Store)文件零重叠 → 两条主线完全并行**,各开 worktree(`pnpm dev:branch`),各自走 `/ship`。
- 每条主线内部按文件重叠串行:`patch.ts` 被 5 项修复共享、`toolExecutor.ts` 被 #1/#2/#3 共享,是各自主线的串行点。
- 全部改动可落 vitest 单测(摘要模型已有打桩模式),worktree 内 `pnpm test` ≈ CI 预检。迁移类改动(B3)单独成 PR,最后做。

### 第一波(三个 PR 并行,全是确定性正确性缺陷,立即开工)

**PR-A1|摘要 P0 核心**(`maintenance.ts` / `summarizer.ts` / `patch.ts`;P0-1 与 P0-2 两侧共享同一个 `idx` 分支和 sourceHash 口径,不可拆):

- P0-1 覆盖游标收回代码:`applySummaryPatch` 不采信模型的 `coveredThroughMessageId`(`patch.ts:173`),由维护流程传入挤出段末条 id(`maintenance.ts:104` 已算好);模型字段降级为仅校验打点。
- P0-2 hash 改链式(`newHash = hash(prevHash + 本次挤出段)`),同时消掉漏报(2a)与误报(2b);「编辑消息写侧置 stale」接为主通道(顺手救活 7.2 的 stale 死代码)。
- rebuild 不再以 `prev=null` 起步丢弃窗口外已归纳状态。
- 验收:① 任意多次 compaction 后「覆盖段+保留窗口」无缺口无重叠;② >60 条正常长会话、无编辑,连续维护恒为 `updated` 而非 `rebuilt`,早期 constraints 持续存在;③ 老会话编辑早期消息 → stale → 停注入 → 重建恢复;④ `idx<0` 不再重复喂已覆盖段。先修 `summaryMaintenance.test.ts` 忽略 limit 的桩。

**PR-B1|研究环止血批**(核心是 `toolExecutor.ts`,#1+#3 同函数必须同 PR;#4/#5/#6 顺手):

- #3 `enforceTurnBudget` 计入 contextText,超限先弃/缩 contextText 再裁 snippet;短书全文分支与「加之前判」的超额一并收口。
- #1 `buildTerminalReplayResult` 改用 `candidateByResultId`(已注入,零依赖变更)按 raw_result 顺序重建候选;两个部分重放漂移源(整批裁剪、同轮全文去重状态)同 PR 处理。
- #5 `validation.ts:565` 附近加 toolUseId Set 唯一断言;#4 `loadTranscript` 逐条 `assertTranscriptEntry`,坏行记日志 fail closed(覆盖 7.1 第 4 条的三种情况);#6 `insertEvidenceV2` 改 `Promise<void>`。
- 测试:`toolExecutor.test.ts` 补「复用+终态重放」组合用例(沿用 :369 的复用 setup 跑两次 executeSearchTurn);`crashMatrix.test.ts` 矩阵 2 变体(两条同 resultId)。

**PR-A2|删除口径统一(P0-3)**(独立文件:`useChatPanel.ts` / `aiChatStore.ts` / `conversationStore.ts`,与 A1/B1 零重叠):

- UI「删除对话」接通 `conversationStore.deleteConversation`(现零调用方),连删 `agent_messages` + 滚动摘要;先确认 conversationKey↔conversationId 映射。
- 验收:删除后重新提问,Probe 的 memory 块为空。

### 第二波(第一波各自合入后接续,仍并行)

**PR-A3|摘要 P1/P2 + 遥测**(主战场 `patch.ts`,须在 A1 后):P1-4 prompt 内联 schema(导出 `buildPrompt` 补测试)+ 元素级校验拒收并计数;P1-5 ref 真值校验推广到全部字段;P1-6 挤出段截断分批;P2-7 trimState 补全上界 + 硬兜底;P2-8 openThreads 稳定 id;`markSummaryFailed` 改 UPSERT;摘要遥测(patch 字段命中数、元素拒收数、rebuilt/updated/skipped/failed 计数)接入现有 `traceAdapter`。

**PR-B2|#2 止血版**(横切面大,单独 PR 免淹没 B1 的 diff):五个查询加 `research_session_id` 谓词(`candidateByResultId/candidateByAlias` 已有,照抄),掀动 `loopTypes.ts` + `appEntryV2Assembly.ts` + 5 个测试桩;`insertAttempt` 8 个调用点检查返回值,冲突抛错——静默串号变显式报错。

**PR-C1|外围小件 + 阶段一遥测**(小文件散点,可与第二波并行):`assembleMessages` 组装后 prompt 总量打点(复用 `estimateTokens`,补 `estimateMessagesTokens`;不动 `loopMessages` 输出文本,别碰前缀稳定性用例),Probe 侧同样打点;删除死常量 `timeMs`(修 `loopGuard.ts:35` 过时注释);systemForcedSubmit 过滤 <16 字符候选 + 按码点截断(连带 `fallbackSummaryV2.ts:85` / `answer/limits.ts:26`);删除 `lastTurnNewCandidates` 死参数;`agent-v2.md` 模型档位纠偏(researcher/answerReviewer 实为 PRO);并发按位置判定(D)影响轻微,时间紧可砍。

### 第三波(数据驱动 / 可选,不承诺)

- **PR-B3|#2 完整版复合主键**:v65 迁移,attempts 复合 PK + candidates 表连带重建(7.1 第 2 条)。止血版已把静默串号变成显式报错——等真实报错出现再决定是否做。
- **context overflow 提前收口维度**:forced_closure 闭环已存在可复用,但 `assembleMessages` 在 guard 之后的幂等闭包内,需前移且掀动 `loopTypes` 接口——**等 C1 遥测跑出真实分布再决定**。
- **研究侧 projection(阶段三)**:封存,重启条件按 3.4(d) 写死。**Working Note**:不做。

### 依赖与并行总览

```
第一波:  PR-A1 (摘要P0)   ∥   PR-B1 (#1+#3+#5+#4+#6)   ∥   PR-A2 (删除口径)
              ↓                      ↓
第二波:  PR-A3 (P1/P2+遥测) ∥   PR-B2 (#2止血)          ∥   PR-C1 (外围+遥测)
                                     ↓
第三波:  PR-B3 (#2迁移,可选)    [overflow 收口 / projection —— 遥测数据说了算]
```

每个 PR 独立 worktree、独立 `/ship`、CI 绿了才合。第一波三个 PR 修的全是确定性缺陷——长会话约 30 轮后记忆必坏(P0-2b)、崩溃重放丢候选(#1)、单轮预算 4 倍记账漏洞(#3)、删除对话隐私失效(P0-3)——收益最确定。

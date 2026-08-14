# Agent V2 上下文架构方案

> 状态：设计方案（2026-08-12 评审修订版），尚未实施
> 修订说明：经架构评审收敛范围——多 Session 必做；Session Archive 与 User Memory 缓做（架构留插槽）；
> 先落代码，Session UI 后接。新增 Tool Trace 缓存与 Provider 流水线设计。

## 1. 目标与本期范围

把上下文从"不断增长的 messages 数组"改为可解释、可裁剪、可测试的编译结果，并且**可拓展**：
未来新增或修改任何一种上下文来源，都只动一个模块，不动主循环。

### 本期做

- 每个 Session 拥有独立对话历史与 rolling summary/c（多 Session 数据层；UI 后接）。
- 摘要条目携带稳定 scope（topicId/bookId），按本轮范围投影注入。
- Task Scope 解析独立成步：模型建议、代码验真，明确提及压过当前环境。
- 检索工具受本轮 scope 沙箱约束（运行时强制，非 prompt 约束）。
- 工具结果压缩：旧轮次换回执（receipt），原文进 Tool Trace 缓存可回读。
- 唯一组装入口 Context Compiler（Provider 流水线）+ 每轮 Context Manifest。

### 缓做（架构留插槽，产品痛点证实后再排期）

| 缓做项 | 缓做原因 | 启动前提 |
|---|---|---|
| Session Archive（跨 Session 检索） | 同话题追问自然发生在同一 Session 内，跨 Session 找旧答案是低频需求 | 用户确实出现"找不回以前聊过的东西"的痛点 |
| User Memory（长期用户记忆） | 没有可见可管理的界面，长期记忆无法被信任 | 先设计"可查看、可编辑、可删除"的记忆管理 UI |

做多 Session 的产品理由：单个对话的上下文有限，聊多了用户只能删历史；应该让用户换一个
Session 继续聊，旧 Session 保留且随时可回。

类比：system prompt 是员工手册，Session summary 是会议纪要，Task 是当前议题，工具结果是桌面材料，
Evidence Ledger 是档案柜，Tool Trace 缓存是碎纸篓旁的暂存筐；Context Compiler 决定每轮哪些材料摆上桌。

## 2. 核心概念

| 概念 | 作用域（寿命） | 内容 |
|---|---|---|
| Current Session | 单 Session | 完整 Conversation Log、scoped rolling summary、近期原文 |
| Frozen Task / Scope | 单次提问（一轮） | 当前问题、冻结环境、taskScope 解析结果、检索沙箱 |
| Working Memory | 单次 Agent Loop | tool calls、tool results 原文与压缩回执 |
| Evidence Ledger | 永久（引文档案） | 被答案引用的证据：逐字引文、来源、ev_N 别名，可追溯 |
| Tool Trace 缓存 | 暂存（任务级） | 全量工具原始结果，供压缩后回读；任务结束后按策略清理 |
| Session Archive（缓做） | 跨 Session 可检索 | 各 Session 摘要与日志的检索视图，不默认注入 |
| User Memory（缓做） | 跨 Session | 明确偏好、稳定用户事实；前提是可见可删的管理 UI |

三种寿命一句话：**对话记录活一个 Session（靠摘要延寿），工具过程活一次任务（靠回执瘦身），
用户问题活一轮（靠冻结保稳定）**。

Session 和 Topic 正交：Topic 是资料作用域，Session 是讨论线程；一个 Session 可讨论多个 Topic，
同一 Topic 也可出现在多个 Session。

## 3. 当前实现（2026-08-12 已核对代码）

当前只有写死的 `global:main`（`conversationKey.ts`），因此只有一份 rolling summary。每次 Agent
启动时依次注入：

```text
system（规则 + 日期 + 当前环境 + 最多 40 本书 + 工具，动态静态混在一起）
-> rolling summary（约 1000 token，条目无 scope）
-> 近期原文（约 2000 token；不足时退化为上一轮问答对，1200/400 字符截断）
-> 当前问题（末尾 user）
```

Agent Loop 内 tool call / tool result 逐轮原样累积，无任何压缩，仅有重复调用去重护栏；
硬限为 8 轮 / 12 次搜索 / 6 次读页 / 单题 20 万 token 封顶。工具过程不进对话记录，任务结束后
只保存正式 user/assistant 消息。

### 已具备的地基（本方案在其上扩展，不推倒）

- **FrozenTaskPacket**：冻结环境已存在（`contextAssembly.ts`），"这本书"跨环境串味问题已修。
- **工具沙箱雏形**：`toolRuntime.ts` 已有 bookId 白名单校验；`webAllowed` 策略位已存在。
- **摘要管线**：SummaryPatch 已是"模型建议、代码验真"模式，条目带 source message ID。
- **Evidence Ledger**：引用即晋升已上线（`agent_evidence` 表），ev_N 别名确定性派发，
  支持按别名回读（`evidenceByCandidateRef` / `evidenceForSession`）。
- **向量基础设施**：embeddingService（bge-m3）已存在，可供将来 Archive 使用。

### 仍存在的问题

- 摘要没有稳定 Topic/Book scope，靠展示名判断相关性。
- 工具结果不压缩，长任务后半程带着全部原始结果跑。
- 动态环境和书单混在 system，污染稳定规则并破坏 prompt cache。
- 上下文组装散落在 agentDriver + agentAnswerActor 两处，无统一预算与可观测清单。
- 未被引用的工具结果无任何存档（引用即晋升的副作用），压缩机制缺前提。

## 4. 目标架构

```text
1. Current Session（多 Session，sessionId 复用 agent_conversations.id）
   ├── Conversation Log        完整消息，事实源，不全量注入
   ├── Scoped Rolling Summary  一 Session 一份，条目带范围标签（见 4.2）
   └── Recent Turns            近期原文，保留语气与局部语义

2. Frozen Task / Scope（每轮提问时冻结，见 4.3）
   ├── 当前问题（始终为末尾 user 消息）
   ├── 冻结环境（当前主题 / 当前书）
   ├── taskScope：topicIds / bookIds / mode（解析结果，非解析过程）
   └── RetrievalGrant 检索沙箱：allowedBookIds + webAllowed

3. Working Memory（单次 Agent Loop 内，见 4.5）
   ├── 最近 N 组 tool call / result 原文
   ├── 更早的组：Evidence Receipt（摘要 + 别名 + 可回读标记）
   └── read_evidence：按需从 Tool Trace 缓存捞回原文

4. 持久层（两个档案，各司其职，见 4.5）
   ├── Evidence Ledger    引文档案，语义不变：被引用内容永久落库、逐字验真
   └── Tool Trace 缓存    新增：全量工具原始结果按 toolCallId 落盘，短命暂存

5. Context Compiler（唯一组装入口：Provider 流水线，见 4.4）
   ├── SystemRulesProvider / RuntimeContextProvider
   ├── SessionSummaryProvider / RecentTurnsProvider / WorkingSetProvider
   ├── 预算裁剪（优先级表驱动）→ 渲染 → Manifest
   └── 预留插槽：SessionArchiveProvider / UserMemoryProvider（缓做）
```

### 数据分层原则

**数据库里只放原材料和索引，发给模型的每一份上下文都由 Compiler 当场从原材料现编。**

- 落库（关掉 app 也在）：Conversation Log（`agent_messages`）、Rolling Summary
  （`agent_rolling_summaries`）、Session 元数据（`agent_conversations`）、Evidence Ledger
  （`agent_evidence`）、Tool Trace 缓存（新表）。
- 现算（用完就扔）：Frozen Task、Working Memory 消息数组、编译出的 prompt 本身。
  Manifest 只记元数据（每段 token、来源 ID、选择/裁剪原因），不持久化完整 prompt。
- Rolling summary 是可由 Conversation Log 重建的派生数据，不是权威事实库；prompt 有疑问时
  拿 Manifest 对着原材料复现。不存在"既是派生物又当权威数据"的中间态。

### 4.1 Session 层

产品中的 Session 复用现有 `agent_conversations.id` 作为 `sessionId`，不再固定写死 `global:main`。
每个 Session 独立拥有：

- `agent_messages`
- `agent_rolling_summaries`（一 Session 一行）
- 当前 Session 的 Task 与恢复状态

现有 `global:main` 迁移为默认 Session，不丢历史。新建、切换、删除 Session 不改变 Topic 或书籍
数据。Session 切换后，模型只接收新 Session 的 summary 与 recent turns，互不串线。

本期**先做数据层与流水线贯通，UI 后接**：sessionId 从常量变为参数、全链路贯通并通过隔离验收后，
再做会话列表 / 新建 / 切换的界面。UI 只负责选择与创建 Session、显示本轮来源范围；不在
React/Zustand 中实现记忆筛选、scope 解析或 token 裁剪。

### 4.2 Scoped Rolling Summary

仍保持一 Session 一份结构化摘要，但条目携带稳定 scope，而不是靠展示名判断相关性：

```ts
interface MemoryScope {
  topicIds: string[];
  bookIds: string[];
}

interface ScopedSessionMemory {
  scope: MemoryScope;
  goals: MemoryFact[];
  decisions: MemoryFact[];
  priorAnswers: TrustedPriorAnswer[];
  openThreads: MemoryFact[];
  referents: MemoryReferent[];
}

interface SessionSummaryState {
  sessionContext: MemoryFact[];        // 会话全局桶
  sessionConstraints: ValidatedConstraint[];
  scopedMemories: ScopedSessionMemory[];
  corrections: MemoryCorrection[];
}
```

摘要更新器从本轮 Frozen Task 取得 scope，给新增条目打 `topicId/bookId`。模型只建议 SummaryPatch；
scope、可信度、source message ID 与最终合并仍由代码校验。`taskScope=[A,B]` 时注入 Session 全局项、
A 项和 B 项，不注入 C 的目标或临时指代。

#### 兜底四规则：错误只许朝"啰嗦"倒，不许朝"遗忘"倒

打错标签的代价不对称：多注入一条无关摘要最多啰嗦；少注入一条相关摘要是**静默失忆**，用户
无法察觉。因此：

1. **scope 是可选项，不是必填项。** 摘要更新器拿不准归属的条目一律进会话全局桶，每轮必注入。
2. **范围解析失败或歧义时降级为全量注入。** 退回今天的行为，绝不因"匹配不到"注入空集。
3. **写入时同时打 topicId 和 bookId，召回时任一命中即注入。** 书被移到别的主题后靠 bookId
   仍可召回；主题被删除后，读取时发现 topicId 已不存在，就把条目就地降级进全局桶，不删除。
4. **被 scope 过滤掉的条目记进 Manifest。** 打错标签从静默事故变成可排查日志；配合已有的
   corrections 机制，用户说"我们之前说过"时有修复通道。

### 4.3 Task Scope 解析与检索沙箱

```ts
interface TaskScope {
  topicIds: string[];
  bookIds: string[];
  mode: 'explicit' | 'current_environment' | 'library';
}

interface RetrievalGrant {
  allowedBookIds: string[];
  webAllowed: boolean;
}
```

指代有两种来源：**环境指代**（"这本书"= 眼前正在读的）与**对话指代**（"刚才那本""你前面提到
的那本"，答案在对话历史里）。区分两者本身需要理解语言，因此解析不是纯代码查表，而是提问后、
Agent Loop 前的**独立一步**，沿用"模型建议、代码验真"配方：

```text
Task Scope 解析（进主循环之前）
   ├── 输入：当前问题 + 冻结环境 + 摘要 referents + 近期对话
   ├── 模型：建议解析结果（"这本书" → book:X，附理由）
   ├── 代码：验真——ID 真实存在？在用户书架上？
   │         验真通过 → 写进 FrozenTask，本轮不再变
   ├── 歧义（"前面那两本"消解不唯一）→ 反问用户，不猜
   └── 没有任何范围指代 → 按产品策略放开全书架，
       不把当前页面误当硬沙箱
```

解析规则的优先级：

1. **明确提及永远压过当前环境。** 人在主题 C 的页面上问"主题 A 和 B 里怎么说的"，taskScope
   解析为 [A,B]，沙箱放开 A、B 成员书并集；环境 C 只是未被使用的默认值。
2. "这个主题 / 这本书"等环境指代使用发送时冻结的 environment。
3. 明确提到 A+B 时取成员书并集。
4. 无法唯一消解时先澄清，不猜。
5. 没有明确范围时允许全书架。

"冻结"冻的是**解析的结果**，不是解析的过程。`search_book` 在运行时校验 `allowedBookIds`
（现有白名单机制的延伸）；`webAllowed=false` 时模型看不到联网工具。沙箱约束能力，system prompt
只解释行为，不能代替权限检查。

### 4.4 Context Compiler：Provider 流水线

组装入口不是一个大函数，而是一条流水线 + 一组即插即用的上下文来源（Provider）：

```text
各 Provider 各自产出片段 → 统一预算裁剪 → 统一渲染成 messages → 顺手产出 Manifest
```

每个 Provider 实现同一个极小接口：输入 Frozen Task，输出若干上下文片段；每个片段自带
**内容、优先级、token 数、出处**四样东西。

```ts
interface ContextSection {
  id: string;                 // 片段标识（如 'summary:goal:g_12'）
  provider: string;           // 来源 Provider
  priority: number;           // 裁剪优先级（表驱动，见 §5）
  tokens: number;             // 估算 token
  content: SectionContent;    // 渲染前的结构化内容
  provenance: SectionSource;  // 来源 ID（message/summary/evidence id）
}

interface ContextProvider {
  id: string;
  collect(task: FrozenTask, deps: ProviderDeps): Promise<ContextSection[]>;
}

interface CompiledAgentContext {
  systemPrompt: string;
  messages: LlmMessage[];
  tools: object[];
  manifest: ContextManifest;
}
```

本期注册的 Provider 与固定组装顺序：

```text
1. SystemRulesProvider      稳定身份、行为、引用与安全规则（纯静态，缓存友好）
2. RuntimeContextProvider   日期、environment、taskScope、沙箱、可用书目
                            （从 system 模板移出，作为明确标注的数据消息）
3. SessionSummaryProvider   本 Session 摘要投影：全局桶 + scope 命中条目
                            （4.2 的兜底四规则封装在此 Provider 内部）
4. RecentTurnsProvider      本 Session 近期原文
5. 当前问题                 始终为最后一条 user
6. WorkingSetProvider       工具轮次 + 压缩回执（仅 Loop 后续轮；
                            4.5 的压缩逻辑封装在此 Provider 内部）
```

这个设计交付三样东西：

1. **拓展性是结构性的。** 将来做 Session Archive、User Memory，就是各写一个 Provider 注册进
   流水线，主循环与其他 Provider 一行不动；本期砍掉它们也不在架构上留疤。
2. **裁剪规则是一张表，不是散落的 if。** 片段自带优先级与 token 数，预算阶段只做一件事：
   按表从低到高砍。调整"谁先被牺牲"改表不改代码。
3. **Manifest 免费得到。** 片段本来就带出处和 token 数，Manifest 就是最终片段列表（含被裁剪
   与被 scope 过滤的条目）的序列化，不单独维护记账逻辑。

测试策略：每个 Provider 单测自己的选择逻辑；迁移期整条流水线与旧组装函数做**字节级等价对比**。

### 4.5 工具上下文压缩与双档案

#### 引文档案与全量缓存分离

两种数据的生命周期和承诺不同，**不把 Evidence Ledger 扩成全量缓存**：

| | Evidence Ledger（现有，语义不变） | Tool Trace 缓存（新增） |
|---|---|---|
| 定位 | 引文档案：答案的信用背书 | 草稿纸：压缩后可回读的暂存 |
| 收录 | 只收被答案引用的内容（引用即晋升） | 全量工具原始结果，按 toolCallId |
| 承诺 | 永久可追溯、逐字验真、ev_N 稳定 | 任务存续期内可回读 |
| 清理 | 不清理（随会话级联删除） | 双保险：保留期限 + 总量上限 |

量级估算：单题硬限 12 次搜索 + 6 次读页，每条结果数 KB，单题几十 KB——本地数据库无压力，
但仍设清理双保险以保持整洁。

缓存的硬性生命周期只有一次任务：

```text
任务进行中   receipt 的 read_evidence 指向缓存 → 必须在
任务结束时   Working Memory 连同 receipt 一起丢弃 → 缓存不再被任何东西引用
             被引用的内容已在定稿时晋升进台账（永久）
之后         缓存条目成为纯垃圾，按策略清理即可
```

#### 压缩机制

当下一轮预计输入超过阈值时压缩最旧工具交互：

```text
最近 3 组 tool call/result：保留原文（组数经评测调参）
更早的组：替换为 Evidence Receipt
完整原文：始终在 Tool Trace 缓存，可经 read_evidence 捞回
```

```ts
interface EvidenceReceipt {
  toolCallId: string;
  toolName: string;
  evidenceAliases: string[];
  resultSummary: string;
  unresolvedQuestions: string[];
  rehydratable: boolean;
}
```

约束：

- 压缩必须保持 assistant tool call 与 tool result 配对，不留孤立消息。
- 只压缩已落缓存、可按 toolCallId 恢复的结果；缓存写入失败的轮次不压缩。
- 触发依据使用下一轮预计 input tokens，不使用累计 usage；阈值与保留组数通过评测确定，
  不照搬其他模型的参数。

### 4.6 重复问题与旧答案复用

前面第 N 轮问过 A，现在又问 A——走摘要里的 priorAnswers，**由模型决定分岔，不做代码级
"相同问题命中缓存直接返回"**（判断"是不是同一个问题"是语言理解问题）：

```text
新问题 A′ 进来
   ├── Compiler 照常编译，摘要投影带 priorAnswers：
   │     "问题 A：结论……（来源 ev_3, ev_7）"
   ├── 模型看到问题答过、结论在场，分岔：
   │     ├── 问法相同、无新诉求 → 基于旧结论作答；
   │     │     引用从台账回读 ev_3/ev_7，不重新搜索
   │     ├── 用户想要更新（"再看看""有没有别的说法"）
   │     │     → 正常跑工具，旧结论作对照
   │     └── 问法相似但范围变了 → 旧结论参考，按新 scope 查
   └── 效果：省掉整轮重复检索，且答案与上次自洽
```

跨问题复用走摘要 + 台账；工具压缩（4.5）只服务同一任务内的 token 预算，不承担跨问题复用。
边界：priorAnswers 活在本 Session 摘要里，A 若是在另一个 Session 问的，本期接不上——那是
将来 SessionArchiveProvider 的职责（见 4.8）。

### 4.7 一个问题的完整生命周期

以"这本书当前的观点是什么"为例（此刻页面在读书 X），五段：**冻结 → 编译 → 循环 → 晋升 → 收尾**。

```text
0. 提问瞬间：冻结 Frozen Task（Agent Loop 之前）
   ├── Task Scope 解析（4.3）："这本书" → book:X（环境指代，模型建议 + 代码验真）
   ├── taskScope = { bookIds:[X], mode:'current_environment' }
   └── RetrievalGrant = { allowedBookIds:[X], webAllowed }

1. Context Compiler 编译第一轮请求（4.4）
   ├── System 规则 → Runtime Context → 本 Session 摘要投影
   │     （全局桶 + book:X 命中条目 + priorAnswers）
   ├── Recent Turns → 当前问题（末尾 user）
   └── 预算裁剪 → 渲染 → Manifest 记账

2. Agent Loop（可能多轮）
   ├── search_book(bookId:X, ...) → 运行时白名单校验 → 放行
   │     结果原文 → Working Memory + 全量落 Tool Trace 缓存
   ├── 轮次变多：旧组换 receipt，需要时 read_evidence 捞回
   ├── 护栏：去重、轮次/调用/token 硬限
   └── 证据足够 → 产出答案草稿

3. 答案定稿与证据晋升
   ├── 被引用的内容从缓存晋升进 Evidence Ledger（ev_N，逐字验真）
   └── 渲染给用户：正文 + src_N 引用标记

4. 任务收尾
   ├── user 问题 + assistant 答案写入本 Session 的 Conversation Log
   │     （工具过程不写入对话记录）
   ├── 摘要更新：模型建议 SummaryPatch（新条目打 scope: book:X）→ 代码验真合并
   ├── Tool Trace 缓存按策略过期清理（台账不动）
   └── Manifest 留档："这一轮上下文为什么长这样"可回查
```

指代消解发生在两处：环境指代在第 0 段冻结时解析；对话指代靠摘要 referents 在第 1 段随投影
进场。Agent Loop 内模型不做"这本书是哪本"的猜测。

### 4.8 缓做项的预留设计

**SessionArchiveProvider（跨 Session 检索）**：启动时第一版**只按 scope（topicId/bookId）匹配
候选 Session，不做语义检索**——本地应用会话总数有限，scope 匹配简单、可解释、够用；embedding
基础设施已在，效果不足再升级。检索先命中摘要，摘要不足再回读原文；结果必须保留 sessionId、
source message IDs 和 scope。不生成任何"全局会话摘要"。需要先回答的冷启动问题：迁移后默认
Session 是包含全部历史的巨型会话，历史是否按主题切分——不切则 Archive 前期形同虚设，切则
迁移复杂度陡增，启动 Archive 前必须给出明确答案。

**UserMemoryProvider（长期用户记忆）**：启动硬前提是**用户可见、可编辑、可删除的记忆管理 UI**
——没有它长期记忆无法被信任，宁可不做。有了 UI，写入判定可简化为"用户手动确认"，比模型
判定"明确表达"更简单可靠。只收明确偏好与稳定事实，不把 Session summary 自动提升为长期记忆；
主题讨论结论仍属对应 Session。

## 5. 上下文预算与优先级

裁剪优先级是一张表（数据），由预算阶段统一执行，从低到高砍：

| 优先级 | 内容 | 裁剪规则 |
|---|---|---|
| 最高 | System 与当前问题 | 不可裁剪 |
| ↑ | Runtime Context / taskScope / 沙箱 | 不可丢失，可缩短书目展示 |
| ↑ | 本 Session 的 validated constraints、全局桶、open threads | 优先保留 |
| ↑ | 与 taskScope 匹配的 priorAnswers 和近期原文 | 按预算截断 |
| ↓ | （缓做）命中的历史 Session 摘要 / 相关 User Memory | 插槽预留位置 |
| 最低 | 旧工具原文 | 最先压缩为 receipt |

初始参数沿用现状：summary 约 1000 token、recent turns 约 2000 token、书单上限 40 本；工具压缩
以"保留最近 3 组"作为实验组起点。所有参数通过阶段 0 的评测集调整，不拍脑袋。

## 6. 模块与文件规划

### 新建

| 文件 | 职责 |
|---|---|
| `context/contextCompiler.ts` | 流水线入口：collect → 预算 → 渲染 → Manifest |
| `context/providers/*.ts` | SystemRules / RuntimeContext / SessionSummary / RecentTurns / WorkingSet 各 Provider |
| `context/contextBudget.ts` | 优先级表、分区预算与 token 统计 |
| `context/taskScopeResolver.ts` | Task Scope 解析：模型建议 + 代码验真 |
| `agent/toolContextCompactor.ts` | 工具交互压缩与配对校验（WorkingSetProvider 内部使用） |
| `persistence/toolTraceStore.ts` | Tool Trace 缓存 CRUD 与清理（期限 + 总量双保险） |
| `protocol/contextCompiler.ts` | ContextSection、TaskScope、Manifest 协议 |

缓做项对应的 `sessionArchiveRetriever` / `userMemorySelector` / `longTermMemoryStore` 本期
**不建**，仅在 Provider 注册表与优先级表中留位。

### 修改

| 文件 | 改动 |
|---|---|
| `conversationKey.ts` / ChatPanel store | 从固定 `global:main` 改为用户选中的 sessionId |
| `agentAnswerActor.ts` | 只负责取数据并调用 Context Compiler |
| `agentDriver.ts` | 消费编译结果；每轮经 WorkingSetProvider 处理工具轮次 |
| `agentSystemPrompt.ts` | 仅保留稳定规则，动态运行数据移入 RuntimeContextProvider |
| `summary/*` | SummaryPatch 增加稳定 scope；继续模型建议 / 代码验真 |
| `agent/tools.ts` / `toolRuntime.ts` | 执行 RetrievalGrant（现有白名单延伸），新增 read_evidence |
| `db.ts` | 追加 Tool Trace 表与 Session 元数据迁移，不改历史迁移 |
| `docs/architecture/agent-v2.md` / `data-model.md` | 实现后同步当前架构与 schema |

## 7. 分阶段实施

1. **阶段 0 · 评测集**：把十题验收正式化为固定评测集（带标准答案），每阶段改完跑一遍。
   没有基线，"质量守恒"只是愿望。
2. **阶段 1 · Context Manifest**：记录当前每轮各类上下文的 token 与来源，不改变行为。
   验证：trace 可重建"为什
   么这段内容进入 prompt"。
4. **阶段 2 · Compiler 流水线化**：现有组装逻辑迁入 Provider 流水线，输出保持字节级等价。
   验证：prompt snapshot 与全量测试不变。
5. **阶段 3 · 多 Session 数据层**：sessionId 全链路贯通，`global:main` 迁移为默认 Session；
   UI 暂不动。验证：两个 Session 的消息、summary、恢复任务互不串线。
6. **阶段 4 · Scoped Summary**：摘要条目写稳定 Topic/Book ID，按 taskScope 投影，含兜底
   四规则与 taskScopeResolver。验证：只注入匹配 scope 的条目 + 全局桶；歧义先澄清；
   明确 A+B 时允许书集合等于 `books(A) ∪ books(B)`，C 返回 `scope_denied`。
7. **阶段 5 · 工具压缩**：Tool Trace 缓存先行（全量落盘），再 trace-only 模拟压缩，最后启用
   receipt 替换与 read_evidence。验证：引用正确率不下降，输入 token 与重复搜索率下降，
   无孤立 tool result。
8. **之后 · Session UI**：会话列表、新建、切换界面接入已验收的数据层。
9. **暂不排期**：Session Archive、User Memory——各自的启动前提见 4.8。

每阶段单独迁移、测试和提交，不一次性硬切上线。

## 8. 验收指标

- Session 隔离：A Session 的近期轮次与目标在 B Session 注入率为 0。
- Scope 准确：明确 A+B 时允许书集合等于 `books(A) ∪ books(B)`；歧义问题先澄清不猜。
- 摘要不失忆：scope 过滤只会少注入无关项，全局桶与降级规则保证相关项不静默丢失；
  被过滤条目 100% 记录在 Manifest。
- Context 可解释：每次模型请求有 section token、来源 IDs、scope、裁剪原因。
- 工具压缩：无孤立 tool result；所有被压缩结果可经 read_evidence 回读或明确标记不可压缩。
- 双档案分离:Evidence Ledger 只含被引用内容；Tool Trace 缓存清理不影响任何已发布答案的引用。
- 质量守恒：阶段 0 评测集上引用正确率与答案质量不下降，平均 input token 明显下降。

## 9. 工程自检与边界

- 不引入 LangGraph、Letta 或 AutoGen；只借鉴其 session/long-term/working-memory 分层。
- Rolling summary 是可重建派生数据，不是权威事实库；prompt 不持久化，Manifest 只记元数据。
- Topic 是资料作用域，Session 是讨论线程，二者不互相替代。
- 摘要 scope 的失败模式只许"啰嗦"，不许"失忆"（兜底四规则）。
- 指代消解走"模型建议、代码验真"，冻结的是解析结果；Agent Loop 内不猜范围。
- 不仅靠 prompt 实现沙箱；权限必须在 tool runtime 强制执行。
- Evidence Ledger 保持引文档案语义，不因压缩需求扩成全量缓存；全量暂存由 Tool Trace 承担。
- 不压缩尚未落缓存、无法按 toolCallId 恢复的工具结果。
- 不做代码级"相同问题直接返回旧答案"；复用判断交给模型，代码保证旧答案与证据可查。
- 本期不做 Session Archive 与 User Memory，但 Provider 注册表与优先级表为其留位。

参考：

- [Claude · Chat search and memory](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context)
- [Claude API · Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)
- [ChatGPT · Memory FAQ](https://help.openai.com/en/articles/8590148-memory-in-chatgpt-faq)
- [Anthropic · Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- [OpenAI Agents SDK · Sessions](https://openai.github.io/openai-agents-python/sessions/)
- [LangGraph · Memory overview](https://langchain-ai.github.io/langgraphjs/how-tos/manage-conversation-history/)
- [Letta · Context hierarchy](https://docs.letta.com/guides/core-concepts/memory/context-hierarchy)

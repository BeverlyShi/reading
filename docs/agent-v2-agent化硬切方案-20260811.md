# agent-v2 Agent 化硬切方案（2026-08-11）

## 一、背景

### 1.1 现状：workflow 形态及其病根

agent-v2 现行架构（Stage 6）是一个多节点 workflow：Probe（Turn 0 分诊）→ 证据获取循环（Gate 是环内唯一模型步骤，只判"够不够 + 还缺什么"，动作由 loopDriver 确定性代码执行）→ Compose（拿 allowlist 过滤后的证据写答案）。三个模型节点互相不见面，信息在节点间被运行时逐级压缩裁剪。

2026-08-10~11 的两组实测暴露了同一个结构性疾病（详见 `agent-v2-检索取证与收口修复主线-20260811.md`）：

- **特斯拉股价 7 题**：4 题落入 fallback 残渣、1 题拿 8/7 旧价冒充最新、仅 2 题答对历史价。
- **Busy Brain 案例**：书内反复提及但无定义，Gate 只能表达"再搜书内"，无法转网搜，最终卡死。

病根：模型在环外，表达通道太窄（nextQueries 只有书内一种出口、维度二态、零引用硬拒绝、publishedAt 不可见、fetch 通道死代码）。修复主线文档给出了 workflow 形态下的修补方案（主线 A/B/C），并在 §六 留了一个判据：若主线 A 落地后两案回归通过，则不需要模型在环。

### 1.2 Agent Lab 实测：判据已裁决

为验证"模型能力够不够驱动 agent 循环"，在 app 内建了 dev-only 实验页 **Agent Lab**（分支 agent-lab，`src/pages/AgentLabPage/`）：真正的模型在环 agent——同一段对话持续累积，deepseek-v4-flash 自己发 tool_use（search_book / search_web / fetch_url）、看原始结果、自己决定迭代或收口；护栏（去重、预算）做成拦截者；出口引用检查只打标不拦截；全程时间线可观测，system prompt 可编辑可预设。

**实测结论（用户人肉验收）：agent 形态效果显著优于现行 workflow。** §六 判据就此裁决：不再走主线 A/B 的 workflow 修补路线，生产管线整体切换为 agent 形态。

### 1.3 决策：硬切，不留双轨

明确决策：**硬切**。新 agent 管线直接替换旧研究管线，旧的 Gate 循环 / Compose 代码在同一分支内拆除，不保留 feature flag 回退。风险由合入前的验收门槛兜住（见 §2.8），不由运行时开关兜住。

### 1.4 与修复主线文档的关系

- **被本方案取代**：主线 A（nextActions 动作泛化）、主线 B（confirmed_absent 三态 + allowlist 修复）、主线 C（零引用安全阀——其思想被吸收为本方案的出口软校验）、方案 2/3/4b/4c（topic/freshness、日期锚、换措辞重试、去重放宽——agent 形态下模型自己填参数、自己换措辞，这些通道天生是通的）。
- **仍然有效、独立执行**：P0-2 fallback 过滤止血（旧管线拆除前若仍在线上则先止血）、EPUB URL 截断修复、snippet 持久化疑点排查。这三条与管线形态无关。

### 1.5 另一条升级线：主题级 Agent → 全局唯一 Agent

除执行核形态外，还有一条并行的产品升级线（详见 `产品优化讨论-2026-08-11.md`）：当前 Agent 依附在具体主题/书籍页面里——用户在主题 A 提问后切到主题 B，看到的是一个空白 Agent，造成"App 里有多个互相独立的 Agent、理解随主题切换丢失、只能答当前主题"的错误认知。产品决策是升级为**全局唯一 Agent**：Agent 贯穿整个 App（悬浮球 + 统一对话时间线），当前主题只是理解意图的一项环境线索，不是会话边界或能力边界；用户可在任何页面提出当前主题、跨主题或全资料库问题，每轮由 Probe 结合 workspace_catalog 选择并冻结研究范围。

这条线与本方案的 agent 化硬切是**同一个架构设计下的两个阶段**——硬切先行，但接口按全局形态预留。两者的交点、实施边界与阶段划分见 §三。

---

## 二、具体方案

### 2.1 总体形态

```
用户问题
  └─ Probe（保留，廉价前置分流，deepseek-v4-flash 单发）
       ├─ answer_direct / request_clarification / report_restricted → 不进 agent，现行为不变
       └─ begin_research（携带 resolvedQuestion）
            └─ Agent 循环（新）：同一段对话
                 模型 → tool_use → 运行时执行+证据登记 → tool_result → 模型 → …
                 → 模型输出纯文本 = 最终答案（最后一轮流式）
                 → 出口引用软校验（打标不拦截）→ 交付用户
```

- **Probe 保留**：三类非研究路径不进循环，省成本省延迟；Probe 与 agent 的衔接物是 resolvedQuestion + 资源解析结果（searchableBookIds 等），与现在相同。
- **Gate、Compose、loopDriver 的编排职责全部消失**：sufficiency 判断变成模型"要不要继续调工具"的隐式决策；答案在同一对话里写出，不再有独立 Compose 调用；不再有 allowlist（模型全程看到全部原始结果，过滤失去意义）。

### 2.2 代码落位

- 新增 `src/services/agentV2/research/agentDriver.ts`（名字可议）：生产版循环驱动。以 Agent Lab 的 `agentLoop.ts` 纯模块为蓝本重写（不是复制——生产版要接 trace sink、流式、政策层、错误恢复），保持"纯逻辑可单测、工具执行经依赖注入"的结构。
- **接口形状按全局 Agent 方案预留**（见 §三）：agentDriver 的入参定义为一个**冻结任务包**——resolvedQuestion + refs 检索范围 + 政策（sourceMode 产物）+ 上下文包。上下文包由独立的**上下文组装模块**产出，并预留"召回记忆"输入槽位（槽位先空着）。这样全局化阶段只换注入内容，不动执行核。
- **第一版上下文包内容（已定论）**：resolvedQuestion 语境 + 书上下文 + **最近一轮问答对**（若存在）。带上一轮问答对的理由：resolvedQuestion 是单句压缩，扛不住"换个角度再解释""你说的第二点展开讲讲"这类需要看到上一轮答案本身的追问，而这类追问在阅读产品里高频；成本只多一对消息且是 prompt cache 友好前缀；实现上只是组装模块多装一项，不引入召回/记忆等新机制。定点召回远距离历史、持续约束等依赖记忆基建的项留给阶段 2/4（见 §三）。
- Agent Lab 页面保留，改为调用生产版 driver（lab 从"平行实现"变成"生产管线的观测壳"），prompt 预设机制继续作为线下测评工具。
- 模型调用：沿用 `llmClient`，任务名沿用/新增映射到 `deepseek-v4-flash`；thinking 是否开启由一处配置决定（默认开或关待测评后定，见 §2.8）。

### 2.3 工具层

三件工具，OpenAI function 格式：

| 工具 | 底层 | 说明 |
|---|---|---|
| `search_book` | 现有 `searchBooks`（agentV2/research/tools/searchBooks.ts） | 复用生产版多书检索（searchableBookIds、邻接扩展等），不是 lab 里的简化版 |
| `search_web` | `webSearchService.webSearch(query, {topic, freshness})` | topic/freshness 参数暴露给模型自填——原方案 2 的死代码问题就此消解 |
| `fetch_url` | `webReadService.readWebpage(url)` | 截断如实告知模型；原 read_page 死通道就此复活 |

**政策层（原 sourceConstraint 的去向）**：

- 用户**显式** book_only：`search_web`/`fetch_url` 不进工具列表（模型根本看不见）。
- Probe **推断**的软偏好：只写进 system prompt（"优先书内"），不删工具——把"书内没有该转网"的判断权留给模型，这正是 Busy Brain 案例要的行为。

### 2.4 System prompt

以 Agent Lab 验收过的模板为基础，生产版注入：当前日期行（`formatCurrentDateLine`）、书上下文（书名/作者/多书列表）、resolvedQuestion 的语境、行为准则（找不到就明说、时效题看结果日期、不编造）、引用约定（`[[cite:src_N]]`）。模板集中一处、可测试；Lab 面板编辑的即此模板（预设机制对生产模板做测评）。

### 2.5 证据登记与引用（保留的确定性地基）

- 每条工具结果进入模型上下文前照常打 src_N、登记证据池（url、publishedAt、书内定位 cfi、原文快照）——沿用现有证据结构，供引用渲染、trace、UI 跳转使用。
- **出口软校验**（原主线 C 定稿形态）：有引用 → 与原文对照（沿用 ≥16 字符逐字验证的现有实现）；对照失败或零引用 → 打 `zeroCitation` / `citeMismatch` 标记进 trace，**不拦截、不重试、不 fallback**。
- `assertCitationConsistency` 硬闸、`composeAllowlistOf`、`fallbackSummaryV2` 随旧管线拆除。循环中途模型 API 彻底失败时的兜底：向用户如实报错（"检索中断，已获得的资料如下"+ 已登记证据列表），不再有残渣摘要。

### 2.6 护栏（拦截者，不是驱动者）

沿用 Lab 验证过的形态，参数对齐现生产预算：

- maxRounds=8、maxSearchCalls=12、pageReads=6（数值可在验收期调）
- 同工具同参数精确去重：不真调 API，tool_result 返回"已执行过，结果同 src_X~Y，请换措辞或换工具"
- 预算耗尽：注入"预算已尽，基于现有证据作答，允许如实说找不到"，最后一轮 `toolChoice:'none'`
- 每次护栏触发落 trace 事件

原 loopGuard 的 noProgress / MAX_GAP_TURNS / forced_closure 等围绕 Gate 协议的机制全部废除——它们防的是"Gate 原地打转"，agent 形态下由去重拦截 + 预算注入承担同一职责。

**成本护栏产品化（原讨论点 ③ 定论）**：

- **单题 token 硬顶：设，但定位是最后防线而非常规护栏。** 行为护栏（轮数/搜索次数/页读取数）挡不住"每轮都很肥"的极端题（如连续 fetch 多个 8000 字网页）。硬顶取宽松值——待 §2.9 验收期成本表产出后定（参考：验收集最贵题的 2~3 倍），日常永远碰不到，只防失控。触顶行为与预算耗尽一致：注入收口指令 + `toolChoice:'none'` 强制作答，不掐断丢弃——已花的成本换一个尽力答案。
- **触顶 UX：不区分触发的是哪种护栏，统一一种轻量呈现。** 答案正常流式输出，末尾附一行说明（"本次检索达到上限，以上基于已获取的资料作答"）。不做醒目警告——预算收口在正常使用中也会发生，警告会让用户误以为出错。用户不需要知道是轮数、搜索次数还是 token 触顶，那是内部实现细节；但"资料可能不完整"的信号值得给。
- **上限值存放：代码常量，集中一处**（与 system prompt 模板同级），不做用户可调设置项——单人产品，调参走 Agent Lab。

### 2.7 流式输出与 UI 衔接

- **已定论（原讨论点 ①）：采用每轮 `chatStream` 边流边探测的方案。** 由于无法预知哪轮是终局轮（模型不再发 tool_use、直接写答案的那轮），每轮都发流式请求：增量中一旦出现 tool_call 分片则按工具轮处理（拼接 `delta.tool_calls` 分片，UI 显示"检索中"），纯文本增量则流式渲染为答案。
- **定论理由**：agent 循环上下文滚雪球，终局轮恰是全程上下文最长、输出最长、最贵的一轮。备选方案（中间轮非流式 + 终局轮重发一次流式）把最贵的一轮付两遍——prompt cache 只省前缀输入，重新生成的输出 token 全价，且用户要在"已生成完一遍答案"后再等一遍，延迟也落在最贵处。
- **"先文本后 tool_call"的脏情况**：模型可能先输出一段文本再发 tool_call。策略：文本增量先进缓冲区，攒到阈值（约 80 字符）或首个换行才开始渲染；期间若出现 tool_call 分片，整段缓冲转为过程展示不作为答案。工具轮的前置文本通常很短，此缓冲几乎不伤害真终局轮的首字延迟。DeepSeek 流式 function call 为 OpenAI 兼容的 `delta.tool_calls` 格式，分片拼接是成熟模式。
- 研究过程的 UI 状态（现在的"正在检索/正在判断"提示）改为由 trace 事件驱动：每轮 tool_use 的工具名+参数摘要即用户可见的过程提示——顺带把过程透明度做上去。
- **时间线 tab（已定论）**：生产 agent 面板新增 trace 时间线 tab，复用 Agent Lab 的 TimelinePanel 形态（按时间顺序展示每轮模型调用/工具调用/护栏触发/证据卡片），由 runtime event + 新增的 agent 轮次事件驱动。现有 progressLines 轻量进度条**保留**——它是弱依赖、零成本，与时间线 tab 定位互补（轻提示 vs 详情视图）。经盘点确认，生产 UI 中不存在与旧 trace schema 重耦合的过程展示组件，无旧 tab 需要拆除。

### 2.8 拆除清单与迁移边界

同一分支内拆除（硬切）：

- `sufficiencyGate.ts`、`sufficiencyCheckpoint.ts`（Gate 及其协议）
- `loopDriver.ts` 的编排主体（bootstrapSearchCalls、intent→action 映射、forced_closure 链）
- `composeServiceV2.ts` 独立 Compose 调用、`assertCitationConsistency` 硬闸、`fallbackSummaryV2`
- `researchOutcome.ts` 的 composeAllowlistOf、researchAssessment 协议中 Gate 专属类型
- 相关旧测试
- `src/services/__evals__/agentV2TraceEvaluator.ts`：**必须显式重写或退役，不允许原样保留**——Gate 拆除后其 `assessmentCount` 等指标不会报错而是恒为 0，会静默产出错误评测结论（盘点发现的最高风险单点）
- Gate 专属 trace kind（`sufficiency_gate_io` / `sufficiency_gate_skipped` / `answer_gate_io` / `research_agent_phase_started`）及 `aiChatTraceSink.ts` 中对应的 `SufficiencyGateTraceInfo` 等类型与 sink 函数

保留：Probe 全套、resourceResolver、searchBooks、webSearchService、webReadService、证据结构与引用渲染、trace sink（事件 schema 更新）、queryFingerprint（去重拦截复用）。

**trace schema 迁移边界（原讨论点 ④ 定论，基于 2026-08-11 消费方盘点）**：

- **稳定骨架**：runtime event 层（`research_loop_started` / `research_turn_started` / `research_tool_started` / `research_tool_finished` / `research_forced_closure` / `task_*`）保留——新 agent 循环天然逐轮发这些事件，语义完全对应；用户进度 UI（appEntry progressEventFrom + useChatStream）与 investmentCoverageTrace 零改动存活。
- **五个锚点事件 schema 不变**：`answer_finalize`（含 answerBody）、`research_transcript`、`research_turn_started`、`research_forced_closure`、`task_*`——保住它们，变动面收敛到 4 个 Gate 专属 kind + 3 个 LLM label。
- **新增**：agent 轮次事件（每轮完整 tool_use/tool_result 记录，可沿用 `research_transcript` 的壳）。
- **label 白名单同分支修**：Compose 在 trace 中无专属事件，靠 LLM label 字面量（`'净室终稿撰写'`、`'研究循环'`、`'直接作答'`）被 eval-platform 前端与 `scripts/agent-metrics-core.mjs` 硬编码识别。agent 循环的 `withLlmTrace` label 定成明确新名字，同步更新两处白名单（各几行的小改）。
- **eval-platform 前端接受降级**：Gate 卡片区域随事件消失自然空白，新 kind 靠现有 `default:` JSON 兜底展示，agent 轮次卡片后续再补——dev 工具不挡硬切主线。server 端 schema 无关，零改动。

### 2.9 验收门槛（硬切的全部安全网，合入 main 的前置条件）

1. **端到端回归重写**：原 §五 逐步断言作废，改为端到端断言（mock 工具执行注入固定结果 → 断言最终答案含/不含 X、引用可对照、护栏在给定脚本下触发）。纯逻辑（去重/预算/终止/引用解析)单测沿用 Lab 已有的并扩充。
2. **真实验收集全过**：特斯拉 7 题 + Busy Brain + 既有十题验收集，在预览 app 里逐题人肉验收，trace 归档。
3. **成本/延迟记录**：每题记录轮数、总 token、耗时，与旧管线同题对比成表——硬切后没有回退开关，这份数据是"切完发现太贵/太慢"时决定优化方向的依据。
4. **thinking 开关定论**：验收集上开/关各跑一遍，按正确率与成本定生产默认值。
5. worktree 内 tsc + 全量测试绿，PR CI 绿后合入（照 CLAUDE.md 流程）。

### 2.10 待优化讨论点（本文档下一轮迭代的对象）

1. **流式与工具轮的统一处理**——**已定论**：采用每轮 chatStream 边流边探测（方案 A），定论与理由见 §2.7。备选的"终局轮重发流式"因终局轮最贵、重发双倍成本与延迟而否决。
2. **会话历史进不进 agent 上下文**——**已由全局 Agent 方案裁决**（见 §三）：既不是"只拿 resolvedQuestion"，也不是"带最近 N 轮原始对话"，而是独立的上下文组装层产出"最小充分信息包"注入 agent 起始上下文（本轮问题 + 直接相关近期对话 + 定点召回的历史片段 + 环境线索 + 持续约束）。硬切阶段第一版组装内容已定：resolvedQuestion + 书上下文 + **最近一轮问答对**（若存在，理由见 §2.2）；定点召回与持续约束留给后续阶段，组装模块的接口先立起来。
3. **成本护栏的产品化**——**已定论**：设宽松 token 硬顶（最后防线，数值待验收期成本表定）；触顶 UX 统一轻量呈现不区分护栏种类；上限值只做代码常量。详见 §2.6。
4. **旧 trace 事件消费方**——**已定论**（2026-08-11 盘点完成）：runtime event 层为稳定骨架、五锚点事件 schema 不变、Gate 专属 kind 随管线拆除、`agentV2TraceEvaluator` 显式重写或退役（防"恒 0 指标"静默错误）、label 白名单同分支修、eval-platform 前端接受降级。迁移边界详见 §2.8；生产 agent 面板新增时间线 tab 见 §2.7。
5. **多书场景的工具参数**——**已由全局 Agent 方案裁决**（见 §三）：不是"要不要暴露"，而是双层设计——检索范围上界由冻结的 refs 注入（一本/多本/多主题/空=全库），模型可在该范围内通过 bookId 参数进一步定向（"只查第二本"）。search_book 第一版就带范围参数。

---

## 三、与全局 Agent 方案的关系与分阶段实施

`产品优化讨论-2026-08-11.md` 提出"全局唯一 Agent"（Agent 贯穿整个 App，当前主题只是环境线索不是会话/能力边界）。经评估，**两个方案合并为同一个架构设计，但不合并为同一次实施**——分四个阶段落地。

### 3.1 两方案的交点（正交部分，天然兼容）

产品优化讨论文档写于旧 workflow 假设下（其 §1.5"Researcher/Gate/Compose 职责不变"、§2.5 冻结流程末端为 Compose 等表述已被本硬切决策作废，该文档需相应更新），但其核心设计与执行核形态正交：

- **Probe 全局分诊台**（workspace_catalog、refs 范围选择、一次调用完成）：硬切保留 Probe，扩展直接兼容。Probe Prompt Lab 原型已用真模型验证跨主题场景。
- **冻结机制**（resolvedQuestion + refs + sourceMode 冻结后交执行核）：agent 模式下衔接物不变，接收方从 loopDriver 换成 agentDriver。冻结 refs → search_book 检索范围；sourceMode → 政策层（§2.3 已如此设计）。
- **上下文管理**（每轮按需组装最小充分信息，不全量注入）：直接裁决了原讨论点 ②。
- **refs 多态**（多本/多主题/空=全库）：直接裁决了原讨论点 ⑤。

真正的新增量只有两块：**全局 UI**（悬浮球、统一时间线、旧会话迁移）与**记忆子系统**（分层记忆、情景召回、用户管理入口），均与管线内核基本不耦合。

### 3.2 为什么不一次性实施

1. **验收面爆炸**：硬切没有回退开关，安全网全在 §2.9 验收门槛。同一分支同时改执行核 + Probe 协议 + 上下文组装 + UI 形态，验收挂了无法归因——违反单变量原则。
2. **记忆子系统是全新领域**：分层记忆比 agent 化本身还大，存储形态未定，拴在硬切上会拖住主线。
3. **全局 UI 迁移有数据问题**：per-topic 会话历史迁移到全局时间线（补标策略）是一次性数据迁移，值得单独分支单独验收。

### 3.3 四个阶段

| 阶段 | 内容 | 关键点 |
|---|---|---|
| **1. agent 化硬切**（本文档 §二） | 执行核换成 agent 循环 | 按全局 Agent 接口形状设计：agentDriver 入参 = 冻结任务包；上下文组装独立成模块（第一版内容从简，预留记忆槽位）；search_book 带范围参数 |
| **2. Probe 全局化** | workspace_catalog 输入、refs 多主题/空数组语义、prompt 增量六条 | 纯 Probe 层改动，不碰执行核；Prompt Lab 原型当测评工具 |
| **3. 全局 UI** | 悬浮球、统一时间线、旧会话迁移补标 | 纯前端 + 数据迁移，不碰管线 |
| **4. 分层记忆** | 对话/偏好/情景/证据记忆、用户管理入口 | 单独立项讨论存储与召回方案；接入点即阶段 1 预留的槽位 |

### 3.4 上下文与记忆的"现在做/现在留缝"边界

- **上下文组装：现在就设计**——它决定 agentDriver 的接口形状，不能等。硬切分支内落地组装模块本体（内容可以从简）。
- **记忆：现在只留缝**——组装模块预留"召回记忆"输入槽位，槽位先空着；记忆子系统在阶段 4 单独设计。

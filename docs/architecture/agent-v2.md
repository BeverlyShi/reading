# Agent V2（单 Agent Loop）

> **最后核实：2026-08-25（内置 Agent V2 与外部 Reading MCP / 项目级 Skill 边界复核）** ·
> 随老画布系统清退，agent 侧一并删除：三件画布/大纲工具（`read_outline` /
> `submit_canvas_change_plan` / `write_article`）与执行体 `agent/outlineTools.ts`、写作执行器
> `articleDraftService`、大纲上下文装配（outlineHint / outlinePreload provider、claimEmbedding
> 观点召回）、skills 预设机制（`prompts/skills/`、`skillPresetStore`）、Skill Lab 页
> （`pages/AgentLabPage`）、`policy.outlineAllowed` 门控与 `agentSystemPrompt` 的
> outlineWorkflow / ARTICLE_SECTION 两段。**模型工具由 10 件减为 7 件**（见下「单 Agent Loop」表）。
> ChatPanel 侧同步删掉「提炼到画布 / 总结讨论 / 大纲变更卡 / 画布追问锚点」，只剩问答 + 引用跳转
> （走 `agentShellStore.citationJump` 回调，由 ReaderPage 的 `useCitationJump` 注册；同名的
> `citationJumpStore` 已于 2026-09-02 删除，转写页不在这条线的覆盖范围内）+ 研究阶段进度卡。新增的外部 Reading MCP 有 9 件工具（6 件只读），其中
> `read_outline` / `revise_outline` / `inspect_canvas_presentation` / `present_outline` 及项目级
> `.agents/skills/reading-outline-to-canvas` 都服务外部 Codex/MCP 工作流；内置 Agent V2 不扫描该 Skill，
> 也不通过 MCP 调用这些工具。以下为历史核实记录。

> 历史核实：2026-08-15（导入写操作安全改造：来源沙箱 / 动作类护栏 / 卡片留痕；此前为
> 上下文架构改造：Context Compiler / 多 Session 数据层 / Task Scope
> 沙箱 / Scoped Summary / 工具压缩落地后）· 本文是 `src/services/agentV2/` 的当前生产地图。
> 改 Agent V2 前先读本文，再按「阅读指引」精准读源码。

## 定位

`src/services/agentV2/` 是应用唯一的问答链路。UI（`ChatPanel/hooks/useChatStream.ts`）只调用
`appEntry.sendMessageV2`；入口冻结用户问题、当前位置与可用资源，随后解析本轮检索范围，再启动一个
Agent tool loop。不存在前置模型分流，也不存在单独的直答、澄清决策或受限决策状态：是否需要检索、
搜什么、何时收口，都由同一个模型在循环内决定。

数据层使用 `agent_*` 表，与已退役的 V1 `ai_conversations` / `chat_evidence` 不迁移、不双写。

## 总体状态流

```text
用户问题
  └─ appEntry：保存 user 消息，冻结 FrozenTask
       ├─ taskContractFor：resolvedQuestion = trim(原问题)，从焦点机械派生 scope
       └─ startAgentTask
            └─ routing（recovery.ts 给出恢复点）
                 └─ agent_running
                      └─ agentAnswerActor
                           ├─ 取数：可检索书目、近期原文、滚动摘要
                           ├─ resolveTaskScopeFor：冻结检索沙箱（恒等于全书架书目索引）
                           ├─ buildAgentRunPlan → FrozenTaskPacket（范围与沙箱冻在里面）
                           └─ runAgentLoop
                                ├─ compileAgentContext：起始上下文与工具清单一次编译成型
                                └─ 每轮：模型决定调用工具或直接给最终文本
                                     ├─ tool_calls → 执行工具、登记候选证据、原文落
                                     │   Tool Trace 缓存、tool 消息回灌、继续下一轮
                                     └─ 无 tool_calls → 最终答案
                                          └─ completing → completed / partial

错误：agent_running → blocking / failing → blocked / failed
取消：执行态 → cancelling → cancelled
```

`workflowMachine.ts` 的生产执行态只有 `agent_running`。其输出是已经渲染好的 `FinalAnswer`，因此
完成后直接进入 `completing`；没有 Probe、Direct、Decision、Gate、Compose、Review 或 Repair 状态。

## 入口与冻结任务

- `appEntry.ts` 的 `sendMessageV2` 先把本轮 user 消息连同环境标签落库，再创建 `FrozenTask`。
- `agent/taskContract.ts` 的 `taskContractFor(question, focus)` 不调用模型：
  `resolvedQuestion` 就是去除首尾空白后的原问题；contract 里的 `resolvedScope` 仅从当前书、当前章节、
  主题资源与显式提及资源机械派生，它决定的是**取哪些书进入候选书目**，不是本轮的检索边界。
- 检索沙箱是随后冻结的 `retrievalGrant`（见「本轮范围与检索沙箱」），恒等于全书架书目索引；
  它连同问题、环境、书目一起冻进 `FrozenTaskPacket`，循环内不再变。

## Session 与 Topic 正交

Topic 是**资料作用域**（这些书归在一起），Session 是**讨论线程**（这段对话属于同一条时间线）。
一个 Session 可以讨论多个 Topic，同一个 Topic 也可以出现在多个 Session；二者不互相替代，
切主题不换会话。

- Session 就是 conversation：`sessionId` 直接复用 `agent_conversations.id`，不引入第二个 id。
  于是所有按 `conversation_id` 分表的数据（messages / rolling summary / tasks / research sessions /
  evidence）天然按 Session 隔离，不需要额外的隔离逻辑。
- `conversationKey.activeConversationKey()` 是全链路唯一的会话键入口，取值来自
  `agentV2/session/activeSession.ts`（服务层持有当前选中的 Session，不放 React/Zustand——
  `appEntry` 组装 FrozenTask 时也要读它，放进 store 会让服务层反向依赖 UI 层）。UI 侧经
  `hooks/useActiveSessionId.ts` 用 `useSyncExternalStore` 订阅。
- v68 收敛出来的 `global:main` 成为默认 Session（`DEFAULT_SESSION_ID`），历史一条不丢。
  Session 元数据（标题、最近活跃）在 `persistence/sessionStore.ts`：`ensureDefaultSession` 幂等补齐、
  `listSessions` 按最近活跃倒序、`createSession` / `renameSession` / `touchSession`。删 Session 没有
  第二份实现——它等于删 conversation 及其全部派生数据，唯一实现是 `conversationStore.deleteConversation`。
- **会话列表 / 新建 / 切换的界面本期没做**：数据层与流水线已经贯通并通过隔离验收，UI 后接。
  接的时候只需在切换处调一次 `setActiveSessionId`，链路其余部分一行不动。

同一 Session 内切主题仍会留痕：每条 user / assistant 消息写入从冻结焦点派生的 `env`
（`topic:<名称>` / `book:<书名>` / `shelf`），`conversationEnv.annotateEnvSwitches` 在 env 边界插入
中性说明，告诉模型后续对话属于新环境。旧消息的 assistant `env` 为空时，
`conversationStore.loadMessageEnv` 仅继承严格相邻的前一条 user 消息，且该 user 的 `env` 必须非空；
否则环境视为未知，不跨未知消息段猜测。

需要绝对隔离的产品语义应新建 Session，而不是把主题焦点当隔离墙。

## 上下文编译（Context Compiler）

上下文不再散落在 `agentDriver` 与 `agentAnswerActor` 两处拼装，唯一入口是
`context/contextCompiler.ts` 的四步流水线：

```text
各 Provider 各自产片段 → 按优先级表统一裁剪 → 统一渲染成 messages → 顺手产出 Manifest
```

`agentDriver` 只消费编译结果（`systemPrompt` / `messages` / `tools` / `manifest`），自己不拼任何一段，
连工具清单也由编译器给。编译器本身零 IO——Provider 要的原材料都在 `FrozenTaskPacket` 里，
取数在接线层（`agentAnswerActor`）。

### Provider 注册表（数组顺序 = 消息顺序）

`context/providers/index.ts` 的 `DEFAULT_PROVIDERS` 就是编排本身，改它等于改 prompt：

| 顺序 | Provider | 产出 |
|---|---|---|
| 1 | `systemRules` | 生产 system prompt（稳定规则 + 日期 + 环境 + 本轮沙箱内的书目 + 来源偏好） |
| 2 | `sessionSummary` | 本 Session 滚动摘要的投影，作 user 前缀段（不进 system） |
| 3 | `recentTurns` | 本 Session 近期原文（剥掉渲染角标 `[C n]`）；为空时退回 `lastQaPair` 老形态 |
| 4 | `currentQuestion` | 本轮问题，始终是最后一条 user 消息 |

每个片段（`ContextSection`）自带**内容、优先级、token 数、出处**四样东西，Provider 不知道预算是
多少、不负责渲染。摘要不掺进 system 是刻意的：它是「更早对话被压缩成的状态」，掺进去会让缓存前缀
随每轮记忆变化而失效。

**尚未拆出的**：方案里的 `RuntimeContextProvider`（把日期 / 环境 / 书目从 system 模板移到独立数据
消息）本期没做，动态数据仍写在生产 system 模板的占位符里，所以 `systemRules` 片段的 provenance 记
`runtime` 而不是 `static`——说它是纯静态就等于在记账单上撒谎。工具轮次也没有独立的
`WorkingSetProvider`：tool call / tool result 由驱动器在循环内累积，压缩由
`agent/toolContextCompactor.ts` 在发请求前处理（见「工具上下文压缩与双档案」）。

### 优先级表与预算

裁剪规则是一张表（`context/contextBudget.ts` 的 `SECTION_PRIORITY`），不是散落的 if：预算阶段
只认 `priority` 与 `tokens` 两个字段，按优先级从低到高砍到装得下为止，同优先级砍靠前的。

```text
100 systemRules / currentQuestion   不可裁剪（砍掉这一轮就没法问了）
 90 runtimeContext                  插槽：运行环境 / taskScope / 沙箱
 70 summaryGlobal                   已验证约束、会话全局桶、未决线程
 60 summaryScoped                   与 taskScope 匹配的条目与旧答案
 50 recentTurns                     近期原文
 40 sessionArchive                  插槽（缓做）
 35 userMemory                      插槽（缓做）
 20 toolWorkingSet                  插槽（预留）：旧工具原文现由驱动器压缩，不经这张表
```

`compileAgentContext` 的 `budgetLimit` 默认 0 = **不设全局上限**：分区预算目前仍由上游各自把关
（近期原文 `TOKEN_BUDGET.recentMax`、摘要 `summaryMax`、书单 `LIBRARY_LIST_LIMIT`），全局上限等评测
定出数字再开——先摆一个拍脑袋的数字只会让「为什么这段被砍了」变成两套规则打架。

上游那几道分区预算也不是硬边界：摘要 state 在多桶极端情况下可能略超 `summaryMax`（每个 scope 桶
各有条目保底，分桶保底优先于预算上限），「state ≤ summaryMax」不再是严格不变式——错朝「啰嗦」倒，
不朝「某个主题整桶消失」倒。

### Context Manifest

Manifest 是免费得到的：片段本来就带出处与 token 数，记账单就是最终片段列表的序列化
（`context/contextManifest.ts` 与渲染共用同一份列表，两边各走各的记账迟早变成谎言）。

- 每条 entry 记 id / provider / priority / tokens / status / reason / provenance。
- status 三态：`included`、`dropped_budget`（相关但装不下）、`filtered_scope`（按范围判定不相关）。
  两种排除原因分开记——排查失忆问题时这两件事的处置完全不同。
- **覆盖范围是任务起始的那一次编译**：驱动器进循环前编译一次、发一次 `context_compiled` 事件，
  接线层落成 trace stage `context_manifest`；Loop 内工具轮次的增减不重编译，由
  `tool_context_compacted` 事件单独记账（两份记账拼起来才是全貌）。
- 它只记元数据，**不持久化 prompt 正文**：prompt 是现算的派生物，有疑问时拿 Manifest 对着原材料复现。

## 本轮范围与检索沙箱

**提问后没有前置的范围解析**（早期版本有一次 `agentScope` 模型调用，产出范围建议再由代码验真，
已整条移除）：指代（「这本书」「刚才那本」）由循环内的三样东西解决——system prompt 里列出的
**眼前的书**（在读那本 / 当前主题的成员书）解释环境指代，`read_conversation` 回查解释对话指代，
`find_books` 让书架上其余的书够得着。少一次挡在提问与首轮检索之间的 RTT，也少了「范围定歪了
就静默失忆」这一整类故障。

- `context/taskScopeWiring.ts`：`resolveTaskScopeFor` 直接构造 `taskScope`（恒为 `library`）与
  `retrievalGrant`（`allowedBookIds` = 全量书目索引，`preferredBookIds` 恒空），并顺带查一次
  项目表，回吐 `knownTopicIds` / `topicMemberBooks` 给摘要投影用。
- 它仍走幂等 operation（`taskId:scope:0`）：主题成员随时可能被用户改动，重放时重查会拿到另一份
  映射，而同一 operationId 必须拿到同一个范围。
- `TaskScope` 的三个 mode 仍在协议里（旧 operation 结果存着 `explicit` / `current_environment`，
  形状守卫照收），但生产链路只产出 `library`。

**沙箱是运行时权限点，不是 prompt 约束**：`packet.searchableBookIds` 由
`retrievalGrant.allowedBookIds` 派生，`toolRuntime` 的 bookId 白名单校验因此成了真正的权限检查，
越界返回 `scope_denied`（明确写清是范围问题，不含糊成「检索失败」）。沙箱取**全量索引**而不是
prompt 里那份展示书目：书目段只列眼前的几本，模型用 `find_books` 查到清单外的书，那个 id 拿去
`search_book` 必须搜得动，否则它会认定工具坏了转去编答案（`bookTitles` 同理按全量建，回执里
报得出清单外那本书的书名）。`policy.multiBook` 按沙箱大小算，因此书架多于一本时 bookId 旋钮
一直亮着——搜哪本由模型自己判断。

本轮范围仍按 `userMessageId` 写回 `agent_messages.scope`（现在恒是空 scope），供任务结束后的
摘要更新按来源消息回查盖章（写回失败只 warn，不打断提问）。

## 滚动摘要：条目带范围，按本轮投影

摘要仍是一 Session 一份结构化状态，但条目携带稳定 `scope`（`MemoryScope { topicIds, bookIds }`），
不再靠展示名猜「这条记忆跟现在聊的是不是一回事」。

- **模型不产 scope，代码盖章**（同「模型不得生成资源 ID」的既有纪律）：`summary/patch.ts` 按
  `sourceMessageId` 回查 `agent_messages.scope` 补章，模型自己塞的 scope 字段一律丢弃（元素本身
  照常入库，丢弃计数落 trace）。约束条目上的字段叫 `memoryScope`——`SummaryConstraint.scope` 已被
  占用于「生效范围（turn/conversation）」，拿错 key 会把合法字段当成模型幻觉。
- **投影是纯逻辑**：`context/summaryProjection.ts` 拿本轮 `taskScope` 与条目 scope 求交，产出可注入的
  正文 + 被筛掉条目的清单；`SessionSummaryProvider` 只负责取数、调投影、包片段。
  求交时 taskScope 一侧的书集合要并上 `retrievalGrant.allowedBookIds`（用户点了主题 A，而那条记忆是
  在读 A 里某本书时记下的，只比 topicIds 会一个字都对不上）。
- **兜底四规则**（错只许朝「啰嗦」倒，不许朝「遗忘」倒）：
  1. 没有 scope 的条目（含全部存量条目）永远注入——会话全局桶；
  2. 有 scope 的条目 topic 侧或 book 侧任一命中即注入（书被移到别的主题后仍能召回）；
  3. `taskScope.mode === 'library'` 一条都不筛，绝不因「匹配不到」注入空集；
  4. 条目的主题已被删除且没有 bookId 兜底 → 就地降级进全局桶照常注入，不丢弃。
- **被筛掉的条目 100% 进 Manifest**（status `filtered_scope`，带原样序列化与来源消息 id）：
  打错标签从静默事故变成可排查日志。
- scope 投影与既有的 `envChanged` 剥离**叠加生效**，互不替代：前者管「这条记忆属于哪些资料」，
  后者管「换了环境之后哪些指代不能再用」（剥掉 `historicalGoal` 与 `referents`，保留 `priorAnswers`）。
- **没有 bump `SUMMARY_SCHEMA_VERSION`**：新字段全是可选项，旧摘要读进来一切照常（缺 scope 即全局桶）；
  bump 会让存量摘要集体变 stale，等于集体失忆——那正是本次改造要消灭的失败模式。

## 单 Agent Loop

`agent/agentDriver.ts` 每轮先检查护栏，再发流式模型请求。带 `tool_calls` 的 assistant 消息与工具结果
持续累积到同一 messages；某轮不再发 `tool_calls` 时，该轮文本就是最终答案。

模型工具及底层实现，**共 7 件**（`agent/tools.ts` 的名字常量即这一列）：

| 模型工具 | 底层 | 证据登记 tool 值 |
|---|---|---|
| `search_book` | `research/tools/searchBooks.ts` | `search_books` |
| `find_books` | `agent/toolRuntime.matchBooks`（书架查找，把清单外的书拉进视野） | 不登记证据（只给 id 与书名，不给正文） |
| `search_web` | `webSearchService.webSearch` | `search_web` |
| `fetch_url` | `webReadService.readWebpage` | `read_page` |
| `read_conversation` | `persistence/conversationStore.loadMessagePage` | 不登记证据（回查自家会话记录） |
| `read_evidence` | `persistence/toolTraceStore.loadToolTrace` | 不登记证据（只是回读自己拿过的东西） |
| `import_to_bookshelf` | `chatImportService.importToBookshelf` | 不登记证据（写操作，见下节） |

**已删除**（2026-08-23，随老画布退役）：`read_outline` / `submit_canvas_change_plan` /
`write_article` 三件，以及它们共用的 `policy.outlineAllowed` 门控与执行体 `agent/outlineTools.ts`。
agent 现在**没有任何往画布写内容的能力**；画布本身也已于 2026-08-30 整体退役
（见 canvas.md 退役记录），「按写作卡片模型重做」不再成立。

`read_evidence` **只在本轮真的压过东西之后**才由驱动器摆上来（`buildAgentTools(policy, {
readEvidence: true })`）：一轮都没压就给它，只会诱导模型调一个没有任何回执可指的工具。
`import_to_bookshelf` 同一判据、由 `policy.importAllowed` 控制（本轮没有可导入的来源就不下发）。

### 写操作：取材类之外的另一套规矩

导入是这条循环里唯一**会改用户数据**的工具，而循环的既有设施（证据台账、检索沙箱、去重、
预算收口）全是按取材类建的——取材做错了不留痕，写操作做错了留痕。差异集中在四处，
`agent/tools.ts` 的 `ACTION_TOOLS` 是这条区分在代码里的落点：

- **来源沙箱 `importGrant`**（`agent/importGrant.ts`）：`sources[].value` 由模型生成，不验真
  就等于它编一个 `~/Documents/合同.pdf` 出来，应用真的会去读并把内容送去建索引与 AI 归类。
  与 `retrievalGrant` 同源同时机（提问时冻好、循环内不变），越界返回 `import_denied`。
  取值只认**用户自己说过的话**：窗口跨轮（「先问一句再导」那条路径的第二轮不带附件）、
  但只取 user 侧（模型那句反问会复述路径，算进去就能两轮洗白一个伪造来源）。
  `file` 严格逐字；`url` 并上本轮真的搜到/抓到的地址（「搜一篇再导入」是正当路径，
  那个 URL 提问时还不存在，冻结包给不出——**这一半不在 packet 里**，由执行器从证据现算）。
- **不进证据台账**：导入不是取材来源，`evidence` 恒为空，不分配 `src_N`。书的内容要被引用，
  得等索引建好后由 `search_book` 搜出来。
- **护栏措辞分岔**（`agent/guards.ts`）：取材类的「没拿到结果，换措辞再试」对写操作等于劝它
  再写一次；判重键也只取来源本身（`name` 是展示字段，改一个字就能绕开）。
- **预算不进收口**：调用次数与单次 `sources` 条数各有上限（`agent/limits.ts`），超限只拦这一次，
  不触发 `checkClosure`——收口的语义是「基于已有证据作答」，不是为一次写操作掐停整轮对话。

幂等的最后一道防线不在 agent 这一层：`bookService` 按 `file_path` 查重，重放同一条 value 会
返回 `duplicate`。护栏只负责省一轮与不误导模型，不承担数据正确性。

护栏只限制行为，不替模型规划：精确重复调用会被拦截；搜索、读页、轮数与 token 达上限时注入强制
收口指令并把 `toolChoice` 设为 `none`。因护栏收口的答案标记为 `coverage='partial'`。

工具结果进入模型前先写候选证据登记簿。`src_N` 由数据库中的 `alias_ordinal` 分配；最终文本中的
`[[cite:src_N]]` 经 `exitCheck` 软校验，再由 `research/citationPromotion.ts` 晋升正式 Evidence，最后
由 `answer/renderAnswerV2.ts` 渲染为 `[C n]`。引用校验失败不会拦截答案交付。

## 工具上下文压缩与双档案

长任务后半程的 messages 里挂着前面几轮的工具原文，每轮重发一遍。`agent/toolContextCompactor.ts` 在
发请求前把**旧工具结果换成回执**，原文留在 Tool Trace 缓存，模型需要时用 `read_evidence` 捞回。

- 触发依据是**下一轮预计 input tokens**（现算），不是累计 usage：决定这一轮贵不贵的是这一轮要发多少。
  阈值 `TOOL_CONTEXT_COMPACT_THRESHOLD_TOKENS` 与保留组数 `KEEP_RECENT_TOOL_GROUPS` 都在
  `agent/limits.ts`，是待评测校准的起点值，不照搬其他模型的参数。
- 三条红线：**绝不删消息**（带 `tool_calls` 的 assistant 与它的 tool result 必须成对存在，压缩只换
  tool 消息的 content，`tool_call_id` 原样保留）；**只压已落缓存的 toolCallId**（回执承诺「可以捞
  回来」，捞不回来的回执是在骗模型）；**只动工具原文**（其余材料归 Provider 流水线与预算表管）。
- 回执写清四件事：这是什么调用、产出了哪些证据别名（编号仍然有效）、结果摘要、怎么把原文捞回来。
  压缩事件落 trace stage `tool_context_compacted`（带内部 toolCallId，不发 runtime 事件）。

两个档案各司其职，**不合并、不互相兜底**：

| | Evidence Ledger（`agent_evidence`，语义不变） | Tool Trace 缓存（`agent_tool_traces`，新增） |
|---|---|---|
| 定位 | 引文档案：答案的信用背书 | 草稿纸：压缩后可回读的暂存 |
| 收录 | 只收被答案引用的内容（引用即晋升） | 全量工具原始结果，按 toolCallId |
| 承诺 | 永久可追溯、逐字验真、`ev_N` 稳定 | 任务存续期内可回读 |
| 清理 | 不清理（随会话级联删除） | 双保险：保留期限 24h + 总量上限 2000 行 |

缓存写失败只让那一轮不参与压缩，绝不打断任务（驱动器只把写成功的 toolCallId 放进 `cached` 集合）。
任务收尾调 `pruneToolTraces`，清理失败只 warn——被引用的内容在定稿时已晋升进台账，清掉草稿纸不影响
任何已发布答案的引用。

## 持久化与恢复

- 每个任务只有一个生产 operation：`operationId(taskId, 'agent')`。
- 研究登记簿会话 id 为 `research:<taskId>`；研究状态、候选证据与最终 Evidence 仍按 task/session 落库。
- `recovery.ts` 先读 terminal state；没有终态时只检查 `agent` operation。operation 缺失或未完成回到
  `agent_running`，已完成且结果是 `FinalAnswer` 则进入 `completing`。
- 应用恢复同样只恢复 Agent operation，不会恢复 Probe、Direct 或待决策分支。沙箱冻结在恢复重跑时
  直接读回落库的那一份；同一 operationId 重放要拿到同一个范围，靠的是「冻结一次、循环内不再重算」。
- v50 历史迁移创建的 `agent_pending_decisions` 仍物理存在，以遵守 append-only 迁移纪律；它是
  legacy/dead schema，当前生产链路没有读写者。删除会话时仍可清理该表的历史残留。

## 目录地图

| 路径 | 当前职责 |
|---|---|
| `appEntry.ts` | 应用入口：保存消息、冻结任务、启动 controller、runtime 事件转 UI 回调 |
| `controller.ts` | `startAgentTask` / `resumeAgentTask`，创建 xstate actor并暴露取消/订阅 |
| `workflowMachine.ts` | 单 `agent_running` 执行态与终态流转 |
| `agentAnswerActor.ts` | 取数、冻结沙箱、组装冻结包、执行 Agent、晋升引用并渲染答案 |
| `session/activeSession.ts` | 当前选中的 Session（服务层状态，UI 经 `hooks/useActiveSessionId` 订阅） |
| `context/contextCompiler.ts` | 上下文唯一组装入口：collect → 预算 → 渲染 → Manifest |
| `context/providers/` | 上下文来源（注册表顺序即消息顺序） |
| `context/contextBudget.ts` | 优先级表与裁剪执行 |
| `context/contextManifest.ts` | 片段渲染成 messages + 本轮记账单 |
| `context/summaryProjection.ts` | 摘要按本轮范围投影（兜底四规则） |
| `context/taskScopeWiring.ts` | 冻结检索沙箱（恒等于全书架）+ 主题取数（现存主题、成员书） |
| `agent/taskContract.ts` | 从原问题与冻结焦点机械生成 TaskContract |
| `agent/runPlan.ts` / `contextAssembly.ts` | 环境、书架、记忆、范围与政策归一化为 `FrozenTaskPacket` |
| `agent/agentSystemPrompt.ts` | 生产 system prompt（眼前的书在此渲染）；不含当前问题 |
| `agent/agentDriver.ts` | 消费编译结果、流式 tool loop、工具原文落缓存与压缩调度 |
| `agent/toolContextCompactor.ts` | 旧工具原文压成回执（纯函数，配对不破） |
| `agent/tools.ts` / `toolRuntime.ts` | 工具 schema、执行、沙箱强制与候选证据登记 |
| `agent/importGrant.ts` | 导入来源沙箱：用户给过什么才准导（写操作的运行时权限点） |
| `agent/guards.ts` / `limits.ts` | 去重、调用/轮数/token 预算、压缩阈值与强制收口 |
| `conversationEnv.ts` | 环境标签生成与近期轮次的跨环境边界标注 |
| `research/` | 搜书、URL 规范化、资源解析、引用晋升与逐字校验等确定性能力 |
| `answer/` | 引用纯函数与 FinalAnswer 机械渲染 |
| `persistence/` | conversation/session/task/operation/registry/summary/toolTrace/terminal stores |
| `summary/` | 滚动摘要生成、scope 盖章、CAS 更新、健康校验与可信 prior answer |
| `recovery.ts` / `appResume.ts` | 只依据 terminal + agent operation 断点恢复与交付 |
| `testing/` | 内存仓库与 fixtures |

已删除的 Probe、Direct、Decision 模块不属于生产地图；协议或迁移中为历史数据兼容而保留的类型/表，
也不得作为新状态或新调用链重新接线。

**本期未做（不要按「已经有了」去接线）**：会话列表 / 新建 / 切换的 UI；`RuntimeContextProvider`
（动态运行数据从 system 模板拆出）；Session Archive（跨 Session 检索）与 User Memory（长期用户记忆）
——后两者在 Provider 注册表与优先级表里留了位置，启动前提分别是「用户确实出现找不回旧对话的痛点」
与「先有可查看、可编辑、可删除的记忆管理 UI」。

## 模型路由与 trace

生产循环使用 `llm/models.ts` 的 `agentResearch`，滚动摘要使用 `summary`，
Agent Lab 使用 `agentLab`。一次提问只有循环这一个模型环节。Agent Lab 是生产 `runAgentLoop` 的观测壳，不是平行实现。

Agent 驱动事件仍适配为既有 `research_*` runtime 事件，以保持 ChatPanel 进度与研究时间线兼容；这里的
“research”是 UI/trace 事件命名，不代表存在独立研究状态机。LLM trace label 为 `Agent 循环`。
trace stage 里与上下文相关的两条：`context_manifest`（这一轮 prompt 为什么长这样）、
`tool_context_compacted`（哪几组工具原文被压了、压前压后多少 token）。范围解析那条 `task_scope`
随前置解析一起退场，历史 trace 里仍会有。

工具回执落 trace 的口径：transcript 的 `tool_result` **有证据记别名、没证据记回执原文**
（驱动器 `tool_result` 事件的 `resultPreview`，截断 400 字）。只记别名的话，`scope_denied`
（越过检索沙箱）、`import_denied`（越过导入来源沙箱）、零命中、参数缺失在 trace 里全是空字符串，
长得一模一样——而那正是最该看清的几种返回。原文不进这里，它归 Tool Trace 缓存管。

## 阅读指引

| 要改什么 | 先读什么 |
|---|---|
| 状态流转 / 恢复 | `workflowMachine.ts` + `recovery.ts` + `appResume.ts` |
| 当前问题如何冻结 | `appEntry.ts` + `agent/taskContract.ts` |
| 上下文里有什么 / 顺序 / 预算 | `context/contextCompiler.ts` + `context/providers/index.ts` + `context/contextBudget.ts` |
| 「这段为什么进了 prompt」 | `context/contextManifest.ts` + trace stage `context_manifest` |
| 本轮能搜哪些书 | `context/taskScopeWiring.ts` + `agent/contextAssembly.ts` + `agent/toolRuntime.ts` |
| 摘要注入哪些条目 | `context/summaryProjection.ts` + `summary/patch.ts` + `persistence/conversationStore.ts` |
| 会话切换 / 隔离 | `session/activeSession.ts` + `conversationKey.ts` + `persistence/sessionStore.ts` |
| system prompt / 工具说明 | `agent/agentSystemPrompt.ts` + `agent/tools.ts` |
| 循环终止 / 工具压缩 | `agent/agentDriver.ts` + `agent/guards.ts` + `agent/limits.ts` + `agent/toolContextCompactor.ts` |
| 检索与证据登记 | `agent/toolRuntime.ts` + `research/tools/searchBooks.ts` + `persistence/registryStore.ts` |
| 导入能导什么 / 写操作护栏 | `agent/importGrant.ts` + `agent/guards.ts` + `services/chatAttachmentFormat.ts` |
| 引用渲染 / 跳转 | `agent/exitCheck.ts` → `research/citationPromotion.ts` → `answer/renderAnswerV2.ts` |
| 进度 / 过程视图 | `appEntry.ts` → `ChatPanel/hooks/useChatStream.ts` → `ChatPanel/researchTimeline.ts` |

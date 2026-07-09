# 服务层与 AI 链路

> 最后核实：2026-07-09 · 依据：EPUB 无头索引（BEV-301）+ 向量化时机改造 + 检索端无索引显式化 + Agent 面板重设计 + 引用逐字校验门（BEV-304）+ ReAct 研究环（BEV-307/308/309/310）+ 检索自评与弱命中认怀（BEV-313 D2）+ 守门打回与证据摘录（BEV-313 D3，真机修复：正则 g 标志状态残留 + 判据缺口 + 打回反馈泄漏）+ 流完轻量清理与 suffix 双变体（BEV-313 D4）+ 伪引号清理误伤修复（清理白名单补入用户本轮提问、删壳后折叠重复助词，BEV-313 D4a-4b）+ 守门信号全量落档（BEV-313 D6）+ 守门打回锚定当前问题（BEV-318）+ 结构化状态输出 spike（BEV-319，dev-only）+ sendMessage 相位拆分（BEV-320，纯搬家零改动）+ 工具参数从书名改 book_ids（BEV-321 第①刀：消灭 matchBook 模糊匹配、model 从 system prompt 的 scope 情境直传书 id）等历次改动

## AI 服务商（3 家，Key 全部走 Keychain）

| 服务商 | 用途 | Key provider | 入口 |
|---|---|---|---|
| DeepSeek | 对话、翻译、提炼、归类、去重、关系判定、落位、分岛、转写清洗 | `deepseek` | **`llm/llmClient`（11 个调用点唯一入口）**，Key 内部走 `apiKeyStore` |
| SiliconFlow | 向量化 BAAI/bge-m3（1024 维，经 `VITE_EMBEDDING_PROXY_URL` 代理） | `siliconflow-proxy` | `embeddingService`（不走 llm 层：embedding 接口形态不同） |
| Dashscope（阿里百炼） | 音视频转写 ASR + 说话人分离 | `dashscope` | `transcriptionService`（Rust invoke，不走 llm 层） |

- **Key 存取统一走 `apiKeyStore.ts`（BEV-298 P0）**：保存只写 Keychain（dev 构建保留 SQLite settings 兜底）；读取时对历史明文行做一次性懒迁移（回写 Keychain 成功后删行）。`translationService.getApiKey` 保留为兼容薄封装（部分服务仍用它预检 Key 后经 `opts.apiKey` 透传），**禁止再直接读写 settings 表存 Key**。
- 容错哲学：无 Key 静默跳过（llm 层抛 `NoApiKeyError`，调用方识别后走各自的静默/兜底口径）；向量化失败退回全文检索；LLM 分组/落位失败用词面兜底；对话/落卡失败经重试后明确报错（不静默）。

## LLM 统一适配层（`src/services/llm/`，业务调 LLM 的唯一入口）

```
业务服务（11 个调用点）
  → llmClient.chatComplete / chatStream（唯一入口；Key、报错口径、流式降级都在这层）
  → dsmlGuard.ts（DSML 泄漏总闸门：模型把工具标记写进正文时——非流式抢救转正为
    toolCalls / 流式逐 token 暂扣截留（24 字符窗），乱码绝不透出业务层；线上多次复现的根治点）
  → models.ts（任务名 → 服务商+模型 单一来源；原 deepseekModels.ts 已删除并入此处）
  → providers/*（每服务商一个适配器，现仅 deepseek.ts：拼请求体 / 解析响应 / 解析流增量 / 解析 usage——流式请求带 stream_options.include_usage，末帧 usage 映射为 ChatResult.usage，P0/T2）
  → aiFetch（aiHttp.ts，BEV-298 P1：429/5xx/网络错指数退避重试 + AbortController 超时）
  → sse.ts（通用 SSE 逐行解析；readChunkIdleGuarded 空闲超时兜底，治「不回 [DONE] 死等」）
```

- **接新服务商 = 写 1 个 `providers/xxx.ts` 适配器 + 改 `models.ts` 映射，业务服务零改动**；按功能混搭服务商（如对话 A 家、提炼 B 家）也只改 models.ts。
- 任务→模型现状：`chat` / `translate` / `transcriptClean` → v4-flash；`research` → v4-pro（BEV-308 D1：研究环多跳需更强判断）；`canvasExtract` / `cardExtract` / `relation` / `placement` / `dedup` / `clusterDedup` / `island` → v4-pro；`category` → v4-pro（BEV-189：flash 语义判断过松）。
- DeepSeek 适配器兜住的坑：thinking 开启时不传 temperature；`errorLabel` 保持既有报错口径（`DeepSeek <status>: …`）；thinking 模式下 tool 回路必须把 `reasoning_content` 原样传回（parseResponse 已捕获、ChatResult.reasoningContent 透出，assistant 回灌消息带 `reasoning_content` 字段，否则 DeepSeek 400）。**对话（chat）恒传 `thinking:false`**——v4-flash 服务端默认开思考，漏传曾致线上 400（2026-07-05）。
- 本轮重构收口的历史欠账：2 份手写 SSE 解析（aiChat / canvasExtract）删除；6 处 `appFetch` 裸调（relation / placement / dedup / clusterDedup / island / translation）自动获得超时+重试；`deepseek-chat`（2026-07-24 弃用）两处残留（转写清洗 / 翻译）已换 v4-flash。

## Prompt 集中管理（`src/services/prompts/`）

一服务一文件（chat / cardExtract / canvasExtract / relation / placement / dedup / clusterDedup / island / category / transcript / translation），只放字符串常量与 `buildXxx()` 模板函数；解析、容错、编排逻辑留在服务内。曾对外导出的符号（`buildSystemPrompt` / `defineTools` / `buildPlacementUser` / `ISLAND_MIN`/`MAX` / `_buildPrompt` / `EVIDENCE_EXTRACT_PROMPT` 等）由原服务 re-export，导入面不变。**改 prompt 措辞只动这个目录。** `chat.ts` 中 `EVIDENCE_EXTRACT_PROMPT`（BEV-313 D3）= 非流式摘录调用的 system prompt，引导模型从检索段落中逐字摘出支撑引文片段，遵循 `[段落 N]｜原文` 格式和 8 条上限。

## 服务分组（src/services/）

| 组 | 文件 | 一行职责 |
|---|---|---|
| LLM 适配层 | `llm/llmClient.ts`（唯一入口）、`llm/dsmlGuard.ts`（DSML 泄漏拦截/抢救/流式过滤）、`llm/models.ts`（任务→模型）、`llm/providers/deepseek.ts`、`llm/sse.ts`、`llm/types.ts` | 见上节 |
| Prompt | `prompts/`（11 个文件，一服务一文件） | 见上节 |
| 对话 Agent | `aiChatService.ts`（主循环编排）+ `aiChatPhases/`（BEV-320 相位拆分，纯搬家零改动：`turnContext.ts` 轮次上下文容器 + `probePhase.ts` 探测轮 + `gatePhase.ts` 守门打回+直接作答 + `researchPhase.ts` 研究环 + `evidencePhase.ts` 证据摘录 + `answerPhase.ts` 作答环）+ `aiChatStore.ts`（对话历史持久化 loadHistory/saveMessage/clearConversation，经 aiChatService re-export 保持导入面）+ `aiChatTools.ts`（工具执行 executeToolCalls，跨轮共享态经 ToolRunState 显式传入 + evidenceQuotes 白名单）+ `aiChatTrace.ts`（开发态内部 trace，P0 可观测性）+ `aiChatTraceSink.ts`（NDJSON 文件落盘 sink，dev+Tauri only，BEV-315）+ `aiChatHistory.ts`（历史清洗纯函数：剥引用标记/截长/统计）+ `answerGate.ts`（回答守门纯函数检测 + 打回编排：detectGateSignals / parseEvidenceExtracts / buildGateBounceFeedback，BEV-313 D2/D3；流完轻量清理纯函数：stripUnverifiedQuotes / stripEmptySourceShells / stripTruncationLeak，BEV-313 D4）+ `__evals__/`（BEV-312 Evals 标准卷：`reactEvalSet.ts` 题库 5 类 15 题 + `runReactEvals.ts` 开发态 runner；BEV-319 structSpike spike：`structSpike/` 双通道（正文 JSON + 工具调用）多轮结构化状态可靠性试验台，10 题通用题库（single/multi/chain/none/conflict 形态），`window.__runStructSpike`，VITE_STRUCT_SPIKE=1 自动跑，NDJSON 落 `$APPDATA/dev-logs/struct-spike/`；两个 runner 由 aiChatService dev-gated 动态 import 注册、生产 tree-shake） | 书籍问答：两相位 ReAct 研究环（BEV-112/307/308/309/310）。① **探测轮（flash 非流式）**：`chatComplete('chat',...)`，判定是否需查书（tools + `toolChoice:'auto'` + `parallel_tool_calls` 支持跨度问题一次多查）；无工具调用 → 直接返回；② **研究环（多轮 pro 非流式）**：一旦探测轮需查书，进研究环多轮决策。每轮 `chatComplete('research',...)` 非流式，tools + `toolChoice:'auto'`（给模型合法再次检索机会），段落全局编号、chunk 去重；模型判定信息充分不再请求工具 → 其正文当作"研究笔记"（BEV-310）；或撞 `MAX_RESEARCH_ROUNDS=4` 上限 → 用已有材料强制进作答（BEV-309，改进：不再 throw，软停确保有答）。③ **作答环（flash 真流式）**：单轮 `chatStream('chat',...)` 流式输出，toolChoice 'none'（作答环不允许工具调用），系统提示额外注入研究笔记（BEV-310 交接）。若作答轮泄漏 DSML，由 llm 层 dsmlGuard 截留，报错不展示乱码（作答轮已是终局，无后续重试机制，不同于旧两轮循环里的抢救路径）。**研究范围情境（一期）**：`BookContext.scope?: ResearchScope`（主题名 + 成员书单 + `focusBookId`=正打开在读的书）由 `CanvasWorkspacePage` 组装、经 ChatPanel 透传；`prompts/chat.ts buildSystemPrompt` 据此分三态——① 单书/无 scope 保持旧口径（逐字不变）② 多书+有 focus 锚定在读那本直接答 ③ 多书+无 focus【跨全主题检索、综合作答、逐条标出处书】。**跨书检索（二期，BEV-321 第①刀：工具参数改为 book_ids）**：`aiChatTools.routeSearch(ctx, bookIds?)` **一次定检索模式**（返回 `{crossBook, targetBookIds}`，回灌格式与候选溯源都跟随它，保证同一对话格式稳定）——路由规则：① 无 scope（单书）→ 恒返 `targetBookIds=[ctx.bookId]`，模型传 book_ids 被忽略 + redirectNote 通知改为单书模式；② 有 scope 且传 book_ids → 与 scope.books 求交集，有效 id 列表进检索（1 本=单书格式 crossBook=false，多本=跨书 crossBook=true），无效 id 列表在 redirectNote 列出；③ 有 scope 未传 book_ids → 按现状默认（focusBookId 有 → 锚点书，无 → 跨全成员书）。**消灭 matchBook 模糊匹配**（BEV-321）——Model 从 system prompt 的 renderScopeList 直传书 id（格式 `《书名》·作者（book_id: XXX）`），避免「书名歧义导致检索错书」的一整类问题；交叉检索命中时 `searchAcrossBooks`（query 向量化一次、并行搜各成员书、按 score 合并，每本 2 段、`capCrossHits` 合并后总 cap 10 并打日志；不改 Rust）。**BEV-311 D6b 焦点退回反馈 + 无效 id 提示**：book_ids 全部无效或不在 scope 范围时，`routeSearch` 返回 `redirectNote` 列出无效 id，`executeToolCalls` 将其前置到工具结果回灌模型——ReAct 研究环据此知晓「模型指定的书超出范围了、已改回默认策略」，自行纠正 id/调整推理，不再盲推错结果。`defineTools(title, multiBook)` 多书时描述跨书并放出可选 `book_ids` 参数（从 renderScopeList 的书 id 标注取）；`formatCrossBookResult` 每段带 `[段落 N · 《书名》]`。**分书溯源**：候选 `CitationCandidate` 的 `bookId/bookTitle` **仅在 `crossBook` 这轮附带**（单本结果不加，避免 `CitationList` 每条冒出同一冗余《书名》角标）；`citationLocator.resolveCitations` 透传，`handleCitationJump` 据 `citation.bookId` 打开【正确】的书跳转高亮，`CitationList` 有 `bookTitle` 才显出处书。**引用逐字校验门（BEV-304）**：`resolveCitations` 升级为「先验真、再分档、才定位」——调用 `verifyQuote(quote, chunkText)` 检查片段是否真的存在于原文（规范化对比：折叠空白、统一引号冒号等）。每条引用分档 `trust: 'trusted'|'paragraph'|'unverified'|'invalid'`：① 有编号+有片段+验真通过 → `'trusted'`，高亮定位、可跳、进引用列表 ② 有编号+无片段 → `'paragraph'`，高亮整段、可跳、进列表（无逐字声称无编造风险）③ 有编号+有片段但验真失败 → `'unverified'`，不进列表、正文删标记 ④ 编号越界/残缺 → `'invalid'`，不进列表、正文删标记。ChatPanel 的 `injectCitationMarkers` 仅对 trust='trusted'/'paragraph' 生成角标；未验真和无效标记从正文彻底删除（兜底正则删任何遗留的 `[段落...]` 形状）。prompt 扩大禁区：`formatToolResult`/`formatCrossBookResult` 零命中时加「禁止使用 [段落 N] 引用格式」；`CITATION_PROMPT_SUFFIX` 补强「逐字片段必须原样复制、编造/改写被前端校验并拦截、凭记忆/常识内容禁止套用引用格式」。trace 新增 `traceCitationVerification(verified, unverified, invalid)` 打点校验结果统计。**检索自评与认怂出口（BEV-313 D2）**：研究环强制每轮自评——判断本轮检索是否能【直接回答】问题（改进 RESEARCH_PROMPT_SUFFIX）。相关度参考分回灌（`formatToolResult`/`formatCrossBookResult` 末尾追加参考分行，格式 `（相关度参考分：段落N 0.XX · …；仅供判断参考）`，不改 `[段落 N]` 头部格式）。弱命中判定与计数：`WEAK_HIT_FLOOR=0.45`（标定中，来自 4 个真实 trace 会话），每轮检索若 top score < 0.45 或 0 命中/无索引 → 计数 +1，否则清零；当 `consecutiveWeakRounds >= 2` 时退出研究环进认怂出口，作答环 system 追加 `CONCEDE_PROMPT_SUFFIX`（如实认怂、只标明未查证、禁止补全具体事实）。**守门打回与证据摘录（BEV-313 D3 + BEV-318 打回锚定）**：`answerGate.ts` 综合守门检测与编排。检测逻辑（D2 沿用）纯函数 `detectGateSignals`（话术正则 `BOOK_CLAIM_REGEXP`——匹配书背书声称词「根据《…》、出自《…》、来自《…》、书中（提到|…）、原文」及不带书名号的检索表达「根据（本轮）?检索（结果）?、检索结果（显示|表明）、根据（检索到的）?原文」、引用标记检测、检索状态判定 `wouldIntercept = claimsBookBacking && !searchedThisTurn`），在直接作答路径升级为**真拦截**——声称书背书且未检索 → 强制打回：① 向 convo 追加原 assistant 消息 + user 系统反馈文案（`buildGateBounceFeedback(userMsg)`，复述用户当前问题原文以锚定重答目标——曾有模型把「重新回答」理解成重答上一轮问题；超 200 字截断防 prompt 膨胀；末尾补充「禁止重答中提及用户看不到的上一稿」）② 用 `toolChoice:'required'` 重发探测调用（其余参数同探测轮），force 模型发起检索；③ 回退链：若 toolChoice:'required' 报错（HTTP 4xx 含 tool_choice 信息）改用 `toolChoice:'auto'` + 强令文案重试；④ 最终若 `finishReason !== 'tool_calls'` 放弃拦截，流式输出原始直接作答内容。每个用户消息最多打回 1 次（`toolState.bounced` 标志防循环）；打回成功拿到 tool_calls 则正常进研究环。**证据摘录步**：研究路径结束后、作答环前，插入非流式摘录调用——`chatComplete('chat', [system: EVIDENCE_EXTRACT_PROMPT, user: 用户原问题 + 检索段落原文], {temperature:0.2, maxTokens:800})`。摘录结果逐字校验（`parseEvidenceExtracts`）：从摘录格式 `[段落 N]｜逐字原文片段` 解析，逐条验证片段确实存在于对应段落文本中（`includes` 校验），通过校验的条目存入 `toolState.evidenceQuotes`（阶段 4 伪引号清理用白名单）。摘录失败（超时/报错）不阻断作答（降级为无摘录继续作答）。作答环 system 组装追加摘录块：若有摘录结果则追加 `【证据摘录（逐字，引用时从中选取）】\n[段落 N]｜片段\n…`，放在 CITATION_PROMPT_SUFFIX 之后、研究笔记前。直接作答路径（未检索、守门放行的合法场景）不做摘录。UI：摘录调用前可触发 `cb.onToolCall()` 或新增 `onVerifying?.()` 回调显示「正在核查引文…」标签（现阶段对齐 `onToolCall` 兼容，前端标签留 TODO）。trace 新增打回链路打点（拦截检测 / 强制重试 / 回退 / 放行原答案）、摘录步骤（校验通过数 / 校验失败数 / 调用失败）。**内部可观测性（P0/T1）**：新增 `aiChatTrace.ts`——开发态（`import.meta.env.DEV` 开关，`window.__chatTrace=false` 一键关）console trace，贴两段式真实结构打点：探测轮/作答轮完整上下文逐条、模型决策（含 DSML 抢救检测，靠 toolCall id 前缀 `dsml-salvaged-` 识别、免改 llm 层）、`routeSearch` 判定+为什么、每次检索 query/命中段 score/来源书、工具返回、循环退出原因（答完/撞 `MAX_TOOL_ROUNDS` 上限/连续弱命中认怂）、各阶段耗时、最终输出；`window.__chatTraceDetail='full'` 即时切完整上下文。**零侵入主循环**，仅在 `aiChatService`/`aiChatTools` 关键节点插薄调用（全函数首行 `enabled()` 短路，生产死代码）。**T2 token**：`ChatResult.usage`（`llm/types`）由 deepseek 适配器解析——非流式 `parseResponse` 恒有、流式请求带 `stream_options.include_usage` 由末帧（choices 为空）读出，探测轮/作答轮各打 `[token]`。**T3 抢救标记**：`ChatResult.salvaged` 在 `llmClient.guardResult`（非流式）与 `chatStream`（流式）抢救处置真，trace 优先读它、回退 `dsml-salvaged-` id 前缀。**历史清洗（历史污染第 0 步落地①）**：`sanitizeHistoryForLlm`（`aiChatHistory.ts`）在 sendMessage 构建 messages 处清洗最近 `HISTORY_ROUNDS*2` 条历史——assistant 旧回答**先剥引用标记**（严格两形态 `[段落 N]`/`[段落 N："片段"]` + 跨书 `[段落 N · 《书名》]` 宽松兜底；`citationMarkerRegExp` 单一事实源迁至 `aiChatHistory.ts`，`aiChatService` re-export 保持 ChatPanel/测试导入面）**再超长截断**（`HISTORY_ASSISTANT_MAX_CHARS=300`，留开头 + 截断标记内嵌「事实须重新检索原文」提醒）；user 消息原样。只影响送 LLM 的 messages（探测轮/作答轮共用 convo，一处清洗全程生效），DB 存储与 UI 展示不动。动机：连续多轮后模型「信自己的旧长答案胜过信书」——该查不查、照抄旧引用伪装本轮有据、旧编号对不上新一轮 sources 错位跳转；不砍 `HISTORY_ROUNDS`（伤指代消解/「总结刚聊了啥」等记忆合法用途）。trace 增 `[历史清洗]`（剥了几处/截了几条，无动作不打）。**停止/重答（Agent 面板重设计，2026-07-07）**：`saveMessage` 改 `INSERT ... ON CONFLICT(id) DO UPDATE`（只覆盖 content/citations、保留 created_at 即消息顺序）——支撑「重新回答」就地覆盖与「停止生成」半截落库；「停止生成」是 **UI 层软停止**（`ChatPanel/hooks/useChatStream` 截停闭包：冻结上屏、复位 isLoading/isSendingRef、半截非空落库；底层请求继续跑完、返回后按截停标记丢弃）——`aiFetch`/`llmClient`/`sse` 全链路尚无 AbortSignal，真中断（省 token）留作后续优化项。**无索引显式化（BEV-300）**：`executeToolCalls` 检索前经 `bookAnalysisService.isBookSearchable`（phase1Done 且 embeddingStatus done/partial）查目标书——单书/指定书无向量 → 不发起检索，回灌 `formatNoIndexResult`「尚未建立索引」显式状态（禁止假装引用、禁用 [段落 N] 格式）；跨书 → 只搜有索引的成员书，无索引成员经 `formatUnindexedNote` 附注列出不静默漏检；状态读取失败保守放行。治「无向量静默返回空 → 模型空手编」，与「0 命中要认怂」（ReAct D5）互补。**索引状态机与分态文案（BEV-301）**：导入即后台索引（`indexingService.runPhase1` 分块前显式写 `embeddingStatus='pending'`）→ `getBookIndexState()` 返回四态：① `'ready'`（phase1Done 且 embedding done/partial）② `'indexing'`（embedding pending）③ `'no_key'`（embedding skipped — 无 key）④ `'none'`（都未建）。检索文案按状态分别回复：`'indexing'` → 「正在建立语义索引，请稍候片刻」；`'no_key'` → 「未配置向量化服务」；`'none'` → 「尚未建立索引，打开该书或进入主题即可自动建立」。`formatNoIndexResult(bookStates, crossBook)` 与 `formatUnindexedNote(bookStates)` 签名改为接收 `{title, state}[]`，按状态逐本渲染文案 |
| 画布 AI | `cardExtractService.ts`（回复→统一卡片 {topic, conclusion, summary, blocks}，BEV-297；旧 Node 树契约已退役）、`canvasExtractService.ts`（回复→节点图）、`canvasRelationService.ts`（跨簇关系）、`canvasPlacementService.ts`（落位）、`canvasDedupService.ts` + `canvasClusterDedupService.ts`（去重）、`islandGroupingService.ts`（分岛） |
| 画布落库 | `canvasService.ts`（类型 + CRUD，画布唯一 DB 层）、`projectService.ts` |
| 检索 | `semanticSearchService.ts`（query→向量→top-k，BEV-41）、`clusterEmbeddingService.ts`（簇向量懒回填） |
| 导入流水线 | `indexingService.ts`（编排）、`sentenceExtractor.ts`、`chunkingService.ts`、`embeddingService.ts`、`bookAnalysisService.ts`、`deepParse/chapterExtractor.ts` |
| 转写 | `transcriptionService.ts`（编排）、`transcriptIndexService.ts`（并入 RAG）、`transcriptReadService.ts`（读侧分块）、`transcriptExtractService.ts`（提炼上画布） |
| 内容获取 | `bookService.ts`、`parsers/`、`fileService.ts`、`zhihuFetch.ts`、`podcast/`、`contentRawService.ts` |
| 翻译/定位 | `translationService.ts`（翻译 + Key 兼容封装，**仍存活**）、`citationLocator.ts`（引用→句级 CFI，BEV-155；逐字校验门 BEV-304：验真 + 信任分档） |
| 工具 | `httpClient.ts`、`aiHttp.ts`（AI 请求重试/超时，BEV-298）、`apiKeyStore.ts`（Key 统一存取，BEV-298）、`jsonParse.ts`（LLM JSON 容错）、`env.ts`（isTauri）、`readingStatsService.ts`、`lightweightAiService.ts` |

## 流完轻量清理与 suffix 双变体（BEV-313 D4）

真机实证的答案污染三类（附带修复 #428 问题 1）：① **伪引号删壳**——模型捏造带引用的「原文」（如「书中原文提到『30 万片，是 2024 年的 3 倍』」，实则书里写 50 万），需白名单内容识别。② **（出自 ）空壳**——引用校验门删掉假 [段落 N] 残留的括号骨架。③ **截断标记泄漏**——历史清洗的 TRUNCATION_SUFFIX「〔更早回答的后文已省略；若需其中的事实，请重新检索原文〕」被模型照抄进正文。

三个纯函数（`answerGate.ts`）返回 `{ cleaned: string; removedCount: number }`：
- `stripUnverifiedQuotes(content, whitelist)`：删除「书中原文提到『...』」「出自《...》『...』」等带声称词的直角引号（白名单内文字 `includes` 检验则保留，<8 字短引文不处理）。**白名单内容**：直接作答路径包含用户本轮提问原文（复述用户措辞加引号是合法的，真机 D2 修复：第 6/8 轮模型复述用户问题里的原话加引号被误删壳）；作答环包含证据摘录 + 检索段落。删壳后折叠重复助词/标点（的的→的、，，→，、。。→。、：：→：、、、→、）以平滑删壳的脱层。**发生在直接作答路径与作答环 onDone 前**。
- `stripEmptySourceShells(content)`：删除「（出自 ）」「（来自 ）」等内容为空或仅剩标点的括号壳（全角半角都覆盖）。
- `stripTruncationLeak(content)`：删除「〔...已省略...〕」「〔...请重新检索...〕」格式的截断标记（正则窗口 0-60 字范围内含「已省略」或「请重新检索」关键词）。

接线（`aiChatService.ts`）：两个直接作答出口 + 作答环 onDone 前依次调用三函数，清理后的内容入 onDone（落库待验真）与 trace 落档（各类污染分别计数打点 `[流完清理] 伪引号删壳 N 处 / 空壳 M 处 / 截断泄漏 K 处`）。

**Grounding 约束无条件化（BEV-313 件④附带修复）**：原 system 拼接 `(toolState.withCitation ? CITATION_PROMPT_SUFFIX : '')`（有检索时才约束）改为无条件拼接，用双变体：
- `CITATION_PROMPT_SUFFIX`（既有、D4 末尾追加）：研究环已检索，段落存在，新增禁包壳条款「不要写『（出自 …）』『（来自 …）』之类的括号包壳，出处一律只用 [段落 N] 格式；资料不足以回答时，直接说明没查到，不要推测」。
- `CITATION_PROMPT_SUFFIX_NO_SOURCES`（新增、D4 专属）：无检索路径（探测轮直答、守门合法放行）或直接作答，约束改口径「本轮没有可引用的检索段落：禁止使用 [段落 N] 引用格式，禁止写『（出自 …）』包壳，禁止伪造带引号的『原文』；要陈述书中具体事实（数字、公司名、清单）而没有本轮依据时，必须明确标注『这是推断，未经本轮查证』，或如实说没查到；属于通用知识的内容必须标注『这是通用知识，书中未涉及』」——把编造风险从「模型端」前移到「约束端」，无原文依据时禁的更彻底。

## 守门信号全量落档（BEV-313 D6）

**问题背景**：仅在拦截时记 exit 文案，放行场景无 trace 记录——标定误报/漏报、B2 漏网等事故缺数据支撑。

**修法**（`aiChatTrace.ts` + `aiChatTraceSink.ts`）：新增 `traceGate(signals: GateSignals, where: 'direct' | 'answer')` 函数——放行/拦截都无条件调用。console 输出简摘（拦截/放行、位置、五个信号字段）；sink 落 `kind:'gate'` NDJSON 事件（`gateWhere` + `gateWouldIntercept` + 五个 GateSignals 全字段）。

**两个调用点**（`aiChatService.ts`）：① 直接作答路径探测轮末（251 行附近）`traceGate(gateSignals, 'direct')`；② 作答环 onDone 前（589 行附近）`traceGate(gateSignals, 'answer')`。既有拦截时的 exit 文案保留不动。

## 约束

- ASR 句子边界绝不能改动（`boundariesPreserved()` 校验）。
- `sentenceExtractor` 必须主线程（依赖 epubjs Section DOM），但不依赖 rendition、不打扰阅读。
- 凡 Tauri-only 能力（fs/Keychain/原生 HTTP）必须 `isTauri()` 分支。
- **新增 AI 调用一律走 `llm/llmClient`，prompt 一律放 `prompts/`；禁止再在业务服务里硬编码 endpoint / 模型名 / 手拼请求体。**

# 服务层与 AI 链路

> 最后核实：2026-08-23（老画布系统整体退役后）· 画布 AI 那一族服务（提炼落卡 / 关系判定 /
> 落位 / 去重 / 分岛 / 生成文章）连同 `prompts/skills/` 已整体删除，画布不再有任何 AI 链路；
> `canvasService` 退化成写作卡片的只读落库层（`canvas_cards` 曾经的生产读方 MCP `read_excerpts` 已删；
> 画布线 2026-08-30 整体退役，见 [canvas.md](canvas.md) 的退役记录）。
> Agent V2 生产链仍为用户问题直入单 Agent tool loop；system prompt 不含当前问题，上下文为
> 滚动摘要 + 近期原文 + 末尾 user 消息；恢复只读取 agent operation。
> V1 探测/研究/作答链及旧监控记录仅作为下文明确标注的历史资料保留。

## AI 服务商（3 家，Key 全部走 Keychain）

| 服务商 | 用途 | Key provider | 入口 |
|---|---|---|---|
| DeepSeek | 对话（Agent V2）、翻译、主题归类、切块上下文标注、滚动摘要、转写清洗 | `deepseek` | **`llm/llmClient`（9 个非测试调用点，唯一入口）**，Key 内部走 `apiKeyStore` |
| SiliconFlow | 向量化 BAAI/bge-m3（1024 维，经 `VITE_EMBEDDING_PROXY_URL` 代理） | `siliconflow-proxy` | `embeddingService`（不走 llm 层：embedding 接口形态不同） |
| Dashscope（阿里百炼） | 音视频转写 ASR + 说话人分离 | `dashscope` | `transcriptionService`（Rust invoke，不走 llm 层） |

- **Key 存取统一走 `apiKeyStore.ts`（BEV-298 P0）**：保存只写 Keychain（dev 构建保留 SQLite settings 兜底）；读取时对历史明文行做一次性懒迁移（回写 Keychain 成功后删行）。`translationService.getApiKey` 保留为兼容薄封装（部分服务仍用它预检 Key 后经 `opts.apiKey` 透传），**禁止再直接读写 settings 表存 Key**。
- 容错哲学：无 Key 静默跳过（llm 层抛 `NoApiKeyError`，调用方识别后走各自的静默/兜底口径）；向量化失败退回全文检索；对话失败经重试后明确报错（不静默）。

## 联网检索链路（BEV-329 一期，工具层 + 账本 + 出口守门）

| 组件 | 职责 | 建设状态 |
|---|---|---|
| **搜索服务** | `webSearchService.ts`：客户端直连双供应商（中文→博查 / 英文→Tavily）+ 语言路由 + fallback 兜可用性 + rerank 弱命中判定 + URL 去重。freshness 按供应商映射（Tavily `time_range` 透传 day/week/…；博查须映射 oneDay/oneWeek/…，裸传会被拒）；带 freshness 两家全空时自动去时效重试一次再判不可用（traceMeta.retriedWithoutFreshness） | ✅ 已完成 |
| **读取服务** | `webReadService.ts`：Tavily Extract 主 + 降级原生 appFetch 抓取 + HTML 剥离 + 截断标记 | ✅ 已完成 |
| **工具集成** | `aiChatTools.ts`：web_search/read_webpage 工具 + 预算计数（search ≤3/read ≤2）+ 缓存 + q_ids 标记升级 | ✅ 已完成 |
| **W 账本** | `aiChatLedger.ts`：EvidenceEntry 加 source='web' + web 锚点 + LedgerState.nextWebEvidenceId；`aiChatLedgerOps.ts` W 登记校验 | ✅ 已完成 |
| **出口守门** | `answerGate.ts`：W 标记检测 + 编造拦截；`aiChatAnswerVerify.ts`：W 悬空检测 + 蕴含校验 | ✅ 已完成 |
| **升级链** | 书内连续弱 2 圈 → 升级指令注入（web 已知不可用时不注入）+ 原「弱 2 圈认怂出口」让位为升级窗口，须 web 也枯竭（连续弱 2 圈或不可用）才认怂退出，模型不响应升级时由 5 圈硬终止兜底；Q 级守门（no_coverage 需先尝试 web）；防死锁（web 不可用放行）；trace 落盘 | ✅ 已完成 |
| **前端渲染** | [W n] 标记渲染 + WebCitationPopover + CitationList 分组 | ✅ PR2 |

**客户端直连与密钥管理**：
- **Tavily**（`api.tavily.com`）：英文优先，新闻源丰富，客户端直连
- **博查**（`api.bochaai.com`）：中文优先，跨语言检索词消解，客户端直连
- **应用密钥**：Tavily/博查 两个供应商 key 由用户在**设置页面输入框**配置，存储到 macOS Keychain（提供名 `tavily` / `bocha`），`apiKeyStore` 统一读写；缺 key 时对应供应商不可用、触发 fallback（中文缺博查→试 Tavily；英文缺 Tavily→试博查）
- **Rerank & 兜底抓取**：rerank 直连硅基流动官方 API（`VITE_EMBEDDING_PROXY_URL=https://api.siliconflow.cn`，名字有历史包袱、实为直连）；read_webpage 的降级兜底是客户端 `appFetch` 直接 GET 目标页。`proxy/server.js` 从未部署、当前架构不使用，留作将来分发迁代理的参考

**账本数据结构**：
- `EvidenceEntry.source: 'book' | 'web'`：区分来源
- 书籍证据：sourceIndex + chunkId + cfiStart/cfiEnd + bookId 等（E 编号）
- 网页证据：无 sourceIndex；web 字段含 { url, pageTitle, publishedAt, fetchedAt }（W 编号，独立序列从 1 起）
- **W 证据不持久化**（账本即缓存，当轮有效）：`chat_evidence` 表无 source 列且主键 (conversation_book_id, e_id) 与 E 同号会撞键——`appendEvidence` 显式跳过 W 条目、`loadPersistedLedger` 恢复的恒为书内证据；将来若需跨会话恢复 W 须新增迁移（独立表），禁止在 SQL 里引用不存在的 source 列（会整条查询报错、账本清空）
- `LedgerState.nextWebEvidenceId`：W 编号计数器

**工具定义**（研究环可用）：
- `web_search { query, freshness?, q_ids? }` → 返回 WebSearchResult[]（title/url/snippet/siteName/publishedAt）
- `read_webpage { url }` → 返回 { content, title?, truncated }

**预算与上限**：单轮最多 web_search 3 次、read_webpage 2 次；超限返回「已达上限」兜底文案。

**缓存与登记**：web_search/read_webpage 结果写入 ToolRunState.webCache（URL → snippet/extractContent/meta）；登记时校验 quote 必须是缓存内容子串；通过校验分配 W 编号、补齐锚点字段。

**W 引用渲染（BEV-329 PR2）**：
- **解析阶段**（`citationLocator.resolveWebCitations`）：从账本过滤 source='web' 条目，按 W id 映射为 WebCitation 对象（含 url/pageTitle/publishedAt/quote，无 CFI）。
- **标记注入**（`chatUtils.injectCitationMarkers`）：`[W n]` 标记转 `<sup data-cite-w="N">WN</sup>`；同 E 标记一样，非法 W id 被剥除；保持换行与 Markdown 结构。
- **交互层**（`MessageBubble`）：`sup[data-cite-w]` 点击弹出 `WebCitationPopover`（显示标题/域名/发布时间/引文、「打开原文」按钮）；样式用 `--type-article` 或 warning 同族色以区别 E 引用。
- **底部引用列表**（`CitationList`）：分组显示「书内引用」和「网络引用」；网络行显示页面标题（无则域名）、域名、发布时间，行点击直接打开外链（`isTauri()` 用 opener，否则 `window.open`）。
- **持久化**：W 引用不入库（非持久），当轮有效；重启后标记被 injectCitationMarkers 删除（预期降级行为）。

## LLM 统一适配层（`src/services/llm/`，业务调 LLM 的唯一入口）

```
业务服务（9 个非测试调用点）
  → llmClient.chatComplete / chatStream（唯一入口；Key、报错口径、流式降级都在这层；BEV-343：signal 透传）
  → dsmlGuard.ts（DSML 泄漏总闸门：模型把工具标记写进正文时——非流式抢救转正为
    toolCalls / 流式逐 token 暂扣截留（24 字符窗），乱码绝不透出业务层；线上多次复现的根治点）
  → models.ts（任务名 → 服务商+模型 单一来源；原 deepseekModels.ts 已删除并入此处；BEV-362 新增 summary 任务 = flash，供 Agent V2 滚动摘要）
  → providers/*（每服务商一个适配器，现仅 deepseek.ts：拼请求体 / 解析响应 / 解析流增量 / 解析 usage——流式请求带 stream_options.include_usage，末帧 usage 映射为 ChatResult.usage，P0/T2）
  → aiFetch（aiHttp.ts，BEV-298 P1：429/5xx/网络错指数退避重试 + AbortController 超时；BEV-343：外部 signal 联动、abort 立即停止不重试；`retryOnTimeout: false` 可让超时不重试，供大 prompt 的批量后台链路使用，见下）
  → sse.ts（通用 SSE 逐行解析；readChunkIdleGuarded 空闲超时兜底，治「不回 [DONE] 死等」）
```

**BEV-343 真中断基建**：
- **AbortSignal 透传链路**：UI 层（`useChatStream`）创建 AbortController，signal 经 `sendMessage(…, {signal})` → `TurnContext.signal` → 各相位的 `chatComplete/chatStream` opts 逐级透传。
- **中止语义与错误分离**：
  - `aiFetch` 内部超时 → AbortController 超时、抛「超时」错误（默认继续重试；调用方传 `retryOnTimeout: false` 则超时即放弃，429/5xx/网络错不受影响）
  - 外部 signal abort → 立即停止、抛 `DOMException('Aborted', 'AbortError')`、**不重试**
  - 区分工具 `isAbortError(e)`（`llm/types.ts`）：DOMException name==='AbortError' 为 abort，其他为超时/网络
- **相位轮间检查**：`researchPhase`（L35）与 `answerPhase`（L35）循环开头各检查 `tc.signal.aborted` 为真则即刻抛 AbortError 退出，无需轮间等待。
- **流式正文掐断**：`readSseStream`（`sse.ts`）支持 signal 参数，abort 时通过 `reader.cancel()` 中断流读取，物理掐断流式吐字期间的 LLM 请求（核心问题：aiFetch 的 signal 监听器在返回 Response 时移除，SSE 正文读取发生在此后，不感知 signal——现由 readSseStream 兜住）。进入读循环前、每轮读前、完流后各检查 `signal.aborted`，为真抛 AbortError；abort 监听器在 finally 移除防泄漏。chatStream 在 body 阶段和完流后各补一次 abort 检查（防伪装成正常完流返回半截）。
- **顶层 catch 处理**：`sendMessage`（L256 catch 块）识别 `DOMException && name==='AbortError'` 直接 return，不触发 `cb.onError`（静默结束，对标现有软停止行为——不给用户报错弹窗）。
- **UI 收尾**：`useChatStream` 停止按钮 → `stopRef.current()` 设 `stopped=true` + 调 `controller.abort()` → 底层 LLM 请求立即中止（包括流式正文期），onToken/onError 按 `stopped` 标志丢弃或不调，最后 onDone 补半截落库逻辑不变。runTurn 内本地 const controller 让闭包捕获本轮实例，防旧轮 stop 误杀新轮（关键：若 ref 持有，旧轮 stop 迟到触发会误 abort 新轮的 controller）。

- **接新服务商 = 写 1 个 `providers/xxx.ts` 适配器 + 改 `models.ts` 映射，业务服务零改动**；按功能混搭服务商（如对话 A 家、提炼 B 家）也只改 models.ts。
- 任务→模型现状（`LlmTaskName` 共 12 档）：`chat` / `evidenceSufficiencyJudge` / `answerComposer` / `translate` / `summary` / `transcriptClean` / `chunkContext` / `agentResearch` → v4-flash；`research` / `researcher` / `category` / `evalJudge` → v4-pro。**2026-08-23 随老画布删除的档位**：`cardExtract` / `cardExtractLead` / `frameworkDims` / `materialMerge` / `articleDraft` / `dedup` / `clusterDedup` / `relation` / `placement` / `island` / `agentLab`（连同各自的 max_tokens 常量）。
- DeepSeek 适配器兜住的坑：thinking 开启时不传 temperature；`errorLabel` 保持既有报错口径（`DeepSeek <status>: …`）；thinking 模式下 tool 回路必须把 `reasoning_content` 原样传回（parseResponse 已捕获、ChatResult.reasoningContent 透出，assistant 回灌消息带 `reasoning_content` 字段，否则 DeepSeek 400）。**对话（chat）恒传 `thinking:false`**——v4-flash 服务端默认开思考，漏传曾致线上 400（2026-07-05）。
- 本轮重构收口的历史欠账：2 份手写 SSE 解析（aiChat / canvasExtract）删除；6 处 `appFetch` 裸调（relation / placement / dedup / clusterDedup / island / translation）自动获得超时+重试；`deepseek-chat`（2026-07-24 弃用）两处残留（转写清洗 / 翻译）已换 v4-flash。

## Prompt 集中管理（`src/services/prompts/`）

一服务一文件，只放字符串常量与 `buildXxx()` 模板函数；解析、容错、编排逻辑留在服务内。
**2026-08-23 起只剩 3 个文件**：`category.ts` / `transcript.ts` / `translation.ts`——画布那一族
（cardExtract / canvasExtract / relation / placement / dedup / clusterDedup / island / articleDraft）
与 `prompts/skills/` 子目录（skill 预设机制：`outlineExtraction` / `articleWriting` / `skillPresetStore`）
随老画布系统一并删除。Agent V2 的 system prompt 不在这里，在 `agentV2/agent/agentSystemPrompt.ts`。**改 prompt 措辞只动这个目录。**（历史：拆分时曾把 `buildSystemPrompt` / `defineTools` / `buildPlacementUser` / `ISLAND_MIN`/`MAX` / `EVIDENCE_EXTRACT_PROMPT` 等符号由原服务 re-export 保持导入面不变——这些符号与它们的服务现已全部删除。）

## 服务分组（src/services/）

| 组 | 文件 | 一行职责 |
|---|---|---|
| LLM 适配层 | `llm/llmClient.ts`（唯一入口）、`llm/dsmlGuard.ts`（DSML 泄漏拦截/抢救/流式过滤）、`llm/models.ts`（任务→模型）、`llm/providers/deepseek.ts`、`llm/sse.ts`、`llm/types.ts` | 见上节 |
| Prompt | `prompts/`（3 个文件，一服务一文件） | 见上节 |
| 对话 Agent（V1，**BEV-379 已退役删除**） | `aiChatService.ts` 现仅剩共享类型（Citation/CitationCandidate/AIChatMessage/BookContext/ResearchScope/SendMessageCallbacks，UI 与 V2 入口共用）+ 引用标记解析纯函数（parseCitationMarkers/parseEvidenceMarkers/parseWebMarkers/citationKey，历史消息角标渲染与评测判官仍在用）+ `aiChatStore.ts` re-export；原主循环编排与 `aiChatPhases/`（探测轮/研究环/作答环/证据账本/守门打回等）已随 BEV-379 整体删除，不再是生产路径。 | 生产链路已统一为 Agent V2（`agentV2/appEntry.sendMessageV2`），`useChatStream.ts` 只调它，无运行时开关。V1 两相位 ReAct 研究环（探测/研究/作答、E/W 证据账本、守门打回等）的历史设计细节已随代码删除，不再展开；等价能力见下方「Agent V2」行与 [agent-v2.md](agent-v2.md)。 |
| Agent V2（**生产唯一链路；单 Agent Loop**） | `agentV2/appEntry.ts`（冻结问题/焦点并启动任务）、`agentV2/workflowMachine.ts` + `controller.ts`（仅 `agent_running` 执行态）、`agentV2/agent/`（system prompt、上下文组包、tool loop 与护栏）、`agentV2/agentAnswerActor.ts`（记忆召回、循环、引用晋升与答案渲染）、`agentV2/operation.ts` + `recovery.ts`（只按 agent operation 幂等恢复）、`agentV2/persistence/`、`agentV2/summary/` | 见下方「Agent V2 单循环上下文与持久化」节 + [agent-v2.md](agent-v2.md) |
| 画布 AI | **整组已删除（2026-08-23）**：`cardExtractService`（提炼落卡）、`canvasExtractService`（回复→节点图）、`canvasRelationService`（跨簇关系）、`canvasPlacementService`（落位）、`canvasDedupService` + `canvasClusterDedupService`（去重）、`islandGroupingService`（分岛）。删除后画布再无任何 AI 链路，画布线本身也已于 2026-08-30 整体退役 |
| 画布落库（**残余，画布线 2026-08-30 退役**） | `canvasService.ts`（barrel，再导出 `canvas/*`：只剩 `types` / `cardDocs`，另有内部 `dbUtil`；组件库、区域、卡内媒体等实现均已删除）——`canvas_cards` 在 `read_excerpts` 删除后已无生产读写方；`projectService.ts`（项目 CRUD + `ensureBookProject` / `promoteTopicToProject`）仍在用。详见 [canvas.md](canvas.md) 的退役记录 |
| 生成文章 | **已删除（2026-08-23）**：`articleDraftService.ts`（取材 + 写作执行器 `executeWriteArticle`）、`canvas/articles.ts`、`canvas/articleEvents.ts` 与 agent 的 `write_article` 工具整条链路随老画布退役 |
| 检索 | `semanticSearchService.ts`（query→向量→top-k，BEV-41；BEV-328 精排插入：单书 top30 经精排返回 topk、跨书每本 8 候选合并 ≤50 经精排返回；重排后命中接 rerankScore）、`rerankService.ts`（BEV-328：bge-reranker-v2-m3 精排服务、弱命中双条件判定 T_high=0.25/T_low=0.15、query 语言检测）、`aiChatTools.ts` 中 `filterLowRerank()`（BEV-328 低分过滤：去重后新段按 rerankScore < T_low=0.15 移除，防低质段喂模型）、`clusterEmbeddingService.ts`（簇向量懒回填） |
| 导入流水线 | `indexingService.ts`（编排）、`sentenceExtractor.ts`、`chunkingService.ts`、`embeddingService.ts`、`bookAnalysisService.ts`、`deepParse/chapterExtractor.ts` |
| 转写 | `transcriptionService.ts`（编排）、`transcriptIndexService.ts`（并入 RAG）、`transcriptReadService.ts`（读侧分块）；`transcriptExtractService.ts`（提炼上画布）**已随老画布删除** |
| 内容获取 | `bookService.ts`、`parsers/`、`fileService.ts`、`zhihuFetch.ts`、`podcast/`、`contentRawService.ts`、`articleImageService.ts`（正文外链图片本地化，下载走 Rust） |
| 对外接入 | `mcpBridgeService.ts`（MCP 薄桥的前端执行端）、`chatImportService.ts`（导入编排，agent 与 MCP 共用）、`extensionImportService.ts`（浏览器扩展导入） |
| 翻译/定位 | `translationService.ts`（翻译 + Key 兼容封装，**仍存活**）、`citationLocator.ts`（引用→句级 CFI，BEV-155；逐字校验门 BEV-304：验真 + 信任分档） |
| 工具 | `httpClient.ts`、`aiHttp.ts`（AI 请求重试/超时，BEV-298）、`apiKeyStore.ts`（Key 统一存取，BEV-298）、`jsonParse.ts`（LLM JSON 容错）、`env.ts`（isTauri）、`readingStatsService.ts`、`lightweightAiService.ts` |

## MCP 对外工具（`mcpBridgeService.ts`，共 2 件）

Rust 侧 `mcp_endpoint` 收到薄桥的 `POST /mcp/call` 后只做「校验 token + 转发 + 等回执」，工具真正的
执行落在这个前端服务里：按工具名分发 → 复用 agent 那几件工具的取数链路 → 结果 invoke 回 Rust
（`mcp_tool_result`）写回 HTTP 应答。两条纪律：**取数一律复用既有链路**（不为 MCP 另写一套查询，
两套迟早漂移）；**出参是给 Claude 看的纯数据**（字段名语义化、单条正文截断、条数有上限，不返回
app 内部对象）。

| 工具 | 读/写 | 底层 |
|---|---|---|
| `browse_library` | 只读 | 唯一读入口，**三档钻取**：不传参 = 主题总览（每个主题的 `topic_id` / 名称 / 书数 + `uncategorized` 未归类档 + `total_books`）；传 `topic_id` = 该主题书单（`book_id` / 标题 / 作者 / `source_url` / `imported_at` / `status`，特殊值 `uncategorized` 列未归类）；传 `book_id` = **直接读 `content_raw.raw_text`**（转写类回落 `transcript_segments`），HTML 剥成纯文本后按 `offset` / `max_chars`（默认 20000、上限 50000）分页，出参带 `total_chars` / `has_more` / `next_offset`。两个 id 同传时 `book_id` 优先。不走 `paragraph_chunks` 与索引，所以 RAG 断了照样读得到正文 |
| `import_article` | **写** | 唯一写入口，`chatImportService.importToBookshelf`（同 agent 的 `import_to_bookshelf`；先按 `source_url` 查重）。定位收窄为「Claude 自己 fetch 不到的链接 + 要转写的视频/播客」。出参只有 `url` / `title` / `book_id` / `status`（+ 失败时 `error_code` / `reason`）：不再回正文、摘要与主题，要读内容拿 `book_id` 走 `browse_library` 第 3 档；`exists` 一律带上已有那本的 `book_id`；`failed` 的 `reason` 里写清下一步（抓不下来 → 建议用户在 app 内用浏览器插件导入） |

**工具收敛到 2 件**（2026-09-02，4 → 2）：`search_library` / `read_source_context` **从对外清单下架，
但代码不删**——它们建在索引产物上，而 RAG 写侧已断，新书搜出来一片空。`core/tools/searchLibrary.ts`、
`readSourceContext.ts`、它们的取数口（`searchBooks` / `findChunk` / `listChapterChunks` /
`listIndexStatus`）与单测全部留在原地，两处实现文件顶部有下架注释；恢复 RAG 后加回 `defs.ts` 的定义
与两侧分发各一行即可重新上架。同批 `import_article` 删掉 `topic_hint` 入参。

**`read_excerpts` 已删除**（2026-09-02，工具数 5 → 4）：它读的是画布写作卡片，画布整条线冻结退役后
这件工具是死重，连同 `core/tools/readExcerpts.ts`、`McpToolDeps` 的 `listProjects` / `loadCardDocs`
两个取数口与无头侧的实现一并删掉（`projects` / `canvas_cards` 表原样保留，不写迁移）。

**随老画布退役的三件写入工具**（2026-08-23 删除，工具数 7 → 4）：往画布写内容的那三件随岛/簇/节点
模型一起下线。用户侧的安装说明见 `docs/mcp桥安装指南.md`。

## 流完轻量清理与 suffix 双变体（V1 历史，BEV-313 D4）

**BEV-317 S7-①：作答流水线四题修复**（2026-07-10/07-12 更新）。真机验收四个问题已修复：① **答案复读**（intro 段把全部结论写完、Q 段又各说一遍，8/15 题重复 1~2 遍）→ 退役 intro 段、多 Q 场景每个子问题生成一段并以其文本为标题（≥2 段时）装配在标题下 ② **内部术语泄漏**（「根据账本证据」等系统概念渗漏正文）→ Q 段指令改措辞去掉「账本」改「下方已核实的原文证据」、禁止提及内部流程并约束「续写同一篇回答的下一节，不重复、无套话」，decoding 端追加清洗函数 `scrubInternalTerms(text)` 逐行处理三条规则（`根据账本证据→根据已核实的证据` / `账本证据→已核实证据` / `账本→证据清单`）③ **空响应**（认怂出口连续弱命中后所有段生成为空 → 现抛错，用户界面零反馈）→ 全段为空时不抛错改产出确定性兜底文案，两档分类：sufficiency.level==='none' 时输出「没有在书中找到与这个问题直接相关的内容。你可以换个问法（比如换用书里的原词），或者切换到其他书籍/主题再试。」，其他异常场景输出「抱歉，这次没有生成出可靠的回答（模型输出异常）。请重试一次；若反复出现请告诉我。」，兜底文案模拟流式回调并正常走 onDone 落库 ④ **标题装配重复**（多 Q 场景每段用生成的文本作标题，当段首行文本恰好等于标题时形成冗余，见顶部注脚）→ 提炼阶段在装配前调用 `stripLeadingTitleEcho(text, title)` 去重：规范化标题（去粗体、去 Markdown 标记、去空白、去末尾标点）与首行对比，若相同则删除首行及紧邻空行，防段首部冗余。**修改点梳理**：`aiChatAnswerPipeline.ts` 中 `planSegments()` 方法删除 intro 段、Q 段新增 title 字段与改进指令，恢复 gaps 参数接收；新增导出纯函数 `scrubInternalTerms(text: string)` 三条规则清洗；`answerPhase.ts` 装配改造在 71-75 行处：先 scrub 段文本再用 `stripLeadingTitleEcho(displaySegment, plan.title)` 去重后根据 title 拼接；多 Q 场景若 gaps 非空则在末尾追加「（说明：以下方面书中未找到相关内容——${gaps.join('、')}）」确定性尾注（模拟流式回调），单段场景不加；全篇为空处理（原 350-352 行抛错）改为二档兜底文案；trace 记录「全篇为空 → 兜底文案」原因与「gaps 尾注」追加；`stripLeadingTitleEcho(text: string, title: string)` 函数导出并单测覆盖规范化、大小写、标点容错、多空行跳过等边界。

## 检索精排与低分过滤防编造（V1 历史，BEV-328）

**背景与方案**：BEV-328 在检索端插入 bge-reranker-v2-m3 精排模型，在整合阶段删除低质量段落。核心贡献：① **精排打分** → 向量相似度基础上再用精排分数过滤，提升段落质量 ② **弱命中判定** → 实现双阈值检测（T_high=0.25 for top1，T_low=0.15 for 均值），准确识别低质检索轮 ③ **低分过滤** → 新段落若 rerankScore < T_low 则不喂模型，防低质段诱导编造 ④ **零命中防护** → 全低分过滤后落回零命中口径（格式化函数返回"禁止使用 [段落 N]"），避免误导。

**执行链路**：
1. **检索阶段**（`semanticSearchService.ts`）：向量检索后调用精排 API（`rerankDocuments()`），hits 增加 `rerankScore` 字段；跨书时每书 8 候选先合并再精排（共 ≤50）。
2. **去重阶段**（`aiChatTools.executeToolCalls`）：过滤 seenChunkIds 得 fresh 段落。
3. **低分过滤**（`filterLowRerank(fresh, tLow)`，第 169-179 行）：若有精排分则去掉 score < 0.15 的段落，无精排分（降级轮）则全返。返回 `{filtered, removedCount}`。
4. **弱命中判定**（基于过滤前 hits）：≥3 分时双条件 (top1 < 0.25 AND 均值 < 0.15)；≤2 分时仅看 top1 < 0.25。
5. **文案分流**（第 207 行）：区分情况 a（fresh.length === 0，已见段落）vs 情况 b（fresh > 0 但过滤后为空）→ 情况 b 走零命中口径防诱导。
6. **Trace 落盘**：`traceRetrieval()` 透传 `filteredCount` 参数，记录 `filteredLowCount` 字段到 TraceRecord，供生产观测低分过滤真实效果。

**降级保护**：无精排分时（如成本压减或服务故障）不过滤，低分过滤仅在有精排分数时激活（`hasRerankScores && fresh.length > 0` 时调用 filterLowRerank）。T 值（T_high=0.25, T_low=0.15）缓存进程级别，修改 settings 的 `rerank_thresholds` 后需重启 App 生效。**web 侧独立阈值（BEV-329 已标定）**：`getWebRerankThresholds` 默认 T_high=0.60/T_low=0.45（settings 键 `web_rerank_thresholds` 可覆盖）——web snippet 分数系统性偏高（搜索引擎已先筛过相关性），40 题两组标定正例零误伤/负例召回 15-16/20，「主题沾边答非所问」型逃逸由 NLI 兜底；标定脚本 `scripts/web-rerank-calibration.mjs`。长期降级期间（rerank 服务完全不可用）弱命中仅剩零命中一条触发路径（旧 cosine 判据本就近乎失效，已在评审中权衡取舍不回退）。

**修改范围**：`aiChatTools.ts`（filterLowRerank 纯函数导出、parseToolCalls 整合逻辑、traceRetrieval 调用）、`aiChatTrace.ts`（filteredCount 参数透传）、`aiChatTraceSink.ts`（TraceRecord.filteredLowCount 字段、sinkRetrieval 签名）、`rerankService.ts`（部分返回检查、jsdoc）。

**BEV-325 S7-②：旧防线退役**（2026-07-09 已删除）。真机实证的答案污染三类已在新流水线中被替代：① **伪引号删壳** → NLI 蕴含校验 + 逐字片段验真 ② **（出自 ）空壳** → 分段校验时删除 ③ **截断标记泄漏** → 新 NO_EVIDENCE_PROMPT_SUFFIX 口径防泄漏。原三正则函数 `stripUnverifiedQuotes / stripEmptySourceShells / stripTruncationLeak` 及双 suffix `CITATION_PROMPT_SUFFIX_NO_SOURCES + CONCEDE_PROMPT_SUFFIX` 已删除，统一改为 `NO_EVIDENCE_PROMPT_SUFFIX`（无可引用证据时作答口径）。

**Grounding 约束无条件化（BEV-313 件④附带修复）**：原 system 拼接 `(toolState.withCitation ? CITATION_PROMPT_SUFFIX : '')`（有检索时才约束）改为无条件拼接，用双变体：
- `CITATION_PROMPT_SUFFIX`（既有、D4 末尾追加）：研究环已检索，段落存在，新增禁包壳条款「不要写『（出自 …）』『（来自 …）』之类的括号包壳，出处一律只用 [段落 N] 格式；资料不足以回答时，直接说明没查到，不要推测」。
- `CITATION_PROMPT_SUFFIX_NO_SOURCES`（新增、D4 专属）：无检索路径（探测轮直答、守门合法放行）或直接作答，约束改口径「本轮没有可引用的检索段落：禁止使用 [段落 N] 引用格式，禁止写『（出自 …）』包壳，禁止伪造带引号的『原文』；要陈述书中具体事实（数字、公司名、清单）而没有本轮依据时，必须明确标注『这是推断，未经本轮查证』，或如实说没查到；属于通用知识的内容必须标注『这是通用知识，书中未涉及』」——把编造风险从「模型端」前移到「约束端」，无原文依据时禁的更彻底。

## 守门信号全量落档（V1 历史，BEV-313 D6）

**问题背景**：仅在拦截时记 exit 文案，放行场景无 trace 记录——标定误报/漏报、B2 漏网等事故缺数据支撑。

**修法**（`aiChatTrace.ts` + `aiChatTraceSink.ts`）：新增 `traceGate(signals: GateSignals, where: 'direct' | 'answer')` 函数——放行/拦截都无条件调用。console 输出简摘（拦截/放行、位置、五个信号字段）；sink 落 `kind:'gate'` NDJSON 事件（`gateWhere` + `gateWouldIntercept` + 五个 GateSignals 全字段）。

**两个调用点**（`aiChatService.ts`）：① 直接作答路径探测轮末（251 行附近）`traceGate(gateSignals, 'direct')`；② 作答环 onDone 前（589 行附近）`traceGate(gateSignals, 'answer')`。既有拦截时的 exit 文案保留不动。

## 引用防线补漏：E/W 角标悬空修复（V1 历史，BEV-342 过渡期兜底）

**问题**：三个缺口导致编造角标（无有效编号的 `[E n]`/`[W n]`）直达用户。

**缺口与修法**：
1. **缺口1 · 段级校验不认 W**（`segmentRunner.ts:217-240`）：`verifySegmentStructure` 已返回 `danglingWIds`，但校验只判 E，重写反馈/删句匹配均忽视 W → 改为 E 或 W 任一悬空即进重写路径，反馈文案和删句匹配同步覆盖 W。
2. **缺口2 · 守门放行未过滤**（`gatePhase.ts:147、156`）：打回失败/合法直答时原样放行带编造角标的 content → 改为在 `emitDirectAnswer` 前调用 `stripDanglingMarkers(content, tc.ledger)` 过滤（防御性，理论应无编造）。
3. **缺口3 · 末尾守门无动作**（`answerPhase.ts:157-171`）：`detectGateSignals` 检到 invalidEIds/invalidWIds 仅 trace 不动手 → 改为若检到编造编号，在 onDone 前对 emitted 执行 stripDanglingMarkers，确保持久化与回调的文本已剥离。

**兜底剥离函数** `stripDanglingMarkers.ts`（新文件，<80 行）：
- 参数：文本 + ledger，内部提取有效编号集合（E：`source !== 'web'`，W：`source === 'web'`）。
- 逐行扫描，对 `[E n]`/`[W n]` 角标进行有效性判定：有效保留，无效摘除。
- **仅摘角标、保留句子、同行清理残余空格**（角标前多余空格、连续角标的双空格），禁止跨行改动——吸取 BEV-313 「删壳吞换行压平 Markdown」的教训。

**影响**：
- 流式已吐给用户的字追不回（接受），但持久化消息文本与 onDone 回调保证已剥离。
- trace 新增 `[兜底剥离]` 打点，记录摘除的角标数量。
- 单测：`stripDanglingMarkers.test.ts`，覆盖格式变体、E/W 混合、连续角标、Markdown 换行保持、全有效全等等。

## Agent V2 单循环上下文与持久化

> 最后核实：2026-08-12。当前生产不再有 Probe / Direct / Decision 分支；用户问题直接进入同一个
> Agent tool loop。详细状态与文件地图见 [agent-v2.md](agent-v2.md)。

**冻结任务**：`appEntry.ts` 保存本轮 user 消息并冻结 `FrozenTask`；`agent/taskContract.ts` 直接令
`resolvedQuestion = trim(question)`，scope 从当前书、章节、主题资源和显式资源机械派生，不再用前置
模型重写问题或分流。当前主题/书是环境线索和搜索优先级，不是检索沙箱。

**System prompt 与 messages**：生产 system prompt 只包含日期、当前环境、完整可检索书架、工具列表、
来源政策和行为规则，**不包含当前问题**。`agentDriver.initialMessages` 的顺序固定为：system → 可选滚动
摘要（user 前缀，标记为记忆而非指令）→ 近期 user/assistant 原文 → 本轮问题（最后一条 user）。本轮
已落库的 user 消息在召回时按 id 排除，避免双份；近期原文非空时不再重复注入 `lastQaPair`。

**滚动摘要与主题切换**：所有书架、单书与多书主题共用一条 conversation 时间线，不显式 reset
session。消息写入 `env`；近期轮次在 env 边界插入中性切换标注。摘要通过
`coveredThroughMessageId` 回查生成时环境：边界 assistant 缺少 `env` 时，只继承严格相邻且 `env`
非空的前一条 user；否则按未知处理，不跨未知消息段猜测。确认跨环境时移除旧 historical goal 与
referents，但保留已验证 constraints 与 prior answers。摘要 stale、schema 不兼容或结构残缺时
降级为近期原文，不阻塞提问。

**持久化与恢复**：完整消息、滚动摘要、任务、operation、研究登记簿、Evidence 与终态均写入
`agent_*`。每个任务只有 `<taskId>:agent` operation；`recovery.ts` 先读终态，否则只检查该 agent
operation，未完成回 `agent_running`，已完成进入 `completing`。v50 创建的
`agent_pending_decisions` 仅为 append-only schema 中的 legacy/dead 表，当前生产没有读写者。

**数据隔离**：Agent V2 不读取或双写已退役 V1 的 `ai_conversations` / `chat_evidence`；迁移历史仍保留。

## 约束

- ASR 句子边界绝不能改动（`boundariesPreserved()` 校验）。
- `sentenceExtractor` 必须主线程（依赖 epubjs Section DOM），但不依赖 rendition、不打扰阅读。
- 凡 Tauri-only 能力（fs/Keychain/原生 HTTP）必须 `isTauri()` 分支。
- **新增 AI 调用一律走 `llm/llmClient`，prompt 一律放 `prompts/`；禁止再在业务服务里硬编码 endpoint / 模型名 / 手拼请求体。**

## 研究环双调用节奏与探测直答清单（BEV-322 S5-④，**V1 专属，BEV-379 已随主循环整体删除**）

本节原文描述 V1 `researchPhase.ts`/`gatePhase.ts` 的「研究调用+登记调用」双调用节奏、四择一终止条件、探测直答白名单——这些文件与其 prompt 后缀常量已随 BEV-379 V1 退役一并删除，不再是当前实现，仅保留标题作历史索引（原文见 git 历史）。当前 V2 没有等价的前置探测/直答分支；同一个 Agent loop 自行决定是否调用工具，并由确定性护栏在预算耗尽时强制收口，见 [agent-v2.md](agent-v2.md)。

## 监控指标（V1 历史，BEV-326 S8）

> 最后核实：2026-07-09 · 目的：数据驱动决定是否收紧复用规则

**设计背景**：原计划「新问题出现账本外实体时强制检索」作为第二道守门，但尚未预加——追问轮校验失败率的数据决定其优先级。BEV-326 S8 在现有 trace 框架（BEV-313 D6 + BEV-315 NDJSON 落盘）基础上，增加首轮/追问分轮统计的四项业务指标。

### turnType 标记

**定义**：`SendTurnContext` 增 `turnType: 'first' | 'followup'` 字段，`buildTurnContext` 根据历史长度判定——`history.length === 0` 为首轮，否则追问。该字段向下层各阶段透传。

**作用**：所有指标事件记录时携带 turnType，支撑分轮统计。

### 四项指标与事件类型

| 指标 | 来源事件 | 定义 | 口径 |
|---|---|---|---|
| **校验失败率** | `kind='verify'` | 蕴含校验中部分支撑或无支撑的比例 | (partial+unsupported) / (supported+partial+unsupported) × 100% |
| **claim 删除率** | `kind='answer_summary'` | 作答环中被校验删除的 claim 比例 | Σ deletedClaims / Σ totalClaims × 100% |
| **账本复用率** | `kind='gate'` 且 `gateWhere='direct'` | 直接作答放行轮次中有有效 E 引用的比例 | (放行 && validECount>0 的轮次) / (全部放行轮次) × 100% |
| **闸门打回率** | `kind='gate'` 且 `gateWouldIntercept=true` 或 `kind='exit_bounce'` | 被拦截或被研究环退出闸门打回的轮次比例 | (直答拦截数 + 退出闸门打回数) / 总提问轮次 × 100% |

### NDJSON 事件结构

**全事件类型**（`aiChatTraceSink.ts` TraceRecord）：

#### 0. context（探测轮上下文体积）——BEV-317 D1
```json
{
  "kind": "context",
  "turnType": "first" | "followup",
  "ctxMsgCount": 15,
  "ctxSystemChars": 2500,
  "ctxHistoryChars": 8000,
  "ctxUserChars": 150,
  "ctxTotalChars": 10650
}
```
probePhase 探测轮发起 LLM 调用时落，记录上下文体积便于评估「是否需压缩历史」。系统字数 = system message 长度；历史字数 = messages[1:-1] 累加；用户字数 = 当前 user 消息；总字数 = 三者和。

#### 1. retrieval（语义检索）
```json
{
  "kind": "retrieval",
  "retrievalRound": 1,
  "query": "作者如何定义创新",
  "crossBook": false,
  "hits": [
    { "chunkId": "chunk-001", "score": 0.78, "bookId": "book-1", "preview": "…" }
  ]
}
```
**BEV-317 D2-②**：新增 `retrievalRound` 字段记录研究环轮次，便于链路回放。search_books 工具执行后落（传递 tc.researchRounds）。

#### 2. plan（拆解清单落盘）——BEV-317 D2-②
```json
{
  "kind": "plan",
  "planRound": 1,
  "planQuestions": [
    { "id": "Q1", "text": "作者如何定义创新", "status": "open" },
    { "id": "Q2", "text": "创新的分类有哪些", "status": "supported" }
  ]
}
```
researchPhase 每轮登记后落，记录 update_research_state 工具提交后 tc.ledger.questions 的完整清单，还原问题拆解与当前状态。

#### 3. action（工具行动落盘）——BEV-317 D2-②
```json
{
  "kind": "action",
  "actionTool": "read_section",
  "actionRound": 1,
  "actionArgs": "paragraph=5 before=2 after=3",
  "actionResultChars": 1850,
  "actionResultPreview": "【连续原文 · 《书名》…"
}
```
read_section 工具执行完落，记录工具名称、调用参数、返回长度与预览。便于诊断「精读效果如何、返回了多少文本」。actionArgs 格式如 `evidence=E19 before=1 after=2` 或 `paragraph=45`，actionResultPreview 取结果前 120 字。

#### 4. verify（校验事件）
```json
{
  "kind": "verify",
  "turnType": "first" | "followup",
  "verifySegKey": "intro" | "body" | "conclusion",
  "verifySupported": 3,
  "verifyPartial": 1,
  "verifyUnsupported": 0,
  "verifyAction": "pass" | "rewrite" | "delete" | "fallback"
}
```
每段蕴含校验后落（含重写后的复查结果）。

#### 2. answer_summary（作答汇总）
```json
{
  "kind": "answer_summary",
  "turnType": "first" | "followup",
  "answerTotalClaims": 10,
  "answerDeletedClaims": 2,
  "answerRewrittenSegs": 1,
  "answerSegmentCount": 3
}
```
answerPhase 结束时落一条（反映整篇作答的删除/重写聚合）。

#### 3. exit_bounce（研究环退出闸门打回）
```json
{
  "kind": "exit_bounce",
  "turnType": "first" | "followup",
  "exitBounceOpenQIds": ["Q1", "Q3"]
}
```
researchPhase 退出闸门检测到未闭合子问题时落。

#### 增强现有 gate 事件
```json
{
  "kind": "gate",
  "turnType": "first" | "followup",
  "gateWhere": "direct" | "answer",
  "gateWouldIntercept": false,
  "gateValidECount": 2,
  "gateIntercepted": false,
  "gateSearchedThisTurn": true
}
```
现有 sinkGate 函数改签，增 turnType / validECount / intercepted，已有 searchedThisTurn 保留。

### 报表脚本

**文件**：`scripts/chat-metrics-report.mjs`（Node.js 脚本，≤300 行）

**用法**：
```bash
node scripts/chat-metrics-report.mjs <ndjson文件或目录>
```

**输出**：表格格式列出首轮 vs 追问的四项指标 + 样本量统计 + 决策参考（自动判断是否建议收紧规则）。

**决策逻辑**：追问校验失败率 > 首轮失败率 × 1.5 且样本 ≥10 时，输出「⚠ 建议收紧规则」，否则「✓ 维持现状」。

### 开发流程

1. **启用 trace**：在 Tauri 开发态（`pnpm tauri dev`）自动启用，NDJSON 落 `$APPDATA/dev-logs/chat-trace/chat-trace-{timestamp}.ndjson`。
2. **生成报表**：实验期间或发现异常时，运行脚本分析日志。
3. **数据驱动决策**：根据首轮 vs 追问的指标差异，评估「新问题强制检索」规则的收益/风险。

**注意**：不预加收紧规则——决策权归产品经理，数据仅供参考；追问失败率显著高于首轮才考虑预加第二道守门。

### 无生产开销

所有打点均在 `sinkEnabled()` 和 `enabled()` 的 DEV 开关内——生产构建时死代码段 tree-shake；Tauri 应用在 `window.__chatTraceSink = false` 一键禁用。

**登记提示词**（REGISTER_PROMPT，新增）：身份定位为登记员，唯一任务把本轮原文登记进账本。首轮拆解 ≤4 个子问题，quote 规范化逐字校验，无新证据也要提交 Q 状态，冲突关系用 conflicts 配对已登记 E。

**全链路 trace**：新增 `traceRegister(round, accepted, duplicates, rejected, demoted)` 和 `traceLedgerExit(reason, rounds, usedTokens, evidenceCount, sufficiencyLevel)` 打点；每轮研究/登记调用各标注 token 用量、耗时，研究环出口记退出原因与充分性级别。

**文件与行数（BEV-322 S5-④）**：
- `turnContext.ts`：+ledger / +sufficiency 两字段初始化
- `researchPhase.ts`：206 行，循环架构改双调用（研究+登记+裁剪）、终止条件四分支、出口登记与 sufficiency 更新
- `prompts/chat.ts`：345 行，PROBE_PROMPT_SUFFIX 四类白名单、RESEARCH_PROMPT_SUFFIX Thought 三问
- `aiChatRegisterToolDef.ts`：+REGISTER_PROMPT 常量
- `aiChatTrace.ts`：+traceRegister / +traceLedgerExit 两函数

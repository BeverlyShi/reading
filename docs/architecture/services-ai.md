# 服务层与 AI 链路

> 最后核实：2026-09-06（app 内置 agent 整体退役后）· 应用内不再有对话 / agent 链路：
> `agentV2/`（单 Agent tool loop、上下文与持久化）、`aiChat*`（V1 对话层、证据账本、守门、
> trace 落盘）连同评测配套（投资覆盖评测、RAG 评测、指标脚本）已整体删除，`agent_*` 系列表
> 一并退役。检索取数口抢救进 `src/services/search/`，供 MCP 侧继续使用。
> 画布 AI 那一族服务（提炼落卡 / 关系判定 / 落位 / 去重 / 分岛 / 生成文章）连同 `prompts/skills/`
> 早于 2026-08-23 删除，画布线本身也已整体退役（见 [canvas.md](canvas.md) 的退役记录）。
> 本文档现在只讲还活着的部分：服务商与 Key、LLM 统一适配层、prompt 管理、服务分组、MCP 对外工具。

## AI 服务商（3 家，Key 全部走 Keychain）

| 服务商 | 用途 | Key provider | 入口 |
|---|---|---|---|
| DeepSeek | 翻译、主题归类、切块上下文标注、转写清洗 | `deepseek` | **`llm/llmClient`（唯一入口）**，Key 内部走 `apiKeyStore` |
| SiliconFlow | 向量化 BAAI/bge-m3（1024 维，经 `VITE_EMBEDDING_PROXY_URL` 代理） | `siliconflow-proxy` | `embeddingService`（不走 llm 层：embedding 接口形态不同） |
| Dashscope（阿里百炼） | 音视频转写 ASR + 说话人分离 | `dashscope` | `transcriptionService`（Rust invoke，不走 llm 层） |

- **Key 存取统一走 `apiKeyStore.ts`（BEV-298 P0）**：保存只写 Keychain（dev 构建保留 SQLite settings 兜底）；读取时对历史明文行做一次性懒迁移（回写 Keychain 成功后删行）。`translationService.getApiKey` 保留为兼容薄封装（部分服务仍用它预检 Key 后经 `opts.apiKey` 透传），**禁止再直接读写 settings 表存 Key**。
- 容错哲学：无 Key 静默跳过（llm 层抛 `NoApiKeyError`，调用方识别后走各自的静默/兜底口径）；向量化失败退回全文检索；LLM 调用失败经重试后明确报错（不静默）。

## 联网检索残余（**链路已随 agent 退役**）

工具层（`web_search` / `read_webpage`）、W 证据账本、出口守门与 [W n] 前端渲染随 agent 整体删除，
应用内已无任何联网检索入口。仅两个服务文件留在原地、当前无调用方：`webSearchService.ts`
（中文→博查 / 英文→Tavily 的语言路由 + fallback + rerank 弱命中判定）与 `webReadService.ts`
（Tavily Extract 主 + 原生 `appFetch` 抓取降级）。两家供应商的 Key 仍由设置页写入 Keychain
（提供名 `tavily` / `bocha`）。要么将来接新消费方，要么连同 Key 入口一起清掉，别当成现行链路读。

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

**AbortSignal 透传**：`chatComplete/chatStream` 的 opts 收 signal，`aiFetch` 与 `readSseStream`
（`sse.ts`）都认它——内部超时抛「超时」错误（默认继续重试，`retryOnTimeout: false` 可让超时即
放弃），外部 abort 抛 `DOMException('Aborted','AbortError')` 且**不重试**，两者由 `isAbortError(e)`
（`llm/types.ts`）区分。流式正文期靠 `readSseStream` 的 `reader.cancel()` 物理掐断——`aiFetch` 的
signal 监听器在返回 Response 时就移除了，此后的 SSE 读取不感知 signal，这层兜住。

- **接新服务商 = 写 1 个 `providers/xxx.ts` 适配器 + 改 `models.ts` 映射，业务服务零改动**；按功能混搭服务商（如对话 A 家、提炼 B 家）也只改 models.ts。
- 任务→模型现状见 `models.ts`（单一来源）：翻译 / 切块上下文标注 / 转写清洗走 v4-flash，主题归类走 v4-pro；对话与 agent 那一族档位（`chat` / `research` / `researcher` / `agentResearch` / `evidenceSufficiencyJudge` / `answerComposer` / `summary` / `evalJudge`）随 agent 退役删除。**2026-08-23 随老画布删除的档位**：`cardExtract` / `cardExtractLead` / `frameworkDims` / `materialMerge` / `articleDraft` / `dedup` / `clusterDedup` / `relation` / `placement` / `island` / `agentLab`（连同各自的 max_tokens 常量）。
- DeepSeek 适配器兜住的坑：thinking 开启时不传 temperature；`errorLabel` 保持既有报错口径（`DeepSeek <status>: …`）；thinking 模式下 tool 回路必须把 `reasoning_content` 原样传回（parseResponse 已捕获、ChatResult.reasoningContent 透出，assistant 回灌消息带 `reasoning_content` 字段，否则 DeepSeek 400）。**对话（chat）恒传 `thinking:false`**——v4-flash 服务端默认开思考，漏传曾致线上 400（2026-07-05）。
- 本轮重构收口的历史欠账：2 份手写 SSE 解析（aiChat / canvasExtract）删除；6 处 `appFetch` 裸调（relation / placement / dedup / clusterDedup / island / translation）自动获得超时+重试；`deepseek-chat`（2026-07-24 弃用）两处残留（转写清洗 / 翻译）已换 v4-flash。

## Prompt 集中管理（`src/services/prompts/`）

一服务一文件，只放字符串常量与 `buildXxx()` 模板函数；解析、容错、编排逻辑留在服务内。
**2026-08-23 起只剩 3 个文件**：`category.ts` / `transcript.ts` / `translation.ts`——画布那一族
（cardExtract / canvasExtract / relation / placement / dedup / clusterDedup / island / articleDraft）
与 `prompts/skills/` 子目录（skill 预设机制：`outlineExtraction` / `articleWriting` / `skillPresetStore`）
随老画布系统一并删除。**改 prompt 措辞只动这个目录。**（历史：拆分时曾把 `buildSystemPrompt` / `defineTools` / `buildPlacementUser` / `ISLAND_MIN`/`MAX` / `EVIDENCE_EXTRACT_PROMPT` 等符号由原服务 re-export 保持导入面不变——这些符号与它们的服务现已全部删除。）

## 服务分组（src/services/）

| 组 | 文件 | 一行职责 |
|---|---|---|
| LLM 适配层 | `llm/llmClient.ts`（唯一入口）、`llm/dsmlGuard.ts`（DSML 泄漏拦截/抢救/流式过滤）、`llm/models.ts`（任务→模型）、`llm/providers/deepseek.ts`、`llm/sse.ts`、`llm/types.ts` | 见上节 |
| Prompt | `prompts/`（3 个文件，一服务一文件） | 见上节 |
| 画布 AI | **整组已删除（2026-08-23）**：`cardExtractService`（提炼落卡）、`canvasExtractService`（回复→节点图）、`canvasRelationService`（跨簇关系）、`canvasPlacementService`（落位）、`canvasDedupService` + `canvasClusterDedupService`（去重）、`islandGroupingService`（分岛）。删除后画布再无任何 AI 链路，画布线本身也已于 2026-08-30 整体退役 |
| 画布落库（**残余，画布线 2026-08-30 退役**） | `canvasService.ts`（barrel，再导出 `canvas/*`：只剩 `types` / `cardDocs`，另有内部 `dbUtil`；组件库、区域、卡内媒体等实现均已删除）——`canvas_cards` 在 `read_excerpts` 删除后已无生产读写方；`projectService.ts`（项目 CRUD + `ensureBookProject` / `promoteTopicToProject`）仍在用。详见 [canvas.md](canvas.md) 的退役记录 |
| 生成文章 | **已删除（2026-08-23）**：`articleDraftService.ts`（取材 + 写作执行器 `executeWriteArticle`）、`canvas/articles.ts`、`canvas/articleEvents.ts` 与 agent 的 `write_article` 工具整条链路随老画布退役 |
| 检索 | `semanticSearchService.ts`（query→向量→top-k，BEV-41；BEV-328 精排插入：单书 top30 经精排返回 topk、跨书每本 8 候选合并 ≤50 经精排返回；重排后命中接 rerankScore）、`rerankService.ts`（BEV-328：bge-reranker-v2-m3 精排服务、弱命中双条件判定 T_high=0.25/T_low=0.15、query 语言检测）、`clusterEmbeddingService.ts`（簇向量懒回填） |
| 导入流水线 | `indexingService.ts`（编排）、`sentenceExtractor.ts`、`chunkingService.ts`、`embeddingService.ts`、`bookAnalysisService.ts`、`deepParse/chapterExtractor.ts` |
| 转写 | `transcriptionService.ts`（编排）、`transcriptIndexService.ts`（并入 RAG）、`transcriptReadService.ts`（读侧分块）；`transcriptExtractService.ts`（提炼上画布）**已随老画布删除** |
| 内容获取 | `bookService.ts`、`parsers/`、`fileService.ts`、`zhihuFetch.ts`、`podcast/`、`contentRawService.ts`、`articleImageService.ts`（正文外链图片本地化，下载走 Rust） |
| 对外接入 | `mcpBridgeService.ts`（MCP 薄桥的前端执行端）、`search/`（`searchBooks` / `coverageBooks` / `resultRef`，agent 退役时抢救出来的检索取数口）、`chatImportService.ts`（导入编排，MCP `import_article` 的底层）、`extensionImportService.ts`（浏览器扩展导入） |
| 翻译/定位 | `translationService.ts`（翻译 + Key 兼容封装，**仍存活**）、`citationLocator.ts`（引用→句级 CFI，BEV-155；逐字校验门 BEV-304：验真 + 信任分档） |
| 工具 | `httpClient.ts`、`aiHttp.ts`（AI 请求重试/超时，BEV-298）、`apiKeyStore.ts`（Key 统一存取，BEV-298）、`jsonParse.ts`（LLM JSON 容错）、`env.ts`（isTauri）、`readingStatsService.ts`、`lightweightAiService.ts` |

## MCP 对外工具（`mcpBridgeService.ts`，共 2 件）

Rust 侧 `mcp_endpoint` 收到薄桥的 `POST /mcp/call` 后只做「校验 token + 转发 + 等回执」，工具真正的
执行落在这个前端服务里：按工具名分发 → 走 `services/search/` 等取数链路 → 结果 invoke 回 Rust
（`mcp_tool_result`）写回 HTTP 应答。两条纪律：**取数一律复用既有链路**（不为 MCP 另写一套查询，
两套迟早漂移）；**出参是给 Claude 看的纯数据**（字段名语义化、单条正文截断、条数有上限，不返回
app 内部对象）。

| 工具 | 读/写 | 底层 |
|---|---|---|
| `browse_library` | 只读 | 唯一读入口，**三档钻取**：不传参 = 主题总览（每个主题的 `topic_id` / 名称 / 书数 + `uncategorized` 未归类档 + `total_books`）；传 `topic_id` = 该主题书单（`book_id` / 标题 / 作者 / `source_url` / `imported_at` / `status`，特殊值 `uncategorized` 列未归类）；传 `book_id` = **直接读 `content_raw.raw_text`**（转写类回落 `transcript_segments`），HTML 剥成纯文本后按 `offset` / `max_chars`（默认 20000、上限 50000）分页，出参带 `total_chars` / `has_more` / `next_offset`。两个 id 同传时 `book_id` 优先。不走 `paragraph_chunks` 与索引，所以 RAG 断了照样读得到正文 |
| `import_article` | **写** | 唯一写入口，`chatImportService.importToBookshelf`（先按 `source_url` 查重）。定位收窄为「Claude 自己 fetch 不到的链接 + 要转写的视频/播客」。出参只有 `url` / `title` / `book_id` / `status`（+ 失败时 `error_code` / `reason`）：不再回正文、摘要与主题，要读内容拿 `book_id` 走 `browse_library` 第 3 档；`exists` 一律带上已有那本的 `book_id`；`failed` 的 `reason` 里写清下一步（抓不下来 → 建议用户在 app 内用浏览器插件导入） |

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

## 约束

- ASR 句子边界绝不能改动（`boundariesPreserved()` 校验）。
- `sentenceExtractor` 必须主线程（依赖 epubjs Section DOM），但不依赖 rendition、不打扰阅读。
- 凡 Tauri-only 能力（fs/Keychain/原生 HTTP）必须 `isTauri()` 分支。
- **新增 AI 调用一律走 `llm/llmClient`，prompt 一律放 `prompts/`；禁止再在业务服务里硬编码 endpoint / 模型名 / 手拼请求体。**

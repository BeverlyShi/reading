# 服务层与 AI 链路

> 最后核实：2026-07-03 · 依据：全量代码核查（Haiku 探索代理）+ BEV-298 Key/容错改造

## AI 服务商（3 家，Key 全部走 Keychain）

| 服务商 | 用途 | Key provider | 入口 |
|---|---|---|---|
| DeepSeek | 对话、翻译、提炼、归类、去重、关系判定 | `deepseek` | `translationService.getApiKey()`（全局 Key 枢纽，11+ 服务依赖） |
| SiliconFlow | 向量化 BAAI/bge-m3（1024 维，经 `VITE_EMBEDDING_PROXY_URL` 代理） | `siliconflow-proxy` | `embeddingService` |
| Dashscope（阿里百炼） | 音视频转写 ASR + 说话人分离 | `dashscope` | `transcriptionService` |

- **Key 存取统一走 `apiKeyStore.ts`（BEV-298 P0）**：保存只写 Keychain（dev 构建保留 SQLite settings 兜底）；读取时对历史明文行做一次性懒迁移（回写 Keychain 成功后删行）。三个服务的 get/save 均为其薄封装，**禁止再直接读写 settings 表存 Key**。
- 模型常量分散两处（非单一来源）：`src/services/deepseekModels.ts` 定义提取/关系判定模型（`EXTRACT_MODEL`/`RELATION_MODEL`，均 v4-pro）；对话 Agent 的 flash 模型硬编码在 `src/services/aiChatService.ts`（`const MODEL = 'deepseek-v4-flash'`）。二者生命周期若统一变更需同改两处。
- HTTP 统一走 `httpClient.appFetch`（isTauri ? tauriFetch : fetch）；**AI 链路（对话/卡片提取/图提取）再包一层 `aiHttp.aiFetch`（BEV-298 P1）**：429/5xx/网络错指数退避重试 + AbortController 超时，流式正文另有 `readChunkIdleGuarded` 空闲超时（60s 无数据即断流报错，治「服务器不回 [DONE] 前端死等」）。
- 容错哲学：无 Key 静默跳过；向量化失败退回全文检索；LLM 分组失败用词面兜底；对话/落卡失败经重试后明确报错（不静默）。

## 服务分组（src/services/）

| 组 | 文件 | 一行职责 |
|---|---|---|
| 对话 Agent | `aiChatService.ts` | 书籍问答：流式 + Tool Calling RAG + 引用（BEV-112） |
| 画布 AI | `cardExtractService.ts`（回复→树形结论卡，BEV-294）、`canvasExtractService.ts`（回复→节点图）、`canvasRelationService.ts`（跨簇关系）、`canvasPlacementService.ts`（落位）、`canvasDedupService.ts` + `canvasClusterDedupService.ts`（去重）、`islandGroupingService.ts`（分岛） |
| 画布落库 | `canvasService.ts`（类型 + CRUD，画布唯一 DB 层）、`projectService.ts` |
| 检索 | `semanticSearchService.ts`（query→向量→top-k，BEV-41）、`clusterEmbeddingService.ts`（簇向量懒回填） |
| 导入流水线 | `sentenceExtractor.ts`、`chunkingService.ts`、`embeddingService.ts`、`bookAnalysisService.ts`、`deepParse/chapterExtractor.ts` |
| 转写 | `transcriptionService.ts`（编排）、`transcriptIndexService.ts`（并入 RAG）、`transcriptReadService.ts`（读侧分块）、`transcriptExtractService.ts`（提炼上画布） |
| 内容获取 | `bookService.ts`、`parsers/`、`fileService.ts`、`zhihuFetch.ts`、`podcast/`、`contentRawService.ts` |
| 翻译/定位 | `translationService.ts`（翻译 + Key 管理，**仍存活**）、`citationLocator.ts`（引用→句级 CFI，BEV-155） |
| 工具 | `httpClient.ts`、`aiHttp.ts`（AI 请求重试/超时，BEV-298）、`apiKeyStore.ts`（Key 统一存取，BEV-298）、`jsonParse.ts`（LLM JSON 容错）、`env.ts`（isTauri）、`readingStatsService.ts`、`lightweightAiService.ts` |

## 约束

- ASR 句子边界绝不能改动（`boundariesPreserved()` 校验）。
- `sentenceExtractor` 必须主线程（依赖 epubjs Section DOM），但不依赖 rendition、不打扰阅读。
- 凡 Tauri-only 能力（fs/Keychain/原生 HTTP）必须 `isTauri()` 分支。

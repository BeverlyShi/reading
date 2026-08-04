# 书架、内容导入与主题分类

> 最后核实：2026-07-08 · 依据：EPUB 无头索引 + 索引在建状态文案（BEV-301）、title 污染修复（BEV-300 problem 4 / BEV-303）

## 在哪里

| 文件 | 职责 |
|---|---|
| `src/pages/BookshelfPage.tsx` | 内容库：列表/主题分组双视图、搜索筛选排序、导入、AI 分类动效 |
| `src/components/TopicsView.tsx` + `ContentCard.tsx` + `BookCard.tsx` | 主题分组视图与卡片 |
| `src/services/bookService.ts` | 书籍/主题/进度/统计的数据库读写；导入后触发 AI 归类 |
| `src/services/parsers/` | 内容解析路由：EPUB / PDF / Article / Media（`getParser()`） |
| `src/services/fileService.ts` | 文件选择与扩展名校验（epub/pdf/mp4/m4a/mp3 等，BEV-214） |
| `src/services/zhihuFetch.ts` | 知乎回答抓取（Rust WebView 过风控，BEV-201） |
| `src/services/podcast/` | 播客：RSS / 小宇宙解析（BEV-250） |
| `src/services/lightweightAiService.ts` | AI 主题归类 + 摘要（DeepSeek，序列化队列，BEV-189） |
| `src/hooks/useBookImportPipeline.ts` | 阅读器打开时兜底索引（见下） |
| `src/services/indexingService.ts` | 语义索引流水线编排（headless） |
| `src/hooks/useScopeIndexBackfill.ts` | 主题工作台入口补索引 |

## 语义索引流水线：三触发点 + 统一编排

**编排入口**：`indexingService.ts`（headless，无 hook 依赖）
- `ensureBookIndexed(book, opts)`：单本索引，查状态 → phase1 缺失时执行 → 补跑
- `ensureBooksIndexed(books[])`：批量顺序补齐（避免并发压爆 embedding），会话内每本仅扫一次

**三个触发点**（BEV-301 EPUB 现已支持 headless）：
1. **导入完成即索引**：`bookStore.importBooks` 循环内，PDF/Article/EPUB 导入成功后 fire-and-forget 调 `ensureBookIndexed`。优点：用户进主题工作台时书可能已补好向量。
2. **主题工作台入口补齐**：`CanvasWorkspacePage` 挂 `useScopeIndexBackfill(memberBooks)`。覆盖「导入时无 key」等缺索引场景。
3. **阅读器打开兜底**：EPUB 打开时在 `useBookImportPipeline` 触发 live Book 索引（低成本兜底）；PDF/Article 无需。

**分块 + 向量化流程**：
- **分块**：EPUB 走 `sentenceExtractor`（spine 遍历 + TreeWalker 断句，主线程）；PDF/文章走 `deepParse/chapterExtractor` 纯文本 → `chunkingService` 两级分块（h2/h3 硬边界 + 1500 字软边界）→ Rust `write_chapter_phase1` 原子写 3 表。
- **向量化**：`embeddingService`（SiliconFlow BAAI/bge-m3, 1024 维，代理转发）→ Rust 批量写 `chunk_embeddings`。失败静默，不阻塞主流程；`runBackfill` 后台补齐（BEV-44）。
- **状态管理**：记在 `mm_book_status`（`bookAnalysisService`）；模块级 Set 防重（phase1Running、sweptBooks）。
- **上下文注释的超时口径**（`contextAnnotationService`，2026-08-03）：该链路的 system 消息塞的是**整章全文**（≤30000 字 ≈ 6000+ prompt token），不是普通短 prompt——实测 deepseek-v4-flash 正常返回要 29.6~96s。故 `ANNOTATE_TIMEOUT_MS = 120s` 且传 `retryOnTimeout: false`（超时重发同一个大 prompt 只是把耗时和 token 成倍烧掉；失败的 chunk 仍是 `context_text IS NULL`，下轮触发原样重试）。原值 30s 压在正常耗时下沿，平时被 DeepSeek 的快响应掩盖，一旦上游变慢就大面积判失败——341 块的英文书 10 分钟只落 9 条注释。
- **注释不会自愈**：注释跑在前端渲染进程，关掉 app 即中断，且重启后停在书架页**不会自动续跑**——必须命中上面三个触发点之一（重新导入 / 进主题工作台 / 打开阅读器）才继续。

## 主题与分类约束

- `topicSource: 'ai' | 'user'`（BEV-159）：user 钉住永不被 AI 覆盖，守卫共两层且都读**实时**状态（闭包快照会被「点分析后再钉住」绕过）：① DB 层 `lightweightAiService` 写库前 pinned 检查（权威）；② 内存层 `bookStore.applyClassifyResult` 与 `BookshelfPage.handleReanalyze` 回调 patch 前经 `getState()` 现查 topicSource，'user' 时只更新 aiSummary/tags。移动操作（handleMoveToTopic）始终置 topicSource='user'。
- 分组模式 `grouped | flat` 单视图切换（BEV-185）。
- 打开单书/主题 → 先 ensure project → 进 CanvasWorkspacePage（书架不直接进阅读器）。

## 性能与安全加固（2026-07-04）

**性能**：
- TopicsView rows memo 依赖收窄：projects 预处理为 Map，避免数组变化导致全量重建。
- BookshelfPage getReadingStats 加 500ms 去抖，避免批量导入时高频查库。
- ContentCard 列表加 `content-visibility: auto`，浏览器跳过不可见元素渲染。

**安全**：
- 知乎回答抓取（zhihuFetch）：contentHtml 入库前经 `services/htmlSanitize.sanitizeArticleHtml` 消毒——白名单与微信图床 referrerpolicy hook 在该模块**单点收口**，与 ArticleReader 渲染侧共用同一份配置（改白名单只改 htmlSanitize.ts）。
- stripHtml / chapterExtractor HTML 解析：改用 DOMParser 代替 innerHTML，避免 img src 网络请求副作用。

## 数据净化与 title 污染修复（BEV-300 problem 4、BEV-303）

X/推文导入时正文整体被塞进了 `books.title`（存量 2 本 title 长达 1 万字），根因是推文解析 `parseXTweet` 把「作者名 + 整条推文正文」当了 title。修复三层：

1. **X 长文 title 截断**（`src/services/parsers/article.ts:206`）：`parseXTweet` 的 title 改为只取正文首行、截断 ~60 字。
2. **中央兜底净化**（`src/services/bookService.ts:152`）：所有格式（EPUB/PDF/Article/Transcript）的 title 导入时统一走 `clampTitle()` 工具函数：首行 + 超长截断 120 字 + 空则 '未知书名'。
3. **存量清理**（`src/services/db.ts:v45 迁移`）：title 含换行或超过 120 字的书取首行 trim，幂等。

`clampTitle()` 单测覆盖：多行→首行、超长→截断、空/仅空白→默认值。

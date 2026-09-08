# 资料库、内容导入与学习主题

> 最后核实：2026-09-08（Chrome YouTube 视频导入；主题两级引用菜单与实际引用资料按书名归组；主题资料支持多层目录拖拽与指定目录导入；资料库磨砂文件夹与书籍空间；保留平铺与加入时间排序）· 下方索引/分类历史段落未在本次逐节核实。

## 在哪里

| 文件 | 职责 |
|---|---|
| `src/pages/LibraryPage.tsx` | 全部资料以文件夹平铺；加入时间最新/最早排序；导入、打开空间、快速阅读、来源页、删除 |
| `src/components/BookCard.tsx` + `src/components/library/FolderVisual.tsx` | Rare UI 磨砂文件夹与封面内页；主点击进入空间，阅读／来源／更多操作独立 |
| `src/pages/BookSpacePage.tsx` | 书籍空间：左侧书名根目录及原文／来源／概念／实体，右侧现有 wiki 编辑器或原文入口 |
| `src/services/wiki/bookKnowledge.ts` | 按 bookId 聚合全部来源与双向一跳概念／实体，按完整 rel 去重；空间、阅读侧栏与引用子菜单复用 |
| `src/services/bookService.ts` | 书籍/主题/进度/统计的数据库读写；导入后触发 AI 归类 |
| `src/services/parsers/` | 内容解析路由：EPUB / PDF / Article / Media（`getParser()`） |
| `src/services/fileService.ts` | 文件选择与扩展名校验（epub/pdf/mp4/m4a/mp3 等，BEV-214） |
| `src/services/zhihuFetch.ts` | 知乎回答抓取（Rust WebView 过风控，BEV-201） |
| `src/services/podcast/` | 播客：RSS / 小宇宙解析（BEV-250） |
| `src/services/lightweightAiService.ts` | AI 主题归类 + 摘要（DeepSeek，序列化队列，BEV-189） |
| `src/hooks/useBookImportPipeline.ts` | 阅读器打开时兜底索引（见下） |
| `src/services/indexingService.ts` | 语义索引流水线编排（headless） |
| `src/hooks/useScopeIndexBackfill.ts` | 主题工作台入口补索引 |

## Chrome YouTube 导入

- `extension/content.js` 识别 YouTube watch / shorts / youtu.be 视频链接，提取标题与可用描述；没有描述也可保存。普通网页继续走 Readability。
- `extension_server.rs` 与 `extensionImportService.ts` 只对有效 YouTube 视频 URL 放宽空正文校验，仍走既有 article 导入与同 URL 更新逻辑，不增加 schema 或新 format。
- 原链接保留在 `books.source_url`；`ArticleReader` 根据来源 URL 显示独立播放器，旧 YouTube 文章也适用。文章 HTML 的消毒白名单不变。
- 播放器复用本地导入服务的只读 `/youtube/{videoId}` 页面，不携带导入 token；详见 [阅读器](reader.md)。本次无离线下载、字幕抓取或字幕时间同步，描述不等于字幕。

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

## 资料库与学习主题

- 资料库（内部仍为 `library` / `books`）始终展示全部 `books`，不按旧的 SQLite `topicId` 筛选；默认按 `createdAt` 从新到旧，可切换从旧到新。
- 旧主题文件夹、拖动归组和书卡的“移动到主题”入口已移除；旧分组数据与原始资料仍保留，不做删除或迁移。
- 首页仍是平铺网格（最小列宽 200px）；每份资料显示以标题命名的磨砂文件夹，封面作为内页，悬停／键盘聚焦时扇出。主点击进入书籍空间；阅读、来源页、复制书 ID、删除入口保留，删除仍需确认且失败显示错误。
- 书籍空间仅投影现有资料关系，不创建磁盘文件夹或私有知识页。左侧保留原文与来源页／概念／实体分组，多来源全部可访问；默认首个来源，没有来源则显示原文入口。知识为空、未设根目录、索引加载／失败分别提示。右侧使用唯一的 `WikiPage` 编辑器，切换及离开前 flush；原文继续进现有阅读器，返回恢复空间选中页。
- 阅读后右侧知识面板复用同一聚合函数，可旁开预览或打开完整页；详见 [阅读器](reader.md)。
- 学习主题是 `questions/` 下的 TipTap 原生文档（`.tiptap.json`，逻辑 `.md` 身份兼容旧链接；旧 Markdown 打开后迁移并保留备份），与旧的书库分组是不同对象。主题资料可用多层文件夹独立整理，支持拖动单篇资料或携带子目录的文件夹到其他目录或根，从各层＋菜单导入的新资料进入资料库并关联到当前主题、指定文件夹；这里只提供导入与新建文件夹，撤下从资料库关联的选择区。正文 `[[` 可通过书名子菜单选择原书、来源、概念或实体，候选去重并支持直接搜索知识页。左栏按书名收录实际引用内容与导入原书，不自动带入全书来源；共享知识保持原页面身份，选择时的书籍上下文随引用节点保存。文件夹数据与主题原生文件共同保存，删除文件夹不删除原始资料。主题资料关联、阅读上下文及导入闭环见 [实施方案](../实施-主题学习工作台-20260908.md)。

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

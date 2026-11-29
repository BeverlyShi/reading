# 资料、内容导入与学习主题

> 最后核实：2026-09-13（主题书架合并：书架退役，导入默认落未归类，资料列表页、放进主题弹窗、`setBooksTopics`，订阅收录到未归类或主题，旧分组迁移）· 更早核实 2026-09-08（Chrome YouTube 视频导入；主题两级引用菜单与实际引用资料按书名归组；主题资料支持多层目录拖拽与指定目录导入；资料库磨砂文件夹与书籍空间；保留平铺与加入时间排序）· 下方索引/分类历史段落未在本次逐节核实。

## 在哪里

| 文件 | 职责 |
|---|---|
| `src/pages/MaterialsPage.tsx` | 资料列表：未归类 / 全部资料两档；搜索、格式 / 主题筛选（只在全部）、加入时间排序、导入、批量放进主题 |
| `src/components/materials/` | `LibraryFilters`（格式 / 主题筛选下拉与 chip）、`MaterialActions`（行与阅读壳的 ⋯ 动作）、`DeleteMaterialDialog`（删除确认，同时从各主题摘掉） |
| `src/components/topics/AssignTopicsDialog.tsx` | 放进主题弹窗：搜索、按状态分组多选、新建主题；资料列表、整屏阅读、订阅收录共用 |
| `src/services/topics/setBooksTopics.ts` | 批量改主题页头 `book_ids`（放进 / 移出），移出时清 `materials.placements`；返回变化供撤销 |
| `src/services/topics/legacyGroups.ts` | 旧 SQLite 分组 → 待研究主题的迁移与横幅标记 |
| `src/pages/InboxPage/CollectControls.tsx` | 订阅条目「收录 ⌄」与「已收录到 X」：收录到未归类 / 收录到主题 |
| `src/services/wiki/bookKnowledge.ts` | 按 bookId 聚合全部来源与双向一跳概念／实体，按完整 rel 去重；空间、阅读侧栏与引用子菜单复用 |
| `src/services/bookService.ts` | 书籍/主题/进度/统计的数据库读写；导入后触发 AI 归类 |
| `src/services/parsers/` | 内容解析路由：EPUB / PDF / Article / Media（`getParser()`） |
| `src/services/fileService.ts` | 文件选择与扩展名校验（epub/pdf/mp4/m4a/mp3 等，BEV-214） |
| `src/services/zhihuFetch.ts` | 知乎回答抓取（主进程开隐藏窗口过风控，BEV-201） |
| `src/services/podcast/` | 播客：RSS / 小宇宙解析（BEV-250） |
| `src/services/lightweightAiService.ts` | AI 主题归类 + 摘要（DeepSeek，序列化队列，BEV-189） |
| `src/hooks/useBookImportPipeline.ts` | 阅读器打开时兜底索引（见下） |
| `src/services/indexingService.ts` | 语义索引流水线编排（headless） |
| `src/hooks/useScopeIndexBackfill.ts` | 主题工作台入口补索引 |

## Chrome YouTube 导入

> **2026-11-23 起**：YouTube 视频（含插件收藏）落音视频资料 `format='transcript'`，不再走 article 导入，见 [阅读器](reader.md)「YouTube 来源文章播放」开头的说明；
> 插件重复收藏同一视频只更新标题与纯文本简介。下面是改版前的记录。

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
- **分块**：EPUB 走 `sentenceExtractor`（spine 遍历 + TreeWalker 断句，主线程）；PDF/文章走 `deepParse/chapterExtractor` 纯文本 → `chunkingService` 两级分块（h2/h3 硬边界 + 1500 字软边界）→ 主进程命令 `write_chapter_phase1` 原子写 3 表。
- **向量化**：`embeddingService`（SiliconFlow BAAI/bge-m3, 1024 维，代理转发）→ 主进程命令批量写 `chunk_embeddings`。失败静默，不阻塞主流程；`runBackfill` 后台补齐（BEV-44）。
- **状态管理**：记在 `mm_book_status`（`bookAnalysisService`）；模块级 Set 防重（phase1Running、sweptBooks）。
- **上下文注释的超时口径**（`contextAnnotationService`，2026-08-03）：该链路的 system 消息塞的是**整章全文**（≤30000 字 ≈ 6000+ prompt token），不是普通短 prompt——实测 deepseek-v4-flash 正常返回要 29.6~96s。故 `ANNOTATE_TIMEOUT_MS = 120s` 且传 `retryOnTimeout: false`（超时重发同一个大 prompt 只是把耗时和 token 成倍烧掉；失败的 chunk 仍是 `context_text IS NULL`，下轮触发原样重试）。原值 30s 压在正常耗时下沿，平时被 DeepSeek 的快响应掩盖，一旦上游变慢就大面积判失败——341 块的英文书 10 分钟只落 9 条注释。
- **注释不会自愈**：注释跑在前端渲染进程，关掉 app 即中断，且重启后停在首页**不会自动续跑**——必须命中上面三个触发点之一（重新导入 / 进主题工作台 / 打开阅读器）才继续。

## 资料与主题（主题书架合并，2026-09-13）

- **书架退役**：`LibraryPage`、书卡 / 磨砂文件夹（`BookCard`、`components/library/*`、`ui/book.tsx`）、资料库档位
  `librarySectionStore` 全部删除。资料（内部仍是 `books`）在「全部资料」里看全量，在「未归类」里看不属于任何主题的那部分。
- **归属口径**：一份资料属于哪个主题 = 主题页头 `book_ids`（`buildBookTopicIndex`），
  单一归属（正文 `[[book:…]]` 只是引用，见 `data-model.md`「单一归属」）；未归类 = 在这张索引里没有条目的书。未读 = `firstOpenedAt == null`。
- **导入默认落未归类**：文件 / 链接导入、浏览器扩展、插件、MCP `import_article` 都只落库，不写任何主题，也不催促整理。
  从主题工作区资料栏「导入资料」进来的例外：导入成功的书写进该主题 `book_ids` 并归到发起的文件夹（App 持有导入事件队列）。
- **资料列表页**：见上表 `MaterialsPage`。「全部」视图多一列「所在主题」chip（最多 2 个 + `+N`，没有写「未归类」）；
  格式 / 主题筛选只在全部视图，「未归入主题」这一档随书架退役（未归类有自己的分段）。
- **放进主题 / 移出**：`AssignTopicsDialog` 预先勾上「已同时包含全部选中资料」的主题，取消勾选 = 移出；确定后
  `setBooksTopics` 每个主题读一次写一次、`markUserEdit`，全部写完刷新索引，toast 汇总并可撤销（只撤这次真的改了的项）。
  正文里还 `[[book:]]` 引用着的书移出后仍算在主题里，toast 会说明。主题工作区的「从本主题移出」只解除关联，不删资料。
- **删除资料**只在全部资料 / 阅读壳的 ⋯ 做：确认弹窗写明它还在几个主题里，删除时同时从各主题 `book_ids` 摘掉。
- **订阅收录**：「收录」= `inboxStore.saveWithOrigin` 落库到未归类，toast「已收录到「未归类」」；只有这次新建了资料才带撤销，
  且期间已被放进主题的不撤。「收录到主题…」先收录拿到 bookId 再开放进主题弹窗，取消弹窗资料就留在未归类。
  已收录标签按 bookId 实时查归属：未归类 /「主题名前 10 字」/「「主题名」 等 N 个主题」。
- **旧分组迁移**：旧 SQLite `topics` 表 + `books.topic_id` 不删不改（MCP 仍在读）。主题首页在存在非空分组时显示横幅，
  迁移弹窗默认勾选非空分组，每组新建一个「未解答」（显示为待研究）主题、组内书写进 `book_ids`；与现有主题重名的跳过并在
  toast 里说明，toast 可撤销。横幅「已迁移 / 以后再说」记在 localStorage `wenji.legacyGroups`（结构见 [data-model.md](data-model.md)）。
- **打开一份资料 = 在它的主题里读**（2026-10-10 起整屏阅读页已退役）：归了主题的原文落到那个主题页开标签（普通态，⤢ 才专注），
  未归类 / 转写稿 / 窄屏进原文阅读壳 `ReaderFocusPage`。所在主题 chip 与放进主题在阅读器的一行文档头里，复制 ID / 删除资料在阅读壳的 ⋯；详见 [阅读器](reader.md)。
- **学习主题**是 `questions/` 下的 TipTap 原生文档（`.tiptap.json`，逻辑 `.md` 身份兼容旧链接），与旧书库分组是不同对象。
  主题内的资料文件夹只是组织视图（`materials`），界面限两层，删除文件夹不删资料；接线见 [状态与导航](state-navigation.md)。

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

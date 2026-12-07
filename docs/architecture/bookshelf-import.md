# 资料、内容导入与学习主题

> 最后核实：2026-12-07（架构 v2 收尾 C2：「在哪里」按现存文件重列；资料表换成「待整理」列表；语义索引写侧已断、界面流水线已删，改写成现状）· 更早核实 2026-09-13（主题书架合并：书架退役，导入默认落未归类，资料列表页、放进主题弹窗、`setBooksTopics`，订阅收录到未归类或主题，旧分组迁移）· 更早核实 2026-09-08（Chrome YouTube 视频导入；主题两级引用菜单与实际引用资料按书名归组；主题资料支持多层目录拖拽与指定目录导入；资料库磨砂文件夹与书籍空间；保留平铺与加入时间排序）· 下方索引/分类历史段落未在本次逐节核实。

## 在哪里

| 文件 | 职责 |
|---|---|
| `src/pages/TriagePage.tsx` | 待整理：还没放进任何主题的资料一张列表（搜索、格式筛选、加入时间排序、逐条或批量放进主题 / 删除）。跨主题的资料表（原 `MaterialsPage`）已删，资料都该在主题里 |
| `src/components/materials/` | `LibraryFilters`（筛选下拉）、`MaterialActions`（行与阅读壳的 ⋯ 动作）、`DeleteMaterialDialog`（删除确认）、`moveMaterials.ts`（放进主题 / 新建主题并放进，可撤销）、`BookInfoBar` |
| `src/components/topics/AssignTopicsDialog.tsx` | 放进主题弹窗：搜索、按状态分组多选、新建主题；资料列表、整屏阅读、订阅收录共用 |
| `src/services/topics/setBooksTopics.ts` | 批量改主题页头 `book_ids`（放进 / 移出），移出时清 `materials.placements`；返回变化供撤销 |
| `src/services/topics/legacyGroups.ts` | 旧 SQLite 分组 → 待研究主题的迁移与横幅标记 |
| `src/pages/InboxPage/CollectControls.tsx` | 订阅条目「收录 ⌄」与「已收录到 X」：收录到未归类 / 收录到主题 |
| `src/services/bookService.ts` | 导入编排与书库读写的界面入口（经 `books.*` / `progress.*`，界面没有 SQL）；导入后触发 AI 归类 |
| `src/services/parsers/` | 内容解析路由：EPUB / PDF / Article / Media（`getParser()`） |
| `src/services/fileService.ts` | 文件选择与扩展名校验（epub/pdf/mp4/m4a/mp3 等，BEV-214） |
| `src/services/zhihuFetch.ts` | 知乎回答抓取（主进程开隐藏窗口过风控，BEV-201） |
| `src/services/podcast/` | 播客：RSS / 小宇宙解析（BEV-250） |
| `src/services/lightweightAiService.ts` | AI 主题归类 + 摘要（DeepSeek，序列化队列，BEV-189） |
| `src/hooks/useBookImportPipeline.ts` | 只剩签名：原来阅读器打开时兜底建索引，触发已断（见下） |

## Chrome YouTube 导入

> **2026-11-23 起**：YouTube 视频（含插件收藏）落音视频资料 `format='transcript'`，不再走 article 导入，见 [阅读器](reader.md)「YouTube 来源文章播放」开头的说明；
> 插件重复收藏同一视频只更新标题与纯文本简介。下面是改版前的记录。

- `extension/content.js` 识别 YouTube watch / shorts / youtu.be 视频链接，提取标题与可用描述；没有描述也可保存。普通网页继续走 Readability。
- `extension_server.rs` 与 `extensionImportService.ts` 只对有效 YouTube 视频 URL 放宽空正文校验，仍走既有 article 导入与同 URL 更新逻辑，不增加 schema 或新 format。
- 原链接保留在 `books.source_url`；`ArticleReader` 根据来源 URL 显示独立播放器，旧 YouTube 文章也适用。文章 HTML 的消毒白名单不变。
- 播放器复用本地导入服务的只读 `/youtube/{videoId}` 页面，不携带导入 token；详见 [阅读器](reader.md)。本次无离线下载、字幕抓取或字幕时间同步，描述不等于字幕。

## 语义索引（切块与向量化）：写侧已断，读侧在服务

**现状（2026-12-07）**：

- **读侧**照常：`search.library`、`chunks.*` 在知识库服务里跑 `core/retrieval/` 的召回链（向量 + 全文检索 + 精排），无头 MCP 同一份。
- **写侧没有触发方**：界面那套流水线（`indexingService` 编排，`sentenceExtractor` / `chunkingService` 切块，`embeddingService` 向量化，
  `contextAnnotationService` 上下文标注，`bookAnalysisService` 记 `mm_book_status`）三个触发点（导入完成、主题工作台入口、阅读器打开）
  2026-11-09 起就断了，正式版不跑。架构 v2 任务 B3 用长任务探针确认后把界面这套代码整体删掉，服务里对应的 6 个老命令
  （`write_chapter_phase1`、`write_chunk_embeddings_batch`、`search_similar_chunks`、`search_chunks_fts` 等）一并删除；
  core 的写入函数（如 `core/vector` 的 `writeChunkEmbeddingsBatch`）保留但没有调用方。找回旧代码：`git show cb63824:src/services/<文件>`。
- **后果**：新导入的书没有段落块与向量，`mm_book_status` 没有它的行，`core/tools/indexState.ts` 按「索引构建中」处理，
  对外工具的语义检索把它们排除在外并如实告诉模型。老书已有的块与向量照常可用。
- **恢复方向**：在服务里做成后台任务 `jobs.run('indexing', bookId, …)`（契约 job kind 已有 `indexing`，可看进度、可取消、重启后标失败），
  计算重的部分进 B1b 计算线程；不要再从界面触发。

旧流水线的设计要点（留给重建时参考）：分块两级（h2/h3 硬边界 + 1500 字软边界），EPUB 句子边界依赖 epubjs 的 Section DOM；
向量 bge-m3 1024 维，批量写 `chunk_embeddings`，失败静默退回全文检索；上下文标注每块带整章全文，deepseek-v4-flash 正常返回要 30–90 秒，
超时设 120 秒且不重试。

## 资料与主题（主题书架合并，2026-09-13）

> **之后的变化（2026-12-07 核实）**：跨主题的资料表（`MaterialsPage`、`materialsViewStore`）已删，资料都该在主题里；不属于任何主题的叫「待整理」
> （侧栏一行 + `TriagePage`，见 [state-navigation.md](state-navigation.md)）。放进主题走 `moveMaterials` → `setBooksTopics.moveBooksToTopic`；
> 对外工具的导入入口是 `manage_files import`（不再是 `import_article`）。下面各条的「全部资料 / 未归类两档」按当时口径读。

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

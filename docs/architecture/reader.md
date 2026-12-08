# 阅读器（多格式）与翻译气泡

> 最后核实：2026-12-07（C2：hooks 清单、进度经服务 `progress.save`、删掉阅读栏三态与 `ReaderShell` 的现在时描述）· 更早核实 2026-10-10（原文页头合并 + 整屏阅读改主题页专注态，批①；YouTube 来源文章内播放器以下历史浮动阅读器段落未重新核实）· 更早依据：2026-09-13 阅读器三栏 + 标签页（已退役）、二次评审修复（翻译高亮初始化恢复按书查询）+ code-review 修复批次（P1 生命周期收口、P2×3 定位与降级）

## 阅读器装在哪（2026-10-10 起）

**整屏阅读页（`FullScreenReaderPage`，连同左栏「相关知识」`ReaderSidePanel`、窄屏 `ReaderKnowledgePanel`）已退役。**
`ReaderPage` 只有一种装法——嵌入（`embedded: ReaderEmbedded` 必填，`src/types/reader.ts`），外壳是 `src/components/wiki/EmbeddedBookReader.tsx`，用在三处：

- **主题工作区的「原文」标签**（article / pdf / epub；转写稿仍是原文卡片）。
- **主题页的专注态 = 整屏阅读**：同一个原文标签独占工作区，阅读器不重挂，只是外壳换了（见 state-navigation「主题工作区 · 专注态」）。
- **原文阅读壳 `ReaderFocusPage`**（App 的 `reader` 路由）：主题工作区接不住的原文——未归类、转写稿、窄屏（<1024 没有标签页）。长相同主题页（2026-10-10 阅读页统一）：打开是普通态——面包屑「工作台 / 资料」（从主题进来是「主题 / 主题名」）、宽屏一个书名标签（`SingleTabStrip`，✕ = 回来时那一屏；窄屏没标签，书名接在面包屑末尾、另有返回钮）；文档头 ⤢ 进专注（`appTopBarStore.readerFocus`：藏标签、面包屑接「/ 书名 ⤢ Esc 退出」），⤢ / Esc 退出专注。侧栏任何状态下都不自动折。顶栏右侧只留「···」（放进主题 / 复制 ID / 删除资料）。转写稿在这里走 `TranscriptReaderPage`。2026-11-23：未归类（待整理）的原文宽屏普通态顶栏不画面包屑，改成「‹ 待整理」返回钮（`AppTopBar` 的 triageBack），单标签条 `SingleTabStrip` 换成主题工作区同款白底小块。
- **订阅正文 `FeedItemReaderPane`** 用同一只文档头外壳（`ReaderDocHead.tsx` 导出的 `DocHeadBar` / `DocHeadSettingsButton` / `DocHeadFocusButton`）：左「源名 · 发布时间 · N 分钟」+ 收录分裂按钮（实心主色）/ 已收录到 X，右删除 · ⤢（只在速递标签里）；正文与资料里的文章同一张页面（页面名 + 正文，见下「文章 = 页面」），没有阅读设置。

`ReaderEmbedded = { focused?, onToggleFocus, topicRel?, onOpenTopic? }`：`focused` 是不是正处于专注态，`onToggleFocus` 是文档头 ⤢ 的进 / 出。

- **一行文档头 `ReaderDocHead`**：钉在正文滚动容器上方（三种格式一样，不随正文滚走），**不写书名**（标签条 / 面包屑上已有）。
  左「作者 · 格式 · 所在主题」+ 主题 chip：最多两枚（`TOPIC_CHIP_LIMIT`），当前主题包含这本书时排第一、实底（`aria-current`），
  其余收进「…」开放进主题弹窗；不写「N 个主题」计数。书不在当前主题里给「放进「主题」」（setBooksTopics，toast 可撤销）；
  没有当前主题又未归类时写「未归类」+「放进主题」。右三枚纯图标：目录（仅 EPUB）、阅读设置（仅 EPUB）、⤢（专注态里按下态）。
  旧的顶部工具行 `EmbeddedToolbar` 与 PDF 的 `header` 插槽已删；文章的 `header` 插槽只剩收件箱条目在用。
- **不沉浸**：`useReaderChrome({ immersiveEnabled: false })`，`immersive` 恒为 false。全局 `appTopBarStore.immersive` 已删；`readerFocus` 只记原文阅读壳的专注态（顶栏据此画面包屑）。全局侧栏任何页面都不自动折起，开合只听用户（折叠钮 / ⌘B）。
- **Esc 链**（`useKeyboardShortcuts` 的嵌入分支，window 捕获阶段）：关选区条 / 气泡 → 关目录 → 专注态时退出专注（`onExitFocus`）；用掉了就截断传播，承载页的 Esc（关标签）收不到；都没有就放行。键盘翻页只在 `active` 为真时生效。
- **文章 = 页面**（2026-11-23）：`ArticleReader` 外壳照总结页的 `DocCardFrame`（`components/wiki/docLayout.ts` 的 DOC_WRAP / DOC / DOC_CARD），
  页面名 `DOC_H1` + 元信息 `DOC_META`（作者、原链接 chip，系统浏览器打开）+ YouTube 播放器 + 正文；正文排版同 WikiEditor（`prose-sm wiki-lists wiki-headings`，链接 `--link` 蓝）。
  没有字体 / 字号设置、没有进度胶囊（进度照记照恢复，只是不显示）。页头在 `<article>` 外，`para:N` 编号不变，书角标、摘录位置、复制带出处照旧。
  底子仍是 `content_raw`，不读 wiki 里的 `.md` 快照（快照只在导入时写一次、不同步，段落也对不上 `para:N`）。
- **设置面板**：只剩 EPUB 的 `EpubSettingsSheet`，受控、没有自己的触发器，右上角「阅读设置」开；目录与设置互斥。EPUB 目录浮层 `TocPanel contained` 落在阅读区容器内。
- **进入阅读的副作用**：`enterReading(bookId)`。App 的 `openBookFromSidebar` 在导航前调；阅读器挂上后 `useEnterReadingOnce` 再补一次（同一实例同一本书不重复）。

**进度**：没有「当前书」单例，所有实例读写同一份 `bookStore.saveProgress`，打开时从 `book.progress` 恢复。两条防抖落库（EPUB 的 `useSaveProgress`、PDF / 文章的 `useNonEpubProgress`，均 2s）**卸载时若还有没到期的那一笔就立刻写**。进出专注态不重挂阅读器，所以不再需要「先 flush 再走」。`saveProgress` 同步先把进度发进实体缓存，再经 `progress.save` 落库（`services/library/progressWriter.ts` 按资料再防抖 1s 合并，窗口关时 flush）；`loadBooks` 整份重读前先 flush 并等没写完的进度落定（写失败也不挡读），否则重读可能读到旧进度并盖回内存。服务推回的 progress 批次比缓存里旧（lastReadAt 更早）的丢掉（`services/api/libraryChanges.ts`）。

**多实例与隐藏**（批 B2b）：主题工作区可能同时挂着好几个阅读器（保活、分屏），也可能在同一次提交里卸载旧实例、挂上新实例（进整屏、移栏重挂）。

- **EPUB 拦 0 尺寸**：`useEpub` 两处尺寸监听（独立 ResizeObserver、`handleWindowResize`）量到宽或高 `<= 0` 直接跳过——不清 `_stageSize`、不 `resize`、不 `display`。容器被 display:none 藏起时按 0 排版会把位置排跑偏。承载方保活隐藏时也改用 visibility 保留布局（见 state-navigation「主题工作区」）。
- **EPUB 初始位置跟随到首次 display**：`initialCfiRef` 在这本书首次 `rendition.display` 之前每次渲染跟随传入的 `initialCfi`，调 display 那一刻起冻结；换 `source` 算另一本书，重新跟随。新实例的首次渲染早于旧实例卸载时补存进度，定死在首次渲染会从旧位置开始。
- **PDF 跳页不找 DOM**：恢复初始位置、`jumpTo`、查找跳页都按排版算出的页位置（`pdfLayout`）直接设自己滚动容器的 `scrollTop`，两份 PDF 同挂也不会串。

## 在哪里

| 文件 | 职责 |
|---|---|
| `src/pages/ReaderPage/` | 阅读器主壳目录：`index.tsx` 四格式分流兜底 + `useReaderPage.ts` 编排容器 hook（挂全部 store/副作用/子 hook）+ `hooks/`（`useReaderChrome` / `useBubbleActions` / `useReaderReconcile` / `useCoverPhase` / `useSaveProgress` / `useReaderHighlights` / `useReaderLocate` / `useEnterReadingOnce`）+ `components/`（EpubReaderView / EpubSettingsSheet / EpubReaderArea / NonEpubReaderView / ReaderDocHead / SelectionOverlay）+ `helpers.ts`/`glass.ts`/`viewTypes.ts`。对外导出 `ReaderPage` |
| `src/pages/ReaderFocusPage.tsx` | 原文阅读壳（App `reader` 路由）：未归类 / 转写稿 / 窄屏 |
| `src/components/wiki/EmbeddedBookReader.tsx` | 阅读器外壳：原文标签、专注态、阅读壳共用；焦点上报（含 iframe 内按下） |
| `src/pages/TranscriptReaderPage.tsx` | 音视频转写稿专用阅读页（BEV-217） |
| `src/hooks/useEpub.ts` | EPUB 全生命周期（epubjs）：rendition、CFI、高亮、选区（含状态机详见下）、resize（约 30KB） |
| `src/hooks/epub/selection/` | 选区检测模块：`selectionArbiter.ts`（纯决策状态机，三信号源协调）+ `selectionSnapshot.ts`（DOM 快照/坐标换算）+ `attachSelectionListeners.ts`（事件接线）+ 单测 |
| `src/hooks/useNonEpubProgress.ts` | 非 EPUB 进度：`page:N` / `para:N` 格式，2s 防抖落库 |
| `src/hooks/useChapterReadTimer.ts` | 章节阅读计时（30s 阈值、后台排除、5min 空闲超时） |
| `src/components/PdfReader/` `ArticleReader/` `PlainTextReader.tsx` | PDF（PDFium 后台线程，见下「PDF 阅读器」）/ 网页文章 / 纯文本渲染器 |
| `src/components/SelectionActionBar/` | 选区操作条：引用 / 高亮 / 笔记 / 翻译 / 摘录 / 复制 / AI 伴读（按阅读器给哪些回调出哪些格） |
| `src/pages/ReaderPage/hooks/useReaderHighlights.ts` `components/highlights/` | 阅读页的高亮与笔记：交互状态、浮条、笔记卡片、笔记浮层（见「高亮与笔记」） |
| `src/components/TranslationBubble.tsx` | 翻译气泡：word/sentence/paragraph 三形态自适应 |
| `src/components/TocPanel.tsx` | 目录浮层（仅 EPUB，文档头的目录图标开） |

## 高亮与笔记（2026-12）

文章、EPUB 与 PDF（2026-12-08 起）上能高亮、写笔记；纯文本 / 不在库里的书（transient）画不了，操作条照旧给「摘录」。

- **数据就是摘录页**：一处高亮 = 这份资料摘录页里一条带位置的摘录（`services/wiki/highlights.ts` 读写）。
  颜色写在出处链接上（`[[book:<id>?pos=…&color=green]]`，默认黄不写），笔记是条目后的 `笔记：` 块，id = 条目最后一段的块 id。
  没有新表，旧的带位置摘录打开就是黄色高亮；用户在摘录页手改，索引一更新阅读页就重读（`useBookHighlights`）。
- **交互**：操作条「高亮」用上次的颜色（本机 `reader.highlightColor`）直接涂上并写进摘录页；「笔记」先涂上再开笔记卡片，
  卡片上取消就连这次的高亮一起撤掉。点已有高亮出浮条（换色 / 笔记 / 复制 / 删除）。同一时间只开一张卡（`useReaderHighlights` 管状态，
  `components/highlights/` 是卡片、浮条、笔记浮层）。右上角「笔记 N」打开这本书全部高亮与笔记，按原文顺序，点一条跳回去。
- **文章怎么画**：不往正文里插 `<mark>`（会打乱段落编号、KaTeX、复制带出处），把摘录原文按 `para:N` 起找、空白归一后落回 Range
  （`ArticleReader/highlightAnchors.ts`），用 CSS Custom Highlight API 上色，注册名带实例 id（同屏可能挂几篇文章）。
  写过笔记的多一道虚下划线，页边出同色小方块（`NoteMarkers`）。jsdom 没有 `CSS.highlights`，测试只算 Range。
- **PDF 怎么画**：位置是字区间 `page:页:起-止`（见下「PDF 阅读器」），`PdfReader/pdfHighlights.ts` 落回字：字都抽出来时拿原文
  （忽略空白）核一下，核不上按原文在起始页里找；按字划选之前存的整页摘录 `page:N` 也按原文在那页里找，找到就是一处高亮。
  每页的叠加层上画色块（`var(--hl-*)`，multiply 叠在图上），写过笔记的加虚下划线，页边灰色气泡与文章共用 `NoteMarkerRows`。
  点中判断、弹层锚点、跳回去闪一下由 `PdfReader` 实现 `ReaderHandle` 的 `highlightAt / highlightAnchor / revealHighlight`；
  「笔记 N」放在 PDF 自己的工具栏上（右上角浮的那组会压住查找按钮）。
- **EPUB 怎么画**：epubjs 批注层（`useEpub.addHighlight(cfi, id, { fill, underline, onClick })`），SVG 属性读不到 CSS 变量，
  颜色由 `lib/highlightStyles.resolveHighlightColor` 先解析好；颜色或笔记变了就拿掉重画那一处。

## YouTube 来源文章播放

> **2026-11-23 起 YouTube 视频不再存成文章**：粘贴 / 助手 / 插件 / 订阅四个入口都在 `bookService.importBook` 开头按视频 ID 分流到
> `importYouTubeVideo`，落 `format='transcript'`（规范链接 `watch?v=<id>`、按视频 ID 查重、简介转纯文本进 `content_raw`），
> 打开走音视频页 `TranscriptReaderPage`：一律当视频、播 yt-dlp 取的在线流（播放器复用 `ArticleReader/YouTubeStream.tsx` 的同意 / 安装 / 错误界面），
> 流过期报错时跳过缓存重取、跳回原时间。「提取文字」先拿视频字幕（主进程 `youtube/media.ts` + `subtitles.ts`：原语言、人工优先、
> 自动字幕去重合并成句，直接写 `transcript_segments`），没有字幕才下纯 m4a 音频到转写缓存再走百炼。存量 YouTube 文章由
> `services/youtubeArticleRepair.ts` 启动时改一次（settings `youtube_article_to_transcript_done`）。
> 下面是文章内播放器的老说明，`ArticleReader` 里的播放器还留着给漏网的老文章兜底。

- `ArticleReader` 用 `services/youtube.ts` 从 `sourceUrl` 识别视频 ID，在正文上方挂独立的 `YouTubePlayer`；切换资料通过 key 卸载旧播放器，不把 iframe 写进正文。
- 桌面 app 通过 `get_youtube_player_url` 获取本地 HTTP 包装页地址；`packages/desktop/src/localServer.ts` 的 `/youtube/<id>` 只接收合法视频 ID，返回固定 HTML，内嵌官方 YouTube 播放器。HTTP 包装页让 WebView 自动提供 Referer，避免直接从 `app://` 页面嵌入缺少来源；浏览器预览直接使用官方 embed。
- 复用本地插件服务端口 17872–17876，主应用 CSP 仅为 frame-src 增加这五个回环地址。包装页有独立 CSP，无 App IPC、导入 token 或用户正文。播放器不自动播放，提供 YouTube 原链接；服务失败不阻塞阅读，YouTube 自身的登录或禁嵌提示由官方播放器显示。
- 浏览器实测播放器加载成功，但点击播放触发 YouTube 登录／非机器人确认，未验证完整播放；macOS 正式版 WKWebView 播放仍需实测。未实现离线播放、字幕抓取或同步。
- **在 app 里播放**（2026-11，桌面版）：有的网络（IP 被 YouTube 标记）下嵌入播放器一律弹「请登录证明你不是机器人」，app 里又登不了 Google。播放器下方提示行有「在 app 里播放」（上传者禁嵌的提示卡里也有），点了改由主进程用 yt-dlp 取音画合一的 mp4 直链（通常 360p），交给自己的 `<video>`；选过哪种记在 localStorage `youtube.player`，下次照用，「改用 YouTube 播放器」切回。
  - 主进程在 `packages/desktop/src/youtube/`：`ytDlpTool.ts` 第一次用时从 yt-dlp 官方 GitHub 下「目录版」压缩包（macOS 约 54MB，单文件版每次启动要解包约 30 秒所以不用），按同页 SHA2-256SUMS 校验后解到 `<userData>/tools/yt-dlp/`，装完试跑一次；每 3 天后台查一次新版。`stream.ts` 跑 yt-dlp（`youtube_stream_resolve`），JS 解题借 app 自己的可执行文件当 Node（`ELECTRON_RUN_AS_NODE=1`；将来若关掉 Electron 的 RunAsNode fuse 这里会坏）。
  - 不登录被拦时回 `login-needed`，界面问用户是否借用 Chrome 里已登录的 YouTube 账号（同意记在 `youtube.chromeLogin`）。`chromeLogin.ts` 只在 macOS：按 Local State 最近用过的账号找带登录 cookie 的 Chrome 资料夹，拷一份 Cookies 库读 youtube.com 的 cookie，钥匙串「Chrome Safe Storage」解密（系统会弹窗），写成 0600 临时 cookies.txt 给 yt-dlp，跑完即删；内存里留半小时免得反复弹钥匙串。Windows 的 Chrome 用 App-Bound 加密解不开，报「只支持 Mac」。
  - 2026-11 实测否掉的路：YouTube.js + BgUtils（BotGuard PO token）在 Electron 里流请求大多 403、WEB_EMBEDDED 参数过时；`--cookies-from-browser chrome` 会挑到 Gemini 侧栏那份小 Cookies 库（`Default/Storage/ext/glic/...`），所以自己读。

## PDF 阅读器（2026-12-05 起）

阅读器里的 PDF 不再用 pdf.js 在界面线程上画：解析、画页、抽文字、整本查找都在 PDFium（@embedpdf/engines 的 direct engine，wasm）
的后台线程里（`src/services/pdf/pdfium.worker.ts`，界面入口 `pdfiumClient.ts`，全应用共用一条）。原因：pdf.js 的画页在界面线程，
打开一本 500 页的书卡 0.3–0.5s，拖宽窄 / 面板开合时每帧换倍数重画，单帧卡到 245ms。

- **排版纯计算**（`pdfLayout.ts`）：页面尺寸一开文档就全知道，按倍数算每页位置，只挂视野前后各 1 页；跳页直接设 `scrollTop`。
- **尺寸变化不重画**：页框与叠加层立刻跟新倍数（叠加层按 PDF 点铺好，整层 `transform: scale`），位图先被 CSS 拉伸，
  倍数停住 150ms 才按新倍数要新图。倍数一变按视野顶边那页的同一比例放回滚动位置。
- **贴图零拷贝**：后台线程把像素转成 ImageBitmap 转交过来，`bitmaprenderer` 直接放进 canvas。一页像素封顶 16M（放大到 400% 时降清晰度）。
- **排队**：PDFium 一次一件事；看得见的页 > 预画 > 缩略图，同级后来的先做；滚走的页撤单（已开始的画完丢掉）。查找停手 250ms 才找。
- **按字划选**（2026-12-08 起，取代透明 span 文字层）：后台线程按页给每个字的框和文字（`text` 请求 → `PdfPageGlyphs`，
  序号 = PDFium 的 char index，补出来的空格 / 换行也占号），界面排成行、拼好整页文字（`pdfPageText.ts`：同段的行接空格、
  中日韩直接接、行尾连字符去掉、段尾短行或大行距断段）。划选由 `usePdfSelection` 自己算：按下点落在哪个字前面、每帧最多算一次终点、
  可跨页、贴边自动滚，双击按 `Intl.Segmenter` 选词、三击选行，Shift+点延伸，Esc 清掉。选区、查找命中、跳转闪烁都画在每页一层
  按 PDF 点摆放、整层缩放的叠加层上（`PdfPage`，multiply 叠色）；页面只收这一页的两个数字，拖选时只有起止所在的页重渲。
  不用浏览器选区的原因：span 的字体与原文对不齐，选区偏、拖着跳段。Cmd+C 走 copy 事件（`beforecopy` 里放行菜单的「拷贝」）。
- **字级位置**：`page:<页>:<起>-<止>`，跨页 `page:<页>:<起>-<止页>:<止>`（`types/reader.ts formatPdfRange / parsePdfRange`）。
  前缀仍是 `page:<页>`，只认页的老代码照旧当页码。引用、摘录、复制带出处都用它；`jumpTo` 认到字区间就滚到那一行并闪一下。
  翻译的上下文句子按字区间在整页文字里找句末标点（同页才找）。
- **没内嵌的中日韩字体**借系统字体（`pdfFonts.ts`，按平台列候选，后台线程同步读）：主进程 asset 协议只放行系统字体目录下的字体文件
  （`protocol.ts systemFontAllowed`）。不用 EmbedPDF 默认的 CDN 字体（不偷偷联网）。
- 助手看页图（`pdfPageImage.ts`）、导入解析（`parsers/pdf.ts`）等后台用途仍是 pdf.js，没动。

## 支持格式

| 格式 | 渲染器 | 进度位置格式 | 选区 |
|---|---|---|---|
| EPUB | useEpub (epubjs) | `epubcfi(...)` | ✅ |
| PDF | PdfReader (PDFium 后台线程, 只挂视野前后各 1 页) | `page:N`（选区 `page:N:起-止`） | ✅ 按字 |
| 文章 | ArticleReader | `para:N` | ✅ |
| 转写 | PlainTextReader | `para:N` | ❌ |

## 关键数据流

- **选区 → 翻译（两步触发，非一步）**：`mouseup` 快照 SelectionParams → 显示 **SelectionActionBar** → 用户点「翻译」→ DeepSeek API → 显示 **TranslationBubble** → 「存为摘录」写进摘录页（带位置的就成了一处高亮，由 `useReaderHighlights` 读回来画）。老 `translations` 表只读：打开书时 `translationStore.loadBookTranslations(bookId)` 按书查询画旧高亮。
- **进度**：EPUB 用 CFI；非 EPUB 用 `page:N`/`para:N`；≥95% 自动记为 100%（完成态）。
- **进度落盘**：`useSaveProgress` → `bookStore.saveProgress`：先发进实体缓存（界面马上看到），再经 `services/library/progressWriter.ts` 调服务的 `progress.save`（按资料防抖 1s；服务端合并排队中的写入，值没变不写）。阅读进度是独立实体，不牵动书库列表（契约 §3）。
- **阅读栏三态**（2026-08-22 画布阅读栏的 docked / float / maximized，连同 `readerPlacement.ts`、`useReaderPlacement.ts`）随画布线退役已删；设置键 `reader_placement` 仍在登记表里但没有读方。阅读器现在装在主题工作区的原文标签与原文阅读壳里，见上「阅读器装在哪」。
- 外壳契约 `ReaderShell`（形态 / 放大缩小 / 拖窗把手）随阅读栏三态一起删了，`src/types/reader.ts` 里已没有它。

## 约束（改代码前必读）

- CFI 是唯一跨会话稳定的位置标识；rendition 任何重建后必须从 CFI 恢复。
  - **降级策略（P2 修复）**：`display(initialCfi)` 若因 CFI 损坏而 reject，catch 住后降级 `display()`（书首）；只有降级也失败才向上抛。
- WKWebView 默认 `user-select: none`，必须 `rendition.themes.override('user-select','text')` 才能选中。
- WKWebView 在 click 前会清空 selection，选区检测三并行信号源（mouseup / selectionchange / 250ms 轮询）由 `selectionArbiter` 状态机协调，arbiter.isPending() 标志用于 click 守卫。
  - **生命周期收口（P1 修复）**：`rendered` 回调每次触发时用 AbortController 一括清理前一轮 wheel/mousemove 监听器，防重复注册；effect cleanup 时 abort renderedAbort，确保卸载无监听器落地。
- 翻页锁（BEV-17）：动画期间丢弃再次翻页请求（discard, not queue）；`location.cfi` 变化自动关气泡。
- 样式用 `rendition.themes.override()` 运行时覆盖，非 CSS 注入。
- ResizeObserver 150ms 防抖后 `resize() + display()`。
- 单页模式固定 `flow:'paginated', spread:'none'`（BEV-23）。
- **选区定位降级（P2 修复）**：
  - `displayToCfi` 前若容器宽度为 0（布局未就绪），等一帧后重取；仍为 0 才放弃并 warn（防未布局时无谓重试）。
  - `getHighlightRect` 中 iframe 定位失败（find 返回 null）直接返回 null，不再 fallback iframes[0]（避免多列布局下坐标错位）。

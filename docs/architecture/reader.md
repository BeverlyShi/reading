# 阅读器（多格式）与翻译气泡

> 最后核实：2026-09-13（阅读器三栏 + 标签页，批 2；YouTube 来源文章内播放器以下历史浮动阅读器段落未重新核实）· 更早依据：二次评审修复（翻译高亮初始化恢复按书查询）+ code-review 修复批次（P1 生命周期收口、P2×3 定位与降级）

## 资料库整屏阅读与相关知识（三栏 + 标签页，2026-09-13）

`FullScreenReaderPage` 是 EPUB / PDF / 网页文章 / 转写稿共用的壳。**宽屏走三栏**：左边可收起的「相关知识」栏，右边是标签页阅读区，**正文是钉住的第一个标签**，左栏点开的知识页与它平级。形态与主题工作台同构——标签页那套（`pageTabs` / `usePageTabs` / `TabStrip`）是同一份代码，批 1 已把它去主题化。

- **标签**：`usePageTabs('book:<bookId>', { storageKey: 'readerTabs:<bookId>', pageExists })`。正文的 `book:<id>` 是**哨兵 rel、不是 wiki 页**，所以 `pageExists` 必须对它放行——`usePageTabs` 恢复标签前有一道 `pageExists(mainRel)` 门禁，不放行就永远读不回盘上的布局。键前缀与主题工作台的 `pageTabs:` 分开，互不污染。
- **正文子树恒挂载，只切 `hidden`**：条件卸载会让 EPUB/PDF 重挂，丢阅读位置并重新分页。
- 左栏 `ReaderSidePanel` 皮照 `TopicSidePanel`（288px / 收起 48px、`bg-sidebar`）。**收起状态记在 `localStorage` 的 `readerSideCollapsed`，默认收起**：打开一本书首先是要读它，正文宽度优先（主题页默认展开，是因为那边主任务本来就是挑资料）。
- **单栏时阅读区铺满、不套栏卡片**：不分栏是阅读的主场景，正文是主体，套一圈内边距与边框只白白吃掉宽度，标签条 `border-b` 直接压在内容上方。**一分栏就照主题页的栏区来**（留白 20/24、两栏间距 16、每栏一张 `rounded-xl border` 卡片、聚焦那栏描边走品牌色）——两栏紧挨着只剩一条线的话，看不出是两个各自独立的阅读栏。
- **本批不开分栏**：`TabStrip` 传 `split={false}` 且 `allowSplit={false}`（右键菜单里「分屏打开」灰掉），不接拖拽。分栏要先验证 EPUB 在连续变宽变窄下的重新分页，放在下一批。
- **沉浸模式只在渲染层强制正文**（不动 state）：标签条一藏，若屏幕上留着知识页就没有任何切回正文的入口；退出沉浸回到原来激活的标签。
- **窄屏（<1024px）原样退回旧形态**：正文 + 右侧 320px 的 `ReaderKnowledgePanel`（该组件保留），它内部仍是「列表 ⇄ 单页预览」两态，可返回列表或打开完整页。
- 内容总结取可信索引 `bookIdToSources` 的全部来源；概念/实体仅取这些来源的显式出链、关系和反向链接直接一跳，去重后展示，不扩散全库。
- 未配置目录、加载中、读取失败、部分索引失败与无关联资料分别反馈，不以旧根索引渲染当前资料。
- 主导航和阅读面包屑统一称「资料库」，内部 `library` / `bookId` 不变。

**已知的下一批要正面处理的**：① 跨 1024px 宽窄切换会换掉正文子树的父节点，EPUB 会重挂重排；② 允许分栏后正文标签若能移栏，正文同样换父节点——大概率要 portal 或把正文固定挂在一处；③ 左栏收展本身就在改正文宽度，EPUB 重新分页的防抖要先验。

## 嵌入模式（2026-09-14，原文在主题标签里直接读 · 批 B1）

**用途**：主题工作区点资料的「原文」，标签里直接显示阅读器正文，不再是「整屏阅读」信息卡。`ReaderPage` 传 `embedded={{ onOpenFullScreen }}`（类型 `ReaderEmbedded`，`src/types/reader.ts`）即进入嵌入模式；不传就是整屏，行为不变。只覆盖 article / pdf / epub，transcript 仍走 `TranscriptReaderPage`。使用方是主题工作区的「原文」标签（批 B2，`src/components/wiki/EmbeddedBookReader.tsx`；挂载上限、active 与整屏往返口径见 state-navigation「主题工作区」）。

与整屏的差异：

- **不沉浸**：`useReaderChrome({ immersiveEnabled: false })`，`immersive` 恒为 false，EPUB 点正文中间的切换、`setImmersive(true)` 都无效。`EpubReaderView` 同步全局 `appTopBarStore.immersive` 的 effect 在嵌入时整个跳过，卸载也不复位——嵌入的阅读器不许动 App 顶栏。
- **Esc 不离开**：`useKeyboardShortcuts({ embedded: true })` 的 Esc 链只剩「关选区条 / 气泡 → 关目录」，不退沉浸、不调 `shell.onClose`（调用方仍传一个空操作 shell，双保险）。这条 Esc 在 window 捕获阶段处理，用掉了就截断传播，承载页的 Esc 收不到；没东西可关就放行。键盘翻页仍只在 `active` 为真时生效，由承载页按标签焦点传。
- **工具按钮位置**：整屏时 EPUB 的目录 / 设置、文章的设置 portal 进 App 统一顶栏的 `actionsSlot`；嵌入时一律不 portal，渲染在阅读器自己的顶部工具行 `EmbeddedToolbar`（钉在容器顶上、不随正文滚）右侧，最右是「整屏阅读 ↗」（ghost / sm）。EPUB 目录浮层 `TocPanel contained` 定位在正文区容器内（absolute），不再贴视口右上角。设置抽屉（Sheet）仍是全屏遮罩式弹出，与整屏一致。
- **资料信息条**：`BookInfoBar`（`src/components/materials/`）= 格式色块 + 标题 +「来源域名 · 格式 · N月N日加入」，两种排法：`card`（浅底两行，右侧可挂动作，原文卡片 `BookOriginalBody` 也用它）与 `inline`（单行各自截断）。文章放进 `ArticleReader` 的 `header` 插槽（card，随正文滚）；PDF / EPUB / 纯文本放工具行左侧（inline）。
- **「整屏阅读」先写进度**：工具行按钮接 `vm.openFullScreen`（`useReaderPage`），先 `flush` 两条防抖进度再调 `embedded.onOpenFullScreen`。
- 「无法打开此书」兜底页在嵌入时不给「返回」钮（没有这一屏可离开）。
- **进入阅读的副作用**：`enterReading(bookId)`（`src/services/library/enterReading.ts`，目前只有「标记打开过」）。整屏由 App 的 `openBookFromSidebar` 在导航前调；嵌入由 `useEnterReadingOnce` 在书进 store 后调一次，同一实例同一本书不重复。转写未完成的 toast、书籍空间的保存守门属于入口门槛，不在共用函数里。

**进度共用**：没有「当前书」单例，整屏与嵌入读写同一份 `bookStore.saveProgress`，打开时都从 `book.progress` 恢复。两条防抖落库（EPUB 的 `useSaveProgress`、PDF / 文章的 `useNonEpubProgress`，均 2s）**卸载时若还有没到期的那一笔就立刻写**，以卸载时的最新位置为准；没有待写的不写。切走标签 / 关掉整屏的 2s 内翻的那几页不再丢，整屏阅读器同样受益。两个 hook 都返回 `flush`：清掉防抖计时器、立刻写掉没到期的那一笔，没有待写就不写，写掉后卸载不会再写第二次。嵌入的「整屏阅读」先 flush 再离开，`saveProgress` 同步先改内存，整屏阅读器首次渲染就读到最新位置。先改内存意味着库里暂时还是旧值：`bookStore` 记下没写完的进度写库，`loadBooks` 整份重读书单前先等它们落定（写失败也不挡读），否则从整屏返回主题时 `WikiPage` 挂载重读，可能读到写入前的旧进度并盖回内存（EPUB 写完库不再改内存，旧值会被防抖写回库）。

**多实例与隐藏**（批 B2b）：主题工作区可能同时挂着好几个阅读器（保活、分屏），也可能在同一次提交里卸载旧实例、挂上新实例（进整屏、移栏重挂）。

- **EPUB 拦 0 尺寸**：`useEpub` 两处尺寸监听（独立 ResizeObserver、`handleWindowResize`）量到宽或高 `<= 0` 直接跳过——不清 `_stageSize`、不 `resize`、不 `display`。容器被 display:none 藏起时按 0 排版会把位置排跑偏。承载方保活隐藏时也改用 visibility 保留布局（见 state-navigation「主题工作区」）。
- **EPUB 初始位置跟随到首次 display**：`initialCfiRef` 在这本书首次 `rendition.display` 之前每次渲染跟随传入的 `initialCfi`，调 display 那一刻起冻结；换 `source` 算另一本书，重新跟随。新实例的首次渲染早于旧实例卸载时补存进度，定死在首次渲染会从旧位置开始。
- **PDF 按页查找限定在自己容器里**：恢复初始位置与 `jumpTo` 用 `findPdfPage(scrollRef.current, n)`（`src/components/PdfReader/findPdfPage.ts`）只在自己的滚动容器里找 `pdf-page-N`。全局 `getElementById` 在两份 PDF 同挂时会拿到别人的同号页，停在第 1 页再把第 1 页存成进度。

## 在哪里

| 文件 | 职责 |
|---|---|
| `src/pages/ReaderPage/` | 阅读器主壳目录（BEV：拆分自原 1,144 行单文件，纯搬家零行为改动，最大 292 行）：`index.tsx` 四格式分流兜底 + `useReaderPage.ts` 编排容器 hook（挂全部 store/副作用/子 hook）+ `hooks/`（chrome/bubbleActions/reconcile/coverPhase/saveProgress；`useCitationJump` 随 agent 退役删除——引用跳转的唯一消费方是助手浮层）+ `components/`（Epub{ReaderView,TopBar,ReaderArea}/NonEpubReaderView/SelectionOverlay）+ `helpers.ts`/`glass.ts`/`viewTypes.ts`。对外仍导出 `ReaderPage` |
| `src/pages/TranscriptReaderPage.tsx` | 音视频转写稿专用阅读页（BEV-217） |
| `src/hooks/useEpub.ts` | EPUB 全生命周期（epubjs）：rendition、CFI、高亮、选区（含状态机详见下）、resize（约 30KB） |
| `src/hooks/epub/selection/` | 选区检测模块：`selectionArbiter.ts`（纯决策状态机，三信号源协调）+ `selectionSnapshot.ts`（DOM 快照/坐标换算）+ `attachSelectionListeners.ts`（事件接线）+ 单测 |
| `src/hooks/useNonEpubProgress.ts` | 非 EPUB 进度：`page:N` / `para:N` 格式，2s 防抖落库 |
| `src/hooks/useChapterReadTimer.ts` | 章节阅读计时（30s 阈值、后台排除、5min 空闲超时） |
| `src/components/PdfReader/` `ArticleReader/` `PlainTextReader.tsx` | PDF（pdfjs）/ 网页文章 / 纯文本渲染器 |
| `src/components/SelectionActionBar/` | 选区操作条（目录）：翻译 / 灵感 / 收藏三入口 |
| `src/components/TranslationBubble.tsx` | 翻译气泡：word/sentence/paragraph 三形态自适应 |
| `src/components/TocPanel.tsx` | 目录浮层（仅 EPUB；批 4 收进左栏） |
| `src/components/wiki/ReaderSidePanel.tsx` | 阅读器左栏「相关知识」：内容总结 / 概念 / 实体三组，点一条开成标签 |
| `src/components/wiki/ReaderKnowledgePanel.tsx` | 窄屏退回用的右侧知识栏（列表 ⇄ 单页预览两态） |

## YouTube 来源文章播放

- `ArticleReader` 用 `services/youtube.ts` 从 `sourceUrl` 识别视频 ID，在正文上方挂独立的 `YouTubePlayer`；切换资料通过 key 卸载旧播放器，不把 iframe 写进正文。
- Tauri 通过 `get_youtube_player_url` 获取本地 HTTP 包装页地址；`src-tauri/src/youtube_player.rs` 只接收合法视频 ID，返回固定 HTML，内嵌官方 YouTube 播放器。HTTP 包装页让 WebView 自动提供 Referer，避免直接从 `tauri://` 页面嵌入缺少来源；浏览器预览直接使用官方 embed。
- 复用本地插件服务端口 17872–17876，主应用 CSP 仅为 frame-src 增加这五个回环地址。包装页有独立 CSP，无 App IPC、导入 token 或用户正文。播放器不自动播放，提供 YouTube 原链接；服务失败不阻塞阅读，YouTube 自身的登录或禁嵌提示由官方播放器显示。
- 浏览器实测播放器加载成功，但点击播放触发 YouTube 登录／非机器人确认，未验证完整播放；macOS 正式版 WKWebView 播放仍需实测。未实现离线播放、字幕抓取或同步。

## 支持格式

| 格式 | 渲染器 | 进度位置格式 | 选区 |
|---|---|---|---|
| EPUB | useEpub (epubjs) | `epubcfi(...)` | ✅ |
| PDF | PdfReader (pdfjs, 预加载前后 2 页) | `page:N` | ✅ |
| 文章 | ArticleReader | `para:N` | ✅ |
| 转写 | PlainTextReader | `para:N` | ❌ |

## 关键数据流

- **选区 → 翻译（两步触发，非一步）**：`mouseup` 快照 SelectionParams → 显示 **SelectionActionBar** → 用户点「翻译」→ DeepSeek API → 显示 **TranslationBubble** → 收藏则写 `translations` 表 + `addHighlight(cfiRange)`。打开书时高亮初始化走 `translationStore.loadBookTranslations(bookId)`（按书查询，不做全表 IO）。
- **进度**：EPUB 用 CFI；非 EPUB 用 `page:N`/`para:N`；≥95% 自动记为 100%（完成态）。
- **阅读栏三态（阅读栏改版，2026-08-22）**：独立整屏阅读路由已退役，ReaderPage / TranscriptReaderPage 只在 CanvasWorkspacePage 的阅读栏里渲染（`embedded` 开关随之删除，尺寸一律 `h-full`）。三态由 `ResearchSidebar` 承载：
  - **docked**：贴在内容库侧栏右边的一条，真实挤窄画布（默认；宽度持久化 `ws_reader_width_topic` / `ws_reader_width_book`）
  - **float**：浮在画布上的一扇窗，拖顶栏移动、右/下/右下角三个手柄调大小；拖进左边缘带松手即贴回
  - **maximized**：铺满画布主体（内容库侧栏保留），Esc 或再点一下缩回
  三态一律**同一个 DOM 节点换 class/style，绝不换父节点**——换父会让 EPUB 的 iframe 重挂、丢阅读位置；后两态的定位基准上交给画布主体容器（`bodyRef`，relative），画布自身尺寸全程不变，React Flow 不会被压成 0 宽而乱视口。
  - 形态与浮窗几何落库（settings 表 `reader_placement`），跨会话记住；几何纯函数在 `readerPlacement.ts`，状态与手势在 `useReaderPlacement.ts`。
  - 顶栏「返回书架」按钮随整屏路由一并删除（无处可返）。顶栏本身是拖窗把手。
- **外壳契约 `ReaderShell`**（`src/types/reader.ts`）：形态 / 放大缩小 / 拖窗把手 / 关闭，两种阅读器共用同一份；阅读器不持有摆放状态，状态在画布主壳。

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

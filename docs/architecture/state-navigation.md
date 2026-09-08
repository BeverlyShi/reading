# 状态管理、Hooks 与页面导航

> 最后核实：2026-09-08（主题 TipTap 原生文档；主题文档右侧目录与 ReUI Scrollspy；主题详情面包屑返回；主题看板列头新建与卡片状态/删除菜单；保留主题详情和红绿灯几何校正） · 更早依据：画布线与大纲线整体退役（代码清退 76fd856 / f57813c）——画布相关的
> store / 页面 / hooks（`canvasStore`、`canvasCardStore`、`componentLibraryStore`、
> `CanvasWorkspacePage`、`ConversationCanvas` 及其 hooks）已全部删除，退役记录见 [canvas.md](canvas.md)
> 与 [outline.md](outline.md)。更早依据：应用外壳错误捕获机制（BEV-349）。
>
> 2026-09-06 补清：app 内置 agent 整体退役——`agentShellStore` / `agentSessionUiStore` 两个 store、
> `ChatPanel` 那一族组件与 hooks、`useActiveSessionId` / `useAgentAnchorDrag` 全部删除。引用跳转
> 这条链路一并消失（`citationJumpStore` 已于 2026-09-02 随画布/大纲退役删除，剩下的
> `ReaderPage/hooks/useCitationJump` 唯一消费方是助手浮层，本批删除）。
>
> 当前主导航为主题 / 书库 / 输出。来源、概念和实体通过主题工作台与 wiki 链接访问；旧画布相关段落仅作退役记录。

## 应用外壳与错误捕获（BEV-349）

**入口**：`src/main.tsx` 在应用初始化时：
1. 调用 `installGlobalErrorHandlers()`（开发态激活，生产构建 tree-shake）
2. 用 `<AppErrorBoundary>` 包根组件，兼容生产环境

**错误落盘（开发态）**：`src/services/errorLogSink.ts` 落盘至 `$APPDATA/dev-logs/error-log/error-log-{ISO时间戳}.ndjson`，捕获五类错误：
- `error`：window `error` 事件（JS 异常，capture 阶段，ErrorEvent 区分）
- `resource`：资源加载失败（img/link/script 等，capture 阶段非 ErrorEvent 的 error 事件，target 记录 src/href）
- `unhandledrejection`：Promise rejection
- `console.error`：开发者主动 `console.error` 调用（拦截后仍保留原始行为）
- `react-boundary`：React ErrorBoundary 捕获的渲染异常（含 componentStack）

激活条件：`DEV && isTauri() && window.__errorLogSink !== false`。可在浏览器控制台敲 `window.__errorLogSink = false` 禁用。

**兜底 UI**：`src/components/AppErrorBoundary.tsx` 轻量级 class 组件，生产态仍保留（无成本）；展示居中错误提示 + 重新加载按钮。开发态额外展示错误详情（message/stack）。

## Stores（Zustand，src/stores/）

| Store | 管什么 | 主要消费者 |
|---|---|---|
| `bookStore.ts` | **全局中枢**：书籍库存、导入、AI 分类动效、转写全流程（BEV-189/216；applyClassifyResult 合并多 set 调用 + patch 前实时判钉住、动效 timer 模块级管理；runTranscription 带 15 分钟无进度看门狗，BEV-298；转写成功/失败均**单次 set 原子清理** transcribingIds+transcribeProgress，无中间态；transcribeProgress 细粒度订阅于 ContentCard 内部） | 所有页面 |
| `appTopBarStore.ts` | App 级常驻顶栏与页面之间的细通道：右侧动作区挂载点（页面 createPortal 投按钮进来）+ 沉浸阅读时整条收起 | AppTopBar、LibraryPage、ReaderPage 视图 |
| `wikiStore.ts` | wiki 区域的根目录与扁平文件树（层级由 relPath 表达）+ 当前页 dirty 标记 | App、LibraryPage、wiki/输出各页与其 hooks |
| `wikiIndexStore.ts` | 全库索引的内存态（不落库）：全量重建 + 单页增量、编辑者归属对账与审查三态；`indexedRoot` / `error` 区分当前根的可靠索引与读盘失败 | LibraryPage、WikiReadingView、OutputEditor、usePageReview、useRelationMap |
| `translationStore.ts` | **单源化改造**：allTranslations 唯一数据源（去双数组同步）；bookTranslations 改为使用侧派生。只留阅读器一口加载：`loadBookTranslations(bookId)`（按书查询后**合并**进单源，不做全表 IO；全表口 `loadAllTranslations` 随词库页删除后已一并摘除） | ReaderPage、TranscriptReaderPage |
| `settingsStore.ts` | 阅读器设置（字体/字号/主题） | ReaderPage |
| `panelWidthStore.ts` | 左右面板宽度持久化 | ReaderPage |
| `transcribeProgress.ts` | 转写进度「视图态」派生（BEV-216）：Rust 事件 → 卡片可显示进度 | LibraryPage、转写流程 |

## 知识库关系地图

- `services/wiki/relationMap.ts` 从当前索引的五类页面与来源 `bookId` 建图，一书可连多个来源；
  不使用只保留一个来源的 `bookIdToSource` 枚举边。同端点边合并，但保留每种关系的方向；冲突红线、其余中性线。
- 普通页面的小图、大图、侧边弹出图使用完整关系网络及同一套持久坐标。学习主题只过滤展示相关范围，布局与坐标清理仍以完整可信索引为准；不采用独立局部布局。
  所有页面复用 `KnowledgeMap` 和 `GraphNodeGlyph`；输出星图及内外圈、面包屑、光标自动跟随已移除。
- `WikiPageShell` 持有普通地图实例、嵌入目标与放大状态；主页面是稳定锚点，预览焦点只影响右栏元信息。
  `KnowledgeMap` 在嵌入容器与 body 浮层之间切换，实例保留探索节点、世界视野中心及缩放；
  侧边入口重新打开时显式回到主页面。小图与大图均支持悬停预览、单击固定卡片、查看关系、打开文章与回到本页。
  从大图打开文章收回普通小图并保持探索状态；宽屏预览打开后即使右栏降档，地图仍可继续探索。
  仅放大模式捕获模态 Esc 和键盘焦点；输出放大入口先等待 `useWikiAutoSave.flush()` 返回成功。
- 输出页向地图提供本篇引用集合、出处块与插入回调；无引用保留空态，首条保存并进入索引后显示图，追加引用不重置视野。
  节点卡的本篇引用状态独立于全库输出引用计数；原文片段只读取当前焦点的有效引用块。
  从大图引用先收回，再调用编辑器 `insertWikiLink`，保留编辑器选择与实例；书和本篇不提供引用动作。
- `useRelationMap` 批量取书名，只有当前根索引完整、加载完成且无读取错误才允许清理坐标。
  列目录失败由 `buildWikiIndex` 抛出；store 保留同根旧索引、切根清旧索引，失败不得冒充空库。
- `useKnowledgeMapLayout` 调用 `forceWorker` 计算坐标，旧节点固定，新节点补位置；迟到任务不得覆盖新根或用户拖动。
  `knowledgeMapStorage.ts` 使用 SQLite `settings.wiki_graph_layout`，值为根目录到 `page:<rel>` / `book:<id>`
  坐标的映射，串行读改写；读取失败不覆盖存量，保存失败提示并可重试。这里不新增数据库表或迁移。
- 「未接入」只计算页面间有效边，书籍归属边不算；类型隐藏不会改变判定，也不检测孤立组件。

## 主题学习工作台（2026-09-08）

- `QuestionsPage` 保留三列学习看板，显示待学习 / 正在学习 / 阶段完成；移除正文重复标题与全局新建按钮，各列右上角以 shadcn Button / Tooltip 打开现有 InputDialog，新建直接写入对应列的旧状态值，再打开主题。卡片常驻 DropdownMenu，单选切换状态与拖动共用保存逻辑；删除使用 AlertDialog，明确删除主题文档（含迁移备份）、使入链失效，但不删除书库资料，失败保留弹窗可重试。内部状态及 `questions/` 文件目录保持兼容。
- `WikiPage` 仍持有唯一的主题文档与编辑器，通过 `useWikiDocument` 管理原生 JSON 正文、页头、自动保存和失败状态；资料关联写入 `book_ids`，与正文草稿一并安全保存。主题的 `WikiEditor` 直接通过 `document/onDocumentChange` 进出 TipTap JSON，移除 Markdown 源码入口；非主题页保持原编辑方式。旧主题在打开时转换并自动保存，有未审阅修改时先审阅再保存。原生未知节点或属性报错，避免编辑器静默删减内容。
- `WikiReadingView` / `WikiPageShell` 提供主题左栏扩展。左栏使用浅灰语义背景与 ScrollArea，`TopicMaterialsRail` 将显式关联原书、全部来源页及关联概念/实体平铺在默认展开的单层 Collapsible 文件夹中；数量是去重后的可见资料条目总数（原书与来源页各算一项），不新增资料分组模型。Attachment `size="sm"` 显示真实类型/作者，整条 Trigger 与 Actions 为平级按钮；来源笔记、概念和实体旁开只读预览，阅读原文与解除关联为独立动作。
- `TopicDocumentLayout` 在面包屑右侧提供「目录」按钮，默认收起；展开后正文与右侧目录通过 Grid 并排占宽，正文收窄，目录 sticky 保持可见。窄屏仍使用占宽目录，资料区置顶并限高滚动，不使用目录浮层。开关目录和单页/多栏切换不重建编辑器。
- `TopicDocumentOutline` 从主文档已渲染的 h1–h6 构建目录，用 MutationObserver 跟随编辑更新；采用 ReUI Scrollspy，宽屏监测 ColumnFrame 的正文纵向滚动容器，窄屏监测页面容器。点击平滑定位，滚动高亮当前章节，长目录自动显露当前项。通过 DOM resolver 映射标题并按容器坐标定位，不写入标题 ID、正文、磁盘或 URL hash；同名标题分别定位。
- 中央用一张低边界、无阴影 Card 容纳标题、学习状态、索引摘要及现有编辑器；摘要沿用索引从正文提取的 `page.summary`，不是新建字段。主题容器单独消除 WikiEditor 默认内边距，其他页面不变。单页/多栏切换保留 Card 与主编辑器挂载；右栏沿用关系图与分级收缩行为，主题单页右栏宽 280px（2xl 为 340px），多栏仍按原规则收缩。
- `wikiIndex.bookIdToSources` 保留每本书的全部来源，旧的首项映射继续供旧调用方使用。无来源页的原始资料也能关联；移出仅解除主题关系。
- `ImportModal` 回传本次实际成功导入的 book IDs；App 记录包含 wiki 根、主题路径和唯一ID的导入事件，文档成功加载后消费，防止再次返回主题时重复添加已移出的资料。导入失败与资料已入书库但关联失败分别反馈。
- 引用使用现有编辑器插入链接能力，完整 wiki 路径优先精确解析以区分同名文件，普通标题链接保持兼容。形成输出前先确保主题保存成功，将当前原生正文投影为 Markdown 后创建独立输出文件并保留原主题链接；页面仍有效时才进入输出编辑页；不会自动把主题设为学习完成。
- 主题审阅按原生顶层节点比较、保留与撤销，旧 Markdown 快照先迁移再比较；只读正文仍由 TipTap 渲染。JSON 属性与未改节点不经过 Markdown 往返；块 ID 与解析缓存变化不计入外部正文修改。文件变化仍在窗口聚焦时重读，无新增文件监听或外部 agent 写入工具。
- `AppTopBar` 不再查询旧 SQLite 分组，只呈现书库或书名，保留常驻动作挂载点与阅读沉浸态。主题、原文和输出的返回按钮仍沿用导航栈；主题详情 Card 上方新增 shadcn Breadcrumb「主题 › 当前主题名称」，点击「主题」先 flush 文档，成功后 reset 到主题列表，失败留在当前页。当前主题不可点击，长名称省略并通过 title 展示全文；宽屏、窄屏和多栏模式均与主文档 Card 左边缘对齐。

## Hooks（分层）

**全局（src/hooks/）**：`useEpub`（EPUB 生命周期）、`useBookImportPipeline`（语义索引流水线；phase1 防重由模块级 Set 托管，防 hook 重建后双跑）、`useChapterReadTimer`（阅读计时）、`useNonEpubProgress`（非 EPUB 进度）、`useKeyboardShortcuts`（全局快捷键，Escape 分层关闭）、`useNavigationStack`（导航栈，BEV-190）、`useCardDrag`（卡片拖到投放区的通用手势，投放目标靠 DOM 上的 `data-drop-id` 命中；学习主题三列改状态使用；书库拖动归组已移除）。

**页面级（ReaderPage，容器 hook 编排）**：`useReaderPage`（容器）+ `hooks/`：`useBubbleActions`、`useCoverPhase`、`useReaderChrome`、`useReaderReconcile`、`useSaveProgress`。

## 页面与路由（App.tsx，AppView 联合类型，无 router 库）

| AppView | 页面 | 说明 |
|---|---|---|
| `tab` (tab: questions/library/output) | QuestionsPage / LibraryPage / OutputPage | 三 tab：主题 / 书库 / 输出；`questions` 保持为学习主题的内部标识，书库不再带旧分组参数 |
| `reader` (bookId) | FullScreenReaderPage | 整屏阅读；顶栏「书库 / 书名」，返回按钮按导航栈回到来时的主题或书库 |
| `wiki` (rel) | WikiPage | wiki 根里的一页文档；主题的逻辑 `.md` 路径映射到原生 `.tiptap.json`，其余仍是 Markdown |
| `outputDoc` (rel) | OutputDocPage | 自己写的一篇文档（wiki 根 `输出/` 下的 markdown） |
| ~~`bookshelf`~~ / ~~`canvasWorkspace`~~ / ~~`vocabulary`~~ / ~~`devsearch`~~ | — | **已退役**：画布工作台整条路由随画布线退役（2026-08-30）删除，连同 `CanvasWorkspacePage` / `ConversationCanvas` / 大纲 rail / 大纲浮层 / 生成文章入口等（见 [canvas.md](canvas.md)、[outline.md](outline.md)）；内容库改为 `tab: library`；`VocabularyPage` / `__DevSearchPage` 两个无路由挂载的页文件已于 2026-09-02 删除 |

## 顶部主导航（2026-09-08）

- `AppNavigation` 替代全局 `NavRail`，顶部左侧为「主题 / 书库 / 输出」三个 Tab，右侧依次为 API 设置齿轮、书本图标与「深读」品牌；左侧预留 96px 为 macOS 红绿灯让位。顶栏高 56px，`tauri.conf.json` 的 `trafficLightPosition: { x: 12, y: 30 }` 将原生红绿灯向下调整，与 Tab 保持水平对齐。此处 y 是原生标题栏的 inset，不是圆点中心；当前 macOS 按钮高 14px、内部 y=9px，Tao 的标题栏高度为 `14 + inset`，所以圆点中心为 `inset - 2`，取 30 后落在顶栏中线 28px。内容区不加外层卡片，主题详情的 `TopicMaterialsRail` 保留。
- 样式依据 [ReUI `c-tabs-7`](https://reui.io/components/tabs/c-tabs-7) 的 `base-nova` 源码：透明底、选中下划线、数量徽标，使用项目已有 Base UI Tabs 和主题变量，无安装或全局样式覆盖。主题徽标沿用看板索引数量，仅在当前根索引完整、加载完成且无错误时显示；书库及输出因缺少同口径的可靠加载标志省略徽标。
- 详情页高亮沿用栈中最近的 Tab；点击当前 Tab 仍回列表，方向键只移动焦点，显式激活才经过现有未保存确认。未新增各 Tab 的详情或滚动位置记忆。
- 书库导入/排序、阅读目录/设置仍通过 `AppTopBar` 的 portal 槽显示；主题/输出新建等页面操作保留。阅读沉浸态同时收起全局导航和页面操作顶栏。
- 全局侧栏折叠状态与 `--nav-rail-w` 已移除；放大关系图的模态遮罩覆盖整个窗口。

## 导航约束（BEV-190 评审决策 B）

- 返回永远回「来时那一屏」：`useNavigationStack` 的 push/back/replace；顶部 Tab 切换用 `replace()` 替换当前视图。
- 阅读原文 → `push` 到 `reader` 整屏阅读；不再传旧分组的 `topicId`，返回按导航栈回到来时视图。tab 之间横跳走 `replace` 不压栈。
- 主题资料导入由 App 持有事件队列，通过文档消费回调确认；预览与主编辑器引用通过现有 context 协调。

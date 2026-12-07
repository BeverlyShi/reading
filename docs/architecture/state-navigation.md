# 状态管理、Hooks 与页面导航

> **部分过时（2026-12-07）**：知识库服务进程、接口契约、模型网关上线后，本文不少内容已不准，以 [backend-api.md](backend-api.md)、[knowledge-service.md](knowledge-service.md) 为准；重写排在架构方案 v2 收尾（C2）。

> 最后核实：2026-10-22（PR#734 侧栏改 概览 / 订阅 / 主题 三项 + 「置顶主题」一节（「+」新建、「待归类」），资料入口挪到主题首页右上角；每日速递挪进概览，订阅页去面包屑、「来源」筛选、分类在主题选择器里删除；切页不再整库重建索引；红绿灯 y=17，见「一级导航与视图」「订阅」「概览」）· 更早核实 2026-10-15（审查规则重定：待审查不再让页面只读，复制不带出处只在批注展开那一刻，待审查只在标签 / 清单行出一个小点，工作台审查提示条去掉）· 更早核实 2026-10-07（订阅页「动态 | 管理订阅」两视图：动态阅读列表、管理订阅表格与重试、主题选择器改名，见「订阅」）· 同日（侧栏分组名只开合、各组第一项「概览」；全 app 面包屑统一 16px，见「一级导航与视图」）· 同日（订阅页表格化：侧栏「订阅」下只挂主题与「未分类」，订阅源表格 / 删除消息；批 4 订阅源页退役改为订阅源筛选 + 消息表格，见「侧栏订阅子树」「订阅」）· 更早核实 2026-10-06（订阅中间栏并入全局侧栏）· 更早核实 2026-09-13（主题书架合并：一级导航改为主题 / 订阅 / 设置，资料库档位、书架与主题三列看板退役；新增资料列表页、侧栏固定主题、主题首页文件夹卡、主题工作区与资料页改版，见下「主题书架合并」一节）· 更早核实 2026-09-10（主题工作区改浏览器式页面标签页（标签／两栏分屏／拖拽／右键／快捷键／按主题持久化）；跨页复制统一带出处角标（只读源页写块 id、待审查页提示、列表项可引用）；主题引用菜单按主题／资料库分组；资料文件夹按书级去重并按标题搜索；完整资料 submenu 与命中关键词高亮；原书、来源、概念、实体叶项；跨页复制出处的标准 HTML 后备；主题两级资料引用与按书归组；主题多层资料文件树拖拽与按文件夹导入；资料库文件夹空间与保存导航保护；主题跨页链接显示；主题草稿关系实时更新；主题自定义 React/HTML 模块、文字编辑与环绕排版；主题原生文档；主题文档右侧目录与 ReUI Scrollspy；主题/资料库双入口与阅读知识侧栏；主题详情面包屑返回；主题看板列头新建与卡片状态/删除菜单；主题侧栏合并资料/关系与同排收起按钮，删除主题独立顶栏与笔记页头学习状态，资料条目单行与三点菜单；保留红绿灯几何校正） · 更早依据：画布线与大纲线整体退役（代码清退 76fd856 / f57813c）——画布相关的
> store / 页面 / hooks（`canvasStore`、`canvasCardStore`、`componentLibraryStore`、
> `CanvasWorkspacePage`、`ConversationCanvas` 及其 hooks）已全部删除，退役记录见 [canvas.md](canvas.md)
> 与 [outline.md](outline.md)。更早依据：应用外壳错误捕获机制（BEV-349）。
>
> 2026-09-06 补清：app 内置 agent 整体退役——`agentShellStore` / `agentSessionUiStore` 两个 store、
> `ChatPanel` 那一族组件与 hooks、`useActiveSessionId` / `useAgentAnchorDrag` 全部删除。引用跳转
> 这条链路一并消失（`citationJumpStore` 已于 2026-09-02 随画布/大纲退役删除，剩下的
> `ReaderPage/hooks/useCitationJump` 唯一消费方是助手浮层，本批删除）。
>
> 当前一级导航为 **概览 / 订阅 / 主题**，设置在底部（左侧常驻 `AppSidebar`；下面一节「置顶主题」，侧栏不再挂订阅分类与速递，见下「一级导航与视图」）；资料库档位、书架页与 `librarySectionStore` 已随主题书架合并退役。摘录、概念和实体通过主题工作区、整屏阅读（左栏与知识页标签）与 wiki 链接访问；旧画布相关段落仅作退役记录。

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
| `appTopBarStore.ts` | App 级常驻顶栏与页面之间的细通道：右侧动作区挂载点（页面 createPortal 投按钮进来）+ `readerFocus`（原文阅读壳的专注与否；顶栏据此画面包屑，不折侧栏） | AppTopBar、ReaderFocusPage |
| `wikiStore.ts` | wiki 区域的根目录与扁平文件树（层级由 relPath 表达）+ 当前页 dirty 标记 | App、QuestionsPage、wiki/输出各页与其 hooks |
| `wikiIndexStore.ts` | 全库索引的内存态（不落库）：全量重建 + 单页增量、编辑者归属对账与审查态（clean / dirty）；`indexedRoot` / `error` 区分当前根的可靠索引与读盘失败。`useWikiIndex` 挂载时只在该根还没建过索引（且没在建）时全量重建，切页不再整库重读；之后的新鲜度靠自己保存走单页增量、MCP / 助手写盘后 `mcpBridgeService` 通知重建、窗口聚焦重建（2 秒节流）。重建期间沿用上一版索引，不清空 | AppSidebar、QuestionsPage、MaterialsPage、CollectControls、WikiReadingView、usePageReview、useRelationMap |
| `translationStore.ts` | **单源化改造**：allTranslations 唯一数据源（去双数组同步）；bookTranslations 改为使用侧派生。只留阅读器一口加载：`loadBookTranslations(bookId)`（按书查询后**合并**进单源，不做全表 IO；全表口 `loadAllTranslations` 随词库页删除后已一并摘除） | ReaderPage、TranscriptReaderPage |
| `todoStore.ts` | 工作台首页待办：wiki 根 `待办.md` 的内存态，按根加载、写操作串行排队、写前重读盘、返回撤销快照；见下「工作台首页」 | TodoSection、useTodoAutoComplete、renameTopic |
| `topicPinsStore.ts` | 侧栏「置顶主题」里手动固定的主题（按 wiki 根分开）；见下「侧栏固定主题」 | AppSidebar、QuestionsPage、TopicWorkspaceHeader、WikiPage |
| `topicsHomeRequestStore.ts` | 别处请主题首页做的事（目前只有侧栏「置顶主题」旁的「+」= 新建主题）：先切到主题首页再挂 `newTopicPending`，主题首页消费后开新建弹窗；只在内存 | AppSidebar（经 App）、QuestionsPage |
| `feedTabRequestStore.ts` | 出处角标 `[[feed:]]` 被点（`request`，App 据此整页读那条原文）、「全部条目」回列表（`listSeq`）、开某一天的速递（`digest`，App 切到概览、`DigestBrief` 换到那一天） | App、FeedItemsWorkspace、DigestBrief、FeedCitationView、WikiMarkdown |
| ~~`feedSidebarStore.ts`~~ | 侧栏「订阅」子树的展开/收起：2026-10-22（PR#734）侧栏不再有订阅子树，随后连同测试删除 | — |
| `settingsStore.ts` | 阅读器设置（字体/字号/主题） | ReaderPage |
| `panelWidthStore.ts` | 左右面板宽度持久化 | ReaderPage |
| `transcribeProgress.ts` | 转写进度「视图态」派生（BEV-216）：Rust 事件 → 卡片可显示进度 | 转写流程 |

## 知识库关系地图

- `services/wiki/relationMap.ts` 从当前索引的五类页面与来源 `bookId` 建图，一书可连多个来源；
  连线只有三种（2026-10-17 需求四）：正文链接、主题收录（主题 → `book_ids` 的书与页头 `topic` 写它的总结 / 概念 / 实体）、摘录挂原文（`book_id`）。同端点边合并，但保留每种关系的方向；一律中性线。
- 普通页面的小图、大图、侧边弹出图使用完整关系网络及同一套持久坐标。学习主题只过滤展示相关范围，布局与坐标清理仍以完整可信索引为准；不采用独立局部布局。
  所有页面复用 `KnowledgeMap` 和 `GraphNodeGlyph`；输出星图及内外圈、面包屑、光标自动跟随已移除。
- `WikiPageShell` 持有普通地图实例、嵌入目标与放大状态；主页面是稳定锚点，聚焦栏当前标签只影响右栏元信息。
  `KnowledgeMap` 在嵌入容器与 body 浮层之间切换，实例保留探索节点、世界视野中心及缩放；
  侧边入口重新打开时显式回到主页面。小图与大图均支持悬停预览、单击固定卡片、查看关系、打开文章与回到本页。
  从大图打开文章收回普通小图并保持探索状态；宽屏开标签、分屏后右栏降到文字档，地图仍可继续探索。
  仅放大模式捕获模态 Esc 和键盘焦点；输出放大入口先等待 `useWikiAutoSave.flush()` 返回成功。
- 输出页向地图提供本篇引用集合、出处块与插入回调；无引用保留空态，首条保存并进入索引后显示图，追加引用不重置视野。
  节点卡的本篇引用状态独立于全库输出引用计数；原文片段只读取当前焦点的有效引用块。
  从大图引用先收回，再调用编辑器 `insertWikiLink`，保留编辑器选择与实例；书和本篇不提供引用动作。
- `useRelationMap` 批量取书名，只有当前根索引完整、加载完成且无读取错误才允许清理坐标。
  列目录失败由 `buildWikiIndex` 抛出；store 保留同根旧索引、切根清旧索引，失败不得冒充空库。
- `useKnowledgeMapLayout` 调用 `forceWorker` 计算坐标，旧节点固定，新节点补位置；迟到任务不得覆盖新根或用户拖动。
  `knowledgeMapStorage.ts` 使用 SQLite `settings.wiki_graph_layout`，值为根目录到 `page:<rel>` / `book:<id>`
  坐标的映射，串行读改写；读取失败不覆盖存量，保存失败提示并可重试。这里不新增数据库表或迁移。

## 页面标签页（2026-09-10）

宽屏 wiki 外壳是浏览器式标签页，取代原来「点链接往右追加一栏、多栏并排横向滚」的预览栏
（`usePeekColumns` / `ColumnBar` / `columnWidth` 全部删除）。

- **模型**：`pageTabs.ts` 是纯 reducer（`TabsState = { panes, focusedPane, closed, anchor, seq }`），
  一个标签一个页面并自带 `history` / `cursor` 前进后退；栏最多两个，栏 id（`pane-<n>`）与左右位置无关，
  位置只看它在 `panes` 里的下标。不变量由 `normalize` 统一兜住：空栏就地收掉、每栏 `activeId` 必须指向
  自己的标签、同一 rel 全局只开一个标签（撞上已开的就切过去）。`usePageTabs.ts` 只包 `useReducer` +
  宽屏门 + 键盘 + 持久化，UI 在 `TabStrip.tsx` 与 `WikiPageShell.tsx`。
- **主题标签**：每栏标签条第一个是当前主题页本身，钉住、无 ✕、不能关也不能拖；它所在的栏可以是右栏。
- **标签等宽**（2026-10-22，同 Chrome）：所有标签（含宿主、钉住的）基准 200、最窄 100，放不下一起等比例缩，再多横向滚动（滚动条隐藏，
  当前标签自动滚进视野）；点 ✕ 关掉一个后其余标签钉在原宽，鼠标离开标签条才重排，好连着点 ✕。
  主题正文那张 ColumnFrame 只建一次并始终挂载，切标签只是 `hidden`，编辑器实例、光标与滚动位置都不丢；
  其他标签的 PeekColumn 同样保持挂载。
- **链接行为**（2026-11-21 改）：任何标签正文里点链接 = 在来源标签右边开新标签并切过去，原页留在原标签
  （以前未钉住的标签是本标签内跳转，原页像是丢了）；同一来源连着开几个按先后排在它右边（`openerId`，不持久化），
  已开着就切过去；⌘/Ctrl 点 = 后台开标签不切换；⇧ 点 = `openBeside` 开到另一栏（单栏就在右边分出一栏）。
  标签内 `navigate` 与前进后退仍在（订阅条目 ‹ › 用）。左侧资料栏、关系图、出处角标的
  `openPeek(rel, opts)` = 在聚焦栏开新标签并切过去，`readOnly` 与 `blockId` 定位语义不变。
- **分屏与拖拽**：标签用 pointer 手势拖动（`useTabDrag.ts`，与资料树 `useCardDrag` 各认各的
  `data-*` 命中属性），拖动中其余标签按 `insertIndex` 算出的落点 transform 让位，松手才派动作。拖到内容
  区左/右缘 15% 投放区在那一侧新开一栏，拖到另一栏标签条 = 移过去；每栏标签条右端「关闭此栏」仅分屏时
  出现，某栏空了自动收栏，关主题那一栏时主题标签并进另一栏首位。钉住区与未钉住区不互相插队。
- **右键菜单**（`ui/context-menu`）：关闭 / 关闭其他 / 关闭右侧标签 / 钉住·取消钉住 / 在右侧分屏打开
  （已分屏时是「移到另一栏」）/ 复制页面链接（`[[标题]]` 进剪贴板）；主题标签只剩复制可用。
- **键盘**：Esc 关聚焦栏当前未钉住的标签（焦点在编辑器/输入框里时让给它们，靠 `lib/keyboard.ts` 的
  `isEditableTarget` 判定）、⌘W 同上（钉住的按不动，但一律 `preventDefault`）、⌘⇧T 恢复最近关闭
  （栈上限 10）、⌘1…9 跳到聚焦栏第 n 个标签（⌘9 恒是最后一个）。带 ⌘/Ctrl 的三组在编辑器里照样生效。
  mac 原生菜单的 File ▸ Close Window 与 Window ▸ Close Window 都绑着 ⌘W 且先于网页处理，所以
  主进程 `packages/desktop/src/main.ts` 的 `buildMenu()` 换掉默认菜单，去掉 Close Window 把 ⌘W 让给前端。
- **持久化**：`pageTabsStorage.ts` 的 `serializeTabs` / `hydrateTabs` 是纯函数，按主题存 localStorage
  键 `pageTabs:<主题rel>`，写入 debounce 300ms。只存标签的 rel / history / cursor / pinned / readOnly /
  main 与两栏形状（激活与聚焦用下标表示），不存 `closed` / `anchor` / `seq` / 标签 id。恢复时拿当前索引筛：
  页面没了的标签整条丢掉、历史里没了的条目剔掉并修 cursor，坏 JSON 直接当没存过；主题标签的 rel 永远
  以当前打开的这一页为准。恢复发生在索引可查到主题页之后，恢复之前不写盘。
- **窄屏（<1024px）不启用**：`WIDE_QUERY` 门关掉标签页，退回上下堆叠的老版面，切窄时标签一并清掉。

## 主题书架合并（2026-09-13）

书架并进主题：一份资料可以同时属于多个主题，不属于任何主题的资料就是「未归类」。实施方案与偏离 demo 的决定见
[实施-主题书架合并](../实施-主题书架合并-20260913.md)，数据口径见 [data-model.md](data-model.md)。

### 一级导航与视图

2026-10-22（PR#734）起侧栏改版，照已验收原型（侧边栏设计方案 · App.dc.html）：

- `AppSidebar` 一级项三个：**概览 / 订阅 / 主题**，**设置**（与语言开关）在底部。点一级项 = 切根（`resetToTab`）：
  概览 → `home`（工作台首页，见下「概览」），主题 → `questions`（主题首页），订阅 → 全部范围的条目列表
  （`openFeedsFromSidebar({ kind: 'all' }, 'stream')`）。「订阅」在今天有未看条目（`unseenTodayCount > 0`）时带红点。
  一级项没有子列表、没有开合，原来的「工作台」分组名、各组「概览」子项与订阅子树都已删除。
- 一级项下面一节「**置顶主题**」（只在展开态渲染）：小标题右边「+」= `newTopicFromSidebar`（守门后 reset 到主题首页，
  经 `topicsHomeRequestStore.requestNewTopic()` 请主题首页开新建主题弹窗）；列表第一行「**待归类**」= 资料表的未归类筛选
  （`openUnclassified`：清掉搜索与格式筛选、主题筛选设成 `[UNCLASSIFIED]`，再 `jumpFromHome('questions', { page: 'materials' })`），
  只在有没放进任何主题的资料时出现（`useUnclassifiedBooks`，书库与索引就绪前一律当没有），其中有未读（`firstOpenedAt == null`）时带红点；
  下面是用户固定的主题（灰色「#」前缀，可拖动排序、悬停出 ×，见下「侧栏固定主题」）。一个都没固定时给一行灰字提示。
- 资料表不再挂侧栏一级入口：主题首页标题行的「资料」进全部资料，「待归类」直接进未归类筛选；资料表的上一级是主题首页（页头「‹ 资料」，Esc / ⌘[ 同样返回）。
- 折叠态只留三个一级项的图标，「置顶主题」整节不渲染，红点降级成图标右上角的小点（条件渲染，不是 CSS 隐藏）。
- `TabKey = 'home' | 'questions' | 'feeds'`。`AppView` 里与本次相关的几种：
  - `{ page: 'tab', tab }`：概览 `WorkbenchHomePage` / 主题首页 `QuestionsPage` / 订阅 `InboxPage`；
  - `{ page: 'materials' }`：资料表 `MaterialsPage`（一张表，未归类是主题筛选里的一项，筛选存在 `materialsViewStore`）；
  - `{ page: 'reader', bookId, from?, locate? }`：原文阅读壳 `ReaderFocusPage`，只接主题工作区接不住的原文（未归类 / 转写稿 / 窄屏），
    `from` 给面包屑用（第一段一律「主题」，第二段是来时的主题或「资料」；专注态接「/ 标题 ⤢ Esc 退出」）；归了主题的原文落到 `{ page: 'wiki', rel: 主题, openBook }` 开标签；
  - `{ page: 'feedItem', itemId }`：订阅下面的条目正文整页（窄屏、或点了出处角标；宽屏在全部条目的标签里读），归「订阅」。
    （`feedManager`「发现」一屏 2026-10-22 退役，并进管理源的添加订阅源面板。）
- 高亮（`activeTab`：栈顶是 `feedItem` 归订阅，其余取栈里最近的 `tab`）：
  - 订阅体系（列表 / 管理源 / 条目正文）亮「订阅」；
  - 停在已固定主题上（wiki 页，或从那个主题进的阅读壳）亮那一行；停在资料表（或从资料表进的阅读壳）上，筛的正好只有未归类时亮「待归类」，否则亮「主题」；
  - 其余按 `activeTab` 亮「概览」或「主题」。

### 跳到那一层

侧栏一级项 = 切根：`nav.reset({ page: 'tab', tab })`，清栈只留那个 tab。侧栏「置顶主题」里的行、面包屑的中间层与主题卡
= **跳到那一层**（`App.tsx` 的 `jumpFromHome(base, target)`）：先 `reset` 回某个首页，再 `push` 目标页，所以返回总是回到那个首页。
两个首页：概览待办上的主题标签以 `home` 为底；固定主题、主题页面包屑、资料表（主题首页右上角「资料」、侧栏「待归类」、
阅读壳面包屑「资料」、删除资料后）以 `questions` 为底（2026-10-22 起资料表挂在主题下面，原来以 `home` 为底）。
目标就是当前页（点正停着的固定主题）时不算离开，不弹未保存确认。订阅条目面包屑「订阅」同理是 `reset` 到订阅 tab。

### 订阅的入口与范围（2026-10-22 起侧栏不再有订阅子树）

2026-10-06 – 10-21 侧栏「订阅」下挂过「每日速递 / 全部条目（下挂分类）/ 管理源」子树，PR#734 整块删掉：
「订阅」只是一个一级项，速递挪进概览（见下「概览」），分类变成订阅页「来源」筛选的分组，管理源在订阅页工具条右侧。

- 范围仍存在 `inboxStore.scope`：`{ kind: 'all' } | { kind: 'folder', folderId: string | null }`（null = 虚拟分类「未分类」）；
  视图存在 `inboxStore.feedView`，只剩 `stream`（全部条目，默认）| `manage`（管理源）。分类只有条目视图：范围是分类时页面一律出条目。
  侧栏不再能把范围设成分类，点「订阅」= `setScope({ kind: 'all' })` + `setFeedView('stream')`，按分类看就是在「来源」筛选里勾整组。
- 单个订阅源与分类都是条目的筛选（`filters.feedIds`，见下「订阅」）；管理源表格里点源名 = 回全部条目、来源筛选只留它、时间放到「全部」。
- 全部条目是列表 + 标签工作区（`FeedItemsWorkspace`，持久化键 `pageTabs:feedItems`）：宿主标签藏起来、内容是列表；
  点一行开原文标签（`feed:<id>`，同一条只开一个），这时才出整宽页头 + 标签条，页头 ‹ › 在当前标签里原地换成列表的上一条 / 下一条
  （`readingRange` 的顺序）。侧栏点「订阅」发 `showFeedList()`（`feedTabRequestStore.listSeq`），工作区据此回列表（标签留着）；
  条目置 ignored 或没了，它的标签自动关。窄屏没有标签：点一行整页读（`feedItem`）。
- 出处角标 `[[feed:<id>]]`（速递正文、复制进主题总结的速递段落）被点：App 守门后 `openFeedItem` 整页读那条原文（push，返回回来时那一屏），
  不再切去订阅页开标签。
- 管理源工具条的「添加订阅源」与「还没有订阅源」空态开 `AddSourcePanel`（页内模态，不进导航栈）；面板里「去看看」= 回全部条目只看那个源，
  「导入为资料」= InboxPage 的 `onImportUrl` → App 带着网址开 `ImportModal`（`initialUrl`，停在「网址」页）。
- 范围指向的分类已不存在时退回全部（列表还没加载时不动）。

### 侧栏固定主题

- `stores/topicPinsStore.ts`，localStorage `wenji.topicPins` = `{ [wikiRoot]: rel[] }`，数组顺序即侧栏「置顶主题」里的顺序（排在「待归类」后面）。
  store 里的开合字段（`wenji.sidebar.topicsOpen` / `wenji.sidebar.pinnedOpen`）2026-10-22 起侧栏不再读，「置顶主题」一节总是展开。
- 任何状态都能固定，改成阶段完成也不自动取消，不设上限。入口：主题卡 / 工作区头部「⋯」菜单、工作区头部图钉、
  把主题卡拖进侧栏「置顶主题」一节（dataTransfer 类型 `application/x-wenji-topic`，值为 rel）。
- 种子：某个根**第一次**就绪且没有记录时，按 `mtimeMs` 倒序取最多 3 个研究中主题固定上；之后完全由用户管理，
  全部取消后留下空数组，不会再种一遍。
- 主题删除时 `removeRel`，改名时 `renameRel` 原位替换；渲染时 `selectPinnedRels` 过滤掉索引里已不存在的 rel，但不回写
  （索引短暂不全时不丢用户的固定）。

### 主题首页（QuestionsPage）

- ~~上层「资料」托盘~~：2026-10-06 随工作台首页拆出删除（`MaterialTrays.tsx` 已删），审查提示条也搬去了工作台首页（2026-10-15 起工作台也不再有提示条，见下）。
  页头面包屑 2026-10-22 起只有「主题」一格（主题是侧栏一级项，原「工作台 › 主题」）。
- 「主题」页头：搜索、「排序」、「资料」（2026-10-22 起资料表的入口，`jumpFromHome('questions', { page: 'materials' })`）、「地图」、新建主题
  （2026-10-07 状态分组批 1，原「文件夹 / 地图」分段控件已删）。侧栏「置顶主题」旁的「+」切到这一页后，页面消费
  `topicsHomeRequestStore.newTopicPending`，开新建主题弹窗（状态 未解答 = 待研究）。
  - 2026-10-22 起（原型「主题首页改版」方案 B）只留文件夹布局、不再按状态分组：列表 `TopicsTable`、看板 `TopicsBoard`、分组条 `TopicStatusBand`
    与「显示」面板都已删除。页头下一排状态筛选 `TopicsStatusFilter`（全部 / 研究中 / 待研究 / 阶段完成），页头「排序」下拉 `TopicsSortMenu`（最近编辑 / 名称）。
    筛选与排序落 localStorage `wenji.topicsDisplay`（`services/topics/topicsDisplayPrefs.ts`，单机、不分 wiki 根，默认 全部 / 最近编辑；
    老版本存的 layout / group / collapsed 读到直接忽略）。切筛选清空选择与原地改名；筛着某状态时「新建主题」默认该状态，
    新建（含旧分组迁移）出来的主题不在当前筛选里就切回「全部」；改状态到筛选之外的卡片直接消失（toast 可撤销）。
  - 「地图」是独立开关（aria-pressed，不落盘）：内嵌整库 `KnowledgeMap`，沿用它的交互（单击聚焦、双击打开）；地图里收起搜索、排序与状态筛选，再点回到文件夹。
  - 文件夹栅格 `TopicsFolders`：一个栅格列出当前筛选下的主题，`TopicFolderCard` 标题前带 `StatusRing`（可拖进侧栏固定）；
    多选的 Shift 区间按栅格渲染顺序。
  - 「⋯」是 `TopicActionsMenu`（固定 / 状态单选 / 重命名 / 删除），状态图标统一为 `StatusRing`（待研究空心圈 / 研究中半圈 / 阶段完成实心对勾）。
- 旧分组横幅 `LegacyGroupsBanner` 在状态筛选行下方、栅格上方，迁移逻辑见 `services/topics/legacyGroups.ts`。
- 改名 `services/topics/renameTopic.ts`：新建 + 删旧，改写全库指向旧主题的 `[[…]]`、`[文字](路径.md)`（含 URL 编码、
  尖括号写法）、页头 `topic`（与迁移前老页头 `relations` 各字段）与原生主题的 wikiLink 节点 / link 标记，全部 `markUserEdit`，并搬标签布局与固定列表。
- 状态显示文案 待研究 / 研究中 / 阶段完成（`STATUS_LABEL`），磁盘值 未解答 / 部分回答 / 已回答 不变。原 `QuestionColumns`
  三列看板与跨列拖动已删除，`pageView.groupQuestionsByStatus` 随之删除（2026-10-07 起由看板布局 `TopicsBoard` 重新提供，2026-10-22 随首页只留文件夹再次删除）。

### 资料列表与打开资料

- `MaterialsPage`：页头「‹ 资料」（‹ / Esc / ⌘[ 回主题首页，勾着资料时 Esc 先清勾选；2026-10-22 前是面包屑「主题 / 资料」）；资料是一张表（2026-10-13 起
  「未归类 | 全部」两档合并，未归类是主题筛选里的第一项），搜索、格式 / 主题筛选、加入时间排序、导入，筛选存在 `materialsViewStore`；
  行悬停出 阅读 / ⋯；勾选后底部浮条放进主题… / 删除。侧栏「待归类」与概览的待归类提醒进来时主题筛选只留「未归类」。
- 放进主题弹窗 `components/topics/AssignTopicsDialog.tsx` 是共用组件（资料列表、阅读器文档头的「…」/「放进主题」、阅读壳的 ⋯、订阅收录到主题），
  写入走 `services/topics/setBooksTopics.ts`，toast 可撤销。删除资料只在全部资料 / 阅读壳的 ⋯ 做（`DeleteMaterialDialog`）。
- **打开一份资料 = 在它的主题里整屏读**（2026-10-10，批①；取代 2026-09-15 的整屏阅读页）：资料列表主点击与「阅读」、主题首页托盘、
  概念 / 实体页尾的资料 chip、关系图书籍 chip、书角标、概览「最近」、订阅「已收录到 X」都走 App 的 `openBookFromSidebar`：
  宽屏且书归了主题（`from` 是主题页就用它，否则取 `buildBookTopicIndex` 的第一个）→ `{ page: 'wiki', rel: 主题, openBook: { bookId, position?, seq } }`
  （已停在那个主题页则 replace，否则 push；「最近」另记这本书）；主题页开 / 切到原文标签、把位置交给阅读器（普通态打开，2026-10-10 起不再直接进专注），处理完回调
  `onOpenBookHandled`，App 用栈的 `replace` 把 `openBook` 抹掉（不再记一次「最近」）。其余（未归类、转写稿、窄屏）push `reader` 阅读壳。
  原来的资料页 `BookSpacePage` 随之删除。

### 主题工作区（WikiPage + WikiPageShell）

- **头部** `TopicWorkspaceHeader`：面包屑、状态胶囊（下拉改状态，toast 可撤销）、添加资料、新建文档、图钉、「⋯」。
  目录开关只对还没迁过正文的存量主题出（主题本身没有正文了，见下「主题概览」）。
- **左栏** `TopicSidePanel`（296px，收起 46px 窄条）：「资料 | 关系」分段。资料面板 `TopicMaterialsRail` 分两组：
  - 工作台：用户自己建的各篇文档（`topicOutputs`：链到本主题的输出文档；行尾「⋯」→ 重命名 / 删除，见下）、新建文档。
    主题本身是容器、不是文档，工作台没有固定首行；一篇都没有时给一行「还没有文档」；
  - 资料：计数 +「+」（添加已有资料… / 导入新资料 / 新建文件夹）、文件夹、资料节点。资料节点展开依次是
    「也在：」其他主题、原文、概念 · x、实体 · x；被多个主题使用时带共享人数。资料「⋯」：打开原文 / 整屏阅读 /
    引用到文章 / 移到文件夹… /（新建概念… / 新建实体…）/ 从本主题移出。
    自建入口（批 7）：末行「＋ 新建…」下拉（概念… / 实体…）；
    `WikiPage` 负责落盘、刷新、开标签（`openPeek(rel, { editing: true })`，光标落正文末尾）、高亮新行与撤销。
    页尾资料 chip 一律打开原文；概念 / 实体仍由共享横幅的编辑态控制。（内容总结与它的「写内容总结」入口已在批 ②B 退役。）
  - 文件夹最多两层（界面限制）：二级文件夹的「+」里没有新建文件夹，拖动不许移成第三层；存量多层数据照常显示、不迁移。
- **新建文档** `services/topics/createOutput.ts`：`输出/未命名文档.md`（重名加 2、3…），页头 `topic` 写主题、正文留空，
  刷新树与索引后在聚焦栏开标签，带一次性意图 `openPeek(rel, { focusTitle: true })`：卡片挂上后聚焦标题框并全选，
  直接打字就替换默认名，回车后光标进正文末尾。撤销 = 关标签 → `discardWikiWrites(root, rel)`（各自动保存实例丢掉这一页欠着的写、
  停在这一页时不再写它，换到别页再换回来（如同名重建）照常写，已发出的写盘等它落完）→ 删文件，关标签时的卸载保存不会把文件写回来。
- **删除文档**：文档行悬停 / 键盘聚焦 / 菜单打开时出「⋯」（出现规则与资料行同一套），菜单项「删除」
  弹 `DeleteOutputDialog`（`TopicDialogs.tsx`）：「删除后无法在应用里恢复。」，有别的页面链到它时追加「有 N 个页面链接到它，
  删除后这些链接会失效。」（N = `backlinks` 去重、不含它自己，用主题草稿投影的索引算）；执行中两个按钮都禁用。确认后依次
  `discardWikiWrites(root, rel)` → `deleteFile` → `workspace.closeRel(rel)` → 刷新树与索引 → `toast.success`，不给撤销；失败
  `toast.error` 带原因并关确认框。`closeRel` 是标签 reducer 动作：关掉所有栏里当前页是它的标签，落点与空栏处理照 close；标签
  历史里的旧 rel 不清，后退到它显示「库中没有这个页面」；窄屏没有标签页时什么都不做。
  新建文档的撤销 toast 由 `WikiPage` 按文档 rel 登记 toast id（关闭 / 自动消失 / 点撤销时注销），删掉或改名这篇文档时还开着就
  `toast.dismiss` 掉，免得撤销去删一个已经不在的文件。删除失败也刷新树与索引（与删除主题失败一致）。
- **主题概览**（主标签，2026-09-15 批 2）：主题是容器，没有正文，主标签只出概览——页头（主题名、状态、N 份资料、
  M 篇文档、编辑时间）+ 正文位置一块空状态「这个主题还没有文档」+「新建文档」按钮（走上面那条新建文档的路）。
  没有编辑器、没有目录开关。概览的 h1 可写时是按钮（`title="点击重命名"`，悬停出下划线），点了弹 `RenameTopicDialog`；
  只读（读取中）时不给入口；有待审查改动不影响（页面不再因审查只读）。判断一律看索引（草稿投影）里的 `WikiPage.noResearchNote`，工作台与主区同一来源。
- **存量主题的正文迁移**：打开一个还没迁过的主题（索引里没有 `noResearchNote`）且可写时跑一次
  `services/topics/migrateTopicNote.ts`：`discardWikiWrites(root, 主题 rel)` → 正文非空就 `docToMarkdown` 转成
  `输出/研究笔记.md`（重名依次「研究笔记 2」「研究笔记 3」…，页头 `topic` 写主题，于是落在这个主题的工作台里）→
  `deleteResearchNote`（并入正文引用的资料、清空正文、打 `noResearchNote`，口径见 data-model）→ `doc.adoptSavedContent(新全文)`
  → `resumeWikiWrites` → 刷新树与索引 → toast「已把研究笔记转成文档「…」，在工作台里」；正文本来就是空的只打标记、不出 toast。
  先建文档再清主题：中途失败正文还在，下次打开再迁（本次会话里同一个主题不重试）。有待审查改动也照迁（页面不再因审查只读）。
- **文档改名**：两个入口——文档标签的大标题本身是输入框（`WikiDocCard`，只有输出页；shadcn `Input` 去掉边框底色，看着仍是 h1，
  占位符「未命名文档」）；文档行「⋯ → 重命名」开或切到这篇的标签并带 `focusTitle` 意图（标签已开着同样生效）。
  输入框交互：回车提交并把光标放进正文末尾（改名后 rel 变了、正文编辑器按 key 重挂，「待聚焦」记在新 rel 上跨过重挂）；
  失焦提交、不挪焦点，回车后紧跟的失焦靠 in-flight ref 不再提交；Esc 还原并失焦；输入法组字中的回车（`isComposing` /
  `keyCode 229`）不提交；执行中禁用。卡片只管输入框与交出本卡片的 `flush`，编排在 `WikiPage`：
  `planOutputRename`（`services/topics/renameOutput.ts`，纯函数）按顺序判断——清洗（`cleanPageTitle`：非法字符与空白换空格合一、
  去开头的点、最长 80 字）→ 没变就不动 → 清空取 `nextOutputRel`（排除自己）→ 只改大小写 `toast.info('暂不支持只改大小写')`
  （macOS 不分大小写，「先建后删」可能删掉原文件）→ 保留名 → 与全库任意页面标题不分大小写相同或 `输出/` 下文件树已有同名
  `toast.error('已有同名页面「…」，没有改名')`；被拒不做任何 IO。能改则 卡片 `flush` → `discardWikiWrites(root, 旧 rel)` →
  `renameOutput` → `workspace.renameRel(旧, 新)`（标签 reducer `renameRel`：所有栏、所有标签的当前页与历史，连同最近关闭栈与
  定位锚点里的旧 rel 换成新 rel；窄屏什么都不做）→ 刷新树与索引 → 关掉这篇的新建撤销 toast。成功不弹 toast；失败
  `toast.error('改名失败：…')`；被拒或失败输入框都还原为当前标题。改名途中标签先换到新 rel、索引还没刷新时，卡片沿用改名前的页面信息与
  框里的名字渲染，不闪「库中没有这个页面」。标题框可写与正文同一口径（只读标签、读取中 / 读取失败时只读，也不提交改名；有待审查改动不影响）。其他主题存下的标签不处理，恢复时 `hydrateTabs` 会筛掉不存在的页。
- **一次性意图**：标签上的 `startEditing`（进编辑态、光标进正文）与 `focusTitle`（聚焦标题并全选）都由 `open` 动作带上，卡片消费后
  派 `clearStartEditing` 一并擦掉；不持久化，最近关闭栈重开也不带。`closeRel` 过滤掉宿主页标签，误传主题 rel 也关不到它。
- **标签**：主标签（主题概览）显示主题名（`TabLabel.tooltip` 悬停看全名）、带图钉、不可关，其余标签带类型色点与 ×；拖动、分屏、右键菜单、快捷键见上「页面标签页」。
- **文档卡片**：非主标签都是 `WikiDocCard`（最大宽 760）。概念 / 实体页顶部共享横幅写「共享页 · N 个主题在用」
  或「目前只有 1 个主题在用」；默认只读，点「编辑」进入暖色警示态（正文虚线外框），点「完成」先 flush 再退出；
  切到别的标签即退回只读。页尾「出现在这些资料里」。
- **原文标签直接读**（2026-09-14，批 B2）：`book:<id>` 标签按格式分发（`WikiPageShell` 的 `BookTabCard`）——article / pdf / epub
  挂 `EmbeddedBookReader`（`ReaderPage` 嵌入模式，铺满标签内容区，滚动与版心归阅读器，不套 760 卡片；沿用 `article「原文」` 与
  `data-peek` 标记和焦点上报，EPUB iframe 里的 pointerdown 另行转发，跨域 iframe 靠父窗口 blur 兜底）；transcript 与已不在资料库的书
  仍是原文卡片（信息条用共用的 `BookInfoBar`），卡片上的「整屏阅读」进阅读壳。窄屏没有标签页，点原文进阅读壳。
  - **active**：`isFocusedTab(state, tab.id)`——聚焦栏的当前标签就是它。分屏时在另一栏按下即失活（键盘翻页、Esc 都让路），点回原文那一栏立即生效。
  - **保活上限**（`originalTabs.ts` 纯函数）：各栏正在显示的原文标签必挂；另按「最近激活」（`touchRecentOriginals`，外壳 state 维护）
    保活隐藏的原文标签，总数上限 `max(2, 正在显示的原文标签数)`（`pickMountedOriginalTabs`）。超出的隐藏原文标签不渲染阅读器，卸载时
    阅读器立即存进度，切回来重新挂载、从 `book.progress` 续读。非原文标签照旧全部保活。
  - **隐藏方式**：保活中的隐藏原文标签不用 `hidden`（display:none），容器改为 `absolute inset-0` + 内联 `visibility: hidden` + `inert` +
    `aria-hidden`（标签内容区容器 `relative`、无内边距，与当前标签的 `h-full` 同尺寸）。原因：display:none 时阅读器容器量到 0×0，
    EPUB 的尺寸监听会按 0 宽重排再 display，位置跑偏，2s 后还把错位置存盘。保留布局只藏起来，尺寸不变、点不到也聚焦不到、读屏跳过。
    当前标签、非原文标签、超出上限不挂阅读器的原文标签仍用 `hidden`。
  - **专注态 = 整屏阅读**（2026-10-10，批①）：文档头的 ⤢ 让这个原文标签独占工作区——外壳记 `focusRel`（原文标签的 rel），它必须是所在栏的
    当前标签才算数（关掉了、地图里开了别的页就自动退出）。专注时：标签条不渲染；另一栏不卸载，`invisible absolute inset-0` + `inert` +
    `aria-hidden` 叠在底下（理由同下「隐藏方式」，EPUB 不能按 0 宽重排）；全局侧栏不跟着折（任何页面都不自动折，只听用户）；
    `TopicWorkspace.focus = { title, onExit }`，头部面包屑接「/ 书名 ⤢ Esc 退出」、主题名变可点（也是退出）。
    阅读器不重挂，退出就是外壳换回来。进专注时顺手 `focusPane` 那一栏。
  - **进度与重挂**：从别处进主题页（App 只渲染导航栈顶）时 `WikiPage` 重挂、从 localStorage 恢复标签后阅读器才挂上，读的是上一个实例卸载时
    刚存的进度。为此 `bookStore.saveProgress` 先把进度发进实体缓存再落库（`progress.save`，按资料防抖 1s）；`WikiPage` 挂载就调
    `loadBooks` 整份重读书单，读可能早于写落定——所以 `loadBooks` 读库前先把防抖中的进度写出去，再 `Promise.allSettled` 等没写完的
    落定（写失败也不挡读）。
  - **Esc**：嵌入阅读器在 window **捕获阶段**处理 Esc，关了选区条 / 气泡 / 目录就 `stopPropagation`，工作区的 Esc（关聚焦栏当前未钉住的标签）
    收不到这一次；专注态时链尾多一步「退出专注」，同样截断；都没有就放行，原文标签上的 Esc 与其他标签一致（关掉它）。
    工作区的 Esc 遇到 `e.defaultPrevented` 也让路：谁先用掉这次 Esc 并 `preventDefault`，工作区就不再关标签。另外，项目的抽屉 / 菜单 /
    对话框底座是 Base UI（`src/components/ui/*`），其 `useDismiss` 在 document 冒泡阶段关掉弹层后 `stopPropagation`，这次 Esc 本就到不了
    工作区在 window 上的监听——弹层开着按 Esc 只关弹层。
  - 移栏会换父节点，阅读器随之重挂（旧实例卸载时补存进度，新实例的 EPUB 在首次 display 前跟随最新进度，续读位置不丢，但要重新分页）。

### 订阅

`InboxPage` 是订阅一级页（2026-10-07 订阅页表格化；2026-10-22 PR#734 侧栏只剩「订阅」一项、速递挪进概览）：没有自己的左栏，
侧栏也不再管范围与视图（见上「订阅的入口与范围」），按 `inboxStore.scope` 与 `feedView`（`stream` | `manage`，默认 `stream`，不落盘；换视图清勾选）出内容：

- **全部条目**（`FeedStreamList`，`feedView = 'stream'` 或范围是分类）：**没有面包屑**——订阅是侧栏一级项，`h1` 只给读屏；
  工具条 `FeedFilterBar` 就是第一行，固定在顶上、不随列表滚动（列表在它下面单独的滚动容器里）。左边搜索（标题 / 摘要 / 源名）、时间、状态、
  「**来源**」多选（原「订阅源」筛选改名）、重置；右边「当前全部已看」、「管理订阅源」（`setFeedView('manage')`，侧栏里不再有这一项）、刷新。
  一行一条消息、不分组、新 → 旧（`feedTable.streamItems`），滚到底分批追加；行上悬停出收录 / 已看·未看切换（已收录的没有，
  免得「标记未看」冲掉收录状态）/ 删除；勾选后底部 `FeedItemBulkBar`（标记已看——只改没看过的 / 收录 / 删除）。点 meta 行源名 = 来源筛选只留它。
  列表按 `useDeferredValue` 延后一拍的筛选重算：在「来源」等弹层里勾选时勾选框与按钮徽标先跟着变，几千条的重算与重画放到后台、
  可被下一次勾选打断；列表还停在上一版筛选时整块淡到 60%。
- **来源筛选**（`FeedSourceFilterMenu`）：全部范围按分类分两级（`FeedSourceTree`：分类一行带半选框，右边箭头展开它的源，
  开弹层时选了一部分的分类自动展开；分类范围只有一组，平铺）。有未看的分类和源后面一颗红点（`unseenFeedIds`），
  按钮右上角也带一颗（有任何未看就亮）。选中仍记成源 id 列表（`filters.feedIds`）；徽标（`feedFilterBadges`）：
  整组选中报分类名、零散的报源名，1–2 个照报，多于 2 个报「多个分类」/「多个订阅源」，整组与零散混在一起报「多个来源」。
- **管理源**（`FeedManageTable`，`feedView = 'manage'`）：页头「‹ 管理源」（‹ / Esc / ⌘[ 回全部条目，有勾选时 Esc 先清勾选，面板开着时不接）+ 刷新；
  表格先画 50 行、哨兵进入页面滚动容器往下一屏就追加（`listKey` = 筛选 + 排序，一变退回第一批），表头吸顶；
  范围内**全部**已订阅源一行一个（`feedTable.manageRows`），不受时间与消息状态影响；
  列：订阅源（点名字 = `setFeedView('stream', { feedIds: [id], time: 'all' })`）/ 所在分类 chip（`TopicPicker`，选中即移动、可改名、可删）/
  最近更新（`formatTime.formatAgo`，≥30 天灰）/ 状态（`feedTable.feedHealth`：正常 / 已暂停 / 拉取失败，暂停优先，失败 = 连续 ≥3 次）/ ⋯（`FeedRowMenu`）。
  工具条 `ManageFilterBar`（搜索源名 /（全部范围）分类多选 / 状态单选 / 重置，右侧「添加订阅源」）；筛选与排序是单独的
  `manageFilters`（`q` / `folderIds` / `health`）与 `manageSort`，不和条目的 `filters` 混用。勾选后底部 `FeedBulkBar`
  （移动到… / 暂停·恢复 / 取消订阅）。拉取失败的行带重试：`inboxStore.retryFeed(feedId)` 不看到期单拉这个源
  （与调度器同一层 `fetchAndPublish` → `fetchFeed`，失败照样记进 `last_error`），之后重读源 / 条目 / 未看计数，
  按拉取后的 `failCount` / `lastError` 判成败；「正在重试… / 重试成功（约 3 秒回正常）/ 重试失败」是表格自己的内存态。
- **分类选择器** `TopicPicker`（代码沿用 topic 的叫法，界面叫「分类」）：搜索（回车：同名选它，否则第一项，都没有则新建）、「新建分类「xxx」」；
  传了 `onRename` / `onDelete` 的（管理源的所在分类 chip、浮条「移动到…」）每行悬停出铅笔与垃圾桶：铅笔行内改名
  （`feedActions.renameTopic` → `renameFolder`，全局生效；与已有分类重名不保存并提示）；垃圾桶删除分类（`feedActions.deleteTopic`：
  只拆分类，里面的源回「未分类」，toast 带撤销 = 按原名重建分类、把这些源移回去）。「未分类」不能改名也不能删。
  侧栏不再挂分类，这里是分类改名 / 删除的唯一入口。添加订阅源面板与行 ⋯「移动到…」不传，没有铅笔和垃圾桶。
- **每日速递**：2026-10-22 起不在订阅页，挪进概览（`DigestBrief`，见下「概览」）；`DigestWorkspace` / `DigestArchive` 与日期标签
  `digest:<YYYY-MM-DD>`、`localStorage['inbox.digestAutoOpened']` 自动开一期都随之删除。速递文件（`digests/<日期>.md`）被点到、
  或助手写完速递，走 `feedTabRequestStore.openDigest(date)`：App 切到概览，速递卡片换到那一天。
- **正文** `FeedItemReaderPane`（整页与条目标签共用，长相同资料阅读器，见 reader.md）：条目标签里文档头多 ⤢，`FeedItemsWorkspace` 记 `focusRel`
  做专注态。上一篇 / 下一篇的范围 = 条目列表的可见顺序（`readingRange`：同 `streamItems` 但不按状态筛）。
  整页时面包屑「订阅 / 那一层 / 标题」，点来源名 = `inboxStore.focusFeed`（筛选换成只看它，当前范围装不下就换到它所在的分类）后 reset 回订阅 tab。

条目的筛选（`filters`：时间预设符号或本地日起止、状态 全部 / 未看 / 已看、搜索词、来源多选 `feedIds`）存在 store 里不落盘，
列表与正文页之间共用。`feedIds` 里不在当前范围（被删、移出当前主题）的源由 `scopedFilters` 在算的时候剔掉、
不写回 store；取消订阅时 store 顺手把它从 `feedIds` 里拿掉。条目一次全读进内存（除 `ignored` 外全部状态、含 `archived`，上限 3000，新 → 旧），`archived` 在界面上算「已看」。

**删除消息** = `status` 置 `ignored`（`setItemsStatus`，按 guid 去重，重拉不会回来），所有列表与日历小蓝点都不再出现；
toast「已删除 N 条，不会再出现在订阅里 · 撤销」，撤销恢复各条删除前的状态。正文页「删除」同语义，删完回列表。
批量动作与撤销 toast 在 `pages/InboxPage/feedActions.ts`；批量收录 `collectItems` 在 `CollectControls.tsx`（逐条走收录到未归类，
toast「已收录到资料库」，这次新建的资料可一起撤销）。取消订阅不弹确认：`inboxStore.unsubscribeFeeds` 先从界面拿掉、6 秒撤销窗口过后才真删（级联删条目），
toast「已取消订阅… · 撤销」；窗口内退出 app 则这次取消不落库。MCP 删源仍走立即删除的 `deleteFeed`。

首次拉取（`fetchFeed` 里 `lastFetchedAt == null`，与首批截 30 条同一条件）入库的条目直接写 `seen`，
之后拉到的才是 `unseen`——新关注一个源不会亮一排未看，红点只代表「有更新」；首次拉取失败时下次成功仍按首次处理。收录控件 `CollectControls.tsx`：
「收录 ⌄」主按钮收录到未归类，菜单里「收录到主题…」先收录再开放进主题弹窗；已收录显示「✓ 已收录到 X」，按归属实时变化。
正文面板在收录菜单或放进主题弹窗开着时，j/k、←/→ 不翻篇、落在正文上的空格不滚动，关掉后恢复。

## 主题学习工作台（2026-09-08）

> 本节是 2026-09-08 的口径，其中首页三列看板、左栏 288 / 48、多层文件夹、「主题资料」根名、资料库分组等已被上一节「主题书架合并」取代，冲突处以上一节为准。

- `QuestionsPage` 保留三列学习看板，显示待学习 / 正在学习 / 阶段完成；移除正文重复标题与全局新建按钮，各列右上角以 shadcn Button / Tooltip 打开现有 InputDialog，新建直接写入对应列的旧状态值，再打开主题。卡片常驻 DropdownMenu，单选切换状态与拖动共用保存逻辑；删除使用 AlertDialog，明确删除主题文档及旧格式备份、使入链失效，但不删除书库资料，失败保留弹窗可重试。内部状态及 `questions/` 文件目录保持兼容。
- 主题详情不渲染独立的返回 / 文件路径 / 源码切换 / 保存状态顶栏（包含读取阶段），内容直接衔接应用导航；其他 wiki 页面保留原顶栏。
- `WikiPage` 仍持有唯一的主题文档与编辑器，通过 `useWikiDocument` 管理原生 JSON 正文、页头、自动保存和失败状态；资料关联写入 `book_ids`，与正文草稿一并安全保存。`WikiEditor` 通过 `document/onDocumentChange` 直接进出原生节点；非主题页面保持 Markdown 编辑。旧主题打开后转换并自动保存，原 Markdown 留作备份；原生未知结构报错，避免静默删减。
- 打开页面（2026-12 任务 4b）：`WikiEditor` 先挂一篇空文档，`loadInitialDoc` 在 NodeView 就位后用 `view.updateState` 装进正文（整篇 DOM 只建一遍、不进历史、不算改动）。长正文（>2 万字）由后台线程 `workers/markdownParse.worker` 解析，界面线程同时挂编辑器，解析期间编辑器锁着；结果按「正文 + 页面名」缓存最近 6 篇（`initialEditorDoc`）。大文档首段装约 1200 个节点，其余每画完一帧续装约 2500 个（`applyInner`，不跑 appendTransaction）；没装完前凡是读写整篇的地方（用户第一下改动、`openEditorsFor`、定位、光标到末尾）先 `completeInitialLoad`，所以存盘永远不会存到半篇。正文顶层叶子块带 `content-visibility: auto`（有浮动模块时不加）。markdown 块级分词器统一经 `boundedTokenizers` 包一层，整篇解析是线性的。
- 样式规则不要在根元素或编辑器根上用 `:has()`：页面里每插一个节点浏览器都要重判，并把整页/整排子块样式作废重算。需要「里面有没有某样东西」时，由代码在根上打属性（`editorRootFlags` 的 `data-floats` / `data-cell-selection`、`lib/dragRegionYield` 的 `data-popup-open`、拖图时的 `data-image-dragging`）。
- 当前主题的资料栏和关系图共用 `useTopicDraftIndex` 从原生草稿生成的局部展示索引，新增/删除正文链接与修改 `book_ids` 无需等待自动保存。普通文字输入保持展示索引引用，避免重复地图布局；草稿不写入全局索引，投影期间禁止清理持久坐标，切页读取阶段不投影上一页草稿。
- 原生主题 `/` →「自定义模块」插入 `interactiveModule`，块内粘贴 React/JSX/TSX 或 HTML 并点击「显示」，「编辑代码」可返回源码，由 React NodeView 包装隔离 iframe；源码、状态与布局沿上述 JSON 保存链路落盘。状态回流不重启 iframe，撤销/重做同步回模块；高度只更新视图。React 模块可切换文字编辑模式，文字独立写入 texts，保存确认不回灌输入区，撤销/重做继续同步；编辑模式不持久化。源码草稿实时保存，超限输入拒绝写入；只读操作不持久化，旧 Markdown 页禁止粘贴/拖入模块。运行策略与接口见 [交互容器](../实施-主题交互容器-20260908.md)。
- `WikiReadingView` / `WikiPageShell` 提供主题左栏扩展。左栏由 `TopicSidePanel` 使用浅灰语义背景与 ScrollArea，顶部同一行放置资料 / 关系 Tabs 与收起按钮，折叠后保留展开入口。资料标签保持挂载，`TopicMaterialsRail` 基于 shadcn sidebar-11 的 SidebarMenu / Collapsible 按书名归组展示显式导入原书和正文实际引用的原书／来源／知识页，不自动带入全书来源、反向链接或仅声明的关系，支持多层用户文件夹（根不计层），每层均可放资料。根和文件夹行的＋菜单提供「导入资料 / 新建文件夹」；关联已有资料不再出现在此菜单。文件夹支持重命名、删除并上移内容，资料支持移动到任一目录或根；资料行和文件夹行支持useCardDrag 指针拖拽，拖到文件夹移入、拖到「主题资料」移回根，落点高亮且成功后展开目标；移动文件夹保留全部后代，拒绝自身/后代与同层同名目标，只读时禁用拖拽；这些操作使用 shadcn DropdownMenu / Dialog / Input。条目单行省略，完整标题在 title 提示中，资料数量按去重条目总数计算。条目预览按钮与三点操作按钮平级，原书直接阅读原文，显式导入的原书保留解除关联；仅正文引用的原书随正文链接增删，知识页保留按完整 wiki 路径插入引用。文件树不接管编辑器的 Cmd+B 快捷键。
- `TopicDocumentLayout` 在面包屑右侧提供「目录」按钮，默认收起；展开后正文与右侧目录通过 Grid 并排占宽，正文收窄，目录 sticky 保持可见。窄屏仍使用占宽目录，资料区置顶并限高滚动，不使用目录浮层。开关目录、切标签与分屏都不重建编辑器。
- `TopicDocumentOutline` 从主文档已渲染的 h1–h6 构建目录，用 MutationObserver 跟随编辑更新；采用 ReUI Scrollspy，宽屏监测 ColumnFrame 的正文纵向滚动容器，窄屏监测页面容器。点击平滑定位，滚动高亮当前章节，长目录自动显露当前项。通过 DOM resolver 映射标题并按容器坐标定位，不写入标题 ID、正文、磁盘或 URL hash；同名标题分别定位。
- 中央用一张低边界、无阴影 Card 容纳标题及现有编辑器；笔记页头不显示学习状态标签，状态仍由主题看板管理。页头不显示摘要（2026-09-14 去掉）：索引的 `page.summary` 取自正文第一段，放在页头必然与正文重复；它只留给关系地图悬停 / 聚焦等列表型场合。主题容器单独消除 WikiEditor 默认内边距，其他页面不变。切标签与分屏保留 Card 与主编辑器挂载；主题的关系图与元信息合并到左侧关系标签，不再显示独立右栏；左栏展开宽 288px，收起宽 48px。地图实例仍由外壳唯一持有，仅在关系标签可见时提供小图挂载槽，切标签、收起和放大保持探索状态；大图打开页面后回到展开的关系标签。非主题页右栏只剩 full / text 两档（单栏 400、分屏 240），icon 档与 `railTier()` 已删。
- 原始资料按主题页头 `book_ids` 与正文书链接关联；移出仅解除主题关系（内容总结已退役，`bookIdToSource(s)` 随之删除）。
- `ImportModal` 回传本次实际成功导入的 book IDs；App 记录包含 wiki 根、主题路径和唯一ID的导入事件，文档成功加载后消费，防止再次返回主题时重复添加已移出的资料。导入失败与资料已入书库但关联失败分别反馈。
- 进入 `WikiPage` 时加载书库，直接从主题启动也可引用资料，不依赖先访问资料库。`[[` 候选按完整页面路径去重并排除当前页；根面板只分「主题／资料库」，主题按标题直接选择，资料库按书名使用现有 shadcn DropdownMenu 子菜单展开原书、全部来源与双向一跳概念／实体。输入标题时资料库只返回按书级去重的资料文件夹：书名或任一来源／概念／实体标题命中即可出现，展开后仍显示该资料全部现有文件，并对命中标题做轻量关键词高亮；文件夹不可直接引用。浏览子菜单过滤当前页，空分组省略，原书叶项显示实际书名。根菜单由 TipTap 保持输入焦点和方向键，子菜单复用组件定位，方向键 → 进入、← 返回、Enter 选取、Escape 分层退出。引用使用现有编辑器插入链接能力，完整 wiki 路径优先精确解析以区分同名文件，普通标题链接保持兼容。原书 target 为 `book:<id>`，以 alias 显示书名，点击经过保存保护后阅读原文；原生 wikiLink 的可选 `bookId` 记录选取书籍上下文，索引投影为 `referenceBooks` 并参与草稿变化判定。同一页面只收录一次，优先首次显式上下文；没有上下文时按来源归属或知识关联择书。用户文件夹 placement 优先保留。书名组是视图，不创建文件夹或复制知识页。主题正文即持续完善的成果，不再提供生成输出按钮或独立输出列表；既有 `输出/` Markdown 不删除、不迁移，通过旧链接仍可进入兼容编辑器。
- `WikiEditor` 跨页复制粘贴自动携带出处：顶层段落/标题及列表中的段落/标题均按需写入 `blockId`；只读打开的源页复制时也写块 id（同页另有可编辑栏则打进该栏由其自动保存落盘，否则直接写盘并 `markUserEdit`）；批注展开时正文按块只读渲染，那一刻复制不带出处并 toast 提示（收起批注后正文回到常驻编辑器，复制照常带出处）。粘贴一律为正文 + 句尾出处角标（整段/多段每块各挂一个），引用块只由「引用」动作插入（见下「引用」）。Markdown 与原生 JSON 保存后均可预览、定位列表来源，补 ID 不触发未审阅状态。同页或无出处数据按普通粘贴处理。
- **引用**（2026-10-10，取代「引用段落」按第 N 段盲选的 `CiteParagraphPicker` 与气泡菜单「补出处」）：
  - 斜杠「引用」（所有可写的编辑器：总结、概念、实体、研究笔记）→ `CiteSourceDialog` 搜来源（原文 article/pdf/epub、总结、概念、实体；分「本主题」「全库」，
    `citeSourceGroups`）→ 开一次引用会话（`stores/citeStore`：targetRel、sourceRel、insert）。`WikiPageShell` 看着会话：来源经
    `openBeside` 开在另一栏（单栏就在右边分一栏），那一栏内缘 `.cite-glow` 呼吸光环 + 栏底胶囊「引用到〈总结〉| 完成」；
    「完成」结束会话，这次分出的栏一并关掉、之前就开着的保留；来源标签被关、发起的编辑器卸载、离开这一页都结束会话；窄屏当场作废。
  - 选区工具栏恒有「引用」（阅读器 `SelectionActionBar` 首项、可编辑页气泡菜单首项、只读页 `ReadOnlySelectionBar`）：有会话就插进
    会话那篇的光标处（不许引回自己），新块 `.cite-flash` 淡蓝闪一下；没会话弹 `CiteMenu`「引用到本主题的总结」（+ 新建总结并引用，
    不在主题里就列全库最近的总结），落盘走 `services/wiki/citeTo`（那篇开着就走编辑器插到文末，没开着读盘追加写回 + noteExternalWrite）。
  - 插入形态一律是引用块：页面来源 `:::excerpt{src=<rel> block=<块id>}`（选区起点所在段，没有 id 就现打，同复制），原文来源
    `:::excerpt{src=book:<id> pos=<编码后的位置>}`（文章 `para:N`、PDF `page:N`、EPUB cfiRange）；块底「出自《…》」可点回原文那一处。
    引用块的 src 计入 `extractLinks`（总结↔原文 / 概念的关系、地图连线靠它）。「复制」仍是正文 + 角标。
- 主题审阅按原生顶层节点比较、保留和撤销，旧 Markdown 快照先迁移再比较；只读正文由 TipTap 渲染。节点属性不经 Markdown 往返，索引使用只读投影。文件变化仍在窗口聚焦时重读；本次未新增外部 agent 写入接口。
- `AppTopBar` 不再查询旧 SQLite 分组，只呈现资料库或资料标题，保留常驻动作挂载点与阅读沉浸态。原文和输出的返回按钮仍沿用导航栈；主题详情 Card 上方新增 shadcn Breadcrumb「主题 › 当前主题名称」，点击「主题」先 flush 文档，成功后 reset 到主题列表，失败留在当前页。当前主题不可点击，长名称省略并通过 title 展示全文；宽屏、窄屏与分屏均与主文档 Card 左边缘对齐。

## 概览（工作台首页，2026-10-06；2026-10-22 改名「概览」并放进每日速递）

实施方案与偏离见 [实施-工作台首页待办](../实施-工作台首页待办-20261006.md)，视觉见 [design-spec.md](design-spec.md)「概览」。

### 两个首页与侧栏

- `TabKey` 里 `home` = 概览（`pages/WorkbenchHomePage.tsx`），是 app 启动视图与侧栏一级项「概览」的落点；
  `questions` = 主题首页（`QuestionsPage`），侧栏一级项「主题」进它。两个都是 `reset` 切根，回调 `onOpenOverview` / `onOpenTopicsHome`。
- 高亮：停在 `home` 亮「概览」，停在 `questions` 亮「主题」（`topicsHomeActive`），其余沿用上文「一级导航与视图」。
  面包屑里指向主题首页的一律叫「主题」；概览自己的面包屑只有「概览」一格，别的页面包屑不再指向它。
- 版面：页头「概览」+ 右侧「主题介绍」；下面两栏，左边每日速递（`DigestBrief`），右边 320 宽一列依次是待归类提醒、待办、最近。
  宽屏两栏各自滚动，窄了上下堆叠、整页滚动。没选 wiki 根时速递位置给一句提示。
- 首页挂载时走 `useWikiTree`（`loadRoot` + 聚焦重列树）：app 启动停在这一屏，没有别的页替它读 wiki 根；
  索引由同屏的 `useWikiIndex` 在这个根还没建过索引时建（见上 `wikiIndexStore`）。待审查只在标签 / 清单行上出一个小点（`TabStrip`、地图抽屉 `ListRow`、主题概览文档清单，读 `wikiIndexStore.reviewStates`，不报数），工作台不再有提示条。

### 每日速递（2026-10-22 从订阅页挪来）

- `components/workbench/DigestBrief.tsx`：一张卡片，上面报头、下面那一天的速递正文（`DigestDocument` 的 `embedded` 版：日期已在报头上，
  文档标题只给读屏，自己滚动、可编辑、带目录）。报头第一行「每日速递」+ ‹ › 上一期 / 下一期（只在有速递的日子间跳，到头置灰）+
  「往期 ⌄」（`DigestCalendar` 的 `label` 版：小月历，有速递的日子可点，今天总能点）+「定时生成」闹钟图标钮（开 `DigestOnboardingDialog`）；
  第二行宋体日期「10月22日 周四 · 今天」，一条细黑线收住（组件注释里说的订阅源头像代码里没有）。
- 默认停在今天；今天还没生成就停在最近一期。`feedTabRequestStore.digest` 来了就换到那一天（App 先切到概览）。
  停在哪一天经 `publishDigestDate` 报给 MCP 的 `get_app_context`。
- 速递末尾「在条目里看这一天」= App 的 `showFeedDay(date)`：守门后范围设全部、`setFeedView('stream', { time: { from: 那天, to: 那天 } })`、
  `showFeedList()`，reset 到订阅 tab。
- `openWikiPage` 遇到速递文件（`digestDateOfRel`）不当普通文档开，转成 `openDigestDateTab(date)` 回概览看那一天。

### 待归类提醒

- 右栏最上面，有没放进任何主题的资料（`useUnclassifiedBooks`，与侧栏「待归类」同一口径）才出现：一张灰底卡片、`bg-warning` 小点 +
  标题与说明 + ›，点了同侧栏「待归类」（`openUnclassified`，资料表筛到未归类，以主题首页为底）。

### 最近

- `services/recent/recentStore.ts`：localStorage `wenji.recent:<wikiRoot>`，记 `{ kind: 'wiki' | 'reader' | 'outputDoc', key }`
  （wiki / outputDoc 是 rel，reader 是 bookId），去重置顶、最多 20 条；读写都 try/catch，坏数据退回空列表。
- App 的导航栈 `push` / `replace` 进入 `wiki` / `reader` / `outputDoc` 时记一笔，`back` 不记。
- `components/workbench/RecentSection.tsx` 显示前 8 条，标题 / 类型 / 副标题渲染时从索引与书库现取，取不到的跳过；
  索引没对上当前根或书库没加载完时先不出内容。点 wiki / 文档走 `openWikiPage`，点资料走整屏阅读。

### 待办

- 文件：wiki 根 `待办.md`（格式与解析口径见 [data-model.md](data-model.md)「待办文件」），`services/todos/todoFile.ts` 解析 / 写回。
- 状态：`stores/todoStore.ts`，`status` = `unavailable`（没根）/ `loading` / `ready` / `error`（文件在但读不出：不当空列表、
  不可编辑，界面给「重试」= `reload`）。写操作 `add / toggle / remove / linkTopic / unlink / completeByTopic` 排进同一条队列，
  每次先重读盘、在最新全文上改，返回 `TodoSnapshot`（前后全文）；`restore(snapshot)` 只在盘上仍是「之后」那份时写回，否则返回 false
  （界面 toast「已有新改动，无法撤销」）。条目 id 按「行内容 + 顺序」跨重读接回（`rebaseTodoIds`）。
- App 级 `hooks/useTodoAutoComplete.ts`（App 里挂一次）：跟着 `wikiStore.root` 调 `setRoot`，窗口聚焦重读（2 秒节流），
  并订阅索引做随主题自动完成（规则见 data-model）。
- App 级 `hooks/useSourcePageMigration.ts`（App 里挂一次）：wiki 根与它的索引就绪、文件树里有 `sources/*.md` 就把内容总结迁成总结
  （口径见 data-model「内容总结迁成总结」）。动一页前 `discardWikiWrites`，改写完 `resumeWikiWrites` + `noteExternalWrite`
  （打开中的编辑器就地重读；手上有没落盘的改动就挂撞写提示条）；迁完 `wikiStore.noteRelMoves` 广播 `lastRelMoves`：
  `WikiPageShell` 对每条派 `renameRel` 换开着的标签，App 用导航栈的 `rewrite` 把停在旧页的那几屏换成新路径（总结走 `outputDoc`）。
- App 级 `hooks/useKnowledgeTopicMigration.ts`（App 里挂一次，紧跟上一条）：wiki 根与索引就绪、且没有待迁的 `sources/*.md` 时，
  把概念 / 实体页头 `book_ids` 改成正文书引用行、parent 只留一个主题、老页推一次主题（口径见 data-model「概念 / 实体归到主题下」）。
  只改文件内容不搬家：动一页前后同样 `discardWikiWrites` / `resumeWikiWrites` + `noteExternalWrite`，改完刷树与索引，不广播 `lastRelMoves`。
- 界面 `components/workbench/TodoSection.tsx` + `LinkTopicDialog.tsx`：输入行回车添加（组字回车不算）；主题标签用
  `resolveTodoTopic(link, buildNameIndex(index))` 解析，点击 `jumpFromHome('home', { page: 'wiki', rel })`；
  「开始研究」= 主题名去开头「研究」→ 同名主题（不分大小写）已存在直接关联 → 名字不合法开 `NewTopicDialog` 预填 →
  否则 `createTopicFile(…, '未解答')` + 刷新树与索引 + `linkTopic`，撤销 = `restore` + 删掉刚建的主题（`restore` 失败就不删）。
  「已完成」折叠开合存 localStorage `wenji.todoDoneOpen`。
- 主题改名：`renameTopic` 改写反链之后再经 `todoStore.rewriteText` 用同一个 `rewriteTopicLinksInText` 改写 `待办.md`
  （它不在索引里，反链找不到）。删除主题不动待办，标签显示「主题已删除」，可「⋯ → 解除关联」。

## Hooks（分层）

**全局（src/hooks/）**：`useEpub`（EPUB 生命周期）、`useBookImportPipeline`（语义索引流水线；phase1 防重由模块级 Set 托管，防 hook 重建后双跑）、`useChapterReadTimer`（阅读计时）、`useNonEpubProgress`（非 EPUB 进度）、`useKeyboardShortcuts`（全局快捷键，Escape 分层关闭；「焦点是否在可输入元素上」的 `isEditableTarget` 抽到 `lib/keyboard.ts`，与 wiki 标签页快捷键共用一份口径）、`useNavigationStack`（导航栈，BEV-190）、`useCardDrag`（卡片拖到投放区的通用手势，投放目标靠 DOM 上的 `data-drop-id` 命中；主题工作区资料树拖动归位使用；三列看板与书库拖动归组已移除）。

**页面级（ReaderPage，容器 hook 编排）**：`useReaderPage`（容器）+ `hooks/`：`useBubbleActions`、`useCoverPhase`、`useReaderChrome`、`useReaderReconcile`、`useSaveProgress`。

## 页面与路由（App.tsx，AppView 联合类型，无 router 库）

| AppView | 页面 | 说明 |
|---|---|---|
| `tab` (tab: home/questions/feeds) | WorkbenchHomePage / QuestionsPage / InboxPage | 概览（启动视图，侧栏一级项）/ 主题首页 / 订阅；`library` 档位已退役 |
| `materials` | MaterialsPage | 资料表（一张表，筛选在 `materialsViewStore`）；从主题首页「资料」/ 侧栏「待归类」/ 概览待归类提醒进入，都走「跳到那一层」、以 `questions` 为底 |
| `reader` (bookId, from?, locate?) | ReaderFocusPage | 原文阅读壳：未归类 / 转写稿 / 窄屏；`from` 决定面包屑中间层，顶栏那一段 = 跳到那一层；书名标签的 ✕ / 窄屏返回钮按导航栈回到来时一屏，⤢ / Esc 只进出专注。归了主题的原文不来这里（见 `wiki` 的 `openBook`） |
| ~~`bookSpace`~~ | — | **已退役**（2026-09-15）：资料页 `BookSpacePage` 连同这一路由删除（当时并进的整屏阅读页又于 2026-10-10 退役） |
| `feedItem` (itemId) | InboxPage（view=item） | 订阅下级屏，高亮归订阅；也是出处角标 `[[feed:]]` 被点后的落点；一划即收后 `replace` 成 `reader`（`feedManager` 发现屏 2026-10-22 退役） |
| `wiki` (rel, openBook?) | WikiPage | wiki 文档；`openBook` = 一次性的「在这个主题里开这本书的标签」；主题的逻辑 `.md` 身份映射到 `.tiptap.json`，其余仍是 Markdown |
| `outputDoc` (rel) | OutputDocPage | 旧输出链接的兼容编辑入口（wiki 根 `输出/` 下的 Markdown），无独立主导航和新建流程 |
| ~~`bookshelf`~~ / ~~`canvasWorkspace`~~ / ~~`vocabulary`~~ / ~~`devsearch`~~ | — | **已退役**：画布工作台整条路由随画布线退役（2026-08-30）删除，连同 `CanvasWorkspacePage` / `ConversationCanvas` / 大纲 rail / 大纲浮层 / 生成文章入口等（见 [canvas.md](canvas.md)、[outline.md](outline.md)）；内容库曾改为 `tab: library`，2026-09-13 随主题书架合并再改为 `materials`；`VocabularyPage` / `__DevSearchPage` 两个无路由挂载的页文件已于 2026-09-02 删除 |

## 资料库书籍空间（2026-09-08，已退役）

> 历史口径：「资料库文件夹主入口」随书架退役后 `BookSpacePage` 一度是资料页，2026-09-15 整页删除——
> 打开一份资料就是整屏阅读，见上「资料列表与打开资料」。以下仅存历史。

- 资料库文件夹主入口 push `bookSpace`，快速阅读仍 push `reader`。空间左栏是书名根目录、原文及来源页／概念／实体三组；使用已有 Collapsible、ScrollArea 和正文 Card，宽屏左栏 288px，窄屏上下排列。
- `collectBookKnowledge` 从阅读侧栏提取到 `services/wiki/bookKnowledge.ts`，保持全部来源、双向一跳、完整 rel 去重的原有语义，阅读侧栏继续兼容导出。
- `selectedRel` 为 undefined 时自动选择首个来源，null 表示原文入口；选择 replace 当前栈帧，原文和跨 wiki 导航 push，返回恢复选择。`selectedRoot` 绑定知识库根，切根不沿用旧选择。
- `WikiPage` 通过可选 `navigationRef` 暴露现有文档 `flush`；空间内部切页／返回，以及 App 从空间切 Tab、打开原文和 wiki 前均先保存，失败留在原页。每个空间仅挂一个文档 owner；后台索引刷新不卸载当前编辑器。
- 空间不创建或复制 wiki 文档，不提供共享概念／实体删除操作。无来源时展示原文概览入口，原文渲染和 CFI 仍由现有阅读器负责。

## 顶部主导航（2026-09-08）

> 历史口径：顶部 Tab 已被左侧 `AppSidebar` 取代（现为 概览 / 订阅 / 主题，设置在底部），见上「一级导航与视图」。

- `AppNavigation` 替代全局 `NavRail`，顶部左侧为「主题 / 资料库」两个 Tab，右侧依次为 API 设置齿轮、书本图标与「深读」品牌；左侧预留 96px 为 macOS 红绿灯让位。顶栏高 56px（此条是早期记录）。红绿灯位置现在由 `packages/desktop/src/main.ts` 的 `trafficLightPosition: { x: 12, y: 17 }` 决定（Electron 的 y 是按钮顶边、按钮高约 14，中线约 24；2026-10-22 从 y=26 上挪），各页标题行（6px 拖拽带 + 36px 标题行，中线 24）与订阅工具条对齐它。内容区不加外层卡片，主题详情的 `TopicMaterialsRail` 保留。
- 样式依据 [ReUI `c-tabs-7`](https://reui.io/components/tabs/c-tabs-7) 的 `base-nova` 源码：透明底、选中下划线、数量徽标，使用项目已有 Base UI Tabs 和主题变量，无安装或全局样式覆盖。主题徽标沿用看板索引数量，仅在当前根索引完整、加载完成且无错误时显示；资料库因缺少同口径的可靠加载标志省略徽标。
- 详情页高亮沿用栈中最近的 Tab；点击当前 Tab 仍回列表，方向键只移动焦点，显式激活才经过现有未保存确认。未新增各 Tab 的详情或滚动位置记忆。
- 资料库导入/排序、阅读目录/设置仍通过 `AppTopBar` 的 portal 槽显示；主题新建保留，独立输出新建已退役。阅读沉浸态同时收起全局导航和页面操作顶栏。
- 全局侧栏折叠状态与 `--nav-rail-w` 已移除；放大关系图的模态遮罩覆盖整个窗口。

## 导航约束（BEV-190 评审决策 B）

- 返回永远回「来时那一屏」：`useNavigationStack` 的 push/back/replace；顶部 Tab 切换用 `replace()` 替换当前视图。
- 阅读原文 → `push` 到 `reader` 整屏阅读；不再传旧分组的 `topicId`，返回按导航栈回到来时视图。阅读右侧知识预览内切页不压导航栈，仅「打开完整页面」调用 `openWikiPage`。tab 之间横跳走 `replace` 不压栈。
- 主题资料导入由 App 持有事件队列，绑定发起时的 root / rel / folderId，通过文档消费回调确认；仅实际成功导入的书进入 book_ids 并归位，随后引用的来源页继承原书目录；仅生成来源不会自动收录到主题。目标文件夹已删除则回根，读取中或读取失败时延后消费，切换主题不串资料。预览与主编辑器引用通过现有 context 协调。

## 跨页复制出处的剪贴板传输

- 可编辑 WikiEditor 在复制时为源段落补块 ID，经原有自动保存持久化；剪贴板同时写私有 `application/x-reading-ref` 和标准 HTML 的 `data-reading-ref` 属性。
- 粘贴优先读取私有格式，缺失时从 HTML 读取同一份校验后的 payload。短句仍生成出处角标、整段仍生成摘录块；同页和无出处的外部文字不自动补引用，纯文本不夹带元数据。
- 该后备只修复私有剪贴板格式丢失的路径，不改变只读预览、审查态或列表项的引用行为。

# 界面状态、数据订阅与页面导航

> 最后核实：2026-12-07（架构方案 v2 收尾 C2 整篇重写，对齐 main 8739503）。本文只讲**界面（渲染进程）**：数据从哪来、
> store 与 hook 怎么分层、有哪些屏、怎么在屏之间走。后端的形状见 [backend-api.md](backend-api.md)，服务的实现见
> [knowledge-service.md](knowledge-service.md)，视觉规则见 [design-spec.md](design-spec.md)，各屏落地尺寸见
> [design-patterns.md](design-patterns.md)。
>
> 各屏的交互细节（快捷键、空态、撤销文案）写在对应组件的**文件头注释**里，比这里新；本文只记跨文件的口径与入口，
> 改了口径再回来改这里。2026-10 以前这篇按功能逐屏流水记录，旧版里的概念 / 实体页、资料表、三列看板、
> 侧栏订阅子树等早已退役，要查历史用 `git log -p -- docs/architecture/state-navigation.md`。

## 1. 三层与界面的位置

```
界面（渲染进程，React）  ──ApiClient──▶  知识库服务（utilityProcess，唯一碰 SQLite 与 wiki 文件的进程）
      │                                         ▲
      └── window.wenji.*（预加载）──▶ 主进程外壳（窗口、菜单、钥匙串、http 代理、对话框；库读写经服务的 x.shell.*）
```

- **界面没有数据库连接**（架构 v2 任务 B5）：预加载里的 `db.*`、`src/services/db.ts`、平台层 `openDatabase` 都已删，
  eslint 规则 `local/no-raw-sql` 全禁。界面读写数据一律 `getApi().call('领域.动作', …)`。
- **界面不再自己建索引、不再自己执行工具**：wiki 索引由服务建、服务推增量（任务 9a/9b）；MCP / 中转 / 助手的工具都在服务里执行
  （B5），界面只答服务发来的反向调用 `ui.*`（`src/services/api/uiHandlers.ts`：应用上下文、看图、画 PDF 页、导入、转写、订阅目录与全文抓取）。
- 界面仍在做的「写」：编辑器自动保存（`services/wiki/wikiService.ts` 的 `writeFile` 带基线时走 `pages.write`，带 `baseHash`）、
  各页面上的用户操作（经对应领域命令）、外部改动收尾里只属于界面的那份（见 §4 `useWikiWatcher`）、两个 App 级内容升级 hook（见 §4）。
  **还没收进服务的文件操作**：界面编排的主题改名、新建 / 删除 / 挪动文件、资料放进主题等，仍经主进程的 `wiki_*` 命令
  （`wiki_write_file` / `wiki_create_file` / `wiki_move` / `wiki_delete_file` …）直接写盘，写完把归属、审查快照、原文位置的记账经
  `files.noteLocalChanges` 交给服务；契约里对应的原子命令（`topics.rename`、`books.moveToTopic` 等）已定形状，接过来是后续工作。

## 2. ApiClient 与变更批次

**单例**：`src/services/api/index.ts` 的 `getApi()`。按领域分两路，调用方看不出区别：

- `SERVICE_DOMAINS`（settings、system、models、books、progress、photos、translations、pages、topics、feeds、digests、checkpoints）
  在 Electron 里经预加载端口直连服务（`createBridgeApiClient(window.wenji.api)`），批次由服务推来；
  search / chunks / transcribe 也只在服务里，没服务时回 `unavailable`。
- 其余走进程内适配器 `createInProcessApi`。不在 Electron 里（单元测试、纯浏览器 `pnpm dev`）时全部进程内，跑 core 的同一份实现，
  连接是 `inProcessDb.ts`——默认直接报错，测试用 `vi.mock('@/services/api/inProcessDb')` 给假库。测试也可以 `__setApiForTests` 整个换掉。

**批次怎么进界面**（契约 §4）：`getApi()` 建好时挂一次 `client.onChange(msg => applyChangeMessage(adaptLibraryChanges(msg)))`，
另挂 `followDigestWrites`（速递文件被写时让开着的编辑器重读）与 `toolWriteFollower`。各 store 需要别的实体时用
`services/api/onChanges.ts` 的 `onEntityChanges(api, entities, handler)` 按实体订阅（它也处理 `resync` 的 scope）。

| 实体 | 谁接 | 说明 |
|---|---|---|
| page / backlinks / topic / source | `stores/entityCache.ts` | 根就绪或收到 `resync` 时由 `wikiIndexStore` 拉 `pages.snapshot` + `topics.list` 整块替换（`replaceScope('wiki')`），之后按批增量；快照在回来那一拍同步落地 |
| wikiFs | `hooks/useWikiWatcher.ts` | 监听报上来的原始路径，总在它引起的 page 变更之前到 |
| book / progress | `entityCache` + `bookStore` | 服务批次经 `libraryChanges.ts` 适配成界面的 `Book`；过渡期 `entityBridge.ts` 仍盯 `bookStore.books` 在本地补发批次（`localChanges.ts`，实例名 `ui-local`），`bookStore.saveProgress` 先发进度再 `progress.save`（按资料防抖 1s） |
| feed / feedFolder / feedItems / digest | `inboxStore`、`followDigestWrites` | 订阅条目量大只推 id，store 按需重查 |
| job | 各自的进度 UI | 转写、备份等长任务的进度与结局（服务 `jobs.*`） |
| setting | 读设置的地方各自订阅 | |

`seq` 跳号或 `instance` 变了（服务重启）就整体重拉。`origin` + `requestId` 让自己那次写认得出来，不再需要老的
`noteExternalWrite` / `refreshWiki` 窗口事件。写完盘想马上看到结果的（MCP 回执、改名收尾、导入后读索引）调
`wikiIndexStore` 的 `syncPages(rels)` / `refresh()`（= `pages.refresh`）。

## 3. Stores（Zustand，`src/stores/`）

**从后端来的数据**

| Store | 管什么 |
|---|---|
| `entityCache.ts` | 六张表：页面、反链、主题、资料文件（替身 / 原文快照）、资料、阅读进度。按批次应用，没变的条目保持原引用。窄订阅 hook 全读它 |
| `wikiIndexStore.ts` | 全库索引的**镜像**（任务 9b 起不再自己建）：订阅 `entityCache` 拼回老形状的 `WikiIndex`，给还吃整份索引的老派生函数（关系地图、主题树、链接卡片）用；派生表只在相关页变了才重算。编辑者归属直接取 `PageMeta.editedBy`；审查两态仍由界面 `reviewEngine` 细判（只看服务说可能有改动的那几页）。编辑中的草稿经 `applyDraft` 先发本地批次，落盘后以服务为准 |
| `bookStore.ts` | 书库列表、导入、转写流程状态（`transcribingIds` / `transcribeProgress`）、阅读进度保存入口 `saveProgress`。`loadBooks` 读库前先把防抖中的进度写出去并等落定 |
| `inboxStore.ts` | 订阅：条目一次全读进内存（除 `ignored`，上限 3000），范围 / 视图 / 筛选只在内存。**拉取在服务里**（架构 v2 B2，界面关着也照拉），store 只收 feed / feedItems 变更 |
| `wikiStore.ts` | 当前 wiki 根与扁平文件树（根持久在 settings，由服务管）、当前页 dirty、应用自己改写 / 挪动页面的通知 |
| `agentStore.ts` | 内置助手面板：消息块（含每轮检查点块 `checkpoint`）、确认 / 提问、会话列表、附件草稿。流式增量按帧合批。撤销一轮调 `checkpoints.undo` |
| `todoStore.ts` | 概览待办：wiki 根 `待办.md` 的内存态，写操作串行排队、写前重读盘、返回撤销快照 |
| `translationStore.ts` | 阅读器的划词翻译，`loadBookTranslations(bookId)` 按书加载（经 `translations.*`） |
| `settingsStore.ts` | 阅读器设置（字体 / 字号 / 主题） |
| `photoStore.ts` | 照片集界面与导入进度（数据在服务 `photos.*`） |

**纯界面状态**（不进契约；要跨重启的落 localStorage）

`appTopBarStore`（顶栏动作区挂载点 + 原文阅读壳的专注态 `readerFocus`）、`panelWidthStore`（面板宽，落盘）、
`topicPinsStore`（侧栏置顶主题，localStorage `wenji.topicPins` = `{ [wikiRoot]: rel[] }`）、`topicMaterialsViewStore`（主题内资料的筛选排序）、
`citeStore`（「引用」会话）、`mapHoverStore`、`moduleLibraryStore`、`linkImportStore`、`treeImportStore`（Finder 拖入的导入队列）、
`updateStore`、`transcribeProgress.ts`（转写进度的视图态派生）。

**请求型 store**（别处请某一屏做一件事，消费后清掉，只在内存）：`topicsHomeRequestStore`（侧栏「+」请主题首页开新建弹窗）、
`topicTabRequestStore`、`openBookRequestStore`、`feedTabRequestStore`（出处角标 `[[feed:]]` 被点、回条目列表、开某一天的速递）。

## 4. Hooks

**窄订阅**（`src/hooks/data/`，任务 7）：`usePage` / `usePages` / `usePageList` / `useTopicPages` / `useBacklinks` / `usePageNames` /
`useTopicsOfBook(s)` / `useBook` / `useBooks` / `useProgress` / `useWikiReady` / `useLibraryReady`，读 `entityCache`，内容没变时返回同一引用。
过渡期两个读 `wikiIndexStore`：`useWikiStructure`（只在结构变了才给新值，给关系地图、主题树这类老派生）、`useWikiIndexSelect`（挑一个派生值去重）。
**新代码只用窄订阅**，不要再订阅整份索引或整张 books。

**App 级**（`App.tsx` 里挂一次）：

- `useWikiWatcher`：收服务推来的 `wikiFs` 批次，记下改动之前的盘面，经主进程 `wiki_external_paths` 去掉 app 自己 2 秒内写过的路径，
  然后请服务 `files.reconcile`（认挪动、改键、改链接、主题收尾，一个事务），再做界面那份（界面状态改键、刷新树、通知开着的页、
  导入新放进来的原文）。只在新布局（主题即文件夹）下工作。索引不归它管。
- `useWikiLayoutMigration`（`<WikiLayoutMigrationPrompt />`）：老布局整理成「主题即文件夹」，**要用户点「开始整理」**才跑；新根直接记完成标记。
- `useTopicIntroUpgrade`：给 `主题介绍.md` 补研究状态，每个根一次，静默。
- `useTodoAutoComplete`：跟着根加载待办、窗口聚焦重读，主题阶段完成时勾掉关联待办。
- 其余内容迁移（内容总结迁成总结、概念 / 实体归主题、CLAUDE.md 分区等）**都在服务的内容迁移器里**（knowledge-service.md 第 9 节），
  界面不再有迁移 hook。

**阅读与通用**：`useEpub`、`useChapterReadTimer`、`useNonEpubProgress`、`useBookHighlights`、`useSaveExcerpt`、`useKeyboardShortcuts`
（Esc 分层关闭；`lib/keyboard.ts` 的 `isEditableTarget` 是全 app 共用的「焦点在不在输入处」口径）、`useBackShortcut`、`useNavigationStack`、
`useCardDrag`、`usePanelResize`、`useUnclassifiedBooks`、`useUpdateCheck`。`useBookImportPipeline` 只剩签名（建索引触发已断，见 bookshelf-import.md）。
ReaderPage 内部的容器 hook 见 [reader.md](reader.md)。

## 5. 应用外壳

- `src/main.tsx`：`installGlobalErrorHandlers()` + `<AppErrorBoundary>` 包根组件。`services/errorLogSink.ts` 捕获 window error、资源加载失败、
  unhandledrejection、`console.error`、React 边界五类，交给 `services/diagSink.ts` 批量经主进程写本地诊断日志（正式版、开发版都写，只送元数据）；
  开发版另外逐会话落一份 `$APPDATA/dev-logs/error-log/*.ndjson`。纯浏览器下空操作（`isDesktop()` 为假）。
- `App.tsx`：`SidebarProvider` / `SidebarInset` 版面，左 `AppSidebar`，阅读类屏有 `AppTopBar`；`FindInPage`；Electron 里右下角挂内置助手
  `AgentWidget`（`agentAvailable()`，懒加载）。各屏经 `app/lazyScreens.tsx` 按需加载（任务 12）。栈顶一变就 `publishAppView`（给 `get_app_context` 与助手的「用户位置」）
  并 `setDiagView`（诊断日志带页面类型）。

## 6. 视图与导航

### 6.1 AppView（`App.tsx`，无 router 库）

| AppView | 页面 | 说明 |
|---|---|---|
| `{ page: 'tab', tab }`，`TabKey = 'home' \| 'questions' \| 'feeds'` | `WorkbenchHomePage` / `QuestionsPage` / `InboxPage` | 概览（启动视图）/ 主题首页 / 订阅 |
| `{ page: 'triage' }` | `TriagePage` | 待整理：还没放进任何主题的资料，一条条放进主题处理掉。没有跨主题的资料表 |
| `{ page: 'wiki', rel, openBook? }` | `WikiPage`（外壳 `WikiPageShell`） | 主题工作区与一切 wiki 页。`openBook` = 一次性的「在这个主题里开这本书的标签」，处理完用 `replace` 抹掉 |
| `{ page: 'reader', bookId, from?, locate? }` | `ReaderFocusPage` | 原文阅读壳，只接主题工作区接不住的：未归类、转写稿、窄屏。`from` 给面包屑与返回，`locate` 一次性跳位置 |
| `{ page: 'feedItem', itemId }` | `InboxPage`（条目整页） | 窄屏读条目、或点了出处角标；高亮归「订阅」 |
| `{ page: 'outputDoc', rel }` | `OutputDocPage` | 旧 `输出/` 文档的兼容编辑入口 |

### 6.2 导航栈与「跳到那一层」

- `useNavigationStack<AppView>({ page: 'tab', tab: 'home' })`：`push` 进新屏、`replace` 原屏换参、`back` 回来时那一屏（BEV-190 评审决策 B：
  返回永远回「来时那一屏」）。App 包了一层：`push` / `replace` 进 wiki / reader / outputDoc 时记「最近」（`services/recent/recentStore.ts`，
  localStorage `wenji.recent:<wikiRoot>`），`back` 不记。
- 侧栏一级项 = 切根：`switchFromSidebar(tab, …)` → `nav.reset`，清栈只留那个 tab。侧栏先按 `pendingTab` 亮（点击事件里同步提交，
  下一帧画出），`nav.reset` 放进 `startTransition` 在后台建新页（可打断，连点只建最后一页）；`confirmLeave` 取消就退回高亮。
  点「订阅」先清 `pages/InboxPage/streamListMemory` 记着的列表位置：从顶上一批开始，不恢复上回滚到的深处（那要同步建出几百行）。
  面包屑等别处的「回首页」仍走 `resetToTab`。
- 面包屑中间层、置顶主题、主题卡、待办上的主题标签 = **跳到那一层**：`jumpFromHome(base, target)` 先 `reset` 回某个首页再 `push` 目标，
  所以返回总回那个首页。目标就是当前页时不算离开。
- 离开有未保存编辑的页先过 `confirmLeave`（读 `wikiStore.dirty`）。
- **打开一份资料**统一走 `openBookFromSidebar`：宽屏且书归了主题 → `{ page: 'wiki', rel: 主题, openBook }`（来时就是那个主题则用它，
  否则取 `buildBookTopicIndex` 的第一个）；其余 push `reader`。`openWikiPage` 遇到速递文件（`digestDateOfRel`）转去概览看那一天，
  遇到 `输出/` 文档按 rel 分发到 `outputDoc`。

### 6.3 侧栏（`components/AppSidebar.tsx`）

一级项 **概览 / 订阅 / 主题**，设置在底部；下面一行「待整理」（一直在，有没看过的资料亮红点）；再下面一节「置顶主题」
（小标题旁「+」新建主题，经 `topicsHomeRequestStore`；固定的主题可拖动排序，主题卡拖进来即固定）。订阅有今天未看条目时带红点。
高亮：订阅体系亮「订阅」，停在已固定主题上亮那一行，停在待整理亮「待整理」，其余按栈里最近的 tab。
一级项的白底卡片是一块独立的底块（`components/SidebarActiveIndicator.tsx`），换项时用弹簧（`SPRING.snappy`）滑过去（只动 transform），滑到一半再点从当前位置接着滑；按钮自己选中时不上底色。
宽度可拖（200–236，拖窄过 140 吸附成 80 宽窄栏），开合与宽度落 localStorage。尺寸与红绿灯几何见文件头注释。

## 7. 各屏要点

### 概览（`pages/WorkbenchHomePage.tsx`）

页头「概览」+「主题介绍」（编辑 wiki 根 `主题介绍.md`）。左栏每日速递 `components/workbench/DigestBrief.tsx`（‹ › 在有速递的日子间跳、往期小月历、
定时生成；`feedTabRequestStore.digest` 来了就换到那一天；停在哪一天经 `publishDigestDate` 报给 `get_app_context`）。右栏依次：
待整理提醒、待办（`TodoSection`，`待办.md` 格式见 data-model.md「待办文件」）、最近（前 8 条，标题现取，取不到跳过）。
启动停在这一屏，所以 wiki 根在这里读（`useWikiTree`）。

### 主题首页（`pages/QuestionsPage.tsx`）

文件夹栅格（`TopicsFolders` / `TopicFolderCard`，标题前状态圈）、页头搜索 / 状态多选 / 排序（落 localStorage `wenji.topicsDisplay`）/ 地图开关 / 新建主题；
原地改名、多选浮条（改状态、删除，均可撤销）、旧分组横幅（`topics.legacyGroups`）。状态文案 待研究 / 研究中 / 阶段完成，磁盘值 未解答 / 部分回答 / 已回答。
写盘记人工编辑。主题改名在界面编排（`services/topics/renameTopic.ts`：新建 + 删旧，改写全库反链、页头、引用块出处与 `待办.md`；按 rel 存的固定、标签布局、最近、地图坐标经 `relocate.rekeyRelState` 改键）。契约里的原子命令 `topics.rename` 还没接到这条路上。

### 主题工作区（`pages/WikiPage.tsx` + `components/wiki/WikiPageShell.tsx`）

- **主题即文件夹**（新布局，`isWikiLayoutV2(root)`，标记在 settings `wiki_layout_v2_done:<root>`）：左边文件树，标签条最前一个固定的「首页」。
  主题是容器、没有正文；首页上是局部关系图 + 引用列表，开着标签时右侧「地图」开地图抽屉（`TopicMapDrawer`）。
  2026-12-03 起取消了概念页 / 实体页，主题里只有一种页面（见 data-model.md）。
- **标签页**：`pageTabs.ts` 纯 reducer（最多两栏、每标签自带前进后退、同一 rel 全局只开一个），`usePageTabs.ts` 包键盘与持久化，
  `TabStrip.tsx` 画条。按主题存 localStorage `pageTabs:<主题rel>`（订阅条目工作区复用同一状态机，键 `pageTabs:feedItems`），恢复时按当前索引剔掉不存在的页。
  点链接在来源标签右边开新标签；⌘ 点后台开，⇧ 点开到另一栏；拖到内容区左右缘分屏。Esc / ⌘W 关当前未钉住标签，⌘⇧T 恢复，⌘1…9 跳。
  已开标签一律保持挂载（`hidden`），切标签不丢光标与撤销栈。窄屏（<1024px）一般页面退回上下堆叠，主题工作区不分宽窄都开标签。
- **原文标签** `book:<id>`：article / pdf / epub 嵌 `EmbeddedBookReader`；转写稿与已删资料是原文卡片。隐藏的原文标签按最近激活保活
  （`originalTabs.ts`，上限 `max(2, 正在显示数)`），保活中用 `visibility: hidden` + `inert` 藏而不用 `display:none`（EPUB 按 0 宽重排会跑位置）。
  ⤢ 进专注态，外壳记 `focusRel`。
- **文档的增删改名**都在 `WikiPage` 编排：新建（`services/topics/createOutput.ts`，带「聚焦标题」意图）、删除（作废欠着的保存 → 删文件 → `closeRel` → 刷新）、
  改名（`planOutputRename` 先判规则，再 flush → 作废欠着的保存 → 建新删旧改反链 → 标签 `renameRel`）。作废欠着的保存用 `discardWikiWrites` / `resumeWikiWrites`。
- **编辑器与保存**：`useWikiDocument`（读-改-存-审）+ `useWikiAutoSave`（停笔 800ms 落盘经 `pages.write`、静置 6s git 提交）。
  撞写（`conflict`）走「外部改动」提示，选「保留我的」时以 `baseHash: null` 覆盖。长正文在 worker 里解析、分帧装入（任务 4b）。
  不要在根元素上写 `:has()`，用 `editorRootFlags` 打属性。
- **引用与跨页复制**：斜杠「引用」开 `citeStore` 会话，来源开在另一栏；选区工具栏「引用」插 `:::excerpt{src=… block=…}` 引用块。
  复制时为源段落补块 id，剪贴板写私有 `application/x-reading-ref` 和 HTML `data-reading-ref` 后备，粘贴成正文 + 出处角标。
- **关系地图**：`services/wiki/relationMap.ts` 建图（正文链接、主题收录、摘录挂原文三种边），`KnowledgeMap` 渲染，坐标由 `useKnowledgeMapLayout` 的 worker 算、
  存 settings `wiki_graph_layout`，只有当前根索引完整时才允许清理坐标。地图实例全工作区一个，同一时刻只挂一处。

### 待整理（`pages/TriagePage.tsx`）

一张列表：搜索、格式筛选、按加入时间排序；行上「+ 放进主题」（可新建主题），勾选后浮条放进主题 / 删除。不放「导入」（导入要先选主题）。
放进主题走 `components/materials/moveMaterials.ts` → `services/topics/setBooksTopics.ts` 的 `moveBooksToTopic`（界面编排，可撤销；放进主题弹窗、阅读器、订阅收录共用）。`useUnclassifiedBooks` 是侧栏红点、概览提醒与本页共用的口径。

### 订阅（`pages/InboxPage/`）

两个视图存在 `inboxStore.feedView`：全部条目（`FeedStreamList`，按天分段、新→旧，工具条搜索 / 时间 / 状态 / 来源筛选）与管理源（`FeedManageTable`）。
全部条目是列表 + 标签工作区（`FeedItemsWorkspace`），点一条开原文标签；窄屏整页读（`feedItem`）。只看一个源时多一行「‹ 源名」。
删除消息 = 置 `ignored`（重拉不回来）；取消订阅有 6 秒撤销窗口才真删。拉取、关注、重试都调服务的 `feeds.*`，本页只订阅结果。
首次拉取的条目直接记 `seen`，红点只代表「有更新」。收录走 `CollectControls.tsx`（收录到待整理，或收录到主题）。

### 原文阅读壳与旧输出文档

`ReaderFocusPage`：长相同主题页（书名标签 ✕ = 返回），专注态记 `appTopBarStore.readerFocus`；转写稿接受 `t:<ms>` 位置；顶栏「···」放进主题 / 复制 ID / 删除资料。
阅读器本身见 [reader.md](reader.md)。`OutputDocPage`：旧 `输出/` 文档，同样套 `WikiPageShell`，标题即文件名、在顶栏改。

### 内置助手面板（`components/agent/`）

`AgentWidget`：右下角悬浮球 + 面板（历史对话、新对话、模型下拉、输入框，生成中可补充一句、可停止）。会话经 `services/agentService.ts`
发 `agent_*` 命令给主进程起的助手进程（`packages/agent`，utilityProcess），事件回 `agentStore`。助手写页面经服务 `pages.write`（W1），
bash 之后服务对账（W2）；每轮开始 / 结束服务记检查点，面板在每轮末尾出 `CheckpointBar`，点撤销调 `checkpoints.undo`（W3，可再撤）。
重载会话后检查点条不显示。助手怎么配见 [services-ai.md](services-ai.md)。

## 8. 约束

- 界面不发 SQL、不直接读写 wiki 文件做业务写入：读写走 `getApi()`，新领域先进契约（backend-api.md 第 11 节）。
- 组件订阅数据用 `hooks/data` 的窄 hook；整份 `wikiIndex` / `books` 只留给还没搬进服务的老派生。
- 纯视图状态（侧栏开合、面板宽、标签布局、筛选偏好）放 localStorage，不进 settings；后端或助手要读的才进 settings 登记表。
- 界面源码不许写死中文（i18n 守门测试），报错文字用英文或走 i18n。
- 挪动 / 改名页面时，localStorage 里按 rel 存的东西（`wenji.topicPins`、`pageTabs:<主题rel>`）由 `services/wiki/relocate.ts` 一起改键。

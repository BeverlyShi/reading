# 状态管理、Hooks 与页面导航

> 最后核实：2026-09-07（学习主题语义、输出页统一地图、引用上下文与编辑器焦点） · 更早依据：画布线与大纲线整体退役（代码清退 76fd856 / f57813c）——画布相关的
> store / 页面 / hooks（`canvasStore`、`canvasCardStore`、`componentLibraryStore`、
> `CanvasWorkspacePage`、`ConversationCanvas` 及其 hooks）已全部删除，退役记录见 [canvas.md](canvas.md)
> 与 [outline.md](outline.md)。更早依据：应用外壳错误捕获机制（BEV-349）。
>
> 2026-09-06 补清：app 内置 agent 整体退役——`agentShellStore` / `agentSessionUiStore` 两个 store、
> `ChatPanel` 那一族组件与 hooks、`useActiveSessionId` / `useAgentAnchorDrag` 全部删除。引用跳转
> 这条链路一并消失（`citationJumpStore` 已于 2026-09-02 随画布/大纲退役删除，剩下的
> `ReaderPage/hooks/useCitationJump` 唯一消费方是助手浮层，本批删除）。
>
> ⚠️ 本文余下内容按四 tab 应用壳（主题 / 书库 / 资料 / 输出）尚未逐节重写，只清掉了对已删代码的
> 现在时描述；wiki / 输出线本次补入关系地图与索引完整性，其余状态尚未逐节重写。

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
- 普通小图、大图、侧边弹出图使用完整关系网络及同一套持久坐标，不再做 20 节点裁剪或独立局部布局。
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

## Hooks（分层）

**全局（src/hooks/）**：`useEpub`（EPUB 生命周期）、`useBookImportPipeline`（语义索引流水线；phase1 防重由模块级 Set 托管，防 hook 重建后双跑）、`useChapterReadTimer`（阅读计时）、`useNonEpubProgress`（非 EPUB 进度）、`useKeyboardShortcuts`（全局快捷键，Escape 分层关闭）、`useNavigationStack`（导航栈，BEV-190）、`useCardDrag`（卡片拖到投放区的通用手势，投放目标靠 DOM 上的 `data-drop-id` 命中；学习主题三列改状态、书库归主题共用）。

**页面级（ReaderPage，容器 hook 编排）**：`useReaderPage`（容器）+ `hooks/`：`useBubbleActions`、`useCoverPhase`、`useReaderChrome`、`useReaderReconcile`、`useSaveProgress`。

## 页面与路由（App.tsx，AppView 联合类型，无 router 库）

| AppView | 页面 | 说明 |
|---|---|---|
| `tab` (tab: questions/library/materials/output，library 可带 topicId) | QuestionsPage / LibraryPage / MaterialsPage / OutputPage | 四 tab 应用壳：左栏「主题 / 书库 / 资料 / 输出」，内容全在正文区展开；`questions` 是学习主题的内部标识 |
| `reader` (bookId, topicId?) | FullScreenReaderPage | 整屏阅读；`topicId` 供顶栏面包屑「书库 / 主题名 / 书名」回跳 |
| `wiki` (rel) | WikiPage | wiki 根里的一页 markdown（rel = 相对 wiki 根的路径） |
| `outputDoc` (rel) | OutputDocPage | 自己写的一篇文档（wiki 根 `输出/` 下的 markdown） |
| ~~`bookshelf`~~ / ~~`canvasWorkspace`~~ / ~~`vocabulary`~~ / ~~`devsearch`~~ | — | **已退役**：画布工作台整条路由随画布线退役（2026-08-30）删除，连同 `CanvasWorkspacePage` / `ConversationCanvas` / 大纲 rail / 大纲浮层 / 生成文章入口等（见 [canvas.md](canvas.md)、[outline.md](outline.md)）；内容库改为 `tab: library`；`VocabularyPage` / `__DevSearchPage` 两个无路由挂载的页文件已于 2026-09-02 删除 |

## 导航约束（BEV-190 评审决策 B）

- 返回永远回「来时那一屏」：`useNavigationStack` 的 push/back/replace；侧边栏 Tab 切换用 `reset()` 清栈。
- 点书 → `push` 到 `reader` 整屏阅读（画布退役后书不再寄生在画布的阅读栏里），带上来时的 `topicId` 供面包屑回跳；tab 之间横跳走 `replace` 不压栈。
- 跨面板通信一律走 store 的 pending 信号（set → consume），不用 props 钻透。

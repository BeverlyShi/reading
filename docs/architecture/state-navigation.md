# 状态管理、Hooks 与页面导航

> 最后核实：2026-08-23 · 依据：老画布系统整体退役——`canvasStore` 整组删除，画布状态收敛到
> `canvasCardStore` + `componentLibraryStore`，跨面板引用跳转独立为 `citationJumpStore`。
> 更早依据：应用外壳错误捕获机制（BEV-349）；阅读栏改版（2026-08-22）。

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
| `canvasCardStore.ts` | 画布写作卡片（`cards` + `loadedScopeKey` 防切范围串场 + `pendingEditCardId` 一次性信号，详见 [canvas.md](canvas.md)） | ConversationCanvas |
| `componentLibraryStore.ts` | 画布组件库（全局不分 scope，在途加载合并成一次读库） | 组件库面板、卡片的 `/` 菜单 |
| `citationJumpStore.ts` | 对话点引用 → 跳原文 CFI 的 pending 信号（set → consume），原 `canvasStore` 信号族的唯一幸存者 | CanvasWorkspacePage → ReaderPage |
| `agentShellStore.ts` / `agentSessionUiStore.ts` | 全局助手浮层的开合与摆放 / 会话切换的 UI 态 | GlobalAgentDock、SessionSwitcher |
| `translationStore.ts` | **单源化改造**：allTranslations 唯一数据源（去双数组同步）；bookTranslations 改为使用侧派生。加载分两口：词库页 `loadAllTranslations`（全表）、阅读器 `loadBookTranslations(bookId)`（按书查询后**合并**进单源，不做全表 IO） | ReaderPage、TranscriptReaderPage、VocabularyPage |
| `settingsStore.ts` | 阅读器设置（字体/字号/主题） | ReaderPage |
| `panelWidthStore.ts` | 左右面板宽度持久化 | ReaderPage |
| `transcribeProgress.ts` | 转写进度「视图态」派生（BEV-216）：Rust 事件 → 卡片可显示进度 | BookshelfPage、转写流程 |

## Hooks（分层）

**全局（src/hooks/）**：`useEpub`（EPUB 生命周期）、`useBookImportPipeline`（语义索引流水线；phase1 防重由模块级 Set 托管，防 hook 重建后双跑）、`useChapterReadTimer`（阅读计时）、`useNonEpubProgress`（非 EPUB 进度）、`useKeyboardShortcuts`（全局快捷键，Escape 分层关闭）、`useNavigationStack`（导航栈，BEV-190）。

**页面级（CanvasWorkspacePage）**：`useBookScope`（阅读/聚焦状态管理；openReader/closeReader 两个动作，`focusBookId` 只由入口书定初值、无手动切换动作）、`useScopeIndexBackfill`（成员书补索引；导入时缺 key 或 EPUB 缺 headless 环境）。

**页面级（ReaderPage，容器 hook 编排）**：`useReaderPage`（容器）+ `hooks/`：`useBubbleActions`、`useCitationJump`、`useCoverPhase`、`useReaderChrome`、`useReaderReconcile`、`useSaveProgress`。

**组件级（ChatPanel，容器 hook 编排）**：`useChatPanel`（容器）+ `hooks/`：`useChatStream`、`useChatScroll`、`useResumeDelivery`、`useSummaryHealth`（`useCanvasExtract` 随「提炼到画布」一并删除）。跨面板情境：`CanvasWorkspacePage` 组装 `researchScope`（主题名 + 成员书单 + `focusBookId`=正打开在读的书）以 prop 下传 ChatPanel → `useChatPanel bookCtx.scope`，喂对话 Agent 做多书主题感知（一期，详见 [services-ai.md](services-ai.md)）。

**组件级（ConversationCanvas，详见 [canvas.md](canvas.md)）**：老画布那 18 个单职能 hook 已随岛/簇/节点整体删除；现在 `hooks/` 下只剩 `useReadingPanelCompensation`（新拆出来的，阅读栏宽度变化时反向平移视口），其余编排直接写在 `CanvasInner`（233 行）里。

## 页面与路由（App.tsx，AppView 联合类型，无 router 库）

| AppView | 页面 | 说明 |
|---|---|---|
| `bookshelf` (lens: list/topics) | BookshelfPage | 内容库 |
| `canvasWorkspace` (projectId/bookId) | CanvasWorkspacePage | 画布工作台（项目或单书镜头）。**无顶栏**（`WorkspaceTopBar` 整条删除，2026-08-21）：返回内容库 / 切换主题 / 打开某本书一律走左侧常驻 `LibrarySidebar`。布局 = **阅读栏（贴边 / 浮窗 / 放大三态，见 reader.md）+ 画布**（Agent 是全局浮层不占栏）。画布上只有写作卡片，右上角工具行只剩「组件库」一颗按钮——**大纲 rail / 大纲浮层 / 生成文章 / 框选整理 / 子话题详情页 全部随老画布退役（2026-08-23）**。阅读状态用 `useBookScope` + `useReaderPlacement` 管理；`focusBookId`（Agent 情境）仍在，只由 `initialBookId` 定初值。已退役组件：`WorkspaceTopBar`、`TopicNavigator`、`BookScopeRow`、`BookScopeMenu`、`BookSpineDock`、`CanvasScopePill`、`TopicSidebar`、`OutlinePanel`、`OutlineFloat`、`DetailOutlineRail`、`ArticleDraftEntry` |
| ~~`reader` (bookId)~~ | — | **已退役（阅读栏改版，2026-08-22）**：整屏阅读路由删除，书一律在 `canvasWorkspace` 的阅读栏里打开（贴边 / 浮窗 / 放大三态，见 `reader.md`） |
| `vocabulary` | VocabularyPage | 词库 |
| `devsearch` | __DevSearchPage | 临时验收页（BEV-41，DEV only） |

## 导航约束（BEV-190 评审决策 B）

- 返回永远回「来时那一屏」：`useNavigationStack` 的 push/back/replace；侧边栏 Tab 切换用 `reset()` 清栈。
- 侧栏点书/主题 → 先 ensure project（书有主题走 `promoteTopicToProject`，与点主题落到同一个项目；未整理的散书走 `ensureBookProject`）→ CanvasWorkspacePage，书本身以阅读栏形态打开。
- 同主题内换书用 `replace` 且**不进 `key`**（画布不为换书重挂，视口与加载都留着），靠 view 上的 `readerSeq`（每点一次 +1）把「又点了一次同一本」变成一次真实 props 变化，好召回被关掉的阅读栏。
- 跨面板通信一律走 store 的 pending 信号（set → consume），不用 props 钻透；老 `canvasStore` 删除后只剩 `citationJumpStore` 一处（对话点引用 → 阅读栏跳 CFI）。

# 状态管理、Hooks 与页面导航

> 最后核实：2026-07-06 · 依据：画布导航改版步骤 5 + 合并改版——读/聚焦解耦（useBookScope hook）；顶栏导航合并（主题切换 + 书聚焦两下拉合并进单个 `TopicNavigator`，书行抽为 `BookScopeRow`，`BookScopeMenu` 退役）；BookSpineDock/CanvasScopePill 退役；CanvasWorkspacePage 瘦身、Agent 栏抽 `AgentPanel`。**合并 main**：ChatPanel 跨面板 researchScope 情境下传（对话 Agent 多书主题感知一期，researchScope 现经 CanvasWorkspacePage→AgentPanel→ChatPanel）+ 二次评审修复（翻译按书 IO、钉住实时守卫、转写清理原子化）

## Stores（Zustand，src/stores/）

| Store | 管什么 | 主要消费者 |
|---|---|---|
| `bookStore.ts` | **全局中枢**：书籍库存、导入、AI 分类动效、转写全流程（BEV-189/216；applyClassifyResult 合并多 set 调用 + patch 前实时判钉住、动效 timer 模块级管理；runTranscription 带 15 分钟无进度看门狗，BEV-298；转写成功/失败均**单次 set 原子清理** transcribingIds+transcribeProgress，无中间态；transcribeProgress 细粒度订阅于 ContentCard 内部） | 所有页面 |
| `canvasStore.ts` | 画布数据（簇/节点/边/岛）+ 跨面板 pending 信号（详见 [canvas.md](canvas.md)） | CanvasWorkspacePage、ReaderPage |
| `translationStore.ts` | **单源化改造**：allTranslations 唯一数据源（去双数组同步）；bookTranslations 改为使用侧派生。加载分两口：词库页 `loadAllTranslations`（全表）、阅读器 `loadBookTranslations(bookId)`（按书查询后**合并**进单源，不做全表 IO） | ReaderPage、TranscriptReaderPage、VocabularyPage |
| `settingsStore.ts` | 阅读器设置（字体/字号/主题） | ReaderPage |
| `panelWidthStore.ts` | 左右面板宽度持久化 | ReaderPage |
| `transcribeProgress.ts` | 转写进度「视图态」派生（BEV-216）：Rust 事件 → 卡片可显示进度 | BookshelfPage、转写流程 |

## Hooks（分层）

**全局（src/hooks/）**：`useEpub`（EPUB 生命周期）、`useBookImportPipeline`（语义索引流水线；phase1 防重由模块级 Set 托管，防 hook 重建后双跑）、`useChapterReadTimer`（阅读计时）、`useNonEpubProgress`（非 EPUB 进度）、`useKeyboardShortcuts`（全局快捷键，Escape 分层关闭）、`useNavigationStack`（导航栈，BEV-190）。

**页面级（CanvasWorkspacePage）**：`useBookScope`（阅读/聚焦状态管理；openReader/toggleFocus/clearFocus/closeReader，步骤 5 解耦）。

**页面级（ReaderPage，容器 hook 编排）**：`useReaderPage`（容器）+ `hooks/`：`useBubbleActions`、`useCitationJump`、`useCoverPhase`、`useReaderChrome`、`useReaderReconcile`、`useSaveProgress`。

**组件级（ChatPanel，容器 hook 编排）**：`useChatPanel`（容器）+ `hooks/`：`useChatStream`、`useChatScroll`、`useCanvasExtract`。跨面板情境：`CanvasWorkspacePage` 组装 `researchScope`（主题名 + 成员书单 + `focusBookId`=正打开在读的书）以 prop 下传 ChatPanel → `useChatPanel bookCtx.scope`，喂对话 Agent 做多书主题感知（一期，详见 [services-ai.md](services-ai.md)）。

**组件级（ConversationCanvas，CanvasInner 布线，详见 [canvas.md](canvas.md)）**：`hooks/` 下 12 个单职能 hook（`useCanvasData`/`useCanvasNodes`/`useCanvasEdges`/`useConnectLogic`/`useCanvasViewport`/`useIslandLayout`/`useCardEditing`/`useDetailPanel`/`useDeleteCluster`/`useSourceNavigation`/`useFocusCluster`/`useCanvasKeyboard`）。

## 页面与路由（App.tsx，AppView 联合类型，无 router 库）

| AppView | 页面 | 说明 |
|---|---|---|
| `bookshelf` (lens: list/topics) | BookshelfPage | 内容库 |
| `canvasWorkspace` (projectId/bookId) | CanvasWorkspacePage | 画布工作台（项目或单书镜头）。顶栏 = `WorkspaceTopBar`（返回 + 中间 `TopicNavigator`〔合并下拉：本主题的书〔阅读/靶心〕+ 切换其他主题；聚焦时旁挂「只看《X》✕」药丸〕 + Agent 开关）。布局 = **阅读抽屉（读时展开推窄画布）+ 画布 + Agent 栏**（无左侧常驻书脊坞）；大纲 = 画布 `OutlineFloat` 浮层。读/聚焦状态用 `useBookScope` hook 管理，openReader/toggleFocus 互不触发。`BookScopeMenu`、`BookSpineDock`、`CanvasScopePill`、左栏 `TopicSidebar` 均已退役 |
| `reader` (bookId) | ReaderPage / TranscriptReaderPage | 按格式分流（BEV-217） |
| `vocabulary` | VocabularyPage | 词库 |
| `devsearch` | __DevSearchPage | 临时验收页（BEV-41，DEV only） |

## 导航约束（BEV-190 评审决策 B）

- 返回永远回「来时那一屏」：`useNavigationStack` 的 push/back/replace；侧边栏 Tab 切换用 `reset()` 清栈。
- 书架打开书/主题 → 先 ensure project → CanvasWorkspacePage，再从画布进 ReaderPage（嵌入或全屏）。
- 跨面板通信一律走 canvasStore 的 pending 信号（set → consume），不用 props 钻透。

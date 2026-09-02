# 状态管理、Hooks 与页面导航

> 最后核实：2026-08-30 · 依据：画布线与大纲线整体退役（代码清退 76fd856 / f57813c）——画布相关的
> store / 页面 / hooks（`canvasStore`、`canvasCardStore`、`componentLibraryStore`、
> `CanvasWorkspacePage`、`ConversationCanvas` 及其 hooks）已全部删除，退役记录见 [canvas.md](canvas.md)
> 与 [outline.md](outline.md)。更早依据：应用外壳错误捕获机制（BEV-349）。
>
> ⚠️ 本文余下内容按四 tab 应用壳（问题 / 书库 / 资料 / 输出）尚未逐节重写，只清掉了对已删代码的
> 现在时描述——新增的 wiki / 输出线状态未收录。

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
| `citationJumpStore.ts` | 对话点引用 → 跳原文 CFI 的 pending 信号（set → consume），原 `canvasStore` 信号族的唯一幸存者 | 画布退役后暂无消费者 |
| `agentShellStore.ts` / `agentSessionUiStore.ts` | 全局助手浮层的开合与摆放 / 会话切换的 UI 态 | GlobalAgentDock、SessionSwitcher |
| `translationStore.ts` | **单源化改造**：allTranslations 唯一数据源（去双数组同步）；bookTranslations 改为使用侧派生。加载分两口：词库页 `loadAllTranslations`（全表）、阅读器 `loadBookTranslations(bookId)`（按书查询后**合并**进单源，不做全表 IO） | ReaderPage、TranscriptReaderPage、VocabularyPage |
| `settingsStore.ts` | 阅读器设置（字体/字号/主题） | ReaderPage |
| `panelWidthStore.ts` | 左右面板宽度持久化 | ReaderPage |
| `transcribeProgress.ts` | 转写进度「视图态」派生（BEV-216）：Rust 事件 → 卡片可显示进度 | LibraryPage、转写流程 |

## Hooks（分层）

**全局（src/hooks/）**：`useEpub`（EPUB 生命周期）、`useBookImportPipeline`（语义索引流水线；phase1 防重由模块级 Set 托管，防 hook 重建后双跑）、`useChapterReadTimer`（阅读计时）、`useNonEpubProgress`（非 EPUB 进度）、`useKeyboardShortcuts`（全局快捷键，Escape 分层关闭）、`useNavigationStack`（导航栈，BEV-190）。

**页面级（ReaderPage，容器 hook 编排）**：`useReaderPage`（容器）+ `hooks/`：`useBubbleActions`、`useCitationJump`、`useCoverPhase`、`useReaderChrome`、`useReaderReconcile`、`useSaveProgress`。

**组件级（ChatPanel，容器 hook 编排）**：`useChatPanel`（容器）+ `hooks/`：`useChatStream`、`useChatScroll`、`useResumeDelivery`、`useSummaryHealth`（`useCanvasExtract` 随「提炼到画布」一并删除）。跨面板情境 `researchScope`（主题名 + 成员书单 + `focusBookId`）的字段与消费侧（`agentShellStore.env` → ChatPanel → `useChatPanel`）仍在，但组装它的 `CanvasWorkspacePage` 已随画布退役删除，当前无页面写入。

## 页面与路由（App.tsx，AppView 联合类型，无 router 库）

| AppView | 页面 | 说明 |
|---|---|---|
| `tab` (tab: questions/library/materials/output，library 可带 topicId) | QuestionsPage / LibraryPage / MaterialsPage / OutputPage | 四 tab 应用壳：左栏纯导航，内容全在正文区展开 |
| `reader` (bookId, topicId?) | FullScreenReaderPage | 整屏阅读；`topicId` 供顶栏面包屑「书库 / 主题名 / 书名」回跳 |
| `wiki` (rel) | WikiPage | wiki 根里的一页 markdown（rel = 相对 wiki 根的路径） |
| `outputDoc` (rel) | OutputDocPage | 自己写的一篇文档（wiki 根 `输出/` 下的 markdown） |
| ~~`bookshelf`~~ / ~~`canvasWorkspace`~~ / ~~`vocabulary`~~ / ~~`devsearch`~~ | — | **已退役**：画布工作台整条路由随画布线退役（2026-08-30）删除，连同 `CanvasWorkspacePage` / `ConversationCanvas` / 大纲 rail / 大纲浮层 / 生成文章入口等（见 [canvas.md](canvas.md)、[outline.md](outline.md)）；内容库改为 `tab: library`；词库与 devsearch 页文件仍在但已无路由挂载 |

## 导航约束（BEV-190 评审决策 B）

- 返回永远回「来时那一屏」：`useNavigationStack` 的 push/back/replace；侧边栏 Tab 切换用 `reset()` 清栈。
- 点书 → `push` 到 `reader` 整屏阅读（画布退役后书不再寄生在画布的阅读栏里），带上来时的 `topicId` 供面包屑回跳；tab 之间横跳走 `replace` 不压栈。
- 跨面板通信一律走 store 的 pending 信号（set → consume），不用 props 钻透。

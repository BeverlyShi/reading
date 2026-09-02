# 阅读器（多格式）与翻译气泡

> 最后核实：2026-07-05 · 依据：二次评审修复（翻译高亮初始化恢复按书查询）+ code-review 修复批次（P1 生命周期收口、P2×3 定位与降级）

## 在哪里

| 文件 | 职责 |
|---|---|
| `src/pages/ReaderPage/` | 阅读器主壳目录（BEV：拆分自原 1,144 行单文件，纯搬家零行为改动，最大 292 行）：`index.tsx` 四格式分流兜底 + `useReaderPage.ts` 编排容器 hook（挂全部 store/副作用/子 hook）+ `hooks/`（chrome/bubbleActions/citationJump/reconcile/coverPhase/saveProgress，其中 `useCitationJump` 既实现引用跳转（epub 高亮命中句 3s 淡出 / 非 epub 走 `jumpTo`），也把该能力注册进 `agentShellStore` 供助手浮层点引用回跳）+ `components/`（Epub{ReaderView,TopBar,ReaderArea}/NonEpubReaderView/ChatSidebar/SelectionOverlay）+ `helpers.ts`/`glass.ts`/`viewTypes.ts`。对外仍导出 `ReaderPage` |
| `src/pages/TranscriptReaderPage.tsx` | 音视频转写稿专用阅读页（BEV-217） |
| `src/hooks/useEpub.ts` | EPUB 全生命周期（epubjs）：rendition、CFI、高亮、选区（含状态机详见下）、resize（约 30KB） |
| `src/hooks/epub/selection/` | 选区检测模块：`selectionArbiter.ts`（纯决策状态机，三信号源协调）+ `selectionSnapshot.ts`（DOM 快照/坐标换算）+ `attachSelectionListeners.ts`（事件接线）+ 单测 |
| `src/hooks/useNonEpubProgress.ts` | 非 EPUB 进度：`page:N` / `para:N` 格式，2s 防抖落库 |
| `src/hooks/useChapterReadTimer.ts` | 章节阅读计时（30s 阈值、后台排除、5min 空闲超时） |
| `src/components/PdfReader/` `ArticleReader/` `PlainTextReader.tsx` | PDF（pdfjs）/ 网页文章 / 纯文本渲染器 |
| `src/components/SelectionActionBar/` | 选区操作条（目录）：翻译 / 灵感 / 收藏三入口 |
| `src/components/TranslationBubble.tsx` | 翻译气泡：word/sentence/paragraph 三形态自适应 |
| `src/components/TocPanel.tsx` | 目录浮层 |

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
  - 顶栏「返回书架」与「研究助手 ✨」两枚按钮随整屏路由一并删除（前者无处可返，后者与右下角悬浮球重复）。顶栏本身是拖窗把手。
  - **左右分家**：阅读栏停靠恒在左，全局 Agent 停靠只允许右（`snapSide` 不再认左边缘，存量「停左」偏好读回来时迁到右）。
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

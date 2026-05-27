---
name: project-mindmap-v2-rewrite
description: 脑图系统 V2 全量重写的技术评审结论、已知 Bug 和架构决策
metadata:
  type: project
---

## 重写目标（已评审，2026-05-22）

将脑图从「翻页触发增量生成」改为「导入后全量两阶段处理」：
- 阶段一（主线程）：epub spine 遍历 → TreeWalker 断句 → cfiFromRange → write_sentences_batch
- 阶段二（Web Worker）：读句子 → DeepSeek → postMessage → 主线程 write_mm_analysis_result
- 防剧透：已处理 AND 已读 30 秒双重条件

**Why:** 产品需求驱动；旧的翻页触发模式无法提供精确 CFI Range 高亮和防剧透能力。

**新节点类型：** root / core_argument / sub_argument / evidence（替换旧的 core_claim / argument / evidence / action）

## 已确认 Bug（上线前必须修复）

### BUG-1：prevHighlightIds 存的是 sentence.id，removeHighlight 需要 CFI Range（严重）
- 位置：`src/pages/ReaderPage.tsx` L336-341, L367, L892
- `addHighlight(s.cfiRange, s.id)` 把 sentence.id 作为 epubjs annotation 的 `data.id`
- `removeHighlight(cfiRange)` 调用的是 `annotations.remove(cfiRange, 'highlight')`，第一参数是 CFI 字符串
- `prevHighlightIds.current` 存的是 `s.id`（UUID 字符串），用来调用 `removeHighlight(id)` 时传的不是 CFI，会静默失败
- 修复：`prevHighlightIds.current` 改为存 `s.cfiRange`

### BUG-2：display(cfiRange) 传 Range CFI 可能导航失败（中等）
- `display(sentences[0].cfiRange)` 传入的是 Range CFI（带逗号：`epubcfi(/6/4!/4/2/1:0,/4/2/1:42)`）
- epubjs `rendition.display()` 接受点 CFI 或 href，对 Range CFI 的处理不稳定（某些版本会取 start 端，某些会失败）
- 修复：取 Range CFI 的 start 部分传给 display，例如 `cfiRange.split(',')[0] + ')'`

### BUG-3：aborted 是 Worker 模块级变量，多次 START 消息时状态污染（低风险，当前流程只 START 一次）
- `let aborted = false` 是模块级，Worker 复用时（理论上每个 Worker 实例独立）不影响，但如果发送第二个 START 消息不会重置后续逻辑问题

## 重要设计缺陷

### 缺陷-1：prevHighlightIds 不在导航时清除（高亮堆积）
- ReaderPage 每次调用 jumpToSource，会先 removeHighlight(旧 ids)；但翻页（next/prev）时不会清除高亮
- 导致用户翻页后旧高亮仍可见，或 rendition 重渲染后高亮重注入时出现重复

### 缺陷-2：phase1 重跑时不跳过已完成章节（幂等性 OK，但效率差）
- `write_sentences_batch` 先 DELETE 再 INSERT，所以重跑结果正确
- 但大书（100章）每次重跑都要重新提取，对阅读流畅度有影响（主线程）
- 优化：phase1 启动前先查 `getAnnotatedChapterHrefs`，跳过已有记录的章节

### 缺陷-3：getChaptersForWorker 是 N+1 查询
- `mindmapServiceV2.ts` L278-305：对每个 chapterHref 执行一次 SELECT
- 300 章书会发起 300 次 SQLite 查询（虽然本地 SQLite 很快，但语义上应合并为一次 IN 查询）

### 缺陷-4：Worker 内 bookTitle 使用占位符
- `mindmapAnalysis.worker.ts` L102：`'（书名由主线程传递）'` 硬编码占位符被传入 prompt
- WorkerInMessage 类型中没有 bookTitle 字段
- 修复：在 WorkerInMessage 的 START 类型加 bookTitle/bookAuthor 字段

### 缺陷-5：getAnnotatedChapterHrefs 按字母序返回，非 spine 顺序
- `ORDER BY chapter_href` 是字母排序，spine 顺序是 EPUB 的阅读顺序
- AI 的 summaryChain 依赖顺序，字母序会导致摘要上下文错乱
- 修复：useBookImportPipeline 里按 spineItems 顺序过滤 annotatedHrefs 再传给 Worker

## 正确的设计决策

- `write_sentences_batch` 先 DELETE 再 INSERT 实现幂等，设计正确
- `write_mm_analysis_result` ON CONFLICT WHERE is_locked=0 保护用户锁定节点，正确
- Worker 使用原生 fetch（规避 Tauri IPC 不可在 Worker 中使用的限制），正确
- `cancelled` flag 防止 book 切换时旧 run() 继续执行，基本覆盖
- `useChapterReadTimer` visibilitychange 暂停、idle 5分钟暂停，设计合理

## 类型安全问题

- `as unknown as BaseNode[]` 出现在 MindmapOutline.tsx L158 和 MindmapRenderer.tsx L159
- 根因：`BaseNode` 和 `NewMindmapNode` 结构兼容但没有用 extends 或 satisfies 建立类型关系
- 优雅方案：让 NewMindmapNode extends BaseNode，或 flatToHierarchy 改为泛型 `<T extends BaseNode>`

## SQLite 事务说明

- `write_sentences_batch`：一次 BEGIN → DELETE old → INSERT all → upsert mm_book_status → COMMIT，边界合理
- `write_mm_analysis_result`：一次 BEGIN → upsert mm_nodes → INSERT node_sentences → UPDATE mm_book_status → COMMIT，边界合理
- phase1 完成标记（markPhase1Done）在前端通过 tauri-plugin-sql 直接 UPDATE，不在 Rust 事务中，轻微隐患：若 markPhase1Done 失败，下次重跑会重新全量提取

## 性能评估

- phase1 主线程遍历：300章 × (load + TreeWalker + N次cfiFromRange + unload)，估计 60-120秒。**重要：必须验证不阻塞 UI**。epubjs item.load() 是异步的，但 TreeWalker 和 cfiFromRange 是同步操作；每章后 unload 能释放内存。
- phase2 Worker：300章 × (DeepSeek 约 5秒 + 200ms 间隔) ≈ 25分钟，合理
- Worker 向主线程 postMessage 每章一次，频率可接受

## 安全性

- CSP 为 null（关闭），Worker 内 fetch 到 api.deepseek.com 不受限制，能正常工作
- API Key 通过 Keychain 存储，Worker 收到后存在 START 消息内存中，不落地，可接受
- 但 Worker 内 apiKey 变量在 Worker 整个生命周期可见，是已知的 Web Worker 安全模型内的正常情况

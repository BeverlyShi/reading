/**
 * useBookImportPipeline.ts
 * 阅读器打开时的索引兜底 Hook（触发已断）
 *
 * 原职责：打开 EPUB 时调 ensureBookIndexed 兜底建索引（BEV-301 EPUB 无头改造后的低成本兜底）。
 * RAG 写侧触发点整体断掉后，本 hook 不再做任何事——签名与调用点原样保留，
 * 界面侧的建索引流水线已随架构 v2 任务 B3 删除；将来恢复检索索引应在服务里做成后台任务（jobs.*），
 * 不再从这里触发。
 */

import type { Book } from '../types/book';

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useBookImportPipeline(
  _book: Book | null,
  _getBook: () => any,
  /** epub.js 是否已加载完成，必须为 true 才能调用 getBook() */
  _epubReady: boolean,
) {
  // 索引触发已断：阅读器不再驱动 RAG 写入
}

/**
 * useBookImportPipeline.ts
 * 阅读器打开时兜底索引 Hook
 *
 * 职责：当用户打开 EPUB 时触发索引流水线。
 * 其他触发点（非 EPUB 导入、主题入口补齐）由 indexingService 直接驱动，
 * 不再经此 hook。
 *
 * EPUB 因需 epubjs 运行时环境，仍只能在此 hook 触发；
 * PDF/Article 触发已下沉到 bookStore 和 useScopeIndexBackfill。
 */

import { useEffect } from 'react';
import { isTauri } from '../services/env';
import { ensureBookIndexed } from '../services/indexingService';
import type { Book } from '../types/book';

// ── Hook ──────────────────────────────────────────────────────────────────────

export function useBookImportPipeline(
  book: Book | null,
  getBook: () => any,
  /** epub.js 是否已加载完成，必须为 true 才能调用 getBook() */
  epubReady: boolean,
) {
  useEffect(() => {
    if (!book?.id || !isTauri()) return;
    // EPUB：等 epubjs 渲染器就绪。PDF / Article：触发已下沉到 bookStore，本 hook 不再处理。
    if (book.format === 'epub' && !epubReady) return;

    void ensureBookIndexed(book, { getEpubBook: getBook });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.id, epubReady]);
}

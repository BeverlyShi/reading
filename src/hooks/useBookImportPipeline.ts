/**
 * useBookImportPipeline.ts
 * 阅读器打开时兜底索引 Hook
 *
 * 职责：当用户打开 EPUB 时触发索引流水线（BEV-301 EPUB 无头改造后作为低成本兜底）。
 * 其他触发点由 indexingService 直接驱动：
 * - 导入完成即索引（bookStore.ts）— PDF/Article/EPUB 皆可
 * - 主题入口补齐（useScopeIndexBackfill）— 补齐缺向量
 *
 * 本 hook 作为阅读器 live Book 的兜底，无需 headless 加载。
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

import { useCallback, useEffect, useRef } from 'react';
import type { BookProgress } from '@/types/book';
import type { EpubLocation } from '@/hooks/useEpub';

/**
 * 阅读进度防抖落库（2s）：location 变化后延迟写入，避免翻页高频写盘。
 * 卸载时还有没到期的那一笔就立刻写掉（以卸载时的最新位置为准），没有就不写——
 * 否则翻完页 2s 内关掉阅读器 / 切走标签，这次的位置就丢了。
 */
export function useSaveProgress(params: {
  location: EpubLocation | null;
  bookId: string;
  chapterLabel: string;
  saveProgress: (bookId: string, progress: BookProgress) => void;
}) {
  const { location, bookId, chapterLabel, saveProgress } = params;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 还没写出去的那一笔；写掉即清空 */
  const pendingRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!location) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const save = () => {
      pendingRef.current = null;
      saveProgress(bookId, {
        progressPercent: location.percentage,
        cfiPosition:     location.cfi,
        lastReadAt:      Date.now(),
        currentChapter:  chapterLabel || undefined,
      });
    };
    pendingRef.current = save;
    saveTimerRef.current = setTimeout(save, 2000);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [location, bookId, saveProgress, chapterLabel]);

  useEffect(() => () => { pendingRef.current?.(); }, []);

  /** 立刻写掉没到期的那一笔（进整屏前用）；没有待写就什么都不做，写掉后卸载也不会再写 */
  const flush = useCallback(() => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    pendingRef.current?.();
  }, []);

  return { flush };
}

import { useEffect, useRef } from 'react';
import type { BookProgress } from '@/types/book';
import type { EpubLocation } from '@/hooks/useEpub';

/** 阅读进度防抖落库（2s）：location 变化后延迟写入，避免翻页高频写盘。 */
export function useSaveProgress(params: {
  location: EpubLocation | null;
  bookId: string;
  chapterLabel: string;
  saveProgress: (bookId: string, progress: BookProgress) => void;
}) {
  const { location, bookId, chapterLabel, saveProgress } = params;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!location) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveProgress(bookId, {
        progressPercent: location.percentage,
        cfiPosition:     location.cfi,
        lastReadAt:      Date.now(),
        currentChapter:  chapterLabel || undefined,
      });
    }, 2000);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [location, bookId, saveProgress, chapterLabel]);
}

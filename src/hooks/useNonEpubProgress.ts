import { useCallback, useEffect, useMemo, useRef } from 'react';
import { getProgress } from '@/hooks/data';
import { useBookStore } from '@/stores/bookStore';
import type { Book } from '@/types/book';

export function useNonEpubProgress(book: Book | undefined) {
  const saveProgress = useBookStore(s => s.saveProgress);
  const timerRef     = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 还没写出去的那一笔；写掉即清空，卸载时有就立刻写（见文末） */
  const pendingRef   = useRef<(() => void) | null>(null);
  const openedRef    = useRef(false);

  // Mark as "reading" (progressPercent > 0) on first open — skip for EPUB
  useEffect(() => {
    if (!book || book.format === 'epub') return;
    if (openedRef.current) return;
    openedRef.current = true;
    // 进度实体里还没有就退回书对象上的快照
    const progress = getProgress(book.id);
    const percent = progress?.progressPercent ?? book.progress?.progressPercent ?? 0;
    if (percent === 0) {
      // saveProgress 自己发 progress 变更，不再另外 patchBook（以前这里一次保存替换两遍 books）
      saveProgress(book.id, {
        cfiPosition: progress?.position ?? book.progress?.cfiPosition ?? undefined,
        progressPercent: 1,
        lastReadAt: Date.now(),
      }).catch(() => {});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.id]);

  // Debounced progress write — 95 %+ is saved as 100 to trigger "done" status
  const handleProgress = useCallback((position: string, percent: number) => {
    if (!book || book.format === 'epub') return;
    if (timerRef.current) clearTimeout(timerRef.current);
    const save = () => {
      pendingRef.current = null;
      const finalPct = percent >= 95 ? 100 : Math.max(percent, 1);
      saveProgress(book.id, {
        cfiPosition: position,
        progressPercent: finalPct,
        lastReadAt: Date.now(),
      }).catch(() => {});
    };
    pendingRef.current = save;
    timerRef.current = setTimeout(save, 2000);
  }, [book?.id, book?.format, saveProgress]); // eslint-disable-line react-hooks/exhaustive-deps

  // 卸载：没到期的那一笔立刻写掉（以最新位置为准），没有待写的就什么都不做
  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingRef.current?.();
  }, []);

  /** 立刻写掉没到期的那一笔（进整屏前用）；没有待写就什么都不做，写掉后卸载也不会再写 */
  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current?.();
  }, []);

  // 上次读到的位置：现取一次（不订阅进度）
  const bookId = book?.id;
  const initialPosition = useMemo(
    () => (bookId ? getProgress(bookId)?.position ?? book?.progress?.cfiPosition ?? null : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在换书时取一次
    [bookId],
  );
  return { handleProgress, initialPosition, flush };
}

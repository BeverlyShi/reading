import { useEffect, useRef } from 'react';
import { enterReading } from '@/services/library/enterReading';

/**
 * 嵌入阅读器的「进入阅读」副作用：本实例里每本书只做一次（整屏那条在 App 导航前已经做过，不走这里）。
 * 书还没进 store 时先不做，等它出现再补；ref 记着做过的书，StrictMode 重跑 effect 也不会重复。
 */
export function useEnterReadingOnce(bookId: string, enabled: boolean, bookLoaded: boolean) {
  const enteredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || !bookLoaded || enteredRef.current === bookId) return;
    enteredRef.current = bookId;
    enterReading(bookId);
  }, [bookId, enabled, bookLoaded]);
}

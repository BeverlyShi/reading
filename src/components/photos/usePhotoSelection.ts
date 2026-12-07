/**
 * usePhotoSelection — 照片集页面的多选状态。
 *
 * 选中项的 key：照片 = photoId，视频 = `video:<bookId>`（videoKey）。order 是页面上的显示顺序（收起的日子不算），
 * Shift 区间选按它从锚点数到这一项；allKeys 是照片集里现存的全部 key，照片被删、视频被移除后选择里的残项自动剔掉。
 * 锚点 = 上一次单点（圆圈 / 格子 / Cmd 点）的那一项。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatest } from '@/hooks/useLatest';

export const videoKey = (bookId: string) => `video:${bookId}`;
export const isVideoKey = (key: string) => key.startsWith('video:');
export const videoBookId = (key: string) => key.slice('video:'.length);

export interface PickModifiers {
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
}

const EMPTY: ReadonlySet<string> = new Set();

export function usePhotoSelection(order: string[], allKeys: ReadonlySet<string>) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(EMPTY);
  const anchor = useRef<string | null>(null);
  const orderRef = useLatest(order);

  // 照片被删 / 视频被移除：选择里只留还在的
  useEffect(() => {
    setSelected(prev => {
      if (prev.size === 0) return prev;
      const next = new Set([...prev].filter(key => allKeys.has(key)));
      return next.size === prev.size ? prev : next;
    });
  }, [allKeys]);

  const clear = useCallback(() => {
    anchor.current = null;
    setSelected(prev => (prev.size === 0 ? prev : EMPTY));
  }, []);

  const replace = useCallback((keys: Iterable<string>) => {
    setSelected(new Set(keys));
  }, []);

  /** 单点一项：Shift = 从锚点到这一项区间选上；否则切换这一项 */
  const pick = useCallback((key: string, mods: PickModifiers = {}) => {
    if (mods.shiftKey && anchor.current !== null) {
      const list = orderRef.current;
      const a = list.indexOf(anchor.current);
      const b = list.indexOf(key);
      if (a >= 0 && b >= 0) {
        const span = list.slice(Math.min(a, b), Math.max(a, b) + 1);
        setSelected(prev => new Set([...prev, ...span]));
        anchor.current = key;
        return;
      }
    }
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    anchor.current = key;
  }, []);

  /** 整天：全选中了就整天取消，否则整天选上 */
  const toggleMany = useCallback((keys: string[]) => {
    if (keys.length === 0) return;
    setSelected(prev => {
      const next = new Set(prev);
      if (keys.every(key => prev.has(key))) keys.forEach(key => next.delete(key));
      else keys.forEach(key => next.add(key));
      return next;
    });
    anchor.current = keys[keys.length - 1];
  }, []);

  return { selected, pick, toggleMany, replace, clear };
}

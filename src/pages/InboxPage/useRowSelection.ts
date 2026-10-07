/**
 * useRowSelection — 表格勾选（订阅页的订阅源 / 消息表格、发现页的目录表格共用）。
 *
 * 普通点击切换一行，Shift+点击从上一次点的那行连选到这一行（feedTable.toggleRowSelection）；
 * 表头勾选框全选 / 全不选当前可见行。选择只在页面内存里，什么时候清由页面决定。
 */
import { useCallback, useRef, useState } from 'react';
import { toggleRowSelection } from '@/services/feed/feedTable';

export function useRowSelection() {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  /** Shift 连选的起点：上一次点的那一行 */
  const anchorRef = useRef<string | null>(null);

  const clear = useCallback(() => {
    setSelected(new Set());
    anchorRef.current = null;
  }, []);

  /** 按可见顺序 order 勾 / 取消勾一行；shift = 按住 Shift 点的 */
  const toggleIn = (order: string[]) => (id: string, shift: boolean) => {
    // 起点先取出来：更新函数可能晚到渲染时才跑，那时 anchorRef 已经换成这一行了
    const anchor = anchorRef.current;
    setSelected(prev => toggleRowSelection(order, prev, id, shift, anchor));
    anchorRef.current = id;
  };

  /** 表头勾选框：可见行全选了就全不选，否则全选 */
  const toggleAllIn = (order: string[]) => () => {
    const all = order.length > 0 && order.every(id => selected.has(id));
    setSelected(all ? new Set() : new Set(order));
    anchorRef.current = null;
  };

  return { selected, clear, toggleIn, toggleAllIn };
}

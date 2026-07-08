/**
 * useDetailDockState.ts — 话题详情页大纲停靠档位自适应
 *
 * 响应式阈值：根据容器宽度判断大纲 rail 的三档停靠方案。
 * 阈值：
 *  - DOCK_FULL = 1028px（640 正文 + 288 rail + 44 间距 + 56 内边距）
 *  - DOCK_TIGHT = 770px（正文压到 ~500 + 204 rail + 收紧间距/边距）
 *  - < DOCK_TIGHT：rail 退场、转浮层
 *
 * 输出：'full' | 'tight' | 'none'
 */

import { useEffect, useRef, useState } from 'react';

const DOCK_FULL = 1028;
const DOCK_TIGHT = 770;

export type DockState = 'full' | 'tight' | 'none';

/**
 * 根据容器宽度自适应大纲停靠档位。
 * @param containerRef 详情页根容器 ref
 * @returns 三档之一：'full'（288px rail）| 'tight'（204px rail）| 'none'（浮层）
 */
export function useDetailDockState(containerRef: React.RefObject<HTMLDivElement | null>): DockState {
  const [dockState, setDockState] = useState<DockState>('full');
  const observerRef = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    if (observerRef.current) {
      observerRef.current.disconnect();
    }

    observerRef.current = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width;
        if (width >= DOCK_FULL) {
          setDockState('full');
        } else if (width >= DOCK_TIGHT) {
          setDockState('tight');
        } else {
          setDockState('none');
        }
      }
    });

    observerRef.current.observe(container);

    return () => {
      observerRef.current?.disconnect();
    };
  }, [containerRef]);

  return dockState;
}

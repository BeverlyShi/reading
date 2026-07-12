/**
 * useIslandMenu — F9 CanvasInner 编排拆分，管理岛菜单和 paneMenu 的互斥关系（BEV-335 T3）
 *
 * 职责：
 * - islandMenu/setIslandMenu 状态
 * - handleIslandContextMenu 回调
 * - handleEscape 中的岛菜单优先级处理
 */

import { useCallback, useState } from 'react';

export function useIslandMenu() {
  const [islandMenu, setIslandMenu] = useState<{ islandId: string; x: number; y: number } | null>(null);

  const handleIslandContextMenu = useCallback((islandId: string, x: number, y: number) => {
    setIslandMenu({ islandId, x, y });
  }, []);

  return { islandMenu, setIslandMenu, handleIslandContextMenu };
}

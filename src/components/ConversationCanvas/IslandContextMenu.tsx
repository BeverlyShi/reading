/**
 * IslandContextMenu — 岛右键菜单（BEV-335 T3，从 CanvasOverlays 拆出）
 *
 * 菜单项：解散簇 / 删除簇及全部节点
 */

import { type RefObject } from 'react';
import { Trash2, Split } from 'lucide-react';

interface IslandContextMenuProps {
  islandMenu: { islandId: string; x: number; y: number } | null;
  setIslandMenu: (v: { islandId: string; x: number; y: number } | null) => void;
  wrapperRef: RefObject<HTMLDivElement | null>;
  handleDisbandIsland?: (islandId: string) => void;
  handleHardDelete: (islandId: string) => void;
}

export function IslandContextMenu({
  islandMenu, setIslandMenu, wrapperRef, handleDisbandIsland, handleHardDelete,
}: IslandContextMenuProps) {
  if (!islandMenu) return null;

  const rect = wrapperRef.current?.getBoundingClientRect();
  const left = islandMenu.x - (rect?.left ?? 0);
  const top = islandMenu.y - (rect?.top ?? 0);

  return (
    <div
      className="absolute z-20 min-w-[190px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
      style={{ left, top }}
      onContextMenu={e => e.preventDefault()}
    >
      <button
        type="button"
        onClick={() => { setIslandMenu(null); handleDisbandIsland?.(islandMenu.islandId); }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent"
      >
        <Split className="h-4 w-4 text-[var(--canvas-sum)]" strokeWidth={1.75} /> 解散簇
      </button>
      <button
        type="button"
        onClick={() => { setIslandMenu(null); handleHardDelete(islandMenu.islandId); }}
        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-destructive hover:bg-destructive/10"
      >
        <Trash2 className="h-4 w-4" /> 删除簇及全部节点
      </button>
    </div>
  );
}

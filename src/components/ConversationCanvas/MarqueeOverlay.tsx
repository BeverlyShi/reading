/**
 * MarqueeOverlay — 框选 overlay 与松手菜单（BEV-338）
 *
 * 组件职责：
 * 1. 渲选框矩形（canvas 或 absolute overlay）
 * 2. 渲松手菜单（相对于 RF 容器坐标）
 * 3. 处理 Esc 关闭菜单
 */

import { useEffect, type RefObject } from 'react';
import { Check, Trash2 } from 'lucide-react';
import type { MarqueeBox, SelectedItems } from './hooks/useMarqueeSelect';

interface MarqueeOverlayProps {
  marqueeBox: MarqueeBox | null;
  menuPos: { x: number; y: number } | null;
  selectedItems: SelectedItems;
  onFormCluster: () => void;
  onBatchDelete: () => void;
  onClearMenu: () => void;
  wrapperRef: RefObject<HTMLDivElement | null>;
}

export function MarqueeOverlay({
  marqueeBox, menuPos, selectedItems, onFormCluster, onBatchDelete, onClearMenu, wrapperRef,
}: MarqueeOverlayProps) {
  // Esc 关闭菜单
  useEffect(() => {
    if (!menuPos) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClearMenu();
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [menuPos, onClearMenu]);

  // 点外关闭菜单
  useEffect(() => {
    if (!menuPos) return;

    const handleClick = (e: MouseEvent) => {
      const menu = wrapperRef.current?.querySelector('[data-marquee-menu]');
      if (menu && !menu.contains(e.target as Node)) {
        onClearMenu();
      }
    };

    setTimeout(() => {
      document.addEventListener('click', handleClick, true);
    }, 0);

    return () => document.removeEventListener('click', handleClick, true);
  }, [menuPos, onClearMenu, wrapperRef]);

  return (
    <>
      {/* 选框矩形 */}
      {marqueeBox && (
        <div
          className="pointer-events-none absolute border-2 border-blue-500 bg-blue-100/20"
          style={{
            left: `${marqueeBox.x}px`,
            top: `${marqueeBox.y}px`,
            width: `${marqueeBox.width}px`,
            height: `${marqueeBox.height}px`,
            zIndex: 100,
          }}
        />
      )}

      {/* 松手菜单 */}
      {menuPos && (
        <div
          data-marquee-menu
          className="absolute z-20 min-w-[240px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
          style={{
            left: `${menuPos.x}px`,
            top: `${menuPos.y}px`,
          }}
          onContextMenu={e => e.preventDefault()}
        >
          {/* 单卡小簇或纯节点：显示「成簇」 */}
          {selectedItems.clusterIds.size <= 1 && selectedItems.nodeIds.size > 0 && (
            <button
              type="button"
              onClick={onFormCluster}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent"
            >
              <Check className="h-4 w-4" strokeWidth={1.75} />
              {`成簇（${selectedItems.nodeIds.size} 个节点同级排列）`}
            </button>
          )}

          {/* 通用删除项 */}
          <button
            type="button"
            onClick={onBatchDelete}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-destructive hover:bg-destructive/10"
          >
            <Trash2 className="h-4 w-4" />
            {selectedItems.clusterIds.size > 0
              ? `删除 ${selectedItems.clusterIds.size} 个簇（${selectedItems.nodeIds.size} 个节点）`
              : `删除 ${selectedItems.nodeIds.size} 个节点`}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * DragInsertLineOverlay.tsx — BEV-336：蓝色插入线视觉
 *
 * 渲成 SVG 绝对定位元素，在 RF viewport 上方层渲（z-index > 节点）。
 * 坐标由外层传入（onNodeDrag 时每帧更新）。
 */

import { memo } from 'react';

export interface InsertLineCoords {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface DragInsertLineOverlayProps {
  coords: InsertLineCoords | null;
  visible: boolean;
}

function DragInsertLineOverlayInner({ coords, visible }: DragInsertLineOverlayProps) {
  if (!visible || !coords) return null;

  return (
    <svg
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 9999, // 确保在所有节点上方
      }}
    >
      <line
        x1={coords.x1}
        y1={coords.y1}
        x2={coords.x2}
        y2={coords.y2}
        stroke="var(--canvas-accent)"
        strokeWidth={2}
        strokeDasharray="4,4"
      />
    </svg>
  );
}

export const DragInsertLineOverlay = memo(DragInsertLineOverlayInner);

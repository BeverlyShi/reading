/**
 * DragGhostBadge.tsx — BEV-336：幽灵徽章（拖拽跟手）
 *
 * fixed 定位，屏幕坐标跟踪鼠标。渲「卡标题 + 后果文案」。
 */

import { memo, useEffect, useState } from 'react';

interface DragGhostBadgeProps {
  title: string;
  outcome: string;
  visible: boolean;
}

function DragGhostBadgeInner({ title, outcome, visible }: DragGhostBadgeProps) {
  const [position, setPosition] = useState({ x: 0, y: 0 });

  useEffect(() => {
    if (!visible) return;

    const handleMouseMove = (e: MouseEvent) => {
      // 偏移 +10px 避免被鼠标光标遮挡
      setPosition({ x: e.clientX + 10, y: e.clientY + 10 });
    };

    window.addEventListener('mousemove', handleMouseMove);
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, [visible]);

  if (!visible) return null;

  return (
    <div
      style={{
        position: 'fixed',
        left: `${position.x}px`,
        top: `${position.y}px`,
        pointerEvents: 'none',
        zIndex: 10000,
      }}
    >
      <div
        className="rounded-xl border-2 border-dashed px-3 py-2 shadow-sm"
        style={{
          borderColor: 'var(--canvas-accent)',
          background: 'color-mix(in srgb, var(--canvas-accent) 8%, var(--canvas-node))',
        }}
      >
        <div className="max-w-xs whitespace-nowrap overflow-hidden text-ellipsis text-sm font-medium text-[var(--canvas-title)]">
          {title}
        </div>
        <div className="text-xs text-[var(--canvas-accent)] mt-1">
          {outcome}
        </div>
      </div>
    </div>
  );
}

export const DragGhostBadge = memo(DragGhostBadgeInner);

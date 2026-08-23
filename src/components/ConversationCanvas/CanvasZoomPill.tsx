/**
 * CanvasZoomPill —— 视图控件（左下竖向药丸，BEV-226）：放大 / 缩小 / 适应屏幕。
 * 替换 react-flow 自带粗描边 Controls，统一为 lucide 细描边图标。
 */
import { Maximize, Minus, Plus } from 'lucide-react';
import type { useReactFlow } from '@xyflow/react';

type RF = ReturnType<typeof useReactFlow>;

export function CanvasZoomPill({ zoomIn, zoomOut, fitView }: {
  zoomIn: RF['zoomIn'];
  zoomOut: RF['zoomOut'];
  fitView: RF['fitView'];
}) {
  return (
    <div className="absolute bottom-4 left-3 z-10 flex flex-col overflow-hidden rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 shadow-[var(--canvas-shadow)] backdrop-blur">
      <button
        type="button"
        onClick={() => zoomIn({ duration: 150 })}
        title="放大"
        aria-label="放大"
        className="flex h-9 w-9 items-center justify-center text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
      >
        <Plus className="h-[17px] w-[17px]" strokeWidth={1.75} />
      </button>
      <div className="mx-2 h-px bg-[var(--canvas-node-bd)]" />
      <button
        type="button"
        onClick={() => zoomOut({ duration: 150 })}
        title="缩小"
        aria-label="缩小"
        className="flex h-9 w-9 items-center justify-center text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
      >
        <Minus className="h-[17px] w-[17px]" strokeWidth={1.75} />
      </button>
      <div className="mx-2 h-px bg-[var(--canvas-node-bd)]" />
      <button
        type="button"
        onClick={() => fitView({ padding: 0.2, duration: 200 })}
        title="适应屏幕"
        aria-label="适应屏幕"
        className="flex h-9 w-9 items-center justify-center text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
      >
        <Maximize className="h-[17px] w-[17px]" strokeWidth={1.75} />
      </button>
    </div>
  );
}

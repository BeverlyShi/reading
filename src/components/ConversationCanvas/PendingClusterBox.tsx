/**
 * PendingClusterBox.tsx — 框选成簇的「待成簇」框（BEV-178）
 *
 * 框选 ≥2 个游离节点、松手后，在画布上留下一个刚好包住选中节点的框，
 * 呈呼吸态并在顶边挂一个「按 ⏎ 成簇」小标签，提示用户按回车即可成簇。
 * 纯展示：不可拖动、不可选中、不拦截鼠标（pointer-events: none），
 * 真正的成簇由画布组件监听 Enter 触发。
 */

import { memo } from 'react';
import { CornerDownLeft } from 'lucide-react';
import type { Node, NodeProps } from '@xyflow/react';

export interface PendingClusterBoxData {
  /** 当前框住的游离节点数量，用于标签文案 */
  count: number;
  [key: string]: unknown;
}
export type PendingClusterBoxRFNode = Node<PendingClusterBoxData, 'pendingClusterBox'>;

function PendingClusterBoxInner({ data }: NodeProps<PendingClusterBoxRFNode>) {
  return (
    <div
      className="relative h-full w-full rounded-2xl border-2 border-dashed"
      style={{
        pointerEvents: 'none',
        animation: 'canvasClusterBreath 1.8s ease-in-out infinite',
        background: 'color-mix(in srgb, var(--canvas-accent) 5%, transparent)',
      }}
    >
      {/* 顶部小标签：贴在框上沿、居中外挂 */}
      <div
        className="absolute -top-3 left-1/2 flex -translate-x-1/2 select-none items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium text-white shadow-sm"
        style={{ background: 'var(--canvas-accent)' }}
      >
        已选 {data.count} 个 · 按
        <kbd className="inline-flex items-center rounded bg-white/25 px-1 py-px">
          <CornerDownLeft className="h-3 w-3" />
        </kbd>
        成簇
      </div>
    </div>
  );
}

export const PendingClusterBoxComp = memo(PendingClusterBoxInner);

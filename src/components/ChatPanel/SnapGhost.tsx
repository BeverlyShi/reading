/**
 * SnapGhost — 吸附幽灵栏：拖动中指针进入左右边缘带时，预览「松手会变成什么」
 *
 * 宽度读 `--agent-dock-w`（由 GlobalAgentDock 按当前面板宽度实时写）——幽灵栏和真侧栏
 * 同宽，预览才不骗人；悬浮球那边因此不必自己再持有一份宽度。
 * z 在面板之下、正文之上；side 为 null 时整个不渲染。
 */

import { cn } from '@/lib/utils';
import type { DockSide } from './anchorGeometry';

export function SnapGhost({ side }: { side: DockSide | null }) {
  if (!side) return null;
  return (
    <div
      aria-hidden
      className={cn(
        'fixed inset-y-0 z-30 grid place-items-center pointer-events-none select-none',
        'rounded-2xl border-2 border-dashed border-[var(--canvas-accent)] bg-[var(--canvas-accent-tint)]/90',
        'text-[12px] font-semibold text-[var(--canvas-accent)]',
        side === 'left' ? 'left-0' : 'right-0',
      )}
      style={{ width: 'var(--agent-dock-w, 420px)' }}
    >
      松手停靠为侧栏
    </div>
  );
}

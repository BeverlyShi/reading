/**
 * GlobalAgentLauncher — 全局 Agent 悬浮球
 *
 * 四个页面（书架 / 画布工作台 / 全屏阅读 / 嵌入阅读）共用的唯一助手入口。
 * 状态点承担「面板关着时也看得见进度」：running 脉冲、done 常亮，idle 不渲染。
 *
 * 位置来自 agentShellStore 的锚点（持久化），与面板同一份：
 * - float：球心就是 anchor.x/y，面板从球那儿长出来；
 * - dock：面板是侧栏，球停在该侧边缘垂直居中处（parkedBallPos）当入口。
 * 可见性只有一条规则——面板开着就淡出（停靠态面板本身即入口），关着必定看得见，
 * 绝不能出现「没有任何入口」的状态。
 *
 * 拖动写回锚点：按住超过 8px 算拖动，此时松手不触发开合——否则「挪一下球」会顺带把面板开了。
 * 拖进左右边缘带亮幽灵栏，松手即停靠成侧栏。
 */

import { useCallback, useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useAgentAnchorDrag } from '@/hooks/useAgentAnchorDrag';
import { SnapGhost } from './SnapGhost';
import { BALL, parkedBallPos } from './anchorGeometry';

export function GlobalAgentLauncher() {
  const open = useAgentShellStore(s => s.open);
  const runState = useAgentShellStore(s => s.runState);
  const anchor = useAgentShellStore(s => s.anchor);
  const togglePanel = useAgentShellStore(s => s.togglePanel);

  // 停泊位要按视口算，故这里得跟着视口变化重渲染（float 的坐标夹取归 GlobalAgentDock 管）
  const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const resolveOrigin = useCallback(() => {
    const a = useAgentShellStore.getState().anchor;
    return a.mode === 'float'
      ? { x: a.x, y: a.y }
      : parkedBallPos(a.side, window.innerWidth, window.innerHeight);
  }, []);
  const { dragging, snap, wasDragged, onDragMouseDown } = useAgentAnchorDrag({ resolveOrigin });

  const center = anchor.mode === 'float'
    ? { x: anchor.x, y: anchor.y }
    : parkedBallPos(anchor.side, viewport.w, viewport.h);

  return (
    <>
      <SnapGhost side={snap} />
      <button
        type="button"
        data-agent-trigger
        onMouseDown={onDragMouseDown}
        onClick={() => { if (!wasDragged()) togglePanel(); }}
        aria-label={open ? '关闭研究助手' : '打开研究助手'}
        aria-expanded={open}
        title="点击开合助手 · 按住可拖动（拖到左右边缘停靠为侧栏）"
        className={cn(
          'fixed z-40 flex h-14 w-14 items-center justify-center',
          // 位置一律走内联 left/top（不能用 transform，会和淡出动画打架）
          'left-0 top-0',
          'rounded-full border border-border/60 bg-background shadow-lg',
          'transition-[opacity,transform,box-shadow] duration-200 hover:shadow-xl',
          !dragging && 'hover:-translate-y-0.5',
          dragging && 'cursor-grabbing',
          open && 'opacity-0 pointer-events-none',
        )}
        style={{ left: center.x - BALL / 2, top: center.y - BALL / 2 }}
      >
        <Sparkles className="h-[22px] w-[22px] text-[var(--canvas-accent)]" />
        {runState !== 'idle' && (
          <span
            aria-hidden
            className={cn(
              'absolute right-0 top-0 h-[11px] w-[11px] rounded-full border-2 border-background',
              runState === 'running'
                ? 'bg-[var(--canvas-accent)] animate-pulse'
                : 'bg-success',
            )}
          />
        )}
      </button>
    </>
  );
}

/**
 * GlobalAgentLauncher — 全局 Agent 悬浮球
 *
 * 四个页面（书架 / 画布工作台 / 全屏阅读 / 嵌入阅读）共用的唯一助手入口。
 * 状态点承担「面板关着时也看得见进度」：running 脉冲、done 常亮，idle 不渲染。
 * 面板打开时球只淡出、位置不动——避免开合时右下角有个东西在挪。
 *
 * 球可以拖到任意位置（本会话内有效，刷新回右下角）：按住超过 8px 算拖动，
 * 此时松手不触发开合——否则「挪一下球」会顺带把面板开了。
 */

import { useRef } from 'react';
import { Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useDraggable } from '@/hooks/useDraggable';

export function GlobalAgentLauncher() {
  const open = useAgentShellStore(s => s.open);
  const runState = useAgentShellStore(s => s.runState);
  const togglePanel = useAgentShellStore(s => s.togglePanel);

  const ballRef = useRef<HTMLButtonElement>(null);
  const { pos, dragging, wasDragged, onDragMouseDown } = useDraggable(ballRef);

  return (
    <button
      ref={ballRef}
      type="button"
      data-agent-trigger
      onMouseDown={onDragMouseDown}
      onClick={() => { if (!wasDragged()) togglePanel(); }}
      aria-label={open ? '关闭研究助手' : '打开研究助手'}
      aria-expanded={open}
      title="点击开合助手 · 按住可拖动"
      className={cn(
        'fixed z-40 flex h-14 w-14 items-center justify-center',
        // 没拖过就守着右下角默认位；拖过之后交给内联 left/top（不能用 transform，会和淡出动画打架）
        pos ? 'left-0 top-0' : 'right-6 bottom-6',
        'rounded-full border border-border/60 bg-background shadow-lg',
        'transition-[opacity,transform,box-shadow] duration-200 hover:shadow-xl',
        !dragging && 'hover:-translate-y-0.5',
        dragging && 'cursor-grabbing',
        open && 'opacity-0 pointer-events-none',
      )}
      style={pos ? { left: pos.left, top: pos.top } : undefined}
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
  );
}

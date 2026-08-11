/**
 * GlobalAgentLauncher — 全局 Agent 悬浮球
 *
 * 四个页面（书架 / 画布工作台 / 全屏阅读 / 嵌入阅读）共用的唯一助手入口。
 * 状态点承担「面板关着时也看得见进度」：running 脉冲、done 常亮，idle 不渲染。
 * 面板打开时球只淡出、位置不动——避免开合时右下角有个东西在挪。
 */

import { Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAgentShellStore } from '@/stores/agentShellStore';

export function GlobalAgentLauncher() {
  const open = useAgentShellStore(s => s.open);
  const runState = useAgentShellStore(s => s.runState);
  const togglePanel = useAgentShellStore(s => s.togglePanel);

  return (
    <button
      type="button"
      onClick={togglePanel}
      aria-label={open ? '关闭研究助手' : '打开研究助手'}
      aria-expanded={open}
      className={cn(
        'fixed right-6 bottom-6 z-40 flex h-14 w-14 items-center justify-center',
        'rounded-full border border-border/60 bg-background shadow-lg',
        'transition-[opacity,transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-xl',
        open && 'opacity-0 pointer-events-none',
      )}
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

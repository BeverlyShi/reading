/**
 * GlobalAgentDock — 全局 Agent 右侧浮层壳
 *
 * 内容常驻挂载，关闭只是移出视口 + 屏蔽交互（translate-x / pointer-events / aria-hidden）：
 * 运行中的一轮问答、内存里的过程事件都不会因为「顺手关一下面板」而丢。
 *
 * 宽度沿用画布工作台 Agent 栏那把钥匙（ws_agent_width），用户此前拖出来的偏好直接继承。
 * 窄屏（<560px）降级为左右贴边的全宽浮层，此时不给拖宽手柄。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { ResizeHandle } from '@/components/ResizeHandle';
import { ChatPanel } from './ChatPanel';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useAgentDecisionStore } from '@/stores/agentDecisionStore';
import { getPanelWidthByKey, savePanelWidthByKey } from '@/services/bookService';

/** 浮层宽度：默认 / 最窄 / 最宽；右侧留白 + 悬浮球让位共 76px */
const DOCK_DEFAULT = 420;
const DOCK_MIN = 320;
const DOCK_MAX = 560;
const DOCK_GUTTER = 76;
/** 与画布工作台 Agent 栏共用的宽度持久化 key（继承用户已有宽度偏好） */
const DOCK_WIDTH_KEY = 'ws_agent_width';
/** 窄屏断点：低于它就没有「右侧浮层」的余地，改为左右贴边 */
const NARROW_MAX = 560;

export function GlobalAgentDock() {
  const open = useAgentShellStore(s => s.open);
  const closePanel = useAgentShellStore(s => s.closePanel);
  const decisionPending = useAgentDecisionStore(s => s.pending);

  const [width, setWidth] = useState(DOCK_DEFAULT);
  const widthRef = useRef(width);
  widthRef.current = width;
  const [narrow, setNarrow] = useState(() => window.innerWidth < NARROW_MAX);
  const [resizing, setResizing] = useState(false);

  // 宽度持久化：进来载上次拖定的宽度（无记录用默认）
  useEffect(() => {
    let alive = true;
    getPanelWidthByKey(DOCK_WIDTH_KEY, DOCK_DEFAULT)
      .then(w => { if (alive) setWidth(w); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < NARROW_MAX);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const clampWidth = useCallback(
    (w: number) => Math.max(DOCK_MIN, Math.min(w, Math.min(DOCK_MAX, window.innerWidth - DOCK_GUTTER))),
    [],
  );

  // 全局 Esc 关面板（不清对话）。两处让位：
  // ① 有未解决的决策卡时 Esc 不该顺手把卡片连同面板一起藏掉；
  // ② Dialog 开着时 Esc 归它——否则一次 Esc 同时关掉弹窗和面板。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (decisionPending) return;
      if (document.querySelector('[data-slot="dialog-content"]')) return;
      closePanel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, decisionPending, closePanel]);

  return (
    <aside
      aria-hidden={!open}
      aria-label="研究助手"
      className={cn(
        'fixed z-40 flex flex-col overflow-hidden rounded-2xl border border-border/60 bg-background',
        narrow
          ? 'left-4 right-4 top-14 bottom-3 w-auto'
          : 'right-5 top-[56px] bottom-5',
        !resizing && 'transition-[transform,opacity] duration-200',
        !open && 'translate-x-[calc(100%+24px)] opacity-0 pointer-events-none',
      )}
      style={{
        boxShadow: 'var(--agent-panel-shadow)',
        width: narrow ? undefined : clampWidth(width),
      }}
    >
      {/* 拖宽手柄：贴浮层左沿，零占位（命中区靠手柄自带的 ±8px 隐形区），松手落库 */}
      {!narrow && (
        <ResizeHandle
          panel="right"
          className="absolute inset-y-0 left-0 w-0"
          width={width}
          onResize={w => setWidth(clampWidth(w))}
          onCommit={() => savePanelWidthByKey(DOCK_WIDTH_KEY, widthRef.current)}
          onReset={() => {
            const w = clampWidth(DOCK_DEFAULT);
            setWidth(w);
            savePanelWidthByKey(DOCK_WIDTH_KEY, w);
          }}
          onActiveChange={setResizing}
          clamp={clampWidth}
        />
      )}
      <ChatPanel />
    </aside>
  );
}

/**
 * GlobalAgentDock — 全局 Agent 面板外壳（浮窗 / 边缘停靠侧栏两形态）
 *
 * 内容常驻挂载，关闭只是隐藏 + 屏蔽交互（opacity / pointer-events / aria-hidden）：
 * 运行中的一轮问答、内存里的过程事件都不会因为「顺手关一下面板」而丢。
 *
 * 位置不再是本组件的私有 state，一律读 agentShellStore 的锚点（与悬浮球同一份）：
 * - float：几何全部由 anchorGeometry.floatRect 从球心推导，面板从球那儿长出来（transformOrigin）；
 * - dock：贴左/右视口边缘的常驻侧栏，正文经 --agent-dock-l / --agent-dock-r 真实让位。
 * 拖标题栏可以在两形态间来回：越过阈值第一次写锚点即完成 dock → float，拖回边缘带又吸附回去。
 *
 * 宽度沿用画布工作台 Agent 栏那把钥匙（ws_agent_width），两形态共用一份，用户此前拖出来的偏好直接继承。
 * 高度同样可拖、同样落库（ws_agent_height），范围 [maxFloatHeight/2, maxFloatHeight]；视口变矮时
 * 自动收回合法区间，绝不顶天立地或溢出。
 * 三个尺寸手柄一律挂「自由边」，不许再硬编码某一侧：浮窗贴着球那个角长，钉死的是球所在的两条边，
 * 自由边由 floatRect 的 freeX / freeY 给（宽度手柄挂 freeX、高度手柄挂 freeY、角手柄挂两者交点，
 * 默认球在右下 → 左沿 + 上沿 + 左上角）；停靠态钉死的是贴视口那侧，自由边朝正文（左停靠在右沿、
 * 右停靠在左沿），且满高不给高度/角手柄。
 * 窄屏（<560px）降级为左右贴边的全宽浮层，此时不给任何手柄，也不给拖动（占满宽度没得拖）；
 * 停靠门槛更高（<640px 不给停靠），视口掉到门槛以下会强制回浮窗。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { ResizeHandle } from '@/components/ResizeHandle';
import { ChatPanel } from './ChatPanel';
import { SnapGhost } from './SnapGhost';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useAgentAnchorDrag } from '@/hooks/useAgentAnchorDrag';
import { getPanelWidthByKey, savePanelWidthByKey } from '@/services/bookService';
import { BALL, DOCK_MIN_VW, clampBall, clampFloatHeight, defaultBallPos, floatRect, maxFloatHeight } from './anchorGeometry';

/** 浮层宽度：默认 / 最窄 / 最宽；右侧留白 + 悬浮球让位共 76px */
const DOCK_DEFAULT = 420;
const DOCK_MIN = 320;
const DOCK_MAX = 560;
const DOCK_GUTTER = 76;
/** 与画布工作台 Agent 栏共用的宽度持久化 key（继承用户已有宽度偏好） */
const DOCK_WIDTH_KEY = 'ws_agent_width';
/** 浮窗高度持久化 key（同一张 settings 表，复用 getPanelWidthByKey 的通用读写） */
const DOCK_HEIGHT_KEY = 'ws_agent_height';
/** 窄屏断点：低于它就没有「浮窗」的余地，改为左右贴边 */
const NARROW_MAX = 560;

export function GlobalAgentDock() {
  const open = useAgentShellStore(s => s.open);
  const pinned = useAgentShellStore(s => s.pinned);
  const anchor = useAgentShellStore(s => s.anchor);
  const closePanel = useAgentShellStore(s => s.closePanel);
  const undock = useAgentShellStore(s => s.undock);

  const asideRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(DOCK_DEFAULT);
  const widthRef = useRef(width);
  widthRef.current = width;
  const [height, setHeight] = useState(() => maxFloatHeight(window.innerHeight));
  const heightRef = useRef(height);
  heightRef.current = height;
  const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [resizing, setResizing] = useState(false);
  const narrow = viewport.w < NARROW_MAX;

  // 拖标题栏 = 拖锚点。dock 态的拖动起点取当前面板 rect（原型 phead 的 mousedown）：
  // 球心落在面板上沿中央，转成浮窗后面板还盖在原处，不会「跳」一下。
  const resolveOrigin = useCallback(() => {
    const a = useAgentShellStore.getState().anchor;
    if (a.mode === 'float') return { x: a.x, y: a.y };
    const rect = asideRef.current?.getBoundingClientRect();
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + BALL } : null;
  }, []);
  const { dragging, snap, onDragMouseDown } = useAgentAnchorDrag({ resolveOrigin });

  // 拖宽 / 拖动进行中：外部点击关闭一律让位（拖拽的落点常在面板外）
  const interactingRef = useRef(false);
  interactingRef.current = resizing || dragging;

  // 宽高持久化：进来载上次拖定的值（无记录用默认 / 当前视口能给的最高）
  useEffect(() => {
    let alive = true;
    getPanelWidthByKey(DOCK_WIDTH_KEY, DOCK_DEFAULT)
      .then(w => { if (alive) setWidth(w); })
      .catch(() => {});
    getPanelWidthByKey(DOCK_HEIGHT_KEY, maxFloatHeight(window.innerHeight))
      .then(h => { if (alive) setHeight(clampFloatHeight(h, window.innerHeight)); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  // 视口变化：float 的球心夹回视口；已停靠但视口掉到停靠门槛以下则强制回浮窗
  // （侧栏挤完正文就没地方了，原型 resize 分支）。挂上时先跑一次，兜住持久化锚点与当前视口不匹配。
  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      setViewport(v => (v.w === w && v.h === h ? v : { w, h }));
      // 视口变矮：存下来的高度跟着收回合法区间（同值不回写，resize 是高频事件）
      setHeight(prev => {
        const next = clampFloatHeight(prev, h);
        return next === prev ? prev : next;
      });
      const shell = useAgentShellStore.getState();
      if (shell.anchor.mode === 'dock') {
        if (w < DOCK_MIN_VW) {
          const p = defaultBallPos(w, h);
          shell.undock(p.x, p.y);
        }
        return;
      }
      // 同值不回写：resize 是高频事件，白写一次就多一次全树渲染
      const p = clampBall(shell.anchor.x, shell.anchor.y, w, h);
      if (p.x !== shell.anchor.x || p.y !== shell.anchor.y) shell.setAnchor({ mode: 'float', ...p });
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const clampWidth = useCallback(
    (w: number) => Math.max(DOCK_MIN, Math.min(w, Math.min(DOCK_MAX, window.innerWidth - DOCK_GUTTER))),
    [],
  );
  const panelWidth = clampWidth(width);
  const clampHeight = useCallback((h: number) => clampFloatHeight(h, window.innerHeight), []);
  const panelHeight = clampFloatHeight(height, viewport.h);

  const dockSide = !narrow && anchor.mode === 'dock' ? anchor.side : null;
  const rect = !narrow && anchor.mode === 'float'
    ? floatRect(anchor, panelWidth, panelHeight, viewport.w, viewport.h)
    : null;
  // 宽度手柄挂哪条横向边：浮窗跟自由边 freeX 走（与角手柄同一口径，两者永远同侧），
  // 停靠则挂朝正文那侧（左停靠 → 右沿，右停靠 → 左沿）
  const widthHandleEdge: 'left' | 'right' = rect ? rect.freeX : dockSide === 'left' ? 'right' : 'left';

  // 正文让位：停靠且展开时按当前宽度挤 .agent-dock-inset，float / 关闭 / 窄屏一律归零。
  // --agent-dock-w 恒常发布（吸附幽灵栏据此与真侧栏同宽）。清理里全部清掉——卸载自愈，
  // 绝不把正文永久挤窄。
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--agent-dock-w', `${panelWidth}px`);
    root.style.setProperty('--agent-dock-l', dockSide === 'left' && open ? `${panelWidth}px` : '0px');
    root.style.setProperty('--agent-dock-r', dockSide === 'right' && open ? `${panelWidth}px` : '0px');
    return () => {
      root.style.removeProperty('--agent-dock-w');
      root.style.removeProperty('--agent-dock-l');
      root.style.removeProperty('--agent-dock-r');
    };
  }, [dockSide, open, panelWidth]);

  // 全局 Esc 关面板（不清对话）。Dialog 开着时 Esc 归它，避免一次 Esc 同时关闭两层。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[data-slot="dialog-content"]')) return;
      closePanel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, closePanel]);

  // 点击面板外部关闭（仅未固定时）。停靠态整条规则不生效：侧栏是常驻布局的一部分，
  // 点正文不该把它收起。float 态的让位条件在 Esc 那两条之外还有三条：
  // ① 拖宽 / 拖动面板过程中不关（松手落在面板外不算「点了别处」）；
  // ② 点在面板内部不关；③ 点在助手触发器上不关——那里自己 toggle，否则「关了又开」。
  // 用 mousedown 而非 click：拖拽类交互的 mouseup 常落在面板外，click 会被误判成外部点击。
  useEffect(() => {
    if (!open || pinned || dockSide) return;
    const onMouseDown = (e: MouseEvent) => {
      if (document.querySelector('[data-slot="dialog-content"]')) return;
      if (interactingRef.current) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (asideRef.current?.contains(target)) return;
      if (target.closest?.('[data-agent-trigger]')) return;
      closePanel();
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open, pinned, dockSide, closePanel]);

  return (
    <>
      <SnapGhost side={snap} />
      <aside
        ref={asideRef}
        aria-hidden={!open}
        aria-label="研究助手"
        // 原生拖放是 webview 级事件，只有坐标没有命中目标——附件投放靠这个标记回认面板范围
        data-agent-panel=""
        className={cn(
          'fixed z-40 flex flex-col overflow-hidden border border-border/60 bg-background',
          narrow
            ? 'left-4 right-4 top-14 bottom-3 w-auto rounded-2xl'
            : dockSide
              // 停靠：贴边到底、去圆角，只在朝正文那一侧留 1px 边框
              ? cn('inset-y-0', dockSide === 'left'
                ? 'left-0 border-y-0 border-l-0'
                : 'right-0 border-y-0 border-r-0')
              : 'rounded-2xl',
          !resizing && !dragging && 'transition-[transform,opacity] duration-200',
          // 关闭：停靠态只淡出（侧栏没有「滑出去」的方向）；浮窗缩回球那个角
          !open && 'opacity-0 pointer-events-none',
          !open && !dockSide && 'scale-95',
        )}
        style={{
          boxShadow: dockSide ? undefined : 'var(--agent-panel-shadow)',
          width: narrow ? undefined : panelWidth,
          ...(rect
            ? { left: rect.left, top: rect.top, height: rect.height, transformOrigin: rect.transformOrigin }
            : null),
        }}
      >
        {/* 拖宽手柄：零占位（命中区靠手柄自带的 ±8px 隐形区），松手落库。
            边的选取按「手柄一律挂自由边」这条总规则：浮窗看 rect.freeX（球那侧钉死），
            停靠看 dockSide（贴死视口那侧钉死，自由边朝正文）——左停靠在右沿，右停靠在左沿 */}
        {!narrow && (
          <ResizeHandle
            panel={widthHandleEdge === 'right' ? 'left' : 'right'}
            className={cn('absolute inset-y-0 w-0', widthHandleEdge === 'right' ? 'right-0' : 'left-0')}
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
        {/* 拖高 / 角手柄：只有浮窗形态给（停靠满高、窄屏没得拖）。位置跟着自由边走——
            球在下半屏面板向上长 → 上边缘 + 上面那个角；球在上半屏则翻到下边 */}
        {rect && (
          <>
            <ResizeHandle
              axis="y"
              edge={rect.freeY}
              panel={widthHandleEdge === 'right' ? 'left' : 'right'}
              className={cn('absolute inset-x-0 h-0', rect.freeY === 'top' ? 'top-0' : 'bottom-0')}
              width={width}
              height={height}
              onResize={w => setWidth(clampWidth(w))}
              onResizeHeight={h => setHeight(clampHeight(h))}
              onCommit={() => savePanelWidthByKey(DOCK_HEIGHT_KEY, heightRef.current)}
              onReset={() => {
                const h = maxFloatHeight(window.innerHeight);
                setHeight(h);
                savePanelWidthByKey(DOCK_HEIGHT_KEY, h);
              }}
              onActiveChange={setResizing}
              clampHeight={clampHeight}
            />
            <ResizeHandle
              axis="both"
              edge={rect.freeY}
              panel={widthHandleEdge === 'right' ? 'left' : 'right'}
              className={cn(
                'absolute',
                rect.freeY === 'top' ? 'top-0' : 'bottom-0',
                widthHandleEdge === 'right' ? 'right-0' : 'left-0',
              )}
              width={width}
              height={height}
              onResize={w => setWidth(clampWidth(w))}
              onResizeHeight={h => setHeight(clampHeight(h))}
              onCommit={() => {
                savePanelWidthByKey(DOCK_WIDTH_KEY, widthRef.current);
                savePanelWidthByKey(DOCK_HEIGHT_KEY, heightRef.current);
              }}
              onReset={() => {
                const w = clampWidth(DOCK_DEFAULT);
                const h = maxFloatHeight(window.innerHeight);
                setWidth(w);
                setHeight(h);
                savePanelWidthByKey(DOCK_WIDTH_KEY, w);
                savePanelWidthByKey(DOCK_HEIGHT_KEY, h);
              }}
              onActiveChange={setResizing}
              clamp={clampWidth}
              clampHeight={clampHeight}
            />
          </>
        )}
        <ChatPanel
          onHeaderMouseDown={narrow ? undefined : onDragMouseDown}
          // 「还原悬浮球」只在停靠态给：球心落回面板水平中线、垂直居中（原型 undock 按钮）
          onUndock={dockSide ? () => {
            const r = asideRef.current?.getBoundingClientRect();
            undock(r ? r.left + r.width / 2 : window.innerWidth / 2, window.innerHeight / 2);
          } : undefined}
        />
      </aside>
    </>
  );
}

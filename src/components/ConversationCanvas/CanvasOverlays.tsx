/**
 * CanvasOverlays —— 画布 ReactFlow 之上的浮层 chrome（从 index.tsx return 段抽出，结构重构，零行为改动）。
 *
 * 覆盖 ReactFlow 之后渲染的全部浮层：缩放药丸（含 ? 快捷键小抄）/ 成簇 chip / 去重指示条 / 框选加入条 /
 * 右键菜单（新建节点 · 整理 · 回到全览）/ 边信息卡 / 关系选择器（回退·改关系）/ 删簇二次确认弹窗。
 * 原顶部「框选/整理」工具条已退场：框选靠 Shift+拖拽（RF 默认），整理入口下沉到右键菜单。
 * ReactFlow 之前的详情面板 / 面包屑 / header chip 仍留在 CanvasInner（保 DOM 顺序）。
 * 纯展示组件、无自身 hook——状态与回调全部由 CanvasInner 经 props 注入。
 */
import { type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Trash2, Plus, Minus, Maximize, Loader2, Shuffle, CircleHelp, FolderPlus, LayoutGrid } from 'lucide-react';
import { CanvasInfoCard, type CanvasCardSelection } from './CanvasInfoCard';
import { RelationPicker } from './RelationPicker';
import type { CuratePicks } from './types';
import type { CanvasCluster, CanvasEdge, CanvasNode, RelationshipType } from '@/services/canvasService';
import type { CanvasNotice } from '@/stores/canvasStore/types';
import { ghostBadgeText, ghostSubtreeText, type DropTarget } from './canvasDragResolve';

/**
 * DragGhost — 拖动中的卡片幽灵徽章（fixed 定位，跟手指针）。
 * 显示卡标题截断、后果文案、子级数目。
 */
function DragGhost(props: {
  screenX: number;
  screenY: number;
  cardTitle: string;
  badgeText: string;
  subtreeText: string;
}) {
  const { screenX, screenY, cardTitle, badgeText, subtreeText } = props;
  return (
    <div
      className="pointer-events-none select-none fixed z-50 rounded-lg bg-background/95 px-3 py-2 shadow-lg border border-[var(--canvas-accent)] backdrop-blur"
      style={{ left: `${screenX + 8}px`, top: `${screenY + 8}px` }}
    >
      <div className="line-clamp-1 text-sm font-medium text-foreground">{cardTitle}</div>
      {(badgeText || subtreeText) && (
        <div className="flex items-center gap-1.5 mt-1">
          {badgeText && <span className="text-xs px-2 py-0.5 rounded-md bg-[var(--canvas-accent)] text-[var(--canvas-accent-title)]">{badgeText}</span>}
          {subtreeText && <span className="text-xs text-muted-foreground">{subtreeText}</span>}
        </div>
      )}
    </div>
  );
}

/**
 * InsertLine — 插入线（fixed 定位，代表即将插入的位置）。
 */
function InsertLine(props: {
  screenX: number;
  screenY: number;
  screenW: number;
}) {
  const { screenX, screenY, screenW } = props;
  return (
    <div
      className="pointer-events-none fixed z-40 bg-[var(--canvas-accent)]"
      style={{
        left: `${screenX}px`,
        top: `${screenY}px`,
        width: `${screenW}px`,
        height: '3px',
        borderRadius: '1.5px',
      }}
    >
      <div
        className="absolute left-0 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-[var(--canvas-accent)]"
        style={{ left: '-8px', top: '50%' }}
      />
    </div>
  );
}

interface CanvasOverlaysProps {
  // 缩放药丸（宽松结构类型，避免引入 @xyflow/react 的具体函数签名）
  zoomIn: (o?: { duration?: number }) => void;
  zoomOut: (o?: { duration?: number }) => void;
  fitView: (o?: { padding?: number; duration?: number }) => void;
  // 整理（右键菜单入口）
  handleRegroup: () => void;
  regrouping: boolean;
  /** 正式大纲以章节为事实源时，禁止旧的语义重新分组破坏章节结构。 */
  allowSemanticRegroup: boolean;
  // 排列（右键菜单入口）：纯几何重装箱，成功后调用方内部 fitView
  handleArrange: () => Promise<boolean>;
  arranging: boolean;
  // 快捷键小抄（缩放药丸 ? 开关；状态归 CanvasInner，Esc/点空白统一收口）
  shortcutsOpen: boolean;
  setShortcutsOpen: (v: boolean) => void;
  // 成簇 chip（框选 ≥2 游离节点时浮现，Enter 之外的可见入口）
  // 去重指示（旧提炼链路；阶段 5 随链路一起退役）
  dedupRunning: number;
  // 大纲 2.0：正在跑的 Agent 提炼任务数（新链路的运行信号，接替旧的「识别中 / 正在识别重复」）
  outlineAgentRunning: number;
  // 画布操作反馈浮层（删除/撤销/解散等），替代原 sonner 右下角 toast
  canvasNotice: CanvasNotice | null;
  onDismissNotice: () => void;
  // 框选加入（curate）
  curate?: { bookTitle: string; onConfirm: (picks: CuratePicks) => void; onCancel: () => void };
  curateCount: number;
  curatePicks: CuratePicks;
  // 右键菜单（新建节点 · 整理 · 回到全览）
  paneMenu: { x: number; y: number } | null;
  setPaneMenu: (v: { x: number; y: number } | null) => void;
  wrapperRef: RefObject<HTMLDivElement | null>;
  handleCreateFromMenu: () => void;
  /** BEV-333 右键新建簇：落草稿底板进入命名（命名即创建） */
  handleCreateClusterFromMenu: () => void;
  // 边信息卡
  selectedCard: CanvasCardSelection | null;
  clusters: CanvasCluster[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  setSelectedCard: (v: CanvasCardSelection | null) => void;
  handleDeleteEdge: (edgeId: string) => void;
  setEditRelEdgeId: (v: string | null) => void;
  handleSaveEdgeLabel: (edgeId: string, label: string | null) => void;
  // 关系选择器（改关系）
  editRelEdgeId: string | null;
  handleEditRelSelect: (type: RelationshipType) => void;
  // 删簇二次确认弹窗
  pendingDeleteId: string | null;
  setPendingDeleteId: (v: string | null) => void;
  pendingNodeCount: number;
  pendingCluster: CanvasCluster | null | undefined;
  pendingDeleteImpact: string[];
  setPendingDeleteImpact: (v: string[]) => void;
  deleteError: string | null;
  setDeleteError: (v: string | null) => void;
  dontAskAgain: boolean;
  setDontAskAgain: (v: boolean) => void;
  handleConfirmDelete: () => void;
  // 卡片拖动幽灵视觉
  dragging?: boolean;
  dropTarget?: DropTarget | null;
  ghostScreenPos?: { x: number; y: number } | null;
  /** 后代总数（不含自身，直接用于「含 N 子级」文案） */
  dragSrcSubtreeCount?: number;
  /** 被拖卡的标题（幽灵徽章主文案） */
  dragSrcTitle?: string;
  /** 插入线屏幕坐标（useCardDrag 已按 viewport 换算好；null=不画） */
  insertLineScreen?: { x: number; y: number; w: number } | null;
}

export function CanvasOverlays(props: CanvasOverlaysProps) {
  const {
    zoomIn, zoomOut, fitView,
    handleRegroup, regrouping, allowSemanticRegroup,
    handleArrange, arranging,
    shortcutsOpen, setShortcutsOpen,
    dedupRunning, outlineAgentRunning, canvasNotice, onDismissNotice, curate, curateCount, curatePicks,
    paneMenu, setPaneMenu, wrapperRef, handleCreateFromMenu, handleCreateClusterFromMenu,
    selectedCard, clusters, nodes, edges, setSelectedCard, handleDeleteEdge, setEditRelEdgeId, handleSaveEdgeLabel,
    editRelEdgeId, handleEditRelSelect,
    pendingDeleteId, setPendingDeleteId, pendingNodeCount, pendingCluster,
    pendingDeleteImpact, setPendingDeleteImpact, deleteError, setDeleteError, dontAskAgain, setDontAskAgain,
    handleConfirmDelete,
    dragging = false,
    dropTarget = null,
    ghostScreenPos = null,
    dragSrcSubtreeCount = 0,
    dragSrcTitle = '',
    insertLineScreen = null,
  } = props;

  // 顶部状态条最多两条（去重 / Agent 整理大纲）：反馈浮层按已占的条数依次下移避让
  const topBars = (dedupRunning > 0 ? 1 : 0) + (outlineAgentRunning > 0 ? 1 : 0);

  return (
    <>
      {/* BEV-333：卡片拖动幽灵视觉 */}
      {dragging && ghostScreenPos && dropTarget && (
        <>
          {/* 幽灵徽章（跟手卡标题 + 后果文案 + 子级数） */}
          <DragGhost
            screenX={ghostScreenPos.x}
            screenY={ghostScreenPos.y}
            cardTitle={dragSrcTitle}
            badgeText={ghostBadgeText(dropTarget)}
            subtreeText={ghostSubtreeText(dragSrcSubtreeCount)}
          />
          {/* 插入线（仅 insert 落点且换算出合法屏幕几何时显示） */}
          {dropTarget.kind === 'insert' && insertLineScreen && insertLineScreen.w > 0 && (
            <InsertLine
              screenX={insertLineScreen.x}
              screenY={insertLineScreen.y}
              screenW={insertLineScreen.w}
            />
          )}
        </>
      )}

      {/* BEV-226：视图控件（左下竖向药丸）——替换 react-flow 自带粗描边 Controls，统一为 lucide 细描边图标。
          放大 / 缩小 / 适应屏幕，与底部其它浮层同一套圆角 + 阴影语言。 */}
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
        <div className="mx-2 h-px bg-[var(--canvas-node-bd)]" />
        <button
          type="button"
          onClick={() => setShortcutsOpen(!shortcutsOpen)}
          title="快捷键"
          aria-label="快捷键"
          className={
            'flex h-9 w-9 items-center justify-center transition-colors ' +
            (shortcutsOpen
              ? 'bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent-title)]'
              : 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]')
          }
        >
          <CircleHelp className="h-[17px] w-[17px]" strokeWidth={1.75} />
        </button>
      </div>

      {/* 快捷键小抄（缩放药丸 ? 弹出）：隐藏功能的可发现性出口。Esc / 点空白由 CanvasInner 统一收口。 */}
      {shortcutsOpen && (
        <div className="absolute bottom-4 left-[52px] z-20 w-[236px] rounded-xl border border-[var(--canvas-node-bd)] bg-popover p-3.5 shadow-lg">
          <div className="mb-2 text-[11px] font-bold tracking-wide text-muted-foreground">快捷键</div>
          {([
            ['框选要点', 'Shift + 拖拽'],
            ['选中成簇', '⏎'],
            ['删除选中', 'Del / ⌫'],
            ['逐级退出', 'Esc'],
            ['缩放', '滚轮 / 触控板'],
            ['改标题', '双击标题'],
          ] as const).map(([label, key]) => (
            <div key={label} className="flex items-center justify-between py-1 text-xs text-[var(--canvas-body)]">
              <span>{label}</span>
              <span className="rounded-md border border-border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{key}</span>
            </div>
          ))}
        </div>
      )}

      {/* BEV-333 公民统一：旧「框选成簇」chip（BEV-178，只作用于游离节点）已随游离节点退役拆除 */}

      {/* BEV-207：去重进行中——画布顶部居中状态条「正在识别重复…」。自动提炼后台跑去重 / 手动「整理重复」共用，
          让「合并」从静默变可见；结束（含失败）由 endDedup 计数归零后自动消失。 */}
      {dedupRunning > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-3 z-20 -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3.5 py-1.5 text-[13px] font-medium text-[var(--canvas-accent-title)] shadow-sm backdrop-blur">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--canvas-accent)]" />
            正在识别重复…
          </div>
        </div>
      )}

      {/* 大纲 2.0 阶段 4：Agent 提炼任务进行中——画布顶部一条克制的状态条。新链路自带的信号，
          与旧的「正在识别重复…」同一套位置/视觉；旧信号由旧提炼链路驱动，新链路一个都不触发。 */}
      {outlineAgentRunning > 0 && (
        <div className={`pointer-events-none absolute left-1/2 z-20 -translate-x-1/2 ${dedupRunning > 0 ? 'top-14' : 'top-3'}`}>
          <div className="flex items-center gap-2 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3.5 py-1.5 text-[13px] font-medium text-[var(--canvas-accent-title)] shadow-sm backdrop-blur">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--canvas-accent)]" />
            Agent 正在整理大纲…
          </div>
        </div>
      )}

      {/* 画布操作反馈浮层（删除/撤销/解散等）：替代原 sonner 右下角 toast，显示在画布中心顶部，
          与「正在识别重复…」状态条同一套位置/视觉；两者并存时下移避让不重叠。 */}
      {canvasNotice && (
        <div className={`absolute left-1/2 -translate-x-1/2 z-20 ${topBars >= 2 ? 'top-24' : topBars === 1 ? 'top-14' : 'top-3'}`}>
          <div
            className={
              'flex items-center gap-2 rounded-xl border bg-background/90 px-3.5 py-1.5 text-[13px] shadow-sm backdrop-blur ' +
              (canvasNotice.tone === 'error'
                ? 'border-destructive/50 text-destructive'
                : 'border-[var(--canvas-node-bd)] text-foreground')
            }
          >
            <span>{canvasNotice.text}</span>
            {canvasNotice.action && (
              <button
                type="button"
                onClick={() => { onDismissNotice(); void canvasNotice.action!.onClick(); }}
                className="rounded-md px-1.5 py-0.5 text-[13px] font-medium text-[var(--canvas-accent-title)] transition-colors hover:bg-[var(--canvas-accent-tint)]"
              >
                {canvasNotice.action.label}
              </button>
            )}
          </div>
        </div>
      )}

      {/* BEV-160 框选加入：顶部说明 + 底部「加入研究画布 / 跳过」操作条 */}
      {curate && (
        <>
          <div className="absolute left-1/2 -translate-x-1/2 top-3 z-20 rounded-xl bg-background/90 backdrop-blur border border-border px-4 py-1.5 shadow-sm">
            <span className="text-[13px] text-foreground/80">
              从《{curate.bookTitle}》<b className="text-foreground">拖拽框选</b>要加入研究的节点 / 簇 · 中键或右键拖拽平移
            </span>
          </div>
          <div className="absolute left-1/2 -translate-x-1/2 bottom-4 z-20 flex items-center gap-2 rounded-xl bg-background/95 backdrop-blur border border-border px-3 py-2 shadow-lg">
            <span className="text-xs text-muted-foreground tabular-nums px-1">
              已选 {curateCount} 项
            </span>
            <Button variant="ghost" size="sm" className="h-8 rounded-lg" onClick={curate.onCancel}>
              跳过这本
            </Button>
            <Button
              size="sm"
              className="h-8 rounded-lg gap-1.5"
              disabled={curateCount === 0}
              onClick={() => curate.onConfirm(curatePicks)}
            >
              <Plus className="h-3.5 w-3.5" /> 加入研究画布{curateCount > 0 ? `（${curateCount}）` : ''}
            </Button>
          </div>
        </>
      )}

      {/* BEV-153：右键空白菜单。原顶部工具条退场后，「整理」「回到全览」入口收纳于此；
          尾部提示行补隐藏手势的可发现性。节点的编辑/删除走卡内就地交互。 */}
      {paneMenu && (() => {
        const rect = wrapperRef.current?.getBoundingClientRect();
        const left = paneMenu.x - (rect?.left ?? 0);
        const top = paneMenu.y - (rect?.top ?? 0);
        return (
          <div
            className="absolute z-20 min-w-[190px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
            style={{ left, top }}
            onContextMenu={e => e.preventDefault()}
          >
            <button
              type="button"
              onClick={handleCreateFromMenu}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent"
            >
              <Plus className="h-4 w-4 text-[var(--canvas-accent)]" /> 新建节点
            </button>
            <button
              type="button"
              onClick={handleCreateClusterFromMenu}
              title="原地落一个空簇，可先命名再填内容（或直接拖卡片进来）"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent"
            >
              <FolderPlus className="h-4 w-4 text-[var(--canvas-accent)]" /> 新建簇
            </button>
            {allowSemanticRegroup && (
              <button
                type="button"
                disabled={regrouping}
                onClick={() => { setPaneMenu(null); handleRegroup(); }}
                title="重新按语义分组并重排（已固定/pin 的岛保持不动）"
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent disabled:opacity-50"
              >
                {regrouping
                  ? <Loader2 className="h-4 w-4 animate-spin text-[var(--canvas-sum)]" />
                  : <Shuffle className="h-4 w-4 text-[var(--canvas-sum)]" strokeWidth={1.75} />}
                整理 · 重新分组
              </button>
            )}
            <button
              type="button"
              disabled={arranging}
              onClick={() => { setPaneMenu(null); void handleArrange().then(ok => { if (ok) fitView({ padding: 0.2, duration: 200 }); }); }}
              title="所有分组（含已固定/pin 的岛）重新对齐位置，不改分组归属"
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent disabled:opacity-50"
            >
              {arranging
                ? <Loader2 className="h-4 w-4 animate-spin text-[var(--canvas-sum)]" />
                : <LayoutGrid className="h-4 w-4 text-[var(--canvas-sum)]" strokeWidth={1.75} />}
              排列 · 对齐位置
            </button>
            <button
              type="button"
              onClick={() => { setPaneMenu(null); fitView({ padding: 0.2, duration: 200 }); }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-foreground hover:bg-accent"
            >
              <Maximize className="h-4 w-4 text-[var(--canvas-sum)]" strokeWidth={1.75} /> 回到全览
            </button>
            <div className="mx-1 my-1 h-px bg-border" />
            <div className="px-2.5 py-1 text-[11px] text-muted-foreground">双击标题改名 · 拖卡片可归组</div>
          </div>
        );
      })()}

      {/* 点击边的信息卡片（点空白处 onPaneClick 清空关闭） */}
      {selectedCard && (
        <CanvasInfoCard
          selection={selectedCard}
          clusters={clusters}
          nodes={nodes}
          edges={edges}
          onClose={() => setSelectedCard(null)}
          onDeleteEdge={handleDeleteEdge}
          onChangeRelation={setEditRelEdgeId}
          onSaveLabel={handleSaveEdgeLabel}
        />
      )}

      {/* BEV-154：点选已有关系边「改关系」→ 复用选择器改 relationship_type */}
      {editRelEdgeId && (
        <RelationPicker
          onSelect={handleEditRelSelect}
          onCancel={() => setEditRelEdgeId(null)}
        />
      )}

      {/* 删整簇二次确认（弹窗统一样式：图标徽章 + 居中标题/正文 + 实心红删除，无右上角 ✕） */}
      <Dialog
        open={pendingDeleteId !== null}
        onOpenChange={open => { if (!open) { setPendingDeleteId(null); setDeleteError(null); setDontAskAgain(false); setPendingDeleteImpact([]); } }}
      >
        <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
          <DialogHeader className="items-center gap-3 text-center">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <Trash2 className="h-[18px] w-[18px]" />
              </span>
              <DialogTitle className="text-base font-semibold">删除该图块？</DialogTitle>
            </div>
            <DialogDescription className="text-center leading-relaxed">
              将删除该逻辑图块及其 {pendingNodeCount} 个节点与相关连线，此操作不可撤销。
              {pendingCluster?.sourceQuote ? '（来源对话内容不受影响）' : ''}
            </DialogDescription>
          </DialogHeader>

          {/* BEV-205：跨批次合并卡的「降级保留」提示——删本批只移除这一份，合并卡保留 */}
          {pendingDeleteImpact.length > 0 && (
            <p className="mt-3 rounded-lg bg-[var(--canvas-accent-tint)] px-3 py-2 text-center text-xs leading-relaxed text-[var(--canvas-accent-title)]">
              其中 {pendingDeleteImpact.length} 张与其它提炼合并过（「{pendingDeleteImpact[0]}」{pendingDeleteImpact.length > 1 ? ' 等' : ''}）：删本批只移除这一份，那几张卡会保留。
            </p>
          )}

          {deleteError && (
            <p className="mt-3 text-center text-xs text-destructive">删除失败：{deleteError}，请重试。</p>
          )}

          {/* BEV-144：勾选后持久化偏好，后续删除簇直接执行、不再弹此框 */}
          <label className="mt-4 flex items-center justify-center gap-2 text-sm text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={e => setDontAskAgain(e.target.checked)}
              className="h-4 w-4 rounded border-border accent-primary cursor-pointer"
            />
            以后不再提示，直接删除
          </label>

          <div className="mt-5 flex justify-center gap-3">
            <Button
              variant="outline"
              size="lg"
              className="min-w-[96px] rounded-xl"
              onClick={() => { setPendingDeleteId(null); setDeleteError(null); setDontAskAgain(false); setPendingDeleteImpact([]); }}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              size="lg"
              className="min-w-[96px] rounded-xl bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90"
              onClick={handleConfirmDelete}
            >
              删除
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

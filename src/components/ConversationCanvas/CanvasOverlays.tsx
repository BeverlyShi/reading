/**
 * CanvasOverlays —— 画布 ReactFlow 之上的浮层 chrome（从 index.tsx return 段抽出，结构重构，零行为改动）。
 *
 * 覆盖 ReactFlow 之后渲染的全部浮层：缩放药丸 / 框选·整理工具条 / 去重指示条 / 框选加入条 /
 * 右键新建菜单 / 边信息卡 / 关系选择器（回退·改关系）/ 删簇二次确认弹窗。
 * ReactFlow 之前的详情面板 / 面包屑 / header chip 仍留在 CanvasInner（保 DOM 顺序）。
 * 纯展示组件、无自身 hook——状态与回调全部由 CanvasInner 经 props 注入。
 */
import { type Dispatch, type RefObject, type SetStateAction } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Trash2, Plus, Minus, Maximize, BoxSelect, Loader2, Shuffle } from 'lucide-react';
import { CanvasInfoCard, type CanvasCardSelection } from './CanvasInfoCard';
import { RelationPicker } from './RelationPicker';
import type { CuratePicks } from './types';
import type { CanvasCluster, CanvasEdge, CanvasNode, RelationshipType } from '@/services/canvasService';

interface CanvasOverlaysProps {
  // 缩放药丸（宽松结构类型，避免引入 @xyflow/react 的具体函数签名）
  zoomIn: (o?: { duration?: number }) => void;
  zoomOut: (o?: { duration?: number }) => void;
  fitView: (o?: { padding?: number; duration?: number }) => void;
  // 框选 / 整理工具条
  curateMode: boolean;
  boxSelectMode: boolean;
  setBoxSelectMode: Dispatch<SetStateAction<boolean>>;
  handleRegroup: () => void;
  regrouping: boolean;
  // 去重指示
  dedupRunning: number;
  // 框选加入（curate）
  curate?: { bookTitle: string; onConfirm: (picks: CuratePicks) => void; onCancel: () => void };
  curateCount: number;
  curatePicks: CuratePicks;
  // 右键新建菜单
  paneMenu: { x: number; y: number } | null;
  wrapperRef: RefObject<HTMLDivElement | null>;
  handleCreateFromMenu: () => void;
  // 边信息卡
  selectedCard: CanvasCardSelection | null;
  clusters: CanvasCluster[];
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  setSelectedCard: (v: CanvasCardSelection | null) => void;
  handleDeleteEdge: (edgeId: string) => void;
  setEditRelEdgeId: (v: string | null) => void;
  handleSaveEdgeLabel: (edgeId: string, label: string | null) => void;
  // 关系选择器（回退 / 改关系）
  fallbackConn: unknown; // 仅判真值以决定是否渲染
  handleFallbackSelect: (type: RelationshipType) => void;
  setFallbackConn: (v: null) => void;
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
}

export function CanvasOverlays(props: CanvasOverlaysProps) {
  const {
    zoomIn, zoomOut, fitView,
    curateMode, boxSelectMode, setBoxSelectMode, handleRegroup, regrouping,
    dedupRunning, curate, curateCount, curatePicks,
    paneMenu, wrapperRef, handleCreateFromMenu,
    selectedCard, clusters, nodes, edges, setSelectedCard, handleDeleteEdge, setEditRelEdgeId, handleSaveEdgeLabel,
    fallbackConn, handleFallbackSelect, setFallbackConn, editRelEdgeId, handleEditRelSelect,
    pendingDeleteId, setPendingDeleteId, pendingNodeCount, pendingCluster,
    pendingDeleteImpact, setPendingDeleteImpact, deleteError, setDeleteError, dontAskAgain, setDontAskAgain,
    handleConfirmDelete,
  } = props;

  return (
    <>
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
      </div>


      {/* BEV-153：框选工具条（左上）——「框选」模式切换。框选加入态隐藏（全程框选优先）。
          BEV-178：选 ≥2 个游离节点松手后，提示改为画布上的「待成簇框」（呼吸态 + 按 ⏎ 标签），不再在此处显示。 */}
      {!curateMode && (
        <div className="absolute left-1/2 top-3 z-10 -translate-x-1/2">
          {/* BEV-226：操作组 = 顶部居中分段栏。两个动作并入同一圆角容器，中间一道发丝线分隔；
              图标统一为 lucide 细描边（1.75）。 */}
          <div className="flex items-center rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 p-1 shadow-[var(--canvas-shadow)] backdrop-blur">
            <button
              type="button"
              onClick={() => setBoxSelectMode(v => !v)}
              title="框选成簇：开启后在空白处平拖画框；也可随时按住 Shift 拖拽框选"
              className={
                'flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition-colors ' +
                (boxSelectMode
                  ? 'bg-[var(--canvas-accent)] text-white'
                  : 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]')
              }
            >
              <BoxSelect className="h-4 w-4" strokeWidth={1.75} /> 框选
            </button>
            {/* BEV-295：群岛为唯一布局（旧四向树已删）→ 「整理」常驻，不再有模式开关 */}
            <div className="mx-1 h-5 w-px bg-[var(--canvas-node-bd)]" />
            <button
              type="button"
              onClick={handleRegroup}
              disabled={regrouping}
              title="整理：重新按语义分组并重排（已固定/pin 的岛保持不动）"
              className="flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)] disabled:opacity-50"
            >
              {regrouping
                ? <Loader2 className="h-4 w-4 animate-spin" />
                : <Shuffle className="h-4 w-4" strokeWidth={1.75} />}
              整理
            </button>
          </div>
        </div>
      )}

      {/* BEV-207：去重进行中——画布顶部居中状态条「正在识别重复…」。自动提炼后台跑去重 / 手动「整理重复」共用，
          让「合并」从静默变可见；结束（含失败）由 endDedup 计数归零后自动消失。 */}
      {dedupRunning > 0 && (
        <div className="pointer-events-none absolute left-1/2 top-14 z-20 -translate-x-1/2">
          <div className="flex items-center gap-2 rounded-full border border-[var(--canvas-node-bd)] bg-background/90 px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--canvas-accent-title)] shadow-sm backdrop-blur">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--canvas-accent)]" />
            正在识别重复…
          </div>
        </div>
      )}

      {/* BEV-160 框选加入：顶部说明 + 底部「加入研究画布 / 跳过」操作条 */}
      {curate && (
        <>
          <div className="absolute left-1/2 -translate-x-1/2 top-3 z-20 rounded-full bg-background/90 backdrop-blur border border-border px-4 py-1.5 shadow-sm">
            <span className="text-[12.5px] text-foreground/80">
              从《{curate.bookTitle}》<b className="text-foreground">拖拽框选</b>要加入研究的节点 / 簇 · 中键或右键拖拽平移
            </span>
          </div>
          <div className="absolute left-1/2 -translate-x-1/2 bottom-4 z-20 flex items-center gap-2 rounded-2xl bg-background/95 backdrop-blur border border-border px-3 py-2 shadow-lg">
            <span className="text-[12px] text-muted-foreground tabular-nums px-1">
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

      {/* BEV-153：右键空白处「新建节点」菜单（方案 B）。节点的编辑/删除走卡内就地交互。 */}
      {paneMenu && (() => {
        const rect = wrapperRef.current?.getBoundingClientRect();
        const left = paneMenu.x - (rect?.left ?? 0);
        const top = paneMenu.y - (rect?.top ?? 0);
        return (
          <div
            className="absolute z-20 min-w-[160px] rounded-xl border border-border bg-popover p-1.5 shadow-lg"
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

      {/* C3：检索无证据 / AI 判无关系 → 手动指定关系类型 */}
      {fallbackConn ? (
        <RelationPicker
          onSelect={handleFallbackSelect}
          onCancel={() => setFallbackConn(null)}
        />
      ) : null}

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

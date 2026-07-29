/**
 * useBoxSelect —— 框选（BEV-333 · 框选逻辑定稿 2026-07-12 · PR1）
 *
 * 一次性模式：右上「框选」按钮武装（armed）后下一次拖拽即圈选，框完自动退出、Esc 随时退；
 * Shift+拖拽为快捷方式，走同一条流程（无须先武装）。模式内从任意位置（含卡片上方）都可起框——
 * wrapper 捕获阶段拦截 pointerdown，卡片拖动/单击整体让位。
 *
 * 选中判定（公民统一后语义）：「节点」=单簇岛（含卡）与选框**相交**即选中；
 * 「簇」=多簇岛/空簇岛须**整块被圈进**才选中（防圈节点时误伤旁边的底板）。
 *
 * 方案 A 收尾工具条贴住选中项包围盒上沿：纯节点 → 「成簇 / 删除 / 取消」；含簇 → 「删除 / 取消」。
 * 成簇 = store.formIslandFromNotes（新岛「新分组」收编 N 个单卡簇，同级并列、按空间顺序排序），
 * 完成后岛名自动进入命名（autoEditIslandId）。
 */
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useReactFlow } from '@xyflow/react';
import { useCanvasStore } from '@/stores/canvasStore';
import { UNASSIGNED_ISLAND } from '../constants';
import type { buildIslandLayout } from '../canvasIslands';

const MIN_BOX = 8; // 小于此像素的框视为误触（不弹菜单不选中）

export interface BoxSelectionCandidate {
  id: string;
  clusterId: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  isNote: boolean;
}

export function selectBoxCandidates(
  box: { x1: number; y1: number; x2: number; y2: number },
  candidates: BoxSelectionCandidate[],
) {
  const selected = candidates.filter(candidate => {
    const intersects = candidate.x < box.x2
      && candidate.x + candidate.w > box.x1
      && candidate.y < box.y2
      && candidate.y + candidate.h > box.y1;
    const contained = candidate.x >= box.x1
      && candidate.y >= box.y1
      && candidate.x + candidate.w <= box.x2
      && candidate.y + candidate.h <= box.y2;
    return candidate.isNote ? intersects : contained;
  });
  const notes = selected
    .filter(candidate => candidate.isNote && candidate.clusterId)
    .sort((a, b) => (a.y - b.y) || (a.x - b.x));

  return {
    selected,
    noteClusterIds: notes.map(candidate => candidate.clusterId!),
    hasClusterIsland: selected.some(candidate => !candidate.isNote),
  };
}

export interface BoxSelectResult {
  /** 命中的「节点」的簇 id（已按空间顺序 y→x 排好，成簇的同级次序） */
  noteClusterIds: string[];
  /** 命中的全部岛 id（含节点岛，供高亮） */
  islandIds: Set<string>;
  /** 是否圈进了「簇」（多簇岛/空簇岛）——菜单切到批量删除形态 */
  hasClusterIsland: boolean;
  /** 跟手菜单位置（wrapper 内坐标） */
  menuX: number;
  menuY: number;
  /** 命中节点岛的包围盒左上（flow 坐标）——成簇后新岛的落点 */
  originX: number;
  originY: number;
}

export function useBoxSelect(opts: {
  wrapperElement: HTMLDivElement | null;
  /** islandMode 全览且非策展时才可用 */
  enabled: boolean;
  islandLayout: ReturnType<typeof buildIslandLayout> | null;
  totalClusterCountByIsland: Map<string, number>;
  cardCountByIsland: Map<string, number>;
  setAutoEditIslandId: Dispatch<SetStateAction<string | null>>;
}) {
  const { wrapperElement, enabled, islandLayout, totalClusterCountByIsland, cardCountByIsland, setAutoEditIslandId } = opts;
  const { screenToFlowPosition, flowToScreenPosition } = useReactFlow();
  const formIslandFromNotes = useCanvasStore(s => s.formIslandFromNotes);
  const showCanvasNotice = useCanvasStore(s => s.showCanvasNotice);

  const [armed, setArmed] = useState(false);
  /** 拖框中的选框（wrapper 内坐标，仅视觉） */
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [previewIslandIds, setPreviewIslandIds] = useState<Set<string> | null>(null);
  const [result, setResult] = useState<BoxSelectResult | null>(null);

  // 拖框过程量（screen 坐标）；listener 内自取，避免依赖闭包
  const dragRef = useRef<{ sx: number; sy: number } | null>(null);
  const armedRef = useRef(false);
  armedRef.current = armed;
  const layoutRef = useRef(islandLayout);
  layoutRef.current = islandLayout;
  const countsRef = useRef({ total: totalClusterCountByIsland, cards: cardCountByIsland });
  countsRef.current = { total: totalClusterCountByIsland, cards: cardCountByIsland };

  const clearResult = useCallback(() => setResult(null), []);

  // 武装态光标
  useEffect(() => {
    const el = wrapperElement;
    if (!el) return;
    el.style.cursor = armed ? 'crosshair' : '';
    return () => { el.style.cursor = ''; };
  }, [armed, wrapperElement]);

  // 拖框预览与松手结果共用同一套几何裁决，避免预选反馈和最终选择不一致。
  const resolveSelection = useCallback((box: { x: number; y: number; w: number; h: number }) => {
    const el = wrapperElement;
    const layout = layoutRef.current;
    if (!el || !layout) return null;
    const rect = el.getBoundingClientRect();
    const p1 = screenToFlowPosition({ x: rect.left + box.x, y: rect.top + box.y });
    const p2 = screenToFlowPosition({ x: rect.left + box.x + box.w, y: rect.top + box.y + box.h });
    const fx1 = Math.min(p1.x, p2.x), fy1 = Math.min(p1.y, p2.y);
    const fx2 = Math.max(p1.x, p2.x), fy2 = Math.max(p1.y, p2.y);

    const clusters = useCanvasStore.getState().clusters;
    const rootClusterByIsland = new Map(
      clusters
        .filter(cluster => cluster.parentClusterId == null && cluster.islandId)
        .map(cluster => [cluster.islandId!, cluster]),
    );
    const candidates = layout.islands.flatMap<BoxSelectionCandidate>(ib => {
      if (ib.id === UNASSIGNED_ISLAND) return [];
      const total = countsRef.current.total.get(ib.id) ?? 0;
      const cards = countsRef.current.cards.get(ib.id) ?? 0;
      const cluster = total === 1 && cards >= 1
        ? rootClusterByIsland.get(ib.id)
        : null;
      return [{
        id: ib.id,
        clusterId: cluster?.id ?? null,
        x: ib.x,
        y: ib.y,
        w: ib.w,
        h: ib.h,
        isNote: total === 1 && cards >= 1,
      }];
    });
    const selection = selectBoxCandidates({ x1: fx1, y1: fy1, x2: fx2, y2: fy2 }, candidates);
    if (selection.selected.length === 0) return null;
    return selection;
  }, [wrapperElement, screenToFlowPosition]);

  // 圈选判定：松手时固化选中集，并把工具条锚到选区上沿中点。
  const finalize = useCallback((box: { x: number; y: number; w: number; h: number }) => {
    const el = wrapperElement;
    const selection = resolveSelection(box);
    if (!el || !selection) return;
    const islandIds = new Set(selection.selected.map(candidate => candidate.id));
    const minX = Math.min(...selection.selected.map(candidate => candidate.x));
    const minY = Math.min(...selection.selected.map(candidate => candidate.y));
    const maxX = Math.max(...selection.selected.map(candidate => candidate.x + candidate.w));
    const anchor = flowToScreenPosition({ x: (minX + maxX) / 2, y: minY });
    const rect = el.getBoundingClientRect();

    setResult({
      noteClusterIds: selection.noteClusterIds,
      islandIds,
      hasClusterIsland: selection.hasClusterIsland,
      menuX: Math.max(140, Math.min(el.clientWidth - 140, anchor.x - rect.left)),
      menuY: Math.max(56, anchor.y - rect.top - 8),
      originX: minX,
      originY: minY,
    });
  }, [wrapperElement, resolveSelection, flowToScreenPosition]);

  // 起框：wrapper 捕获阶段拦 pointerdown（armed 或 Shift），卡片交互整体让位
  useEffect(() => {
    const el = wrapperElement;
    if (!el || !enabled) return;

    // React Flow 的 d3-zoom 监听 mousedown；WKWebView 不保证 pointerdown.preventDefault()
    // 会抑制后续兼容鼠标事件。武装 / Shift 框选时须额外拦住 mousedown，否则两套手势会同时启动，
    // 最终表现为选框不出现、画布仍被拖动。
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || !(armedRef.current || e.shiftKey)) return;
      e.preventDefault();
      e.stopPropagation();
    };

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (!(armedRef.current || e.shiftKey)) return;
      e.preventDefault();
      e.stopPropagation();
      setResult(null);
      setPreviewIslandIds(null);
      const rect = el.getBoundingClientRect();
      dragRef.current = { sx: e.clientX, sy: e.clientY };
      setMarquee({ x: e.clientX - rect.left, y: e.clientY - rect.top, w: 0, h: 0 });

      const onMove = (ev: PointerEvent) => {
        const d = dragRef.current;
        if (!d) return;
        const x = Math.min(d.sx, ev.clientX) - rect.left;
        const y = Math.min(d.sy, ev.clientY) - rect.top;
        const nextMarquee = { x, y, w: Math.abs(ev.clientX - d.sx), h: Math.abs(ev.clientY - d.sy) };
        setMarquee(nextMarquee);
        const preview = resolveSelection(nextMarquee);
        setPreviewIslandIds(preview ? new Set(preview.selected.map(candidate => candidate.id)) : null);
      };
      const onUp = (ev: PointerEvent) => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onCancel);
        const d = dragRef.current;
        dragRef.current = null;
        setMarquee(null);
        setPreviewIslandIds(null);
        setArmed(false); // 一次性模式：框完自动退出
        if (!d) return;
        const w = Math.abs(ev.clientX - d.sx), h = Math.abs(ev.clientY - d.sy);
        if (w < MIN_BOX && h < MIN_BOX) return; // 误触
        finalize({
          x: Math.min(d.sx, ev.clientX) - rect.left,
          y: Math.min(d.sy, ev.clientY) - rect.top,
          w, h,
        });
      };
      const onCancel = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onCancel);
        dragRef.current = null;
        setMarquee(null);
        setPreviewIslandIds(null);
        setArmed(false);
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
    };

    el.addEventListener('mousedown', onMouseDown, { capture: true });
    el.addEventListener('pointerdown', onDown, { capture: true });
    return () => {
      el.removeEventListener('mousedown', onMouseDown, { capture: true });
      el.removeEventListener('pointerdown', onDown, { capture: true });
    };
  }, [enabled, wrapperElement, finalize, resolveSelection]);

  // Esc：武装/拖框/菜单三态随时退（capture + preventDefault，画布 Esc 级联按 defaultPrevented 让行）
  useEffect(() => {
    if (!armed && !marquee && !result) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      dragRef.current = null;
      setMarquee(null);
      setPreviewIslandIds(null);
      setArmed(false);
      setResult(null);
    };
    document.addEventListener('keydown', onKey, { capture: true });
    return () => document.removeEventListener('keydown', onKey, { capture: true });
  }, [armed, marquee, result]);

  // 成簇（跟手菜单确认）
  const confirmFormCluster = useCallback(async () => {
    const r = result;
    if (!r || r.noteClusterIds.length < 2 || r.hasClusterIsland) return;
    setResult(null);
    const islandId = await formIslandFromNotes(r.noteClusterIds, { x: r.originX, y: r.originY });
    if (islandId) {
      setAutoEditIslandId(islandId); // 簇名立即进入编辑（空名以「新分组」兜底）
      showCanvasNotice(`已把 ${r.noteClusterIds.length} 张卡收进新簇`);
    } else {
      showCanvasNotice('成簇失败，请重试', { tone: 'error' });
    }
  }, [result, formIslandFromNotes, setAutoEditIslandId, showCanvasNotice]);

  // 批量删除（跟手菜单确认）
  const confirmBatchDelete = useCallback(async () => {
    const r = result;
    if (!r || r.islandIds.size === 0) return;
    setResult(null);

    const batchDeleteIslands = useCanvasStore.getState().batchDeleteIslands;
    const restoreBatchDelete = useCanvasStore.getState().restoreBatchDelete;

    const res = await batchDeleteIslands(Array.from(r.islandIds));
    if (!res || !res.snapshot) {
      showCanvasNotice('删除失败，请重试', { tone: 'error' });
      return;
    }

    // 8 秒浮层带「撤销」action
    const noteCount = r.noteClusterIds.length;
    const text = r.hasClusterIsland
      ? `已删除 ${r.islandIds.size} 项`
      : `已删除 ${noteCount} 张卡`;

    showCanvasNotice(text, {
      action: {
        label: '撤销',
        onClick: async () => {
          try {
            await restoreBatchDelete(res.snapshot);
            showCanvasNotice('已恢复');
          } catch (e) {
            console.error('[canvas] 撤销批量删除失败:', e);
            showCanvasNotice('撤销失败，请重试', { tone: 'error' });
          }
        },
      },
    });
  }, [result, showCanvasNotice]);

  return { armed, setArmed, marquee, previewIslandIds, result, clearResult, confirmFormCluster, confirmBatchDelete };
}

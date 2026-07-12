/**
 * useCanvasViewport —— 镜头自适应 + 拖拽落库（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * - onNodeDragStop：拖岛/拖簇换岛/拖簇/拖节点落库 + BEV-213 翻边（复用 flipEdgeAnchors）
 * - 首帧 fitView：数据首次就绪时自动适配一次（聚焦进行中跳过）
 * - S3b 可读聚焦：pendingFocus → 平移到新簇中心 + min(READABLE, fitZoom) 缩放 + 高亮，随后 consumeFocus
 * - 高亮自动清除；BEV-211 面板改宽不晃：useLayoutEffect 立标志 + ResizeObserver 补偿平移 / debounce fitView
 *
 * useReactFlow 与 store 写操作内部自取；prevContainerWidthRef/panelResizingRef 为内部 ref。
 * 早期 ref（pendingFocusRef 首帧写、didInitialFitRef 换范围重置在 loadScope effect）与 highlightClusterId
 * 状态留在 CanvasInner，经 opts 传入。依赖数组与原实现逐字一致（两处补入经参数传入的稳定 setHighlightClusterId）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { useReactFlow, type OnNodeDrag } from '@xyflow/react';
import { toast } from 'sonner';
import { useCanvasStore } from '@/stores/canvasStore';
import { TREE_SIZE, cluNodeId } from '../canvasTree';
import { UNASSIGNED_ISLAND } from '../constants';
import type { ClusterBox } from '../canvasLayout';
import type { buildIslandLayout } from '../canvasIslands';
import type { CanvasCluster, CanvasIsland } from '@/services/canvasService';

export function useCanvasViewport(opts: {
  wrapperRef: RefObject<HTMLDivElement | null>;
  pendingFocusRef: RefObject<string | null>;
  didInitialFitRef: RefObject<boolean>;
  rfNodeCount: number;
  readingPanelWidth: number;
  highlightClusterId: string | null;
  setHighlightClusterId: Dispatch<SetStateAction<string | null>>;
  clusterBoxes: Map<string, ClusterBox>;
  clusterById: Map<string, CanvasCluster>;
  islandLayout: ReturnType<typeof buildIslandLayout> | null;
  islandById: Map<string, CanvasIsland>;
  flipEdgeAnchors: (movedId: string) => void;
  islandMode: boolean;
}) {
  const {
    wrapperRef, pendingFocusRef, didInitialFitRef, rfNodeCount, readingPanelWidth,
    highlightClusterId, setHighlightClusterId,
    clusterBoxes, clusterById, islandLayout, islandById, flipEdgeAnchors, islandMode,
  } = opts;
  const { fitView, setCenter, getNode, getViewport, setViewport } = useReactFlow();
  const pendingFocus = useCanvasStore(s => s.pendingFocusClusterId);
  const consumeFocus = useCanvasStore(s => s.consumeFocus);
  const clusters = useCanvasStore(s => s.clusters);
  const updateClusterPosition = useCanvasStore(s => s.updateClusterPosition);
  const updateNodePosition = useCanvasStore(s => s.updateNodePosition);
  const updateIslandPosition = useCanvasStore(s => s.updateIslandPosition);
  const assignClusterToIsland = useCanvasStore(s => s.assignClusterToIsland);
  const prevContainerWidthRef = useRef(0);
  const panelResizingRef = useRef(false);

  const onNodeDragStop: OnNodeDrag = useCallback((_e, node) => {
    // BEV-275 群岛交互落库
    if (node.type === 'islandRegion') {
      const islandId = node.id.slice('island:'.length);
      if (islandId === UNASSIGNED_ISLAND) return; // 合成「未分组」区不落库
      // 拖动 = 布局意图 → 隐式固定（原「拖动≠钉住」会让下次「整理」打散用户手工布局）。
      // 首次固定弹带「撤销固定」的 toast，误拖可即时回退。
      const wasPinned = islandById.get(islandId)?.positionLocked ?? false;
      const { x, y } = node.position;
      void updateIslandPosition(islandId, x, y, true);
      if (!wasPinned) {
        const title = islandById.get(islandId)?.title || '未命名簇';
        toast(`「${title}」已固定，整理时不再重排`, {
          action: { label: '撤销固定', onClick: () => { void updateIslandPosition(islandId, x, y, false); } },
        });
      }
      return;
    }
    if (node.type === 'clusterTitleNode' && islandMode) {
      const clusterId = node.id.slice(cluNodeId('').length);
      // island_id 只落顶层主题簇：拖任一簇 → 重挂其顶层根（拖父簇带上整棵子树）
      let root = clusterById.get(clusterId) ?? null;
      while (root?.parentClusterId && clusterById.has(root.parentClusterId)) root = clusterById.get(root.parentClusterId)!;
      if (!root) return;
      // 用 pill 中心命中哪个岛（含合成「未分组」区）；落到任何真实岛外 → 移出（island_id=null）
      const w = node.measured?.width ?? TREE_SIZE.cluster.w;
      const h = node.measured?.height ?? TREE_SIZE.cluster.h;
      const cx = node.position.x + w / 2, cy = node.position.y + h / 2;
      const hit = islandLayout?.islands.find(b => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h);
      const targetIslandId = hit && hit.id !== UNASSIGNED_ISLAND ? hit.id : null;
      if (root.islandId !== targetIslandId) void assignClusterToIsland(root.id, targetIslandId);
      return;
    }
    if (node.type === 'clusterGroup') {
      const box = clusterBoxes.get(node.id);
      if (!box) return;
      // group.position（绝对）反算回簇原点：origin = groupPos + offset
      updateClusterPosition(node.id, node.position.x + box.offsetX, node.position.y + box.offsetY, true);
    } else if (node.type === 'canvasNode' && node.parentId) {
      const box = clusterBoxes.get(node.parentId);
      if (!box) return;
      // child.position（相对 group）反算回原始相对坐标：raw = rel - offset
      updateNodePosition(node.id, node.position.x - box.offsetX, node.position.y - box.offsetY, true);
    } else if (node.type === 'canvasNode') {
      // BEV-153：游离节点无 parent，position 即画布绝对坐标，直接落库
      updateNodePosition(node.id, node.position.x, node.position.y, true);
    }
    // BEV-213 翻边：移动后把牵涉本节点（或本簇）的连线锚点翻正——线绕到背面时贴到朝向对方的边。
    flipEdgeAnchors(node.id);
  }, [clusterBoxes, updateClusterPosition, updateNodePosition, flipEdgeAnchors, islandMode, islandLayout, clusterById, islandById, assignClusterToIsland, updateIslandPosition]);

  // 数据异步载入后（首帧可能为空）重新适配视图。
  // 聚焦进行中（pendingFocusRef）跳过全局 fitView，让聚焦 effect 独占镜头，避免两次跳动。
  useEffect(() => {
    if (rfNodeCount === 0 || pendingFocusRef.current) return;
    // 只在本书数据首次就绪时适配一次；之后用户新建/编辑节点不再自动移动镜头
    if (didInitialFitRef.current) return;
    didInitialFitRef.current = true;
    const t = setTimeout(() => fitView({ padding: 0.2, duration: 200 }), 0);
    return () => clearTimeout(t);
  }, [rfNodeCount, fitView, pendingFocusRef, didInitialFitRef]);

  // ── S3b：聚焦 + 高亮新簇（BEV-181 可读聚焦）────────────────────────────────
  // 时序关键：等自动摆放 effect 落库完成（簇已锁定/离开原点）后再聚焦，
  // 否则会聚焦到旧坐标 (0,0) 再被摆放挪走，镜头闪烁。
  // 落点策略（取代旧 fitView「框住整簇」）：平移到新簇中心并放大到「能看清字」的
  // 舒适缩放（~100%），仅当簇大到一屏放不下时才退回 fitZoom 框住整簇作兜底。
  useEffect(() => {
    if (!pendingFocus) return;
    const c = clusters.find(x => x.id === pendingFocus);
    // 群岛模式下 'card' 簇坐标由 islandLayout 给（DB 常为 0,0 未锁定），有布局坐标即视为「已摆放」，不再空等。
    const hasIslandPos = islandLayout?.pos.has(cluNodeId(pendingFocus)) ?? false;
    // 仍处于「未摆放」态（无布局坐标、未锁定、且在原点）→ 等摆放完成后本 effect 会再次触发
    if (!c || (!hasIslandPos && !c.positionLocked && c.positionX === 0 && c.positionY === 0)) return;
    const t = setTimeout(() => {
      const rfNode = getNode(pendingFocus);
      const box = clusterBoxes.get(pendingFocus);
      const vp = wrapperRef.current?.getBoundingClientRect();
      // 'card' 簇的 RF 节点以成员节点 id 为键，getNode(clusterId) 取不到 → 回退用群岛布局里该簇的渲染坐标，
      // 使「新簇落地」与「大纲点击聚焦」两条入口对卡片簇也能正确平移居中（否则会走兜底 fitView 到不存在节点）。
      const pos = rfNode?.position ?? islandLayout?.pos.get(cluNodeId(pendingFocus)) ?? null;
      if (pos && box && vp) {
        // 可读聚焦：簇中心（group 位置已吸收 offset）+ min(READABLE, fitZoom) 缩放
        const READABLE = 1.0, PADDING = 0.18, MIN_Z = 0.2, MAX_Z = 2;
        const availW = vp.width * (1 - 2 * PADDING);
        const availH = vp.height * (1 - 2 * PADDING);
        const fitZoom = Math.max(MIN_Z, Math.min(MAX_Z, Math.min(availW / box.width, availH / box.height)));
        const zoom = Math.min(READABLE, fitZoom); // 够大就 100%，放不下才缩到框住整簇
        const cx = pos.x + box.width / 2;
        const cy = pos.y + box.height / 2;
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        setCenter(cx, cy, { zoom, duration: reduceMotion ? 0 : 600 });
      } else {
        // 兜底：拿不到坐标/尺寸/视口时退回原「框住整簇」行为
        fitView({ nodes: [{ id: pendingFocus }], padding: 0.3, duration: 300 });
      }
      setHighlightClusterId(pendingFocus);
      consumeFocus();
    }, 0);
    return () => clearTimeout(t);
  }, [pendingFocus, clusters, clusterBoxes, fitView, setCenter, getNode, consumeFocus, wrapperRef, setHighlightClusterId, islandLayout]);

  // 高亮短暂存在后自动清除
  useEffect(() => {
    if (!highlightClusterId) return;
    const t = setTimeout(() => setHighlightClusterId(null), 1200);
    return () => clearTimeout(t);
  }, [highlightClusterId, setHighlightClusterId]);

  // ── S3b：面板改宽 / 全屏切换 / 窗口 resize 时自适应重排 ────────────────────
  // BEV-211 翻书不晃：阅读面板宽度一变（开 / 关 / 拖宽），就开启「面板改宽」窗口；
  // 用 useLayoutEffect 在首帧绘制前立起标志，确保过渡第一帧的 ResizeObserver 就走补偿分支。
  useLayoutEffect(() => {
    panelResizingRef.current = true;
    const t = setTimeout(() => { panelResizingRef.current = false; }, 360); // 略大于面板 300ms 过渡
    return () => clearTimeout(t);
  }, [readingPanelWidth]);

  // 用 ResizeObserver 观察容器尺寸变化：
  // · 阅读面板改宽期间（panelResizingRef）→ 不重排，按宽度变化量反向平移视口、内容钉在右缘（翻书不晃）。
  // · 其余（窗口 resize 等）→ debounce 后 fitView。聚焦进行中一律跳过，让聚焦独占镜头。
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      const prev = prevContainerWidthRef.current;
      prevContainerWidthRef.current = w;
      if (panelResizingRef.current) {
        clearTimeout(t); // 取消可能已排上的 fitView，避免和补偿打架
        if (prev > 0 && w !== prev && !pendingFocusRef.current) {
          const vp = getViewport();
          setViewport({ x: vp.x + (w - prev), y: vp.y, zoom: vp.zoom });
        }
        return;
      }
      if (pendingFocusRef.current) return;
      clearTimeout(t);
      t = setTimeout(() => fitView({ padding: 0.2, duration: 150 }), 120);
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [fitView, getViewport, setViewport, wrapperRef, pendingFocusRef]);

  return { onNodeDragStop };
}

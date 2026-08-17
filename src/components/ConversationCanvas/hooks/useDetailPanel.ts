/**
 * useDetailPanel —— BEV-295 子话题详情面板（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * 点子簇胶囊进面板阅读（取代就地展开）。detailClusterId 提升到 store（左栏大纲要读它收敛为该簇子树）；
 * detailCollapsedIds 是单书镜头兜底子树里用户手动折叠的节点（主题镜头子树由左栏大纲承载，各自管折叠）。
 *
 * 因 detailView 依赖 clusterForest，本 hook 须在其就绪之后调用。
 * store 的 detailClusterId/setDetailClusterId/setActiveClusterId 内部自取；其余经 opts 传入。
 * handleDetailClose 依赖数组在原实现基础上补入 setSelectedClusterId（恒稳定 → 行为不变）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useCanvasStore } from '@/stores/canvasStore';
import { buildClusterForest, findForestNode, topAncestorId } from '../canvasTree';
import type { CanvasCluster } from '@/services/canvasService';

export function useDetailPanel(opts: {
  clusters: CanvasCluster[];
  clusterById: Map<string, CanvasCluster>;
  clusterForest: ReturnType<typeof buildClusterForest>;
  selectedClusterId: string | null;
  setSelectedClusterId: Dispatch<SetStateAction<string | null>>;
}) {
  const {
    clusters, clusterById, clusterForest,
    selectedClusterId, setSelectedClusterId,
  } = opts;

  const detailClusterId = useCanvasStore(s => s.detailClusterId);
  const setDetailClusterId = useCanvasStore(s => s.setDetailClusterId);
  const setActiveClusterId = useCanvasStore(s => s.setActiveClusterId);
  const [detailCollapsedIds, setDetailCollapsedIds] = useState<Set<string>>(new Set());
  // 面板关闭后「返回定位」：高亮最初点开的那个胶囊簇（选中环，画布上可见）
  const detailOpenedRef = useRef<string | null>(null);

  const handleOpenDetail = useCallback((clusterId: string) => {
    detailOpenedRef.current = clusterId;
    setDetailCollapsedIds(new Set());
    setDetailClusterId(clusterId);
  }, [setDetailClusterId]);
  const handleDetailNavigate = useCallback((clusterId: string) => setDetailClusterId(clusterId), [setDetailClusterId]);
  const handleDetailClose = useCallback(() => {
    setDetailClusterId(null);
    if (detailOpenedRef.current) setSelectedClusterId(detailOpenedRef.current);
  }, [setDetailClusterId, setSelectedClusterId]);
  useEffect(() => {
    if (!detailClusterId) return;
    // 与 OutlineFloat/DetailOutlineRail 的 capture+preventDefault 约定配合：
    // 若浮层/其他组件已 preventDefault，则不触发详情页关闭（级联逐层让行，见 useCanvasKeyboard.ts）
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) handleDetailClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [detailClusterId, handleDetailClose]);
  // BEV-295：把「当前活跃簇」同步给 store（详情打开优先，否则画布选中）→ 左栏大纲高亮当前节点
  useEffect(() => {
    setActiveClusterId(detailClusterId ?? selectedClusterId);
  }, [detailClusterId, selectedClusterId, setActiveClusterId]);
  const handleDetailToggleCollapse = useCallback((id: string) => {
    setDetailCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  // BEV-295：详情面板视图数据——所属整棵簇的森林根（阅读内容已收敛为面板内的单张材料卡）。
  const detailView = useMemo(() => {
    if (!detailClusterId) return null;
    if (!clusterById.has(detailClusterId)) return null;
    // 顶层祖先 → 森林根节点，承载整棵子树导航（主题镜头交给左栏大纲，单书镜头面板自渲）。
    const root = findForestNode(clusterForest, topAncestorId(clusters, detailClusterId));
    if (!root) return null;
    return { root };
  }, [detailClusterId, clusters, clusterById, clusterForest]);

  return {
    detailClusterId, detailView,
    detailCollapsedIds, setDetailCollapsedIds,
    handleOpenDetail, handleDetailNavigate, handleDetailClose, handleDetailToggleCollapse,
  };
}

/**
 * useDetailPanel —— BEV-295 子话题详情面板（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * 点子簇胶囊进面板阅读（取代就地展开）。detailClusterId 提升到 store（左栏大纲要读它收敛为该簇子树）；
 * detailCollapsedIds 是单书镜头兜底子树里用户手动折叠的节点（主题镜头子树由左栏大纲承载，各自管折叠）。
 *
 * 因 detailView 依赖 clusterForest / foldedNodes / 源导航回调，本 hook 须在这些就绪之后调用。
 * store 的 detailClusterId/setDetailClusterId/setActiveClusterId 内部自取；其余经 opts 传入。
 * handleDetailClose 依赖数组在原实现基础上补入 setSelectedClusterId（恒稳定 → 行为不变）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useCanvasStore } from '@/stores/canvasStore';
import { buildClusterForest, findForestNode, topAncestorId } from '../canvasTree';
import type { ConclusionCardData } from '../ConclusionCardNode';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

export function useDetailPanel(opts: {
  clusters: CanvasCluster[];
  clusterById: Map<string, CanvasCluster>;
  clusterForest: ReturnType<typeof buildClusterForest>;
  foldedNodes: CanvasNode[];
  selectedClusterId: string | null;
  setSelectedClusterId: Dispatch<SetStateAction<string | null>>;
  handleToggleCardExpand: (clusterId: string) => void;
  handleAskFollowup: (nodeId: string) => void;
  handleCardReadOrigin: (clusterId: string) => void;
}) {
  const {
    clusters, clusterById, clusterForest, foldedNodes,
    selectedClusterId, setSelectedClusterId,
    handleToggleCardExpand, handleAskFollowup, handleCardReadOrigin,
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

  // BEV-295：详情面板视图数据——当前簇的阅读卡（read-only，画布同款装配）+ 所属整棵簇的森林根。
  const detailView = useMemo(() => {
    if (!detailClusterId) return null;
    const cluster = clusterById.get(detailClusterId);
    if (!cluster) return null;
    // 顶层祖先 → 森林根节点，承载整棵子树导航（主题镜头交给左栏大纲，单书镜头面板自渲）。
    const root = findForestNode(clusterForest, topAncestorId(clusters, detailClusterId));
    if (!root) return null;
    // 阅读数据：仅遗留结论卡簇（archetype != null 且非 'card' 哨兵）走 ConclusionCard 渲染；
    // BEV-297 'card' 簇改出 cardNodes（成员节点按 orderIndex 排序），面板用 CanvasNodeReadContent
    // 只读渲染结论 + 摘要 + 积木——恢复 BEV-295「胶囊点击 → 面板读内容」的下钻交互。
    const readerData: ConclusionCardData | null = cluster.archetype && cluster.archetype !== 'card'
      ? {
          clusterId: cluster.id, title: cluster.title, headline: cluster.headline ?? null,
          archetype: cluster.archetype, loopNote: cluster.loopNote ?? null,
          items: foldedNodes
            .filter(n => n.clusterId === cluster.id)
            .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
            .map(n => ({ id: n.id, label: n.label, slot: n.slot ?? null, subCard: n.detail?.subCard ?? null })),
          expanded: true,
          onToggleExpand: handleToggleCardExpand,
          onAskFollowup: handleAskFollowup,
          onReadOrigin: handleCardReadOrigin,
        }
      : null;
    const cardNodes: CanvasNode[] | null = cluster.archetype === 'card'
      ? foldedNodes
          .filter(n => n.clusterId === cluster.id)
          .sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0))
      : null;
    return { root, readerData, cardNodes };
  }, [detailClusterId, clusters, clusterById, clusterForest, foldedNodes, handleToggleCardExpand, handleAskFollowup, handleCardReadOrigin]);

  return {
    detailClusterId, detailView,
    detailCollapsedIds, setDetailCollapsedIds,
    handleOpenDetail, handleDetailNavigate, handleDetailClose, handleDetailToggleCollapse,
  };
}

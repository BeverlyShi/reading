/**
 * useCanvasData —— 画布派生数据表（从 index.tsx 抽出，结构重构，零行为改动）。
 *
 * 直接从 store 取 clusters/nodes/mergeDups + 书架，产出下游渲染/点击/溯源共用的派生表：
 * - nodeById / clusterById：id → 实体（含被折叠副卡，点击/查找用全量 nodes）
 * - foldedNodes / metaByPrimary / primaryByMember：BEV-204 合并组折叠视图
 * - sourceColor / dimOpacity：BEV-260 来源调色板 + 聚焦降透明
 *
 * 依赖数组与原实现逐字一致；hook 内自读 store，CanvasInner 仍各自订阅所需切片（Zustand 去重，无害）。
 */
import { useCallback, useMemo } from 'react';
import { useCanvasStore } from '@/stores/canvasStore';
import { useBookStore } from '@/stores/bookStore';
import { foldMergeGroups } from '../canvasMergeView';
import { sourceKeyOf, SYNTHESIS_SOURCE } from '../canvasTree';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

export function useCanvasData(focusBookId: string | null) {
  const allBooks = useBookStore(s => s.books);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const mergeDups = useCanvasStore(s => s.mergeDups);

  // nodeId → 节点 / clusterId → 簇（点击分流、展开、跳转溯源共用）
  const nodeById = useMemo(() => {
    const m = new Map<string, CanvasNode>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);
  const clusterById = useMemo(() => {
    const m = new Map<string, CanvasCluster>();
    for (const c of clusters) m.set(c.id, c);
    return m;
  }, [clusters]);

  // BEV-204：渲染前折叠合并组——合并组只渲主卡（带 ×N / 来源列表 / 融合积木），副卡隐去。
  // 下游所有「按 nodes 渲染」改用 foldedNodes；nodeById 仍用全量 nodes（点击/查找需含被折叠的副卡）。
  // BEV-221：bookId→书名，喂合并卡来源标签显「来自《书名》」（书名取自已加载的 allBooks）
  const bookTitleById = useMemo(() => new Map(allBooks.map(b => [b.id, b.title])), [allBooks]);
  const { renderNodes: foldedNodes, metaByPrimary, primaryByMember } = useMemo(
    () => foldMergeGroups(nodes, clusters, new Map(Object.entries(mergeDups)), bookTitleById),
    [nodes, clusters, mergeDups, bookTitleById],
  );

  // 来源色（BEV-260：来源已降级为标签）：按来源出现顺序取调色板，用于簇/内容着色与聚焦过滤，不再决定树形。
  const sourceColorByKey = useMemo(() => {
    const pal = ['#f59e0b', '#3b82f6', '#8b5cf6', '#10b981', '#ef4444', '#0ea5e9', '#d946ef', '#14b8a6'];
    const m = new Map<string, string>();
    let i = 0;
    for (const c of clusters) {
      const k = sourceKeyOf(c);
      if (m.has(k)) continue;
      m.set(k, k === SYNTHESIS_SOURCE ? '#64748b' : pal[i++ % pal.length]);
    }
    return m;
  }, [clusters]);
  const sourceColor = useCallback((key: string) => sourceColorByKey.get(key) ?? '#94a3b8', [sourceColorByKey]);
  // BEV-260 聚焦改过滤（取代收起来源层）：聚焦某书 = 非该来源的簇降透明度，结构不变。
  const dimOpacity = useCallback(
    (sourceKey: string) => (focusBookId && sourceKey !== focusBookId ? 0.32 : 1),
    [focusBookId],
  );

  return { nodeById, clusterById, foldedNodes, metaByPrimary, primaryByMember, sourceColor, dimOpacity };
}

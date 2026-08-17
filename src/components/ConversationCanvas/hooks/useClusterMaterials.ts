/**
 * useClusterMaterials —— 画布卡片的材料取数（大纲 2.0 · 阶段 3b）
 *
 * 一次批量取本镜头全部材料（canvas_materials，内容是归纳后的短文本），按簇归集。
 * 两条内容源并存，取数口径与研究侧栏（OutlinePanel）逐字一致：
 *  ① canvas_materials 有行 → 用它；
 *  ② 没有行的**存量旧卡** → 回退 `legacyMaterialsOf`（材料正文仍散在节点详情里）。
 * 阶段 5 删旧链路时不删这条回退：存量旧卡永远走它，没有迁移计划。
 *
 * 渲染层（useCanvasNodes）与布局估高（useIslandLayout）必须吃同一份材料，故在
 * CanvasInner 里取一次往下传，不各取各的。
 * version 自增即重取：内容卡里增删材料后卡底计数要跟上（见 useDetailMaterials）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadMaterialsByClusters } from '@/services/canvas/materials';
import { legacyMaterialsOf, type OutlineMaterialView } from '@/services/canvas/outlineRead';
import type { CanvasCluster, CanvasNode } from '@/services/canvasService';

export function useClusterMaterials(
  clusters: CanvasCluster[], nodes: CanvasNode[], version = 0,
): Map<string, OutlineMaterialView[]> {
  const clusterIdsKey = useMemo(() => clusters.map(c => c.id).sort().join(','), [clusters]);
  const [rowsByCluster, setRowsByCluster] = useState<Map<string, OutlineMaterialView[]>>(new Map());

  useEffect(() => {
    let alive = true;
    const ids = clusterIdsKey ? clusterIdsKey.split(',') : [];
    loadMaterialsByClusters(ids)
      .then(rows => {
        if (!alive) return;
        const byCluster = new Map<string, OutlineMaterialView[]>();
        for (const m of rows) {
          const arr = byCluster.get(m.clusterId) ?? [];
          arr.push({ id: m.id, content: m.content, ...(m.role ? { role: m.role } : {}) });
          byCluster.set(m.clusterId, arr);
        }
        setRowsByCluster(byCluster);
      })
      .catch(e => console.warn('[canvas] 读取材料失败:', e));
    return () => { alive = false; };
  }, [clusterIdsKey, version]);

  const legacyOf = useCallback(
    (cluster: CanvasCluster) => legacyMaterialsOf(cluster, nodes),
    [nodes],
  );

  return useMemo(() => {
    const m = new Map<string, OutlineMaterialView[]>();
    for (const c of clusters) {
      const rows = rowsByCluster.get(c.id);
      const list = rows && rows.length > 0 ? rows : legacyOf(c);
      if (list.length > 0) m.set(c.id, list);
    }
    return m;
  }, [clusters, rowsByCluster, legacyOf]);
}

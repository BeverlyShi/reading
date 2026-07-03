/**
 * useFocusCluster —— BEV-260 钻入式聚焦（纯前端、不落库——MVP，从 index.tsx 抽出）。
 *
 *  focusClusterId = null → 概览：主题 → 多级簇，全是干净 pill，不渲大框、不画跨簇连线。
 *  focusClusterId = 某簇 → 聚焦：只显示该簇大框 + 其直接子簇 pill + 面包屑，跨簇连线按需。
 *
 * 依赖 clusterBoxes（须在其之后调用）；返回 focusClusterId 及 setter 供点击/面包屑驱动。
 */
import { useCallback, useMemo, useState } from 'react';
import { TREE_SIZE } from '../canvasTree';
import type { CanvasCluster } from '@/services/canvasService';
import type { ClusterBox } from '../canvasLayout';

// 聚焦态布局常量：F 大框（左）+ 直接子簇 pill 列（右）的几何。提为模块常量（稳定，免入依赖数组）。
const FOCUS = { bx: 80, by: 60, gap: 96 };

export function useFocusCluster(
  clusters: CanvasCluster[],
  clusterById: Map<string, CanvasCluster>,
  clusterBoxes: Map<string, ClusterBox>,
) {
  const [focusClusterId, setFocusClusterId] = useState<string | null>(null);
  // BEV-260：是否处于「钻入聚焦」态（focusClusterId 指向一个仍存在的簇）
  const inFocus = focusClusterId != null && clusterById.has(focusClusterId);

  // BEV-260：聚焦态簇框头部箭头 = 退出到父簇（无父则回概览）
  const handleExitFocus = useCallback((cid: string) => {
    setFocusClusterId(clusterById.get(cid)?.parentClusterId ?? null);
  }, [clusterById]);

  // 聚焦态布局：F 大框（左）+ 直接子簇 pill 列（右），纯几何
  const focusLayout = useMemo(() => {
    if (!inFocus || !focusClusterId) return null;
    const box = clusterBoxes.get(focusClusterId);
    if (!box) return null;
    const childIds = clusters.filter(c => c.parentClusterId === focusClusterId).map(c => c.id);
    const colX = FOCUS.bx + box.width + FOCUS.gap;
    const ph = TREE_SIZE.cluster.h, pgap = 16;
    const childPos = new Map<string, { x: number; y: number }>();
    childIds.forEach((cid, i) => childPos.set(cid, { x: colX, y: FOCUS.by + i * (ph + pgap) }));
    return { box: { x: FOCUS.bx, y: FOCUS.by, w: box.width, h: box.height }, childIds, childPos };
  }, [inFocus, focusClusterId, clusters, clusterBoxes]);

  return { focusClusterId, setFocusClusterId, inFocus, handleExitFocus, focusLayout };
}

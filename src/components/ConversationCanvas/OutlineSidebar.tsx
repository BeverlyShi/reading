/**
 * OutlineSidebar — 左栏「大纲」子页面（BEV-268 → BEV-295 重构）
 *
 * BEV-295：大纲直接就是画布簇结构的树形镜像——岛 = 章，章下面挂各顶层簇的「可折叠子树」
 * （复用详情面板同款 ClusterSubtreeNav）。旧的平铺投影（节/子论点压平）已废弃。
 * 大纲高亮跟随 store.activeClusterId；点大纲节点 = 就地展开该簇 + 画布平移聚焦定位（取代原「打开详情面板」）。
 *
 * 直接读 canvasStore 的 islands/clusters，store 一变即重算；只在大纲浮层展开时挂载（懒）。
 */

import { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CanvasCluster } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import { islandOrder, isChapterIsland } from '@/services/canvas/order';
import { buildClusterForest, type ClusterTreeNode } from './canvasTree';
import { ClusterSubtreeNav } from './SubtopicDetailPanel';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const chapterNo = (i: number): string => CN_NUM[i] ?? String(i + 1);

/** 待整理区的分组键（渲染在最后一段）：inbox 哨兵岛下的簇 + 未归任何岛的顶层簇。 */
const UNASSIGNED = '__unassigned__';

/**
 * OutlineSidebar 显示变体
 * - 'float': 300px 白浮层（画布全览 OutlineFloat 用），默认缩进 + 徽章 + 单行截断
 * - 'rail': 232/204px 停靠 rail（详情页用），无缩进占位 + 无徽章 + 两行换行
 */
export type OutlineSidebarVariant = 'float' | 'rail';

export function OutlineSidebar({
  variant = 'float',
  collapsedIds: controlledCollapsedIds,
  onToggleCollapse: controlledToggle,
}: {
  variant?: OutlineSidebarVariant;
  collapsedIds?: Set<string>;
  onToggleCollapse?: (id: string) => void;
} = {}) {
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  // 大纲高亮当前活跃簇；点大纲节点 = 打开详情页阅读（进出进回归——就地展开已退役）
  const activeClusterId = useCanvasStore(s => s.activeClusterId);
  const setActiveClusterId = useCanvasStore(s => s.setActiveClusterId);
  const setDetailClusterId = useCanvasStore(s => s.setDetailClusterId);

  const clusterById = useMemo(() => new Map<string, CanvasCluster>(clusters.map(c => [c.id, c])), [clusters]);
  const islandById = useMemo(() => new Map(islands.map(i => [i.id, i])), [islands]);

  // 岛(章) → 该岛的顶层簇子树森林。顶层簇带 islandId；子簇随父簇入子树（buildClusterForest 已成树）。
  const chapters = useMemo(() => {
    const forest = buildClusterForest(clusters); // roots = 顶层簇
    const byIsland = new Map<string, ClusterTreeNode[]>();
    for (const root of forest) {
      const c = clusterById.get(root.id);
      const island = c?.islandId ? islandById.get(c.islandId) : undefined;
      // 岛缺失 / 悬空 / inbox 哨兵岛 → 待整理区（同 outlineRead 骨架档口径）
      const key = island && isChapterIsland(island) ? island.id : UNASSIGNED;
      const arr = byIsland.get(key);
      if (arr) arr.push(root); else byIsland.set(key, [root]);
    }
    // 章序读 order_index（大纲 2.0 事实源，拖岛不改章序）；inbox 哨兵岛不进章节序
    const realIslands = islands.filter(isChapterIsland).sort(islandOrder)
      .filter(i => (byIsland.get(i.id)?.length ?? 0) > 0)
      .map(i => ({ id: i.id, title: i.title || '未命名岛', roots: byIsland.get(i.id)! }));
    const unassigned = byIsland.get(UNASSIGNED);
    return unassigned && unassigned.length > 0
      ? [...realIslands, { id: UNASSIGNED, title: '待整理区', roots: unassigned }]
      : realIslands;
  }, [clusters, islands, clusterById, islandById]);

  const [localCollapsedIds, setLocalCollapsedIds] = useState<Set<string>>(new Set());
  const localToggle = (id: string) => setLocalCollapsedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // 受控优先：若传入则用传入的，否则用本地 state
  const effectiveCollapsedIds = controlledCollapsedIds ?? localCollapsedIds;
  const effectiveToggle = controlledToggle ?? localToggle;

  // 点大纲节点：打开该簇详情页阅读（进出进回归；activeClusterId 同步由 useDetailPanel 的 effect 统一处理）
  const handleNavigate = (clusterId: string) => {
    setActiveClusterId(clusterId);
    setDetailClusterId(clusterId);
  };

  const empty = chapters.length === 0;

  return (
    <div className="h-full overflow-auto p-2.5">
      {empty ? (
        <div className="px-3 py-10 text-center text-xs leading-relaxed text-muted-foreground/70">
          还没有内容。<br />在画布里提炼一些卡片，<br />大纲会自动浮现。
        </div>
      ) : (
        chapters.map((ch, i) => (
          <div key={ch.id} className="mb-3">
            <div className="flex items-center gap-1.5 px-1 py-0.5 text-[13.5px] font-bold text-foreground">
              {ch.id === UNASSIGNED
                ? <><AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" />{ch.title}</>
                : <>{chapterNo(i)}、{ch.title}</>}
            </div>
            <div className="mt-0.5">
              {ch.roots.map(root => (
                <ClusterSubtreeNav
                  key={root.id}
                  root={root}
                  currentId={activeClusterId ?? ''}
                  clusterById={clusterById}
                  collapsedIds={effectiveCollapsedIds}
                  onToggleCollapse={effectiveToggle}
                  onNavigate={handleNavigate}
                  variant={variant}
                />
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

/**
 * OutlineSidebar — 左栏「大纲」子页面（BEV-268 → BEV-295 重构）
 *
 * BEV-295：大纲直接就是画布簇结构的树形镜像——岛 = 章，章下面挂各顶层簇的「可折叠子树」
 * （复用详情面板同款 ClusterSubtreeNav）。旧的平铺投影（节/子论点压平）已废弃。
 * 大纲高亮跟随 store.activeClusterId（详情面板打开的簇 ?? 画布选中的簇）；点大纲节点 = 打开该簇详情。
 *
 * 直接读 canvasStore 的 islands/clusters，store 一变即重算；只在「大纲」tab 激活时挂载（懒）。
 * 「复制 Markdown」仍用 buildOutline 投影导出（展示用树、导出用线性 markdown，互不影响）。
 */

import { useMemo, useState } from 'react';
import { Copy, AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import type { CanvasCluster } from '@/services/canvasService';
import { useCanvasStore } from '@/stores/canvasStore';
import { buildOutline, outlineToMarkdown, islandOrder } from './canvasOutline';
import { buildClusterForest, type ClusterTreeNode } from './canvasTree';
import { ClusterSubtreeNav } from './SubtopicDetailPanel';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const chapterNo = (i: number): string => CN_NUM[i] ?? String(i + 1);

/** 未归任何岛的顶层簇的分组键（渲染在最后一章「未分组」）。 */
const UNASSIGNED = '__unassigned__';

export function OutlineSidebar() {
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  // BEV-295：大纲高亮当前活跃簇；点大纲节点打开该簇详情
  const activeClusterId = useCanvasStore(s => s.activeClusterId);
  const setDetailClusterId = useCanvasStore(s => s.setDetailClusterId);

  const clusterById = useMemo(() => new Map<string, CanvasCluster>(clusters.map(c => [c.id, c])), [clusters]);
  const islandById = useMemo(() => new Map(islands.map(i => [i.id, i])), [islands]);

  // 岛(章) → 该岛的顶层簇子树森林。顶层簇带 islandId；子簇随父簇入子树（buildClusterForest 已成树）。
  const chapters = useMemo(() => {
    const forest = buildClusterForest(clusters); // roots = 顶层簇
    const byIsland = new Map<string, ClusterTreeNode[]>();
    for (const root of forest) {
      const c = clusterById.get(root.id);
      const key = c?.islandId && islandById.has(c.islandId) ? c.islandId : UNASSIGNED;
      const arr = byIsland.get(key);
      if (arr) arr.push(root); else byIsland.set(key, [root]);
    }
    const realIslands = [...islands].sort(islandOrder)
      .filter(i => (byIsland.get(i.id)?.length ?? 0) > 0)
      .map(i => ({ id: i.id, title: i.title || '未命名岛', roots: byIsland.get(i.id)! }));
    const unassigned = byIsland.get(UNASSIGNED);
    return unassigned && unassigned.length > 0
      ? [...realIslands, { id: UNASSIGNED, title: '未分组', roots: unassigned }]
      : realIslands;
  }, [clusters, islands, clusterById, islandById]);

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const toggleCollapse = (id: string) => setCollapsedIds(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(outlineToMarkdown(buildOutline(islands, clusters, nodes)));
      toast.success('已复制 Markdown', { position: 'top-center' });
    } catch {
      toast.error('复制失败', { position: 'top-center' });
    }
  };

  const empty = chapters.length === 0;

  return (
    <div className="h-full overflow-auto p-2.5">
      {!empty && (
        <div className="flex justify-end pb-1">
          <button
            type="button"
            onClick={copyMarkdown}
            title="复制为 Markdown"
            className="grid h-7 w-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-primary"
          >
            <Copy className="h-[15px] w-[15px]" />
          </button>
        </div>
      )}

      {empty ? (
        <div className="px-3 py-10 text-center text-[12px] leading-relaxed text-muted-foreground/70">
          还没有内容。<br />在画布里提炼一些卡片，<br />大纲会自动浮现。
        </div>
      ) : (
        chapters.map((ch, i) => (
          <div key={ch.id} className="mb-3">
            <div className="flex items-center gap-1.5 px-1 py-0.5 text-[13.5px] font-bold text-foreground">
              {ch.id === UNASSIGNED
                ? <><AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />{ch.title}</>
                : <>{chapterNo(i)}、{ch.title}</>}
            </div>
            <div className="mt-0.5">
              {ch.roots.map(root => (
                <ClusterSubtreeNav
                  key={root.id}
                  root={root}
                  currentId={activeClusterId ?? ''}
                  clusterById={clusterById}
                  collapsedIds={collapsedIds}
                  onToggleCollapse={toggleCollapse}
                  onNavigate={setDetailClusterId}
                />
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

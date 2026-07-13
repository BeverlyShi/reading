/**
 * EmptyClusterNode —— 0 成员空簇的内容占位（BEV-333 右键新建簇）
 *
 * 空簇的可视本体是岛底板（IslandRegionNode：岛头承载 标题/「N 簇 · N 卡」/pin/删除），
 * 本组件只负责底板内的虚线 CTA「＋ 新建节点（或拖卡片进来）」——点击建首个成员节点，
 * 建成即实体化为正常卡片、本占位随之退场。
 */
import { memo } from 'react';
import { Plus } from 'lucide-react';

export interface EmptyClusterData {
  clusterId: string;
  onAddFirstNode?: (clusterId: string) => void;
}

export const EmptyClusterNodeComp = memo(function EmptyClusterNode({ data }: { data: EmptyClusterData }) {
  return (
    <button
      type="button"
      className="nodrag nopan flex h-full w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--canvas-rule)] bg-[var(--canvas-node)]/60 text-xs font-medium text-[var(--canvas-sum)] transition-colors hover:border-[var(--canvas-accent)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
      onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); data.onAddFirstNode?.(data.clusterId); }}
    >
      <Plus className="h-3.5 w-3.5" /> 新建节点（或拖卡片进来）
    </button>
  );
});

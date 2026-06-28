/**
 * HierarchyNodes.tsx — 主题画布层级树的三种「骨架节点」（BEV-251）
 *
 * 主题(TopicNode) / 来源(SourceNode) / 簇标题(ClusterTitleNode) 三层 pill。
 * 用「视觉重量 + 颜色」编码深度，chevron + 数量角标表达收展状态：
 *   - 主题：实心 accent，最重；收起角标「N 来源」
 *   - 来源：白卡 + 粗来源色左条 + 类型图标；收起角标「N 簇」
 *   - 簇标题：小白卡 + 来源色圆点；收起角标「N 节点」
 *
 * 这三种节点本身不带子结构——展开/收起由画布的 onNodeClick 统一处理（前端收展态）；
 * 簇展开后右侧挂出的「节点块」仍由既有 clusterGroup + canvasNode 渲染（不在本文件）。
 * 连线把手仅用于承载「归属树枝」这类只读 RF edge，不参与用户连线。
 * BEV-266：正交四向布局下树枝可从任意方向接入，故每边各放一对 source/target 把手
 *   （id = s-/t- + 朝向），由 buildForestLayout 输出位置 + facingSide 选边。视觉隐藏。
 */

import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { ChevronRight, ChevronDown, Loader2 } from 'lucide-react';

const HANDLE_CLS = '!w-1.5 !h-1.5 !min-w-0 !min-h-0 !border-0 !bg-transparent !opacity-0';
const HANDLE_SIDES: ReadonlyArray<readonly [string, Position]> = [
  ['top', Position.Top], ['right', Position.Right], ['bottom', Position.Bottom], ['left', Position.Left],
];
/** 四向只读把手：每边一对 source(s-側)/target(t-側)，供归属树枝按朝向接入。 */
function TreeHandles() {
  return (
    <>
      {HANDLE_SIDES.flatMap(([side, position]) => [
        <Handle key={'t-' + side} id={'t-' + side} type="target" position={position} className={HANDLE_CLS} />,
        <Handle key={'s-' + side} id={'s-' + side} type="source" position={position} className={HANDLE_CLS} />,
      ])}
    </>
  );
}

function Chevron({ collapsed, className }: { collapsed: boolean; className?: string }) {
  const Icon = collapsed ? ChevronRight : ChevronDown;
  return <Icon className={'h-3 w-3 shrink-0 ' + (className ?? '')} />;
}

// ── 主题 ──────────────────────────────────────────────────────────────────────
export interface TopicNodeData {
  label: string;
  collapsed: boolean;
  sourceCount: number;
  [key: string]: unknown;
}
export type TopicRFNode = Node<TopicNodeData, 'topicNode'>;

function TopicNodeInner({ data }: NodeProps<TopicRFNode>) {
  return (
    <div
      className="group relative flex h-full w-full cursor-pointer flex-col justify-center rounded-2xl px-4 py-3 text-white shadow-lg transition-shadow hover:shadow-xl"
      style={{ background: 'linear-gradient(135deg, var(--canvas-accent), var(--canvas-accent-title))' }}
    >
      <div className="flex items-center gap-2">
        <Chevron collapsed={data.collapsed} className="text-white/90" />
        <span className="text-[9.5px] font-semibold uppercase tracking-wider text-white/80">主题 · 研究</span>
      </div>
      <div title={data.label} className="mt-0.5 line-clamp-2 pl-5 text-[16px] font-bold leading-tight">{data.label || '未命名主题'}</div>
      {data.collapsed && (
        <span className="mt-1.5 ml-5 inline-block w-fit rounded-full bg-white/20 px-2 py-0.5 text-[9.5px] font-bold">
          {data.sourceCount} 个一级簇
        </span>
      )}
      <TreeHandles />
    </div>
  );
}
export const TopicNodeComp = memo(TopicNodeInner, (a, b) => a.id === b.id && a.data === b.data);

// ── 簇标题 ────────────────────────────────────────────────────────────────────
export interface ClusterTitleNodeData {
  label: string;
  color: string;
  collapsed: boolean;
  nodeCount: number;
  selected?: boolean;
  /** BEV-277/T7：该簇正在落位判定 → 卡片显示「识别中」loading（取代节点数角标）。 */
  isPlacing?: boolean;
  [key: string]: unknown;
}
export type ClusterTitleRFNode = Node<ClusterTitleNodeData, 'clusterTitleNode'>;

function ClusterTitleNodeInner({ data }: NodeProps<ClusterTitleRFNode>) {
  const placing = !!data.isPlacing;
  return (
    <div
      className={
        'group relative flex h-full w-full cursor-pointer items-center gap-2 rounded-xl border bg-[var(--canvas-node)] px-3 shadow-sm transition-shadow hover:shadow-md ' +
        (data.selected ? 'ring-2 ring-[var(--canvas-accent)]/50' : placing ? 'ring-2 ring-[var(--canvas-accent)]/40' : '')
      }
      style={{ borderColor: data.selected || placing ? 'var(--canvas-accent)' : 'var(--canvas-bd)' }}
    >
      <Chevron collapsed={data.collapsed} className="text-[var(--canvas-sum)]" />
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: data.color }} />
      <span title={data.label} className="line-clamp-2 flex-1 text-[12.5px] font-semibold leading-snug text-[var(--canvas-title)]">{data.label || '未命名主题'}</span>
      {placing ? (
        // 识别中：转圈 + 「识别中」角标，取代节点数。判定结束（落地/出错）由上层移除 isPlacing。
        <span className="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold text-[var(--canvas-accent)]" style={{ background: 'color-mix(in srgb, var(--canvas-accent) 12%, transparent)' }}>
          <Loader2 className="h-2.5 w-2.5 animate-spin" />
          识别中
        </span>
      ) : data.collapsed && (
        <span
          className="shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] font-bold"
          style={{ background: `color-mix(in srgb, ${data.color} 12%, transparent)`, color: data.color }}
        >
          {data.nodeCount} 节点
        </span>
      )}
      <TreeHandles />
    </div>
  );
}
export const ClusterTitleNodeComp = memo(ClusterTitleNodeInner, (a, b) => a.id === b.id && a.data === b.data);

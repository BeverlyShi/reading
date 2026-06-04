import type { Node, Edge } from '@xyflow/react';
import type { GraphData, ScoredNode } from './graphBuilder';
import type { LayoutResult } from './elkLayout';

// ── 节点颜色规范 ───────────────────────────────────────────────────────────────

export const NODE_COLORS = {
  entity:  { bg: '#dbeafe', border: '#3b82f6', text: '#1e40af' }, // 蓝色系
  concept: { bg: '#ede9fe', border: '#7c3aed', text: '#4c1d95' }, // 紫色系
  event:   { bg: '#ffedd5', border: '#f97316', text: '#9a3412' }, // 橙色系
  claim:   { bg: '#fce7f3', border: '#ec4899', text: '#831843' }, // 玫红色系
} as const;

// ── 边颜色与线型规范 ──────────────────────────────────────────────────────────

export const EDGE_STYLES = {
  '属于': { stroke: '#94a3b8', strokeDasharray: undefined, markerEnd: 'arrow'      },
  '支撑': { stroke: '#22c55e', strokeDasharray: undefined, markerEnd: 'arrow-dot'  },
  '论述': { stroke: '#a855f7', strokeDasharray: '5 3',     markerEnd: 'arrow'      },
  '导致': { stroke: '#f97316', strokeDasharray: undefined, markerEnd: 'arrow'      },
  '对立': { stroke: '#ef4444', strokeDasharray: undefined, markerEnd: 'arrow-both' },
} as const;

export type RelType = keyof typeof EDGE_STYLES;

// ── 节点数据类型（传入自定义节点组件）────────────────────────────────────────

export interface KGNodeData {
  label: string;
  nodeType: 'entity' | 'concept' | 'event' | 'claim';
  argumentStrength: number;
  score: number;
  description: string;
  [key: string]: unknown;
}

export interface KGEdgeData {
  relType: RelType;
  isLateral: boolean;
  [key: string]: unknown;
}

const LATERAL_TYPES: RelType[] = ['导致', '对立'];

// ── toRFNodes ─────────────────────────────────────────────────────────────────

export function toRFNodes(graphData: GraphData, layout: LayoutResult): Node<KGNodeData>[] {
  const layoutMap = new Map(layout.nodes.map(n => [n.id, n]));

  return graphData.nodes.flatMap((node: ScoredNode) => {
    const pos = layoutMap.get(node.id);
    if (!pos) return [];
    return [{
      id: node.id,
      type: node.type,          // 对应 nodeTypes 中注册的 key
      position: { x: pos.x, y: pos.y },
      width: pos.width,
      height: pos.height,
      data: {
        label: node.name,
        nodeType: node.type,
        argumentStrength: node.argumentStrength,
        score: node.score,
        description: node.description,
      } satisfies KGNodeData,
    } as Node<KGNodeData>];
  });
}

// ── toRFEdges ─────────────────────────────────────────────────────────────────

export function toRFEdges(
  graphData: GraphData,
  _layout: LayoutResult,
  hoveredNodeId: string | null,
): Edge<KGEdgeData>[] {
  const allEdges = [...graphData.centripetalEdges, ...graphData.lateralEdges];
  const nodeIds = new Set(graphData.nodes.map(n => n.id));

  return allEdges
    .filter(e => nodeIds.has(e.source_node_id) && nodeIds.has(e.target_node_id))
    .map(e => {
      const relType = e.rel_type as RelType;
      const isLateral = LATERAL_TYPES.includes(relType);
      const style = EDGE_STYLES[relType] ?? EDGE_STYLES['属于'];

      const isHoverVisible =
        !isLateral ||
        (hoveredNodeId !== null &&
          (e.source_node_id === hoveredNodeId || e.target_node_id === hoveredNodeId));

      return {
        id: e.id,
        source: e.source_node_id,
        target: e.target_node_id,
        type: isLateral ? 'lateralEdge' : 'centripetalEdge',
        data: { relType, isLateral } satisfies KGEdgeData,
        style: {
          stroke: style.stroke,
          strokeDasharray: style.strokeDasharray,
          opacity: isHoverVisible ? 1 : 0,
          transition: 'opacity 0.2s',
        },
        animated: false,
      };
    });
}

// ── 测试导出 ──────────────────────────────────────────────────────────────────

export const _testOnly = { toRFNodes, toRFEdges, NODE_COLORS, EDGE_STYLES };

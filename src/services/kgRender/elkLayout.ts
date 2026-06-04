import type { ElkNode, ElkEdgeSection } from 'elkjs';
import type { GraphData, ScoredNode } from './graphBuilder';
import type { LayoutPlan } from './layoutPlanner';

// ── 对外导出类型 ──────────────────────────────────────────────────────────────

export interface LayoutResult {
  nodes: Array<{ id: string; x: number; y: number; width: number; height: number }>;
  edges: Array<{ id: string; sections: ElkEdgeSection[] }>;
}

// ── ELK 算法配置 ──────────────────────────────────────────────────────────────

const treeOptions: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.layered.spacing.nodeNodeBetweenLayers': '60',
  'elk.spacing.nodeNode': '40',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
};

const flowOptions: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.spacing.nodeNodeBetweenLayers': '80',
  'elk.spacing.nodeNode': '50',
};

const bubbleOptions: Record<string, string> = {
  'elk.algorithm': 'force',
  'elk.force.iterations': '300',
  'elk.spacing.nodeNode': '60',
};

// ── 辅助函数 ──────────────────────────────────────────────────────────────────

export function estimateNodeSize(node: ScoredNode): { width: number; height: number } {
  const charWidth = 14;
  const padding = 32;
  const width = Math.min(Math.max(node.name.length * charWidth + padding, 80), 240);
  const height = node.type === 'claim' ? 56 : 40;
  return { width, height };
}

export function buildElkGraph(graphData: GraphData, plan: LayoutPlan): ElkNode {
  const layoutOptions =
    plan.layout_type === 'tree'
      ? treeOptions
      : plan.layout_type === 'flow'
        ? flowOptions
        : bubbleOptions;

  const elkNodes = graphData.nodes.map(n => {
    const { width, height } = estimateNodeSize(n);
    return { id: n.id, width, height };
  });

  let elkEdges: Array<{ id: string; sources: string[]; targets: string[] }>;

  if (plan.layout_type === 'bubble') {
    elkEdges = graphData.centripetalEdges.map(e => ({
      id: e.id,
      sources: [e.source_node_id],
      targets: [e.target_node_id],
    }));
  } else {
    // tree / flow：从 plan.tree_structure 构建父子边，根节点（parent_id=null）不生成边
    elkEdges = plan.tree_structure
      .filter(entry => entry.parent_id !== null)
      .map(entry => ({
        id: `${entry.parent_id}→${entry.node_id}`,
        sources: [entry.parent_id as string],
        targets: [entry.node_id],
      }));
  }

  return {
    id: 'root',
    layoutOptions,
    children: elkNodes,
    edges: elkEdges,
  };
}

export function extractLayoutResult(elkResult: ElkNode): LayoutResult {
  const nodes = (elkResult.children ?? []).map(child => ({
    id: child.id,
    x: child.x ?? 0,
    y: child.y ?? 0,
    width: child.width ?? 80,
    height: child.height ?? 40,
  }));

  const edges = (elkResult.edges ?? []).map(edge => ({
    id: edge.id,
    sections: (edge as any).sections ?? [],
  }));

  return { nodes, edges };
}

// ── ELK 布局（主线程）────────────────────────────────────────────────────────
// elk-worker.min.js 在 Tauri WKWebView 的 Web Worker 上下文中只注册了 fixed/box/random
// 三个基础算法，layered/force 等均不可用，因此只能在主线程通过 elk.bundled.js 跑。
// setTimeout(0) 先让出一帧，保证 loading 状态先渲染。

async function elkLayoutSync(graph: ElkNode): Promise<ElkNode> {
  await new Promise(r => setTimeout(r, 0));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { default: ELK } = await import('elkjs/lib/elk.bundled.js') as any;
  return new ELK().layout(graph) as Promise<ElkNode>;
}

// ── 主入口 ────────────────────────────────────────────────────────────────────

export async function computeLayout(
  graphData: GraphData,
  plan: LayoutPlan,
): Promise<LayoutResult> {
  if (graphData.nodes.length === 0) return { nodes: [], edges: [] };

  const elkGraph = buildElkGraph(graphData, plan);
  const elkResult = await elkLayoutSync(elkGraph);
  return extractLayoutResult(elkResult);
}

// ── 测试导出（仅供单元测试）──────────────────────────────────────────────────

export const _testOnly = { estimateNodeSize, buildElkGraph, extractLayoutResult };

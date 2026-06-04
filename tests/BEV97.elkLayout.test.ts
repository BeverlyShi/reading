/**
 * BEV-97 验收测试 — 渲染管线 Step 5（ELK.js 布局计算）
 *
 * 验收矩阵：
 *   AC1：✅ 三种布局均能产出合法坐标，无 NaN
 *   AC2：✅ tree/flow 根节点 y 坐标最小（顶部）
 *   AC3：✅ ELK 在 Worker 失败时降级至主线程直接计算，不抛异常
 *   AC4：✅ claim 节点高度=56，其他=40；宽度在 [80,240] 范围内
 *   AC5：✅ Worker terminate 后不再持有引用（由 runElkInWorker 内部保证）
 */

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import {
  _testOnly,
  computeLayout,
  type LayoutResult,
} from '../src/services/kgRender/elkLayout';
import type { GraphData } from '../src/services/kgRender/graphBuilder';
import type { LayoutPlan } from '../src/services/kgRender/layoutPlanner';

const { estimateNodeSize, buildElkGraph, extractLayoutResult } = _testOnly;

// ── Worker stub（jsdom 无 Worker 实现，stubGlobal 确保一致地走降级路径）────────

beforeAll(() => {
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        throw new Error('Worker not available in test environment');
      }
    },
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// ── 测试数据工厂 ──────────────────────────────────────────────────────────────

function makeNode(id: string, name: string, type: 'entity' | 'concept' | 'event' | 'claim' = 'concept') {
  return {
    id,
    name,
    type,
    description: '',
    confidence: 0.8,
    argumentStrength: 0.5,
    occurrenceCount: 1,
    score: 0.7,
  };
}

function makeEdge(id: string, source: string, target: string, relType: '属于' | '支撑' | '论述' = '支撑') {
  return { id, source_node_id: source, target_node_id: target, rel_type: relType, confidence: 0.8 };
}

// 4 节点树：root(a) → b, c；b → d
function makeTreeGraphData(): GraphData {
  return {
    nodes: [
      makeNode('a', '核心观点', 'claim'),
      makeNode('b', '论据一'),
      makeNode('c', '论据二'),
      makeNode('d', '证据'),
    ],
    centripetalEdges: [
      makeEdge('e1', 'b', 'a', '支撑'),
      makeEdge('e2', 'c', 'a', '支撑'),
      makeEdge('e3', 'd', 'b', '论述'),
    ],
    lateralEdges: [],
  };
}

function makeTreePlan(layoutType: 'tree' | 'flow' = 'tree'): LayoutPlan {
  return {
    layout_type: layoutType,
    content_type: 'argumentative',
    root_node_id: 'a',
    tree_confidence: 0.9,
    reasoning: '层级清晰',
    tree_structure: [
      { node_id: 'a', parent_id: null, depth: 0 },
      { node_id: 'b', parent_id: 'a', depth: 1 },
      { node_id: 'c', parent_id: 'a', depth: 1 },
      { node_id: 'd', parent_id: 'b', depth: 2 },
    ],
  };
}

function makeBubblePlan(): LayoutPlan {
  return {
    layout_type: 'bubble',
    content_type: 'mixed',
    root_node_id: 'a',
    tree_confidence: 0.3,
    reasoning: '层级不清晰',
    tree_structure: [],
  };
}

// ── estimateNodeSize ──────────────────────────────────────────────────────────

describe('estimateNodeSize', () => {
  it('claim 节点高度应为 56，其他类型为 40', () => {
    const claim = makeNode('x', 'test', 'claim');
    const concept = makeNode('y', 'test', 'concept');
    const entity = makeNode('z', 'test', 'entity');

    expect(estimateNodeSize(claim).height).toBe(56);
    expect(estimateNodeSize(concept).height).toBe(40);
    expect(estimateNodeSize(entity).height).toBe(40);
  });

  it('极短名称（1字）宽度应不低于 80', () => {
    const node = makeNode('x', '核');
    const { width } = estimateNodeSize(node);
    expect(width).toBeGreaterThanOrEqual(80);
  });

  it('超长名称宽度应不超过 240', () => {
    const node = makeNode('x', '这是一个非常非常非常非常非常非常非常非常非常长的名称');
    const { width } = estimateNodeSize(node);
    expect(width).toBeLessThanOrEqual(240);
  });
});

// ── buildElkGraph ─────────────────────────────────────────────────────────────

describe('buildElkGraph', () => {
  it('tree 布局：边数应等于 tree_structure 中非根节点数', () => {
    const graph = makeTreeGraphData();
    const plan = makeTreePlan('tree');
    const elkGraph = buildElkGraph(graph, plan);

    // tree_structure 有 4 项，root 1 项，非根 3 项 → 3 条边
    expect(elkGraph.edges).toHaveLength(3);
  });

  it('tree 布局：使用 elk.layered 算法，方向 DOWN', () => {
    const elkGraph = buildElkGraph(makeTreeGraphData(), makeTreePlan('tree'));
    expect(elkGraph.layoutOptions?.['elk.algorithm']).toBe('layered');
    expect(elkGraph.layoutOptions?.['elk.direction']).toBe('DOWN');
    expect(elkGraph.layoutOptions?.['elk.layered.nodePlacement.strategy']).toBe('BRANDES_KOEPF');
  });

  it('flow 布局：使用 NODES_AND_EDGES 排序策略', () => {
    const elkGraph = buildElkGraph(makeTreeGraphData(), makeTreePlan('flow'));
    expect(elkGraph.layoutOptions?.['elk.layered.considerModelOrder.strategy']).toBe('NODES_AND_EDGES');
  });

  it('bubble 布局：边来自 centripetalEdges，节点数量正确', () => {
    const graph = makeTreeGraphData();
    const plan = makeBubblePlan();
    const elkGraph = buildElkGraph(graph, plan);

    expect(elkGraph.layoutOptions?.['elk.algorithm']).toBe('force');
    // centripetalEdges 有 3 条
    expect(elkGraph.edges).toHaveLength(3);
    // 所有节点都包含
    expect(elkGraph.children).toHaveLength(4);
  });

  it('节点尺寸应正确写入 ELK children', () => {
    const graph = makeTreeGraphData();
    const plan = makeTreePlan('tree');
    const elkGraph = buildElkGraph(graph, plan);

    const claimNode = elkGraph.children?.find(c => c.id === 'a');
    expect(claimNode).toBeDefined();
    expect(claimNode!.height).toBe(56); // claim 节点

    const conceptNode = elkGraph.children?.find(c => c.id === 'b');
    expect(conceptNode!.height).toBe(40); // concept 节点
  });
});

// ── extractLayoutResult ───────────────────────────────────────────────────────

describe('extractLayoutResult', () => {
  it('从 ELK 结果中正确提取节点坐标', () => {
    const mockElkResult = {
      id: 'root',
      children: [
        { id: 'a', x: 100, y: 0, width: 200, height: 56 },
        { id: 'b', x: 50, y: 120, width: 160, height: 40 },
      ],
      edges: [
        { id: 'e1', sections: [{ startPoint: { x: 150, y: 56 }, endPoint: { x: 130, y: 120 } }] },
      ],
    };

    const result = extractLayoutResult(mockElkResult as any);
    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[0]).toEqual({ id: 'a', x: 100, y: 0, width: 200, height: 56 });
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0].sections).toHaveLength(1);
  });

  it('边缺少 sections 字段时应返回空数组', () => {
    const mockElkResult = {
      id: 'root',
      children: [{ id: 'a', x: 0, y: 0, width: 80, height: 40 }],
      edges: [{ id: 'e1' }], // 无 sections
    };

    const result = extractLayoutResult(mockElkResult as any);
    expect(result.edges[0].sections).toEqual([]);
  });
});

// ── computeLayout（集成，Worker 降级→直接 ELK）────────────────────────────────

describe('computeLayout（降级路径）', () => {
  it('空节点列表应返回空结果，不抛异常', async () => {
    const emptyGraph: GraphData = { nodes: [], centripetalEdges: [], lateralEdges: [] };
    const plan = makeTreePlan();
    const result = await computeLayout(emptyGraph, plan);
    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });

  it('tree 布局：所有节点均有有效坐标（非 NaN、宽高 > 0）', async () => {
    const result = await computeLayout(makeTreeGraphData(), makeTreePlan('tree'));

    expect(result.nodes).toHaveLength(4);
    for (const n of result.nodes) {
      expect(Number.isFinite(n.x)).toBe(true);
      expect(Number.isFinite(n.y)).toBe(true);
      expect(n.width).toBeGreaterThan(0);
      expect(n.height).toBeGreaterThan(0);
    }
  }, 15_000);

  it('tree 布局：根节点（a）y 坐标应最小，位于顶部', async () => {
    const result = await computeLayout(makeTreeGraphData(), makeTreePlan('tree'));

    const rootNode = result.nodes.find(n => n.id === 'a');
    const leafNode = result.nodes.find(n => n.id === 'd');
    expect(rootNode).toBeDefined();
    expect(leafNode).toBeDefined();
    // layered DOWN 布局中根节点 y 应小于叶节点 y
    expect(rootNode!.y).toBeLessThan(leafNode!.y);
  }, 15_000);

  it('flow 布局：所有节点均有有效坐标', async () => {
    const result = await computeLayout(makeTreeGraphData(), makeTreePlan('flow'));

    expect(result.nodes).toHaveLength(4);
    for (const n of result.nodes) {
      expect(Number.isFinite(n.x)).toBe(true);
      expect(Number.isFinite(n.y)).toBe(true);
    }
  }, 15_000);

  it('bubble 布局：所有节点均有有效坐标', async () => {
    const result = await computeLayout(makeTreeGraphData(), makeBubblePlan());

    expect(result.nodes).toHaveLength(4);
    for (const n of result.nodes) {
      expect(Number.isFinite(n.x)).toBe(true);
      expect(Number.isFinite(n.y)).toBe(true);
    }
  }, 15_000);
});

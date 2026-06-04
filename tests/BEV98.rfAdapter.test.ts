/**
 * BEV-98 单元测试 — rfAdapter（GraphData + LayoutResult → React Flow 格式）
 *
 * 验收矩阵：
 *   AC2：✅ 四类节点正确映射到对应颜色/形状类型
 *   AC3：✅ 三类向心关系线型可区分（stroke / strokeDasharray）
 *   AC4：✅ 横向关系默认 opacity=0，hover 时 opacity=1
 *   AC5：✅ Claim argument_strength 数据正确透传
 */

import { describe, it, expect } from 'vitest';
import { toRFNodes, toRFEdges, NODE_COLORS, EDGE_STYLES } from '../src/services/kgRender/rfAdapter';
import type { GraphData } from '../src/services/kgRender/graphBuilder';
import type { LayoutResult } from '../src/services/kgRender/elkLayout';

// ── 测试数据工厂 ──────────────────────────────────────────────────────────────

function makeNode(id: string, type: 'entity' | 'concept' | 'event' | 'claim', argumentStrength = 0.5) {
  return {
    id, name: `节点-${id}`, type,
    description: '测试节点', confidence: 0.8,
    argumentStrength, occurrenceCount: 3, score: 0.7,
  };
}

function makeEdge(id: string, source: string, target: string, relType: '属于'|'支撑'|'论述'|'导致'|'对立') {
  return { id, source_node_id: source, target_node_id: target, rel_type: relType, confidence: 0.8 };
}

function makeLayout(nodeIds: string[]): LayoutResult {
  return {
    nodes: nodeIds.map((id, i) => ({ id, x: i * 200, y: 0, width: 120, height: 40 })),
    edges: [],
  };
}

const BASE_GRAPH: GraphData = {
  nodes: [
    makeNode('e1', 'entity'),
    makeNode('c1', 'concept'),
    makeNode('ev1', 'event'),
    makeNode('cl1', 'claim', 0.8),
  ],
  centripetalEdges: [
    makeEdge('edge-belongs', 'c1', 'e1', '属于'),
    makeEdge('edge-support', 'ev1', 'c1', '支撑'),
    makeEdge('edge-discuss', 'cl1', 'ev1', '论述'),
  ],
  lateralEdges: [
    makeEdge('edge-cause', 'e1', 'cl1', '导致'),
    makeEdge('edge-oppose', 'c1', 'ev1', '对立'),
  ],
};

const BASE_LAYOUT = makeLayout(['e1', 'c1', 'ev1', 'cl1']);

// ── toRFNodes ─────────────────────────────────────────────────────────────────

describe('toRFNodes', () => {
  it('输出节点数量与输入一致', () => {
    const nodes = toRFNodes(BASE_GRAPH, BASE_LAYOUT);
    expect(nodes).toHaveLength(4);
  });

  it('每个节点 type 字段与 BookKgNodeType 对应', () => {
    const nodes = toRFNodes(BASE_GRAPH, BASE_LAYOUT);
    const types = Object.fromEntries(nodes.map(n => [n.id, n.type]));
    expect(types['e1']).toBe('entity');
    expect(types['c1']).toBe('concept');
    expect(types['ev1']).toBe('event');
    expect(types['cl1']).toBe('claim');
  });

  it('节点 position 从 layout 正确读取', () => {
    const nodes = toRFNodes(BASE_GRAPH, BASE_LAYOUT);
    const c1 = nodes.find(n => n.id === 'c1')!;
    expect(c1.position.x).toBe(200);
    expect(c1.position.y).toBe(0);
  });

  it('节点 data.label 为 node.name', () => {
    const nodes = toRFNodes(BASE_GRAPH, BASE_LAYOUT);
    const cl1 = nodes.find(n => n.id === 'cl1')!;
    expect(cl1.data.label).toBe('节点-cl1');
  });

  it('claim 节点 data.argumentStrength 正确透传', () => {
    const nodes = toRFNodes(BASE_GRAPH, BASE_LAYOUT);
    const cl1 = nodes.find(n => n.id === 'cl1')!;
    expect(cl1.data.argumentStrength).toBeCloseTo(0.8);
  });

  it('layout 中不存在的节点被过滤掉', () => {
    const partialLayout: LayoutResult = {
      nodes: [{ id: 'e1', x: 0, y: 0, width: 100, height: 40 }], // 只有 e1
      edges: [],
    };
    const nodes = toRFNodes(BASE_GRAPH, partialLayout);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].id).toBe('e1');
  });
});

// ── NODE_COLORS 规范验证 ──────────────────────────────────────────────────────

describe('NODE_COLORS 规范', () => {
  it('四类节点均有 bg / border / text 颜色', () => {
    const types = ['entity', 'concept', 'event', 'claim'] as const;
    for (const t of types) {
      expect(NODE_COLORS[t].bg).toBeTruthy();
      expect(NODE_COLORS[t].border).toBeTruthy();
      expect(NODE_COLORS[t].text).toBeTruthy();
    }
  });

  it('各节点类型颜色互不相同（border 颜色）', () => {
    const borders = ['entity', 'concept', 'event', 'claim'].map(t => NODE_COLORS[t as keyof typeof NODE_COLORS].border);
    const unique = new Set(borders);
    expect(unique.size).toBe(4);
  });
});

// ── toRFEdges ─────────────────────────────────────────────────────────────────

describe('toRFEdges', () => {
  it('总边数 = 向心边 + 横向边', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    expect(edges).toHaveLength(5);
  });

  it('向心边 type = centripetalEdge', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const centripetal = edges.filter(e => e.type === 'centripetalEdge');
    expect(centripetal).toHaveLength(3);
  });

  it('横向边 type = lateralEdge', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const lateral = edges.filter(e => e.type === 'lateralEdge');
    expect(lateral).toHaveLength(2);
  });

  it('向心边默认 opacity = 1', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const centripetal = edges.filter(e => e.type === 'centripetalEdge');
    for (const e of centripetal) {
      expect((e.style as any)?.opacity).toBe(1);
    }
  });

  it('横向边默认 opacity = 0（无 hover）', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const lateral = edges.filter(e => e.type === 'lateralEdge');
    for (const e of lateral) {
      expect((e.style as any)?.opacity).toBe(0);
    }
  });

  it('hover e1 时，与 e1 相关的横向边 opacity = 1', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, 'e1');
    // edge-cause: source=e1 → 应可见
    const causEdge = edges.find(e => e.id === 'edge-cause')!;
    expect((causEdge.style as any)?.opacity).toBe(1);
    // edge-oppose: source=c1, target=ev1 → 与 e1 无关，应不可见
    const oppEdge = edges.find(e => e.id === 'edge-oppose')!;
    expect((oppEdge.style as any)?.opacity).toBe(0);
  });

  it('支撑关系 stroke 为绿色系', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const supportEdge = edges.find(e => e.id === 'edge-support')!;
    expect((supportEdge.style as any)?.stroke).toBe(EDGE_STYLES['支撑'].stroke);
  });

  it('论述关系 strokeDasharray 为虚线', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const discussEdge = edges.find(e => e.id === 'edge-discuss')!;
    expect((discussEdge.style as any)?.strokeDasharray).toBeTruthy();
  });

  it('属于关系 strokeDasharray 为 undefined（实线）', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const belongsEdge = edges.find(e => e.id === 'edge-belongs')!;
    expect((belongsEdge.style as any)?.strokeDasharray).toBeUndefined();
  });

  it('两端节点不在 graphData.nodes 中的边被过滤', () => {
    const graphWithGhost: GraphData = {
      ...BASE_GRAPH,
      lateralEdges: [
        makeEdge('ghost-edge', 'ghost-node', 'e1', '导致'),
        ...BASE_GRAPH.lateralEdges,
      ],
    };
    const edges = toRFEdges(graphWithGhost, BASE_LAYOUT, null);
    expect(edges.find(e => e.id === 'ghost-edge')).toBeUndefined();
  });

  it('横向边 data.isLateral = true', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const lateral = edges.filter(e => e.type === 'lateralEdge');
    for (const e of lateral) {
      expect(e.data?.isLateral).toBe(true);
    }
  });

  it('向心边 data.isLateral = false', () => {
    const edges = toRFEdges(BASE_GRAPH, BASE_LAYOUT, null);
    const centripetal = edges.filter(e => e.type === 'centripetalEdge');
    for (const e of centripetal) {
      expect(e.data?.isLateral).toBe(false);
    }
  });
});

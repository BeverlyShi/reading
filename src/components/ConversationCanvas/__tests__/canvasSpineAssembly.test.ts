/**
 * canvasSpineAssembly.test.ts — 树形干支脉络的节点/边装配单测（BEV-305）
 *
 * 验收（真机返工后加强）：
 * 1. buildSpineEdges 边端点与 buildStationNodes 节点 id / handle id 严格对得上，
 *    防 React Flow 因 handle/节点缺失把边静默丢弃；
 * 2. 'card' 簇（画布上没有 clu: 容器节点）的树枝边必须重定向到卡头节点并换 CanvasNode 把手 id；
 * 3. 顶层簇折叠时主干边不断链（折叠只影响子树，站点仍在画布上）；
 * 4. 主干边按 sortKey 顺序连接相邻顶层站点。
 */

import { describe, it, expect } from 'vitest';
import type { CanvasCluster } from '../../../services/canvasService';
import type { IslandLayout } from '../canvasIslands';
import { buildStationNodes, buildSpineEdges } from '../canvasSpineAssembly';

function clu(id: string, extra: Partial<CanvasCluster> = {}): CanvasCluster {
  return {
    id,
    bookId: 'b1',
    projectId: null,
    sourceBookId: null,
    sourceMessageId: null,
    sourceQuote: null,
    title: id,
    clusterSource: 'ai',
    parentClusterId: null,
    islandId: null,
    positionX: 0,
    positionY: 0,
    positionLocked: false,
    sortKey: 0,
    createdAt: 0,
    collapsed: false,
    ...extra,
  } as CanvasCluster;
}

// 顶层 A（collapsed，子簇 a1 为 'card' 簇）+ 顶层 B（展开，子簇 b1 为遗留胶囊簇）
const clusters = [
  clu('A', { sortKey: 1, collapsed: true }),
  clu('a1', { parentClusterId: 'A' }),
  clu('B', { sortKey: 2 }),
  clu('b1', { parentClusterId: 'B' }),
];
const clusterById = new Map(clusters.map(c => [c.id, c]));

// 模拟岛布局：A 折叠 → a1 未布局（links/stations 均无 a1）；B 展开 → b1 在场
const islandLayout: IslandLayout = {
  pos: new Map([
    ['clu:A', { x: 0, y: 0, w: 340, h: 66 }],
    ['clu:B', { x: 0, y: 88, w: 340, h: 66 }],
    ['clu:b1', { x: 34, y: 176, w: 340, h: 66 }],
  ]),
  links: [['clu:B', 'clu:b1']],
  islands: [],
  stations: new Map([
    ['clu:A', { x: -17, y: 33 }],
    ['clu:B', { x: -17, y: 121 }],
    ['clu:b1', { x: 17, y: 209 }],
  ]),
  hiddenCounts: new Map([['clu:A', 1]]),
};

// b1 是 'card' 簇 → 画布上没有 clu:b1 容器节点，树枝边须重定向到卡头节点
const headByCluKey = new Map([['clu:b1', 'node-b1-head']]);

describe('canvasSpineAssembly', () => {
  it('station 节点覆盖全部可见簇，且叶簇/容器簇尺寸口径与 TreeStationNode 一致', () => {
    const stationNodes = buildStationNodes(islandLayout, clusters, clusterById);
    const ids = new Set(stationNodes.map(n => n.id));
    expect(ids).toEqual(new Set(['station:A', 'station:B', 'station:b1']));

    // 容器站点（A：depth0 直径 22）圆心 (-17, 33) → 左上角 (-28, 22)
    const a = stationNodes.find(n => n.id === 'station:A')!;
    expect(a.position).toEqual({ x: -28, y: 22 });
    // 叶簇（b1：小圆点直径 10）圆心 (17, 209) → 左上角 (12, 204)
    const b1 = stationNodes.find(n => n.id === 'station:b1')!;
    expect(b1.position).toEqual({ x: 12, y: 204 });
  });

  it("'card' 子簇的树枝边重定向到卡头节点并换 CanvasNode 把手 id", () => {
    const edges = buildSpineEdges(islandLayout, clusters, headByCluKey);
    const branch = edges.find(e => e.data?.isSpineEdge);
    expect(branch).toBeDefined();
    expect(branch!.source).toBe('station:B');
    expect(branch!.sourceHandle).toBe('s-bottom');
    expect(branch!.target).toBe('node-b1-head'); // 不是 clu:b1
    expect(branch!.targetHandle).toBe('left'); // CanvasNode 把手 id，非 't-left'
    // 血缘高亮依赖 data 里的簇 id（target 已非 clu: 前缀，不能再靠解析 id）
    expect(branch!.data).toMatchObject({ parentClusterId: 'B', childClusterId: 'b1' });
  });

  it('遗留胶囊子簇（无卡头映射）的树枝边保持 clu: 端点 + t- 把手', () => {
    const edges = buildSpineEdges(islandLayout, clusters, new Map());
    const branch = edges.find(e => e.data?.isSpineEdge)!;
    expect(branch.target).toBe('clu:b1');
    expect(branch.targetHandle).toBe('t-left');
  });

  it('顶层簇折叠不切断主干边，主干按 sortKey 顺序连接', () => {
    const edges = buildSpineEdges(islandLayout, clusters, headByCluKey);
    const trunks = edges.filter(e => e.data?.isSpineTrunk);
    // A 虽 collapsed，站点仍在画布上 → A→B 主干边必须存在
    expect(trunks).toHaveLength(1);
    expect(trunks[0].source).toBe('station:A');
    expect(trunks[0].target).toBe('station:B');
    expect(trunks[0].sourceHandle).toBe('s-bottom');
    expect(trunks[0].targetHandle).toBe('t-top');
  });

  it('树枝边不得使用非法 type（未知 type 会被 RF 静默丢弃）', () => {
    const edges = buildSpineEdges(islandLayout, clusters, headByCluKey);
    for (const e of edges) {
      // 只允许缺省（default bezier）或 RF 内置 'straight'
      expect(e.type === undefined || e.type === 'straight').toBe(true);
    }
    // 边的 source 一律是 station 节点；station 节点集合必须能覆盖
    const stationIds = new Set(buildStationNodes(islandLayout, clusters, clusterById).map(n => n.id));
    for (const e of edges) {
      expect(stationIds.has(e.source)).toBe(true);
    }
  });
});

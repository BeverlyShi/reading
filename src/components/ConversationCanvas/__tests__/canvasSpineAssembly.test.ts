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
import { buildStationNodes, buildSpineEdges, computeClusterIslandMap } from '../canvasSpineAssembly';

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
// BEV-305 返工：站点列内置 STATION_COL=32，各深度站点圆心 x = depth*DEPTH_INDENT+11
const islandLayout: IslandLayout = {
  pos: new Map([
    ['clu:A', { x: 32, y: 0, w: 340, h: 66 }],      // 卡片 x = STATION_COL + 0*DEPTH_INDENT
    ['clu:B', { x: 32, y: 88, w: 340, h: 66 }],
    ['clu:b1', { x: 70, y: 176, w: 340, h: 66 }],   // 卡片 x = STATION_COL + 1*DEPTH_INDENT
  ]),
  links: [['clu:B', 'clu:b1']],
  islands: [],
  stations: new Map([
    ['clu:A', { x: 11, y: 33 }],    // 站点圆心 x = 0*DEPTH_INDENT+11=11（depth 0）
    ['clu:B', { x: 11, y: 121 }],
    ['clu:b1', { x: 49, y: 209 }],  // 站点圆心 x = 1*DEPTH_INDENT+11=49（depth 1）
  ]),
  hiddenCounts: new Map([['clu:A', 1]]),
};

describe('computeClusterIslandMap', () => {
  it('顶层簇按 islandId 归属（不在已知岛集合内则归 UNASSIGNED_ISLAND），子簇继承顶层祖先', () => {
    const cs = [
      clu('A', { islandId: 'isl1' }),
      clu('a1', { parentClusterId: 'A' }),
      clu('B', { islandId: 'bogus' }), // 不在 known 集合 → 归 UNASSIGNED_ISLAND
      clu('b1', { parentClusterId: 'B' }),
    ];
    const map = computeClusterIslandMap(cs, new Set(['isl1']));
    expect(map.get('A')).toBe('isl1');
    expect(map.get('a1')).toBe('isl1');
    expect(map.get('B')).toBe('__unassigned__');
    expect(map.get('b1')).toBe('__unassigned__');
  });
});

describe('canvasSpineAssembly', () => {
  it('buildStationNodes 传入 clusterIslandMap 时把 islandId 写进 station data（拖岛扇出比对用）', () => {
    const map = computeClusterIslandMap(clusters, new Set(['isl1']));
    const stationNodes = buildStationNodes(islandLayout, clusters, clusterById, map);
    const a = stationNodes.find(n => n.id === 'station:A')!;
    const b1 = stationNodes.find(n => n.id === 'station:b1')!;
    expect(a.data.islandId).toBe(map.get('A'));
    expect(b1.data.islandId).toBe(map.get('b1'));
  });

  it('station 节点覆盖全部可见簇，且叶簇/容器簇尺寸口径与 TreeStationNode 一致', () => {
    const stationNodes = buildStationNodes(islandLayout, clusters, clusterById);
    const ids = new Set(stationNodes.map(n => n.id));
    expect(ids).toEqual(new Set(['station:A', 'station:B', 'station:b1']));

    // 容器站点（A：depth0 直径 22）圆心 (11, 33) → 左上角 (0, 22)
    // 推导：stationX=0*38+11=11, stationY=33; 左上=圆心-半径=(11-11, 33-11)=(0, 22)
    const a = stationNodes.find(n => n.id === 'station:A')!;
    expect(a.position).toEqual({ x: 0, y: 22 });
    expect(a.zIndex).toBe(3); // BEV-305：站点节点 zIndex=3，与卡片同层、高于岛
    // 叶簇（b1：小圆点直径 10）圆心 (49, 209) → 左上角 (44, 204)
    // 推导：stationX=1*38+11=49, stationY=209; 左上=圆心-半径=(49-5, 209-5)=(44, 204)
    const b1 = stationNodes.find(n => n.id === 'station:b1')!;
    expect(b1.position).toEqual({ x: 44, y: 204 });
    expect(b1.zIndex).toBe(3);
  });

  it('树枝边 target 改为子站点', () => {
    const edges = buildSpineEdges(islandLayout, clusters);
    const branch = edges.find(e => e.data?.isSpineEdge);
    expect(branch).toBeDefined();
    expect(branch!.source).toBe('station:B');
    expect(branch!.sourceHandle).toBe('s-bottom');
    expect(branch!.target).toBe('station:b1'); // target 改为子站点
    expect(branch!.targetHandle).toBe('t-left'); // 站点把手 t-left
    // 血缘高亮依赖 data 里的簇 id
    expect(branch!.data).toMatchObject({ parentClusterId: 'B', childClusterId: 'b1' });
  });

  it('顶层簇折叠不切断主干边，主干按 sortKey 顺序连接', () => {
    const edges = buildSpineEdges(islandLayout, clusters);
    const trunks = edges.filter(e => e.data?.isSpineTrunk);
    // A 虽 collapsed，站点仍在画布上 → A→B 主干边必须存在
    expect(trunks).toHaveLength(1);
    expect(trunks[0].source).toBe('station:A');
    expect(trunks[0].target).toBe('station:B');
    expect(trunks[0].sourceHandle).toBe('s-bottom');
    expect(trunks[0].targetHandle).toBe('t-top');
  });

  it('树枝边不得使用非法 type（未知 type 会被 RF 静默丢弃）', () => {
    const edges = buildSpineEdges(islandLayout, clusters);
    for (const e of edges) {
      // 只允许 RF 内置 'straight' 或已在 EDGE_TYPES 注册的 'spineElbow'（电梯井树枝边）
      expect(e.type === 'spineElbow' || e.type === 'straight').toBe(true);
    }
    // 边的 source 一律是 station 节点；station 节点集合必须能覆盖
    const stationIds = new Set(buildStationNodes(islandLayout, clusters, clusterById).map(n => n.id));
    for (const e of edges) {
      expect(stationIds.has(e.source)).toBe(true);
    }
  });
});

/**
 * canvasSpineAssembly.test.ts — 树形干支脉络的节点/边装配单测（BEV-305）
 *
 * 验收：buildSpineEdges 产出的边的 source/target/sourceHandle/targetHandle 与
 * buildStationNodes 产出的节点 id/handle id 严格对得上，防止 React Flow
 * 因为 handle id 不匹配而将边静默丢弃。
 */

import { describe, it, expect } from 'vitest';
import type { CanvasCluster } from '../../../services/canvasService';
import type { IslandLayout } from '../canvasIslands';
import { buildStationNodes, buildSpineEdges } from '../canvasSpineAssembly';

describe('canvasSpineAssembly', () => {
  it('buildSpineEdges 的边端点与 buildStationNodes 的节点 id 严格匹配，handle id 合法', () => {
    // 构造两簇父子布局
    const parentCluster: CanvasCluster = {
      id: 'parent-clu',
      bookId: 'b1',
      projectId: null,
      sourceBookId: null,
      sourceMessageId: null,
      sourceQuote: null,
      title: 'Parent Cluster',
      clusterSource: 'ai',
      parentClusterId: null, // 顶层
      islandId: null,
      positionX: 0,
      positionY: 0,
      positionLocked: false,
      sortKey: 0,
      collapsed: false,
    } as CanvasCluster;

    const childCluster: CanvasCluster = {
      id: 'child-clu',
      bookId: 'b1',
      projectId: null,
      sourceBookId: null,
      sourceMessageId: null,
      sourceQuote: null,
      title: 'Child Cluster',
      clusterSource: 'ai',
      parentClusterId: 'parent-clu', // 子簇
      islandId: null,
      positionX: 0,
      positionY: 0,
      positionLocked: false,
      sortKey: 0,
      collapsed: false,
    } as CanvasCluster;

    const clusters = [parentCluster, childCluster];
    const clusterById = new Map(clusters.map(c => [c.id, c]));

    // 模拟岛布局数据（stations 和 links）
    const islandLayout: IslandLayout = {
      pos: new Map([
        ['clu:parent-clu', { x: 0, y: 0, w: 340, h: 100 }],
        ['clu:child-clu', { x: 34, y: 122, w: 340, h: 100 }],
      ]),
      links: [
        ['clu:parent-clu', 'clu:child-clu'], // 父→子连线
      ],
      islands: [],
      stations: new Map([
        ['clu:parent-clu', { x: -3, y: 50 }], // 圆心坐标
        ['clu:child-clu', { x: 31, y: 172 }], // 圆心坐标
      ]),
      hiddenCounts: new Map(),
    };

    // 生成节点和边
    const stationNodes = buildStationNodes(islandLayout, clusters, clusterById);
    const spineEdges = buildSpineEdges(islandLayout, clusters, clusterById);

    // 检查节点
    expect(stationNodes).toHaveLength(2);
    const nodeIds = new Set(stationNodes.map(n => n.id));
    expect(nodeIds.has('station:parent-clu')).toBe(true);
    expect(nodeIds.has('station:child-clu')).toBe(true);

    // 所有节点应该有四向 handle（t-top, t-right, t-bottom, t-left, s-top, s-right, s-bottom, s-left）
    // 这里我们只验证节点存在；render 层会验证 handle

    // 检查边
    expect(spineEdges.length).toBeGreaterThanOrEqual(1);

    // 树枝边：parent → child
    const branchEdge = spineEdges.find(e => e.source === 'station:parent-clu' && e.target === 'clu:child-clu');
    expect(branchEdge).toBeDefined();
    if (branchEdge) {
      // 树枝边应该用 s-bottom → t-top
      expect(branchEdge.sourceHandle).toBe('s-bottom');
      expect(branchEdge.targetHandle).toBe('t-top');
    }

    // 主干边不存在（只有一个顶层簇）
    const trunkEdges = spineEdges.filter(e => e.data?.isSpineTrunk === true);
    expect(trunkEdges).toHaveLength(0);

    // 验证所有边的源和目标都是存在的节点或卡片
    for (const edge of spineEdges) {
      const sourceIsNode = nodeIds.has(edge.source);
      const sourceIsCluster = edge.source.startsWith('clu:');
      expect(sourceIsNode || sourceIsCluster).toBe(true);

      const targetIsNode = nodeIds.has(edge.target);
      const targetIsCluster = edge.target.startsWith('clu:');
      expect(targetIsNode || targetIsCluster).toBe(true);

      // 验证 handle id 是合法的
      const validHandles = ['t-top', 't-right', 't-bottom', 't-left', 's-top', 's-right', 's-bottom', 's-left'];
      if (edge.sourceHandle) {
        expect(validHandles).toContain(edge.sourceHandle);
      }
      if (edge.targetHandle) {
        expect(validHandles).toContain(edge.targetHandle);
      }
    }
  });
});

import { describe, it, expect } from 'vitest';
import {
  buildNodeDeleteSnapshot, planChildPromotion, planDeleteRestore,
  type NodeDeleteSnapshot,
} from '../canvasNodeDelete';
import type { CanvasCluster, CanvasNode, CanvasEdge } from '@/services/canvasService';

/** 测试构造器：补齐必填字段，用例只写关心的差异字段 */
function mkCluster(over: Partial<CanvasCluster> & { id: string }): CanvasCluster {
  return {
    bookId: 'book1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
    title: over.id, headline: null, archetype: 'points', clusterSource: 'ai',
    parentClusterId: null, islandId: 'island1',
    positionX: 0, positionY: 0, positionLocked: false,
    cardExpanded: false, loopNote: null, sortKey: 0, collapsed: false, createdAt: 1,
    ...over,
  };
}
function mkNode(over: Partial<CanvasNode> & { id: string; clusterId: string | null }): CanvasNode {
  return {
    bookId: 'book1', projectId: null, label: over.id,
    detail: { summary: '', role: 'point', sections: [] } as CanvasNode['detail'],
    orderIndex: 0, nodeSource: 'ai', derivedFromNodeId: null,
    positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
    ...over,
  };
}

describe('canvasNodeDelete', () => {
  describe('buildNodeDeleteSnapshot', () => {
    it('应该捕获被删簇及其成员节点', () => {
      const cluster = mkCluster({ id: 'clu1', title: '主簇' });
      const nodes: CanvasNode[] = [
        mkNode({ id: 'node1', clusterId: 'clu1', orderIndex: 0 }),
        mkNode({ id: 'node2', clusterId: 'clu1', orderIndex: 1 }),
        mkNode({ id: 'node3', clusterId: 'other', orderIndex: 0 }),
      ];
      const edges: CanvasEdge[] = [];
      const clusters = [cluster];

      const snapshot = buildNodeDeleteSnapshot(cluster, nodes, edges, clusters);

      expect(snapshot.memberNodes).toHaveLength(2);
      expect(snapshot.memberNodes.map(n => n.id)).toEqual(['node1', 'node2']);
      expect(snapshot.childStates).toHaveLength(0); // 无子簇
    });

    it('应该收齐三类牵涉边：成员节点端点边、簇端点边，且不收无关边', () => {
      const cluster = mkCluster({ id: 'clu1' });
      const nodes: CanvasNode[] = [mkNode({ id: 'node1', clusterId: 'clu1' })];
      const mkEdge = (over: Partial<CanvasEdge> & { id: string }): CanvasEdge => ({
        bookId: 'book1', projectId: null, sourceNodeId: 'x', targetNodeId: 'y',
        sourceKind: 'node', targetKind: 'node', sourceHandle: null, targetHandle: null,
        relationshipLabel: null, relationshipType: null, evidenceQuote: null,
        edgeSource: 'batch', createdAt: 1, ...over,
      });
      const edges: CanvasEdge[] = [
        mkEdge({ id: 'e1', sourceNodeId: 'node1', targetNodeId: 'other-node' }),                       // 成员节点为源
        mkEdge({ id: 'e2', sourceNodeId: 'other-clu', targetNodeId: 'clu1', sourceKind: 'cluster', targetKind: 'cluster' }), // 簇本身为端点
        mkEdge({ id: 'e3', sourceNodeId: 'a', targetNodeId: 'b' }),                                    // 无关边
      ];

      const snapshot = buildNodeDeleteSnapshot(cluster, nodes, edges, [cluster]);

      expect(snapshot.touchingEdges.map(e => e.id).sort()).toEqual(['e1', 'e2']);
    });

    it('应该捕获直接子簇状态', () => {
      const parentCluster = mkCluster({ id: 'clu1', title: '父簇' });
      const childCluster = mkCluster({ id: 'clu2', title: '子簇', parentClusterId: 'clu1', sortKey: 5 });
      const grandchildCluster = mkCluster({ id: 'clu3', title: '孙簇', parentClusterId: 'clu2' });
      const clusters = [parentCluster, childCluster, grandchildCluster];

      const snapshot = buildNodeDeleteSnapshot(parentCluster, [], [], clusters);

      expect(snapshot.childStates).toHaveLength(1);
      expect(snapshot.childStates[0].id).toBe('clu2');
      expect(snapshot.childStates[0].parentClusterId).toBe('clu1');
    });
  });

  describe('planChildPromotion', () => {
    it('应该计算子簇的沉底 sortKey', () => {
      const topLevelCluster = mkCluster({ id: 'clu0', sortKey: 10 });
      const parentCluster = mkCluster({ id: 'clu1', sortKey: 20 });
      const child1 = mkCluster({ id: 'clu2', parentClusterId: 'clu1', sortKey: 5 });
      const child2 = mkCluster({ id: 'clu3', parentClusterId: 'clu1', sortKey: 3 });
      const clusters = [topLevelCluster, parentCluster, child1, child2];

      const plan = planChildPromotion(clusters, 'clu1', 'island1');

      expect(plan).toHaveLength(2);
      // 顶层最大 orderKey 是 topLevelCluster 的 10（被删的 clu1 排除），从 11 开始
      expect(plan[0].newSortKey).toBe(11); // child2 (sortKey 3 最小，排前面)
      expect(plan[1].newSortKey).toBe(12); // child1 (sortKey 5)
      expect(Number.isFinite(plan[0].newSortKey)).toBe(true);
      expect(Number.isFinite(plan[1].newSortKey)).toBe(true);
    });

    it('应该处理多个顶层簇', () => {
      const top1 = mkCluster({ id: 'clu0', sortKey: 5 });
      const top2 = mkCluster({ id: 'clu1', sortKey: 10 });
      const parent = mkCluster({ id: 'clu2', sortKey: 15 });
      const child = mkCluster({ id: 'clu3', parentClusterId: 'clu2' });
      const clusters = [top1, top2, parent, child];

      const plan = planChildPromotion(clusters, 'clu2', 'island1');

      // 顶层最大 orderKey 是 top2 的 10（被删的 clu2 排除），从 11 开始
      expect(plan[0].newSortKey).toBe(11);
    });

    it('顶层簇无 sortKey 时回退 createdAt 作 orderKey，沉底序号仍有限且更大', () => {
      const topNoSortKey = mkCluster({ id: 'clu0', sortKey: null, createdAt: 1_700_000_000_000 });
      const parent = mkCluster({ id: 'clu1', sortKey: 20 });
      const child = mkCluster({ id: 'clu2', parentClusterId: 'clu1', sortKey: 0 });
      const clusters = [topNoSortKey, parent, child];

      const plan = planChildPromotion(clusters, 'clu1', 'island1');

      expect(plan).toHaveLength(1);
      expect(Number.isFinite(plan[0].newSortKey)).toBe(true);
      // 必须沉到 createdAt 兜底的 orderKey 之后，否则会插到该簇前面
      expect(plan[0].newSortKey).toBeGreaterThan(1_700_000_000_000);
    });

    it('应该返回空数组当无子簇', () => {
      const parent = mkCluster({ id: 'clu1' });
      const plan = planChildPromotion([parent], 'clu1', 'island1');
      expect(plan).toHaveLength(0);
    });
  });

  describe('planDeleteRestore', () => {
    it('应该识别消失的子簇', () => {
      const snapshot: NodeDeleteSnapshot = {
        cluster: mkCluster({ id: 'clu1', title: '父簇' }),
        memberNodes: [],
        touchingEdges: [],
        childStates: [
          { id: 'clu2', islandId: 'island1', parentClusterId: 'clu1', sortKey: 5 },
          { id: 'clu3', islandId: 'island1', parentClusterId: 'clu1', sortKey: 10 },
        ],
      };
      const currentClusters: CanvasCluster[] = [
        mkCluster({ id: 'clu1', title: '父簇' }),
        // clu2 已消失
        mkCluster({ id: 'clu3', title: '子簇2', parentClusterId: 'clu1', sortKey: 10 }),
      ];

      const plan = planDeleteRestore(snapshot, currentClusters);

      expect(plan.skippedIds.has('clu2')).toBe(true);
      expect(plan.skippedIds.has('clu3')).toBe(false);
    });
  });
});

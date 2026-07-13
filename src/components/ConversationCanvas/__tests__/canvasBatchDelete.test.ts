/**
 * canvasBatchDelete.test.ts — 框选批量删除快照收集单测
 */

import { describe, it, expect } from 'vitest';
import type { CanvasCluster, CanvasEdge, CanvasIsland, CanvasNode } from '@/services/canvasService';
import { collectBatchDeleteSnapshot } from '../canvasBatchDelete';

describe('canvasBatchDelete', () => {
  describe('collectBatchDeleteSnapshot', () => {
    it('单岛无子簇', () => {
      const island1: CanvasIsland = {
        id: 'isle1', bookId: 'book1', projectId: null, title: '岛1',
        titleLocked: false, positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
      };
      const cluster1: CanvasCluster = {
        id: 'cls1', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '簇1', clusterSource: 'ai',
        parentClusterId: null, islandId: 'isle1',
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 2,
      };
      const node1: CanvasNode = {
        id: 'node1', bookId: 'book1', projectId: null, clusterId: 'cls1',
        label: '卡1', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 3,
      };

      const snapshot = collectBatchDeleteSnapshot(['isle1'], {
        islands: [island1],
        clusters: [cluster1],
        nodes: [node1],
        edges: [],
      });

      expect(snapshot.islands).toHaveLength(1);
      expect(snapshot.islands[0].id).toBe('isle1');
      expect(snapshot.clusters).toHaveLength(1);
      expect(snapshot.clusters[0].id).toBe('cls1');
      expect(snapshot.nodes).toHaveLength(1);
      expect(snapshot.nodes[0].id).toBe('node1');
      expect(snapshot.topLevelClusterIds).toEqual(['cls1']);
    });

    it('多岛混合删除', () => {
      const island1: CanvasIsland = {
        id: 'isle1', bookId: 'book1', projectId: null, title: '岛1',
        titleLocked: false, positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
      };
      const island2: CanvasIsland = {
        id: 'isle2', bookId: 'book1', projectId: null, title: '岛2',
        titleLocked: false, positionX: 100, positionY: 100, positionLocked: false, createdAt: 1,
      };
      const cluster1: CanvasCluster = {
        id: 'cls1', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '簇1', clusterSource: 'ai',
        parentClusterId: null, islandId: 'isle1',
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 2,
      };
      const cluster2: CanvasCluster = {
        id: 'cls2', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '簇2', clusterSource: 'ai',
        parentClusterId: null, islandId: 'isle2',
        positionX: 110, positionY: 120, positionLocked: false, createdAt: 2,
      };
      const node1: CanvasNode = {
        id: 'node1', bookId: 'book1', projectId: null, clusterId: 'cls1',
        label: '卡1', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 3,
      };
      const node2: CanvasNode = {
        id: 'node2', bookId: 'book1', projectId: null, clusterId: 'cls2',
        label: '卡2', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 110, positionY: 120, positionLocked: false, createdAt: 3,
      };

      const snapshot = collectBatchDeleteSnapshot(['isle1', 'isle2'], {
        islands: [island1, island2],
        clusters: [cluster1, cluster2],
        nodes: [node1, node2],
        edges: [],
      });

      expect(snapshot.islands).toHaveLength(2);
      expect(snapshot.clusters).toHaveLength(2);
      expect(snapshot.nodes).toHaveLength(2);
    });

    it('带子簇树的岛（子簇无 islandId，靠 parent 链收集）', () => {
      const island1: CanvasIsland = {
        id: 'isle1', bookId: 'book1', projectId: null, title: '岛1',
        titleLocked: false, positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
      };
      // 顶层簇
      const clusterTop: CanvasCluster = {
        id: 'cls_top', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '顶簇', clusterSource: 'ai',
        parentClusterId: null, islandId: 'isle1', sortKey: 0,
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 2,
      };
      // 子簇（无 islandId）
      const clusterChild: CanvasCluster = {
        id: 'cls_child', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '子簇', clusterSource: 'ai',
        parentClusterId: 'cls_top', islandId: null, sortKey: 0,
        positionX: 20, positionY: 30, positionLocked: false, createdAt: 3,
      };
      const node1: CanvasNode = {
        id: 'node1', bookId: 'book1', projectId: null, clusterId: 'cls_top',
        label: '卡1', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 4,
      };
      const node2: CanvasNode = {
        id: 'node2', bookId: 'book1', projectId: null, clusterId: 'cls_child',
        label: '卡2', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 20, positionY: 30, positionLocked: false, createdAt: 4,
      };

      const snapshot = collectBatchDeleteSnapshot(['isle1'], {
        islands: [island1],
        clusters: [clusterTop, clusterChild],
        nodes: [node1, node2],
        edges: [],
      });

      expect(snapshot.clusters).toHaveLength(2);
      // 父簇优先于子簇
      expect(snapshot.clusters[0].id).toBe('cls_top');
      expect(snapshot.clusters[1].id).toBe('cls_child');
      expect(snapshot.nodes).toHaveLength(2);
    });

    it('跨界边收集与去重', () => {
      const island1: CanvasIsland = {
        id: 'isle1', bookId: 'book1', projectId: null, title: '岛1',
        titleLocked: false, positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
      };
      const cluster1: CanvasCluster = {
        id: 'cls1', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '簇1', clusterSource: 'ai',
        parentClusterId: null, islandId: 'isle1',
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 2,
      };
      const cluster2: CanvasCluster = {
        id: 'cls2', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '簇2', clusterSource: 'ai',
        parentClusterId: null, islandId: null, // 不在删除岛中
        positionX: 100, positionY: 100, positionLocked: false, createdAt: 2,
      };
      const node1: CanvasNode = {
        id: 'node1', bookId: 'book1', projectId: null, clusterId: 'cls1',
        label: '卡1', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 3,
      };
      const node2: CanvasNode = {
        id: 'node2', bookId: 'book1', projectId: null, clusterId: 'cls2',
        label: '卡2', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 100, positionY: 100, positionLocked: false, createdAt: 3,
      };
      // 跨界边：从 node1（删除）到 node2（保留）
      const edgeCross: CanvasEdge = {
        id: 'edge1', bookId: 'book1', projectId: null,
        sourceNodeId: 'node1', targetNodeId: 'node2',
        sourceKind: 'node', targetKind: 'node',
        sourceHandle: null, targetHandle: null,
        relationshipLabel: null, relationshipType: null,
        evidenceQuote: null, edgeSource: 'user', createdAt: 5,
      };

      const snapshot = collectBatchDeleteSnapshot(['isle1'], {
        islands: [island1],
        clusters: [cluster1, cluster2],
        nodes: [node1, node2],
        edges: [edgeCross],
      });

      expect(snapshot.edges).toHaveLength(1);
      expect(snapshot.edges[0].id).toBe('edge1');
    });

    it('空簇岛（0 卡）', () => {
      const island1: CanvasIsland = {
        id: 'isle1', bookId: 'book1', projectId: null, title: '岛1',
        titleLocked: false, positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
      };
      const clusterEmpty: CanvasCluster = {
        id: 'cls_empty', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '空簇', clusterSource: 'ai',
        parentClusterId: null, islandId: 'isle1',
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 2,
      };

      const snapshot = collectBatchDeleteSnapshot(['isle1'], {
        islands: [island1],
        clusters: [clusterEmpty],
        nodes: [],
        edges: [],
      });

      expect(snapshot.islands).toHaveLength(1);
      expect(snapshot.clusters).toHaveLength(1);
      expect(snapshot.nodes).toHaveLength(0);
    });

    it('边去重（同 id 出现多次）', () => {
      const island1: CanvasIsland = {
        id: 'isle1', bookId: 'book1', projectId: null, title: '岛1',
        titleLocked: false, positionX: 0, positionY: 0, positionLocked: false, createdAt: 1,
      };
      const cluster1: CanvasCluster = {
        id: 'cls1', bookId: 'book1', projectId: null, sourceBookId: null,
        sourceMessageId: null, sourceQuote: null, title: '簇1', clusterSource: 'ai',
        parentClusterId: null, islandId: 'isle1',
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 2,
      };
      const node1: CanvasNode = {
        id: 'node1', bookId: 'book1', projectId: null, clusterId: 'cls1',
        label: '卡1', detail: null, nodeSource: 'ai', derivedFromNodeId: null,
        positionX: 10, positionY: 20, positionLocked: false, createdAt: 3,
      };
      // 重复边 id（不应该发生，但要容错）
      const edge1: CanvasEdge = {
        id: 'edge1', bookId: 'book1', projectId: null,
        sourceNodeId: 'node1', targetNodeId: 'x',
        sourceKind: 'node', targetKind: 'node',
        sourceHandle: null, targetHandle: null,
        relationshipLabel: null, relationshipType: null,
        evidenceQuote: null, edgeSource: 'user', createdAt: 5,
      };

      const snapshot = collectBatchDeleteSnapshot(['isle1'], {
        islands: [island1],
        clusters: [cluster1],
        nodes: [node1],
        edges: [edge1, edge1],
      });

      expect(snapshot.edges).toHaveLength(1);
    });
  });
});

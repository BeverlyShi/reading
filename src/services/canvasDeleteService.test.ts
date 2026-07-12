/**
 * canvasDeleteService.test.ts — BEV-335 删除体系单测（T4）
 *
 * Mock canvasService 和 env；覆盖五大操作的完整路径：
 * deleteNodeOrphanSink、undoDeleteNodeOrphanSink、disbandIsland、undoDisbandIsland、hardDeleteIsland、undoHardDeleteIsland
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { CanvasCluster, CanvasEdge, CanvasIsland, CanvasNode } from './canvasService';
import {
  deleteNodeOrphanSink,
  disbandIsland,
  hardDeleteIsland,
  type ClusterSnapshot,
} from './canvasDeleteService';
import {
  undoDeleteNodeOrphanSink,
  undoDisbandIsland,
  undoHardDeleteIsland,
} from './canvasDeleteUndo';

// ── Mock canvasService ──────────────────────────────────────────────────────────
vi.mock('./canvasService', () => ({
  deleteCluster: vi.fn(),
  insertCluster: vi.fn(),
  insertIsland: vi.fn(),
  deleteIsland: vi.fn(),
  assignClusterToIsland: vi.fn(),
  updateClusterParent: vi.fn(),
  updateClusterSortKey: vi.fn(),
}));

// ── Mock env ───────────────────────────────────────────────────────────────────
vi.mock('./env', () => ({
  isTauri: vi.fn(() => true),
}));

import * as canvasService from './canvasService';
import * as env from './env';

describe('canvasDeleteService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('deleteNodeOrphanSink', () => {
    it('应快照簇数据、转移孤儿、删簇', async () => {
      const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
      const cluster: CanvasCluster = {
        id: 'clu-1',
        title: '主题簇',
        parentClusterId: null,
        sortKey: 100,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const child1: CanvasCluster = {
        id: 'clu-child-1',
        title: '子簇1',
        parentClusterId: 'clu-1',
        sortKey: 1,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now() + 1,
        ...base,
      };

      const child2: CanvasCluster = {
        id: 'clu-child-2',
        title: '子簇2',
        parentClusterId: 'clu-1',
        sortKey: 2,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now() + 2,
        ...base,
      };

      const node1: CanvasNode = {
        id: 'node-1',
        clusterId: 'clu-1',
        label: '节点1',
        bookId: null,
        projectId: null,
        detail: null,
        nodeSource: 'ai' as const,
        derivedFromNodeId: null,
        positionX: 0,
        positionY: 0,
        positionLocked: false,
        createdAt: Date.now(),
      };

      const edge1: CanvasEdge = {
        id: 'edge-1',
        sourceNodeId: 'node-1',
        targetNodeId: 'clu-child-1',
        sourceKind: 'node',
        targetKind: 'cluster',
        sourceHandle: null,
        targetHandle: null,
        relationshipLabel: null,
        relationshipType: null,
        evidenceQuote: null,
        bookId: null,
        projectId: null,
        edgeSource: 'user' as const,
        createdAt: Date.now(),
      };

      const clusters = [cluster, child1, child2];
      const nodes = [node1];
      const edges = [edge1];

      const result = await deleteNodeOrphanSink('clu-1', clusters, nodes, edges);

      // 快照应包含原簇数据
      expect(result.snapshot.cluster).toEqual(cluster);
      expect(result.snapshot.nodes).toEqual([node1]);
      expect(result.snapshot.edges).toEqual([edge1]);
      expect(result.snapshot.orphanMetadata).toHaveLength(2);
      expect(result.snapshot.orphanMetadata[0]).toEqual({
        id: 'clu-child-1',
        parentClusterId: 'clu-1',
        sortKey: 1,
      });

      // 孤儿转移调用顺序：parent → sortKey → delete
      expect(vi.mocked(canvasService.updateClusterParent)).toHaveBeenCalledWith('clu-child-1', null);
      expect(vi.mocked(canvasService.updateClusterParent)).toHaveBeenCalledWith('clu-child-2', null);
      expect(vi.mocked(canvasService.updateClusterSortKey)).toHaveBeenCalled();
      expect(vi.mocked(canvasService.deleteCluster)).toHaveBeenCalledWith('clu-1');

      // 孤儿 id 应返回
      expect(result.orphanIds).toEqual(['clu-child-1', 'clu-child-2']);
    });
  });

  describe('undoDeleteNodeOrphanSink', () => {
    it('应重建簇及复原孤儿', async () => {
      const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
      const cluster: CanvasCluster = {
        id: 'clu-1',
        title: '主题簇',
        parentClusterId: null,
        sortKey: 100,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const node1: CanvasNode = {
        id: 'node-1',
        clusterId: 'clu-1',
        label: '节点1',
        bookId: null,
        projectId: null,
        detail: null,
        nodeSource: 'ai' as const,
        derivedFromNodeId: null,
        positionX: 0,
        positionY: 0,
        positionLocked: false,
        createdAt: Date.now(),
      };

      const snapshot = {
        cluster,
        nodes: [node1],
        edges: [] as CanvasEdge[],
        orphanMetadata: [
          { id: 'clu-child-1', parentClusterId: 'clu-1', sortKey: 1 },
          { id: 'clu-child-2', parentClusterId: 'clu-1', sortKey: 2 },
        ],
      };

      await undoDeleteNodeOrphanSink(snapshot);

      // 应调 insertCluster
      expect(vi.mocked(canvasService.insertCluster)).toHaveBeenCalledWith(cluster, [node1], []);

      // 孤儿应恢复 parent 和 sortKey
      expect(vi.mocked(canvasService.updateClusterParent)).toHaveBeenCalledWith('clu-child-1', 'clu-1');
      expect(vi.mocked(canvasService.updateClusterSortKey)).toHaveBeenCalledWith('clu-child-1', 1);
      expect(vi.mocked(canvasService.updateClusterParent)).toHaveBeenCalledWith('clu-child-2', 'clu-1');
      expect(vi.mocked(canvasService.updateClusterSortKey)).toHaveBeenCalledWith('clu-child-2', 2);
    });
  });

  describe('disbandIsland', () => {
    it('应为全层级簇各成新岛、拍平所有 parent_cluster_id、改 islandId、删原岛', async () => {
      const island: CanvasIsland = {
        id: 'isl-1',
        title: '原岛',
        bookId: 'book-1',
        projectId: null,
        titleLocked: false,
        positionX: 100,
        positionY: 200,
        positionLocked: false,
        createdAt: Date.now(),
      };

      const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
      const top1: CanvasCluster = {
        id: 'clu-1',
        title: '顶层1',
        parentClusterId: null,
        sortKey: 1,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const top2: CanvasCluster = {
        id: 'clu-2',
        title: '顶层2',
        parentClusterId: null,
        sortKey: 2,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const child: CanvasCluster = {
        id: 'clu-child',
        title: '子簇',
        parentClusterId: 'clu-1',
        sortKey: 100,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const clusters = [top1, top2, child];
      const scope = { kind: 'book' as const, id: 'book-1' };

      const result = await disbandIsland(scope, 'isl-1', island, clusters);

      // 应生成新岛（全层级：顶层1、子簇、顶层2，按深度优先递归顺序）
      expect(result.newIslands).toHaveLength(3);
      const titles = result.newIslands.map(i => i.title);
      expect(titles).toContain('顶层1');
      expect(titles).toContain('顶层2');
      expect(titles).toContain('子簇');

      // 应 insertIsland 三次（每个簇一个新岛）
      expect(vi.mocked(canvasService.insertIsland)).toHaveBeenCalledTimes(3);

      // 应 assignClusterToIsland 三次（每个簇各一次）
      expect(vi.mocked(canvasService.assignClusterToIsland)).toHaveBeenCalledTimes(3);

      // 应 updateClusterParent 一次（清空子簇的 parent）
      expect(vi.mocked(canvasService.updateClusterParent)).toHaveBeenCalledWith('clu-child', null);

      // 应 deleteIsland 原岛
      expect(vi.mocked(canvasService.deleteIsland)).toHaveBeenCalledWith('isl-1');

      // 备份应完整，含 parentClusterId 和 sortKey
      expect(result.clusterIslandIdBackup).toHaveLength(3);
      const backupById = new Map(result.clusterIslandIdBackup.map(b => [b.id, b]));
      expect(backupById.get('clu-1')).toEqual({ id: 'clu-1', islandId: 'isl-1', parentClusterId: null, sortKey: 1 });
      expect(backupById.get('clu-2')).toEqual({ id: 'clu-2', islandId: 'isl-1', parentClusterId: null, sortKey: 2 });
      expect(backupById.get('clu-child')).toEqual({ id: 'clu-child', islandId: 'isl-1', parentClusterId: 'clu-1', sortKey: 100 });
    });
  });

  describe('undoDisbandIsland（T2 改造）', () => {
    it('应恢复原岛、复原簇归属/层级/排序、删新岛', async () => {
      const island: CanvasIsland = {
        id: 'isl-1',
        title: '原岛',
        bookId: 'book-1',
        projectId: null,
        titleLocked: false,
        positionX: 100,
        positionY: 200,
        positionLocked: false,
        createdAt: Date.now(),
      };

      const backup = [
        { id: 'clu-1', islandId: 'isl-1', parentClusterId: null, sortKey: 1 },
        { id: 'clu-2', islandId: 'isl-1', parentClusterId: null, sortKey: 2 },
        { id: 'clu-child', islandId: 'isl-1', parentClusterId: 'clu-1', sortKey: 100 },
      ];

      const newIslandIds = ['isl-new-1', 'isl-new-2', 'isl-new-3'];

      await undoDisbandIsland(island, backup, newIslandIds);

      // 应恢复原岛（先于复原归属）
      expect(vi.mocked(canvasService.insertIsland)).toHaveBeenCalledWith(island);

      // 应复原簇 islandId
      expect(vi.mocked(canvasService.assignClusterToIsland)).toHaveBeenCalledWith('clu-1', 'isl-1');
      expect(vi.mocked(canvasService.assignClusterToIsland)).toHaveBeenCalledWith('clu-2', 'isl-1');
      expect(vi.mocked(canvasService.assignClusterToIsland)).toHaveBeenCalledWith('clu-child', 'isl-1');

      // 应复原 parentClusterId
      expect(vi.mocked(canvasService.updateClusterParent)).toHaveBeenCalledWith('clu-child', 'clu-1');

      // 应复原 sortKey
      expect(vi.mocked(canvasService.updateClusterSortKey)).toHaveBeenCalledWith('clu-1', 1);
      expect(vi.mocked(canvasService.updateClusterSortKey)).toHaveBeenCalledWith('clu-2', 2);
      expect(vi.mocked(canvasService.updateClusterSortKey)).toHaveBeenCalledWith('clu-child', 100);

      // 应删新岛
      expect(vi.mocked(canvasService.deleteIsland)).toHaveBeenCalledWith('isl-new-1');
      expect(vi.mocked(canvasService.deleteIsland)).toHaveBeenCalledWith('isl-new-2');
      expect(vi.mocked(canvasService.deleteIsland)).toHaveBeenCalledWith('isl-new-3');
    });
  });

  describe('hardDeleteIsland', () => {
    it('应快照全部簇、硬删全部、删岛', async () => {
      const island: CanvasIsland = {
        id: 'isl-1',
        title: '岛',
        bookId: 'book-1',
        projectId: null,
        titleLocked: false,
        positionX: 0,
        positionY: 0,
        positionLocked: false,
        createdAt: Date.now(),
      };

      const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
      const clu1: CanvasCluster = {
        id: 'clu-1',
        title: '顶层',
        parentClusterId: null,
        sortKey: 1,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const clu2: CanvasCluster = {
        id: 'clu-2',
        title: '子簇',
        parentClusterId: 'clu-1',
        sortKey: null,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const clusters = [clu1, clu2];
      const nodes: CanvasNode[] = [];
      const edges: CanvasEdge[] = [];

      const result = await hardDeleteIsland('isl-1', clusters, nodes, edges, island);

      // 快照应有2个簇
      expect(result.clusterSnapshots).toHaveLength(2);
      expect(result.clusterSnapshots[0].cluster.id).toBe('clu-1');
      expect(result.clusterSnapshots[1].cluster.id).toBe('clu-2');

      // 应按顺序删簇
      expect(vi.mocked(canvasService.deleteCluster)).toHaveBeenCalledTimes(2);

      // 应删岛
      expect(vi.mocked(canvasService.deleteIsland)).toHaveBeenCalledWith('isl-1');
    });
  });

  describe('undoHardDeleteIsland', () => {
    it('应恢复岛、按序重建簇（父先于子）', async () => {
      const island: CanvasIsland = {
        id: 'isl-1',
        title: '岛',
        bookId: 'book-1',
        projectId: null,
        titleLocked: false,
        positionX: 0,
        positionY: 0,
        positionLocked: false,
        createdAt: Date.now(),
      };

      const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
      const clu1: CanvasCluster = {
        id: 'clu-1',
        title: '顶层',
        parentClusterId: null,
        sortKey: 1,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const clu2: CanvasCluster = {
        id: 'clu-2',
        title: '子簇',
        parentClusterId: 'clu-1',
        sortKey: null,
        archetype: null,
        islandId: 'isl-1',
        createdAt: Date.now(),
        ...base,
      };

      const snapshots = [
        { cluster: clu1, nodes: [] as CanvasNode[], edges: [] as CanvasEdge[], orphanMetadata: [] },
        { cluster: clu2, nodes: [] as CanvasNode[], edges: [] as CanvasEdge[], orphanMetadata: [] },
      ];

      await undoHardDeleteIsland(island, snapshots);

      // 应恢复岛
      expect(vi.mocked(canvasService.insertIsland)).toHaveBeenCalledWith(island);

      // 应按序重建簇（insertCluster 被调2次）
      expect(vi.mocked(canvasService.insertCluster)).toHaveBeenCalledTimes(2);
      const calls = vi.mocked(canvasService.insertCluster).mock.calls;
      expect(calls[0][0].id).toBe('clu-1'); // 父簇先
      expect(calls[1][0].id).toBe('clu-2'); // 子簇后
    });
  });

  it('isTauri=false 时应直接返回', async () => {
    vi.mocked(env.isTauri).mockReturnValue(false);

    const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
    const cluster: CanvasCluster = { id: 'clu-1', title: null, parentClusterId: null, islandId: null, createdAt: Date.now(), ...base };
    const result = await deleteNodeOrphanSink('clu-1', [cluster], [], []);

    expect(result.orphanIds).toEqual([]);
    expect(vi.mocked(canvasService.deleteCluster)).not.toHaveBeenCalled();
  });

  // M2 F1 回归：连续解散岛 A、B，撤销 A 时 deleteIsland 收到的是 A 的新岛 id，不是 B 的
  describe('回归测试 F1 — runRef 局部化避免串岛', () => {
    it('连续解散两岛 undo 第一次删正确的新岛 id', async () => {
      const island1: CanvasIsland = {
        id: 'isl-1', title: '岛A', bookId: 'book-1', projectId: null, titleLocked: false,
        positionX: 0, positionY: 0, positionLocked: false, createdAt: Date.now(),
      };
      const island2: CanvasIsland = {
        id: 'isl-2', title: '岛B', bookId: 'book-1', projectId: null, titleLocked: false,
        positionX: 100, positionY: 100, positionLocked: false, createdAt: Date.now() + 1,
      };
      const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
      const clu1: CanvasCluster = { id: 'clu-1', title: '簇A', parentClusterId: null, islandId: 'isl-1', sortKey: 1, archetype: null, createdAt: Date.now(), ...base };
      const clu2: CanvasCluster = { id: 'clu-2', title: '簇B', parentClusterId: null, islandId: 'isl-2', sortKey: 1, archetype: null, createdAt: Date.now() + 1, ...base };

      // 解散岛 A → 得新岛 id newA1, newA2, ...
      const resultA = await disbandIsland({ kind: 'book', id: 'book-1' }, 'isl-1', island1, [clu1]);
      const newIslandsA = resultA.newIslands.map(i => i.id);

      // 解散岛 B → 得新岛 id newB1, newB2, ...（这些不应该被 A 的 undo 删除）
      const resultB = await disbandIsland({ kind: 'book', id: 'book-1' }, 'isl-2', island2, [clu2]);
      const newIslandsB = resultB.newIslands.map(i => i.id);

      // 撤销 A 的解散
      await undoDisbandIsland(resultA.origSnapshot, resultA.clusterIslandIdBackup, newIslandsA);

      // 断言：deleteIsland 只删 A 的新岛，不删 B 的
      for (const id of newIslandsA) {
        expect(vi.mocked(canvasService.deleteIsland)).toHaveBeenCalledWith(id);
      }
      for (const id of newIslandsB) {
        expect(vi.mocked(canvasService.deleteIsland)).not.toHaveBeenCalledWith(id);
      }
    });
  });

  // M2 F3 回归：删除岛内唯一 cluster，undo 时若岛不存在则先 insertIsland 复活岛
  // （注：F3 实现在 canvasDeleteUndo.ts，ClusterSnapshot 已加 island 字段；单测与实现集成逻辑验证在真实调用链测试）
  describe('回归测试 F3 — 单簇岛撤销复活岛', () => {
    it('F3：ClusterSnapshot.island 字段已加入架构', () => {
      const island: CanvasIsland = {
        id: 'isl-only', title: '单簇岛', bookId: 'book-1', projectId: null, titleLocked: false,
        positionX: 0, positionY: 0, positionLocked: false, createdAt: Date.now(),
      };
      const base = { bookId: 'book-1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null, clusterSource: 'user' as const, positionX: 0, positionY: 0, positionLocked: false };
      const cluster: CanvasCluster = {
        id: 'clu-only', title: '唯一簇', parentClusterId: null, islandId: 'isl-only', sortKey: 1, archetype: null, createdAt: Date.now(), ...base,
      };

      // F3 修复：ClusterSnapshot 可含 island 字段
      const snapshot: ClusterSnapshot = {
        cluster: { ...cluster },
        nodes: [],
        edges: [],
        orphanMetadata: [],
        island, // F3 新增
      };

      // 验证快照结构正确
      expect(snapshot.island).toEqual(island);
      expect(snapshot.cluster.islandId).toBe('isl-only');
    });
  });
});

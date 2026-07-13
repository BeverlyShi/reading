import { describe, it, expect } from 'vitest';
import {
  orderIslandClusters,
  buildScatterPositions,
  buildDisbandSnapshot,
  planRestore,
  type IslandSnapshot,
} from '../canvasDisband';
import type { CanvasCluster, CanvasIsland } from '@/services/canvasService';

describe('canvasDisband', () => {
  describe('orderIslandClusters', () => {
    it('树序拍平：深度优先保留子簇', () => {
      const islandId = 'island-1';
      const clusters: CanvasCluster[] = [
        // 顶层簇（按 sortKey 排）
        { id: 'c1', parentClusterId: null, islandId, sortKey: 1, collapsed: false } as any,
        { id: 'c2', parentClusterId: null, islandId, sortKey: 2, collapsed: false } as any,
        // c1 的子簇
        { id: 'c1-1', parentClusterId: 'c1', islandId, sortKey: 1, collapsed: false } as any,
        { id: 'c1-2', parentClusterId: 'c1', islandId, sortKey: 2, collapsed: false } as any,
        // c1-1 的孙簇
        { id: 'c1-1-1', parentClusterId: 'c1-1', islandId, sortKey: 1, collapsed: false } as any,
      ];

      const ordered = orderIslandClusters(clusters, islandId);

      // 期望：c1 → c1-1 → c1-1-1 → c1-2 → c2（深度优先）
      expect(ordered.map(c => c.id)).toEqual(['c1', 'c1-1', 'c1-1-1', 'c1-2', 'c2']);
    });

    it('不同岛的簇被过滤', () => {
      const clusters: CanvasCluster[] = [
        { id: 'c1', parentClusterId: null, islandId: 'island-1', sortKey: 1, collapsed: false } as any,
        { id: 'c2', parentClusterId: null, islandId: 'island-2', sortKey: 1, collapsed: false } as any,
      ];

      const ordered = orderIslandClusters(clusters, 'island-1');
      expect(ordered.map(c => c.id)).toEqual(['c1']);
    });
  });

  describe('buildScatterPositions', () => {
    it('生成两列网格坐标', () => {
      const positions = buildScatterPositions(0, 0, 4);
      expect(positions).toEqual([
        { x: 0, y: 0 },
        { x: 420, y: 0 },
        { x: 0, y: 180 },
        { x: 420, y: 180 },
      ]);
    });

    it('坐标相对于 base 位置', () => {
      const positions = buildScatterPositions(100, 50, 2);
      expect(positions).toEqual([
        { x: 100, y: 50 },
        { x: 520, y: 50 },
      ]);
    });

    it('无效的 base 值回退为 0', () => {
      const positions1 = buildScatterPositions(NaN, 100, 1);
      expect(positions1[0]).toEqual({ x: 0, y: 100 });

      const positions2 = buildScatterPositions(100, Infinity, 1);
      expect(positions2[0]).toEqual({ x: 100, y: 0 });
    });

    it('全部产出坐标都 finite', () => {
      const positions = buildScatterPositions(0, 0, 10);
      for (const pos of positions) {
        expect(Number.isFinite(pos.x)).toBe(true);
        expect(Number.isFinite(pos.y)).toBe(true);
      }
    });
  });

  describe('buildDisbandSnapshot', () => {
    it('捕获岛及其全部簇状态', () => {
      const island: CanvasIsland = {
        id: 'island-1',
        bookId: 'book-1',
        projectId: null,
        title: 'Test Island',
        titleLocked: false,
        positionX: 100,
        positionY: 200,
        positionLocked: false,
        createdAt: 1000,
      };

      const clusters: CanvasCluster[] = [
        { id: 'c1', parentClusterId: null, islandId: 'island-1', sortKey: 1, collapsed: false } as any,
        { id: 'c2', parentClusterId: 'c1', islandId: 'island-1', sortKey: 1, collapsed: true } as any,
        { id: 'c3', parentClusterId: null, islandId: 'island-2', sortKey: 1, collapsed: false } as any,
      ];

      const snapshot = buildDisbandSnapshot(island, clusters);

      expect(snapshot.island).toEqual(island);
      expect(snapshot.clusterStates.map(s => s.id)).toEqual(['c1', 'c2']);
      expect(snapshot.clusterStates[1].collapsed).toBe(true);
    });
  });

  describe('planRestore', () => {
    it('分离可恢复与跳过的簇', () => {
      const snapshot: IslandSnapshot = {
        island: { id: 'island-1' } as any,
        clusterStates: [
          { id: 'c1', islandId: 'island-1', parentClusterId: null, sortKey: 1, collapsed: false },
          { id: 'c2', islandId: 'island-1', parentClusterId: null, sortKey: 2, collapsed: false },
        ],
      };

      const currentClusters: CanvasCluster[] = [
        { id: 'c1', islandId: null, parentClusterId: null, sortKey: 1 } as any,
        // c2 已消失
      ];

      const plan = planRestore(snapshot, currentClusters);
      expect(plan.restorable.map(s => s.id)).toEqual(['c1']);
      expect(plan.skippedIds).toEqual(new Set(['c2']));
    });
  });
});

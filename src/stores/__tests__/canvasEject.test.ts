import { describe, it, expect } from 'vitest';
import { collectSubtreeIds, buildEjectSnapshot } from '../canvasEject';
import type { CanvasCluster, CanvasIsland } from '@/services/canvasService';

/** 精简 fixture：只填快照/子树逻辑要用到的字段 */
function cluster(overrides: Partial<CanvasCluster>): CanvasCluster {
  return {
    id: 'c', parentClusterId: null, islandId: null, sortKey: null, collapsed: false,
    ...overrides,
  } as CanvasCluster;
}

function island(id: string): CanvasIsland {
  return {
    id, bookId: 'book-1', projectId: null, title: '分组', titleLocked: false,
    positionX: 10, positionY: 20, positionLocked: true, createdAt: 1,
  };
}

describe('canvasEject', () => {
  describe('collectSubtreeIds', () => {
    it('叶子节点 → 只含自身', () => {
      const clusters = [cluster({ id: 'a', islandId: 'i1' })];
      expect([...collectSubtreeIds('a', clusters)]).toEqual(['a']);
    });

    it('多级子树 → 含全部后代', () => {
      const clusters = [
        cluster({ id: 'a', islandId: 'i1' }),
        cluster({ id: 'b', parentClusterId: 'a' }),
        cluster({ id: 'c', parentClusterId: 'b' }),
        cluster({ id: 'd', parentClusterId: 'a' }),
        cluster({ id: 'other', islandId: 'i1' }), // 不在子树内
      ];
      const ids = collectSubtreeIds('a', clusters);
      expect(ids).toEqual(new Set(['a', 'b', 'c', 'd']));
      expect(ids.has('other')).toBe(false);
    });
  });

  describe('buildEjectSnapshot', () => {
    it('顶层簇：捕获原 island_id + 源岛整行', () => {
      const src = cluster({ id: 'a', islandId: 'i1', parentClusterId: null, sortKey: 3 });
      const islands = [island('i1')];
      const snap = buildEjectSnapshot(src, islands, 'new-island');

      expect(snap.clusterId).toBe('a');
      expect(snap.prevIslandId).toBe('i1');
      expect(snap.prevParentClusterId).toBeNull();
      expect(snap.prevSortKey).toBe(3);
      expect(snap.sourceIsland).toEqual(island('i1'));
      expect(snap.newIslandId).toBe('new-island');
    });

    it('嵌套子簇：prevIslandId 为 null、无源岛（撤销靠还原父簇）', () => {
      const src = cluster({ id: 'b', islandId: null, parentClusterId: 'a', sortKey: 2 });
      const islands = [island('i1')];
      const snap = buildEjectSnapshot(src, islands, 'new-island');

      expect(snap.prevIslandId).toBeNull();
      expect(snap.prevParentClusterId).toBe('a');
      expect(snap.prevSortKey).toBe(2);
      expect(snap.sourceIsland).toBeNull();
    });

    it('源岛行缺失（数据不一致）→ sourceIsland 容错为 null', () => {
      const src = cluster({ id: 'a', islandId: 'i-missing', parentClusterId: null });
      const snap = buildEjectSnapshot(src, [], 'new-island');
      expect(snap.prevIslandId).toBe('i-missing');
      expect(snap.sourceIsland).toBeNull();
    });
  });
});

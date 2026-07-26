/**
 * canvasDragApplyPlan.test.ts — 落子计划生成单测
 *
 * 覆盖：中值法排序、末尾+1、跨岛 reassign、子树全覆盖、createdAt 兜底等。
 */

import { describe, it, expect } from 'vitest';
import { buildDropPlan, isPlanValid, type DropPlan } from '../canvasDragApplyPlan';
import type { CanvasCluster } from '@/services/canvasService';

/**
 * 测试辅助：构建 CanvasCluster fixture。
 * 必填字段：id, bookId, projectId, clusterSource, createdAt, parentClusterId, islandId, sortKey
 */
function buildCluster(overrides: Partial<CanvasCluster> = {}): CanvasCluster {
  const createdAt = Date.now();
  return {
    id: 'cluster-' + Math.random().toString(36).slice(2),
    bookId: 'book-1',
    projectId: null,
    sourceBookId: null,
    sourceMessageId: null,
    sourceQuote: null,
    title: null,
    archetype: 'card',
    clusterSource: 'user',
    parentClusterId: null,
    islandId: null,
    positionX: 0,
    positionY: 0,
    positionLocked: false,
    sortKey: null,
    createdAt,
    ...overrides,
  };
}

describe('buildDropPlan', () => {
  describe('child 落点', () => {
    it('落成目标的子级，无跨岛', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1', sortKey: 10 });
      const target = buildCluster({ id: 'target-1', islandId: 'island-1' });
      const child1 = buildCluster({ id: 'child-1', parentClusterId: 'target-1', islandId: 'island-1', sortKey: 100 });

      const clusters = [src, target, child1];
      const plan = buildDropPlan(
        { kind: 'child', targetClusterId: 'target-1' },
        clusters,
        'src-1',
        'island-1',
        false,
      );

      expect(plan).not.toBeNull();
      if (plan) {
        // 源重设父簇为目标
        expect(plan.reparent).toContainEqual({ clusterId: 'src-1', parentClusterId: 'target-1' });
        // 排序键应为目标子级最大 + 1 = 100 + 1 = 101
        expect(plan.sortKeys).toContainEqual(expect.objectContaining({ clusterId: 'src-1', sortKey: 101 }));
        // 目标未折叠 → 不带展开指令
        expect(plan.expandClusterId).toBeUndefined();
        // 岛归属铁律：成为子级后 island_id 一律清空（同岛也不例外——否则留下「既是子簇又是顶层」的双重身份）
        expect(plan.reassignIsland).toEqual([{ clusterId: 'src-1', islandId: null }]);
      }
    });

    it('目标折叠时计划带 expandClusterId（落进去的卡不许消失进折叠子树）', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1' });
      const target = buildCluster({ id: 'target-1', islandId: 'island-1', collapsed: true });

      const plan = buildDropPlan(
        { kind: 'child', targetClusterId: 'target-1' },
        [src, target],
        'src-1',
        'island-1',
        false,
      );

      expect(plan?.expandClusterId).toBe('target-1');
    });

    it('跨岛落成目标的子级，源是单簇岛', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-src' });
      const target = buildCluster({ id: 'target-1', islandId: 'island-target' });

      const clusters = [src, target];
      const plan = buildDropPlan(
        { kind: 'child', targetClusterId: 'target-1' },
        clusters,
        'src-1',
        'island-src',
        true, // srcIsSoloIsland
      );

      expect(plan).not.toBeNull();
      if (plan) {
        // 岛归属铁律：子簇不持岛——落为子级即清空（不再盖目标岛）
        expect(plan.reassignIsland).toContainEqual({ clusterId: 'src-1', islandId: null });
        // 删源岛
        expect(plan.deleteSourceIslandId).toBe('island-src');
      }
    });

    it('子树跟随不散架（只动根，后代 parentClusterId 不变）', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1' });
      const srcChild1 = buildCluster({ id: 'src-child-1', parentClusterId: 'src-1', islandId: 'island-1' });
      const srcGrandChild = buildCluster({ id: 'src-grandchild-1', parentClusterId: 'src-child-1', islandId: 'island-1' });
      const target = buildCluster({ id: 'target-1', islandId: 'island-1' });

      const clusters = [src, srcChild1, srcGrandChild, target];
      const plan = buildDropPlan(
        { kind: 'child', targetClusterId: 'target-1' },
        clusters,
        'src-1',
        'island-1',
        false,
      );

      expect(plan).not.toBeNull();
      if (plan) {
        // 仅源在 reparent 里
        const reparentIds = plan.reparent.map(r => r.clusterId);
        expect(reparentIds).toContain('src-1');
        expect(reparentIds).not.toContain('src-child-1');
        expect(reparentIds).not.toContain('src-grandchild-1');
        // 岛归属铁律：源清空 + 后代残留 island_id（本 fixture 的双重身份态）一并治愈为 null
        expect(plan.reassignIsland).toContainEqual({ clusterId: 'src-1', islandId: null });
        expect(plan.reassignIsland).toContainEqual({ clusterId: 'src-child-1', islandId: null });
        expect(plan.reassignIsland).toContainEqual({ clusterId: 'src-grandchild-1', islandId: null });
      }
    });
  });

  describe('insert 落点（中值法排序）', () => {
    it('插在两个邻居之间，取中值', () => {
      const src = buildCluster({ id: 'src-1' });
      const targetParent = buildCluster({ id: 'parent-1' });
      const sibling1 = buildCluster({ id: 'sib-1', parentClusterId: 'parent-1', sortKey: 100 });
      const target = buildCluster({ id: 'target-1', parentClusterId: 'parent-1', sortKey: 200 });
      const sibling2 = buildCluster({ id: 'sib-2', parentClusterId: 'parent-1', sortKey: 300 });

      const clusters = [src, targetParent, sibling1, target, sibling2];
      const plan = buildDropPlan(
        { kind: 'insert', targetClusterId: 'target-1', position: 'before', lineY: 0, lineX: 0, lineW: 0 },
        clusters,
        'src-1',
      );

      expect(plan).not.toBeNull();
      if (plan) {
        const sortKeyPlan = plan.sortKeys.find(s => s.clusterId === 'src-1');
        expect(sortKeyPlan).toBeDefined();
        if (sortKeyPlan) {
          // 插在 sibling1 (100) 和 target (200) 之间
          expect(sortKeyPlan.sortKey).toBe((100 + 200) / 2);
        }
      }
    });

    it('插最前（无前驱）', () => {
      const src = buildCluster({ id: 'src-1' });
      const targetParent = buildCluster({ id: 'parent-1' });
      const target = buildCluster({ id: 'target-1', parentClusterId: 'parent-1', sortKey: 100 });
      const sibling2 = buildCluster({ id: 'sib-2', parentClusterId: 'parent-1', sortKey: 200 });

      const clusters = [src, targetParent, target, sibling2];
      const plan = buildDropPlan(
        { kind: 'insert', targetClusterId: 'target-1', position: 'before', lineY: 0, lineX: 0, lineW: 0 },
        clusters,
        'src-1',
      );

      expect(plan).not.toBeNull();
      if (plan) {
        const sortKeyPlan = plan.sortKeys.find(s => s.clusterId === 'src-1');
        expect(sortKeyPlan).toBeDefined();
        if (sortKeyPlan) {
          // 插最前 = 首个兄弟 orderKey - 1 = 100 - 1 = 99
          expect(sortKeyPlan.sortKey).toBe(99);
        }
      }
    });

    it('插最后（无后继）', () => {
      const src = buildCluster({ id: 'src-1' });
      const targetParent = buildCluster({ id: 'parent-1' });
      const sibling1 = buildCluster({ id: 'sib-1', parentClusterId: 'parent-1', sortKey: 100 });
      const target = buildCluster({ id: 'target-1', parentClusterId: 'parent-1', sortKey: 200 });

      const clusters = [src, targetParent, sibling1, target];
      const plan = buildDropPlan(
        { kind: 'insert', targetClusterId: 'target-1', position: 'after', lineY: 0, lineX: 0, lineW: 0 },
        clusters,
        'src-1',
      );

      expect(plan).not.toBeNull();
      if (plan) {
        const sortKeyPlan = plan.sortKeys.find(s => s.clusterId === 'src-1');
        expect(sortKeyPlan).toBeDefined();
        if (sortKeyPlan) {
          // 插最后 = 200 + 1 = 201
          expect(sortKeyPlan.sortKey).toBe(201);
        }
      }
    });

    it('createdAt 兜底邻居（sortKey 为 null）', () => {
      const src = buildCluster({ id: 'src-1', createdAt: 1000 });
      const targetParent = buildCluster({ id: 'parent-1' });
      // sibling1 没有 sortKey，用 createdAt 作为 orderKey
      const sibling1 = buildCluster({ id: 'sib-1', parentClusterId: 'parent-1', sortKey: null, createdAt: 500 });
      const target = buildCluster({ id: 'target-1', parentClusterId: 'parent-1', sortKey: null, createdAt: 1500 });

      const clusters = [src, targetParent, sibling1, target];
      const plan = buildDropPlan(
        { kind: 'insert', targetClusterId: 'target-1', position: 'before', lineY: 0, lineX: 0, lineW: 0 },
        clusters,
        'src-1',
      );

      expect(plan).not.toBeNull();
      if (plan) {
        const sortKeyPlan = plan.sortKeys.find(s => s.clusterId === 'src-1');
        expect(sortKeyPlan).toBeDefined();
        if (sortKeyPlan) {
          // 插在 createdAt=500 和 createdAt=1500 之间
          expect(sortKeyPlan.sortKey).toBe((500 + 1500) / 2);
        }
      }
    });
  });

  describe('promote 落点', () => {
    it('提升为岛顶层，排序键为该岛顶层最大 + 1', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1' });
      const top1 = buildCluster({ id: 'top-1', islandId: 'island-2', parentClusterId: null, sortKey: 100 });
      const top2 = buildCluster({ id: 'top-2', islandId: 'island-2', parentClusterId: null, sortKey: 200 });

      const clusters = [src, top1, top2];
      const plan = buildDropPlan(
        { kind: 'promote', targetIslandId: 'island-2' },
        clusters,
        'src-1',
        'island-1',
        false,
      );

      expect(plan).not.toBeNull();
      if (plan) {
        // 重设父簇为 null
        expect(plan.reparent).toContainEqual({ clusterId: 'src-1', parentClusterId: null });
        // 排序键 = 200 + 1 = 201
        expect(plan.sortKeys).toContainEqual(expect.objectContaining({ clusterId: 'src-1', sortKey: 201 }));
        // 跨岛重新指定
        expect(plan.reassignIsland).toContainEqual({ clusterId: 'src-1', islandId: 'island-2' });
      }
    });
  });

  describe('blank 落点', () => {
    it('游离卡移动到指定坐标', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-src' });

      const plan = buildDropPlan(
        { kind: 'blank' },
        [src],
        'src-1',
        'island-src',
        true,
        { x: 100, y: 200 },
      );

      expect(plan).not.toBeNull();
      if (plan) {
        expect(plan.moveIslandTo).toEqual({ islandId: 'island-src', x: 100, y: 200 });
      }
    });

    it('非法坐标降级为无移动', () => {
      const src = buildCluster({ id: 'src-1' });

      const plan = buildDropPlan({ kind: 'blank' }, [src], 'src-1', 'island-src', true, { x: NaN, y: 200 });

      expect(plan).not.toBeNull();
      if (plan) {
        expect(plan.moveIslandTo).toBeNull();
      }
    });
  });

  describe('eject 落点（拖出岛盒子 → 弹出成独立岛）', () => {
    it('岛内普通簇 → ejectToNewIsland 带落点坐标', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1', sortKey: 5 });
      const plan = buildDropPlan(
        { kind: 'eject' },
        [src],
        'src-1',
        'island-1',
        false,
        { x: 300, y: 400 },
      );

      expect(plan).not.toBeNull();
      if (plan) {
        expect(plan.ejectToNewIsland).toEqual({ clusterId: 'src-1', x: 300, y: 400 });
        expect(isPlanValid(plan)).toBe(true);
      }
    });

    it('有子树的簇弹出 → 计划只标源簇（后代由 parent 链自动跟随，不入计划）', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1' });
      const child = buildCluster({ id: 'child-1', parentClusterId: 'src-1' });
      const grand = buildCluster({ id: 'grand-1', parentClusterId: 'child-1' });
      const plan = buildDropPlan(
        { kind: 'eject' },
        [src, child, grand],
        'src-1',
        'island-1',
        false,
        { x: 10, y: 20 },
      );

      expect(plan).not.toBeNull();
      if (plan) {
        expect(plan.ejectToNewIsland).toEqual({ clusterId: 'src-1', x: 10, y: 20 });
        // 后代不进 reparent/reassign：执行侧只动源簇，子树靠 parentClusterId 不变跟随
        expect(plan.reparent).toHaveLength(0);
        expect(plan.reassignIsland).toHaveLength(0);
      }
    });

    it('无落点坐标 → 返回 null（放弃弹出）', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1' });
      const plan = buildDropPlan({ kind: 'eject' }, [src], 'src-1', 'island-1', false, undefined);
      expect(plan).toBeNull();
    });

    it('非法落点坐标（NaN）→ 返回 null', () => {
      const src = buildCluster({ id: 'src-1', islandId: 'island-1' });
      const plan = buildDropPlan({ kind: 'eject' }, [src], 'src-1', 'island-1', false, { x: NaN, y: 10 });
      expect(plan).toBeNull();
    });
  });

  describe('forbidden / none 落点', () => {
    it('forbidden 无操作', () => {
      const src = buildCluster({ id: 'src-1' });
      const plan = buildDropPlan({ kind: 'forbidden' }, [src], 'src-1');

      expect(plan).not.toBeNull();
      if (plan) {
        expect(plan.reparent).toHaveLength(0);
        expect(plan.reassignIsland).toHaveLength(0);
        expect(plan.sortKeys).toHaveLength(0);
      }
    });

    it('none 无操作', () => {
      const src = buildCluster({ id: 'src-1' });
      const plan = buildDropPlan({ kind: 'none' }, [src], 'src-1');

      expect(plan).not.toBeNull();
      if (plan) {
        expect(plan.reparent).toHaveLength(0);
        expect(plan.reassignIsland).toHaveLength(0);
        expect(plan.sortKeys).toHaveLength(0);
      }
    });
  });

  describe('非法输入', () => {
    it('非法簇 id 返回 null', () => {
      const src = buildCluster({ id: 'src-1' });
      const plan = buildDropPlan(
        { kind: 'child', targetClusterId: 'nonexistent' },
        [src],
        'src-1',
      );
      expect(plan).toBeNull();
    });

    it('拖动源簇不存在 返回 null', () => {
      const target = buildCluster({ id: 'target-1' });
      const plan = buildDropPlan(
        { kind: 'child', targetClusterId: 'target-1' },
        [target],
        'nonexistent-src',
      );
      expect(plan).toBeNull();
    });
  });

  describe('isPlanValid', () => {
    it('合法计划返回 true', () => {
      const plan: DropPlan = {
        reparent: [{ clusterId: 'src-1', parentClusterId: 'target-1' }],
        reassignIsland: [],
        sortKeys: [{ clusterId: 'src-1', sortKey: 101 }],
        deleteSourceIslandId: null,
        moveIslandTo: null,
      };
      expect(isPlanValid(plan)).toBe(true);
    });

    it('非法 sortKey (NaN) 返回 false', () => {
      const plan: DropPlan = {
        reparent: [],
        reassignIsland: [],
        sortKeys: [{ clusterId: 'src-1', sortKey: NaN }],
        deleteSourceIslandId: null,
        moveIslandTo: null,
      };
      expect(isPlanValid(plan)).toBe(false);
    });

    it('非法移动坐标 (NaN) 返回 false', () => {
      const plan: DropPlan = {
        reparent: [],
        reassignIsland: [],
        sortKeys: [],
        deleteSourceIslandId: null,
        moveIslandTo: { islandId: 'island-1', x: NaN, y: 100 },
      };
      expect(isPlanValid(plan)).toBe(false);
    });
  });
});

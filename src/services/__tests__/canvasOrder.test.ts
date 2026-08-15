/**
 * canvasOrder.test.ts — 大纲 2.0 阶段 2a：顺序事实源的共享比较器（services/canvas/order.ts）
 *
 * 覆盖：章序读 order_index（缺失才回退坐标兜底）、inbox 岛判定、
 * 章内观点序 sort_key 优先 / 缺失回退 createdAt / 同键按 createdAt 稳定。
 * 纯函数、零 IO。
 */

import { describe, it, expect } from 'vitest';
import {
  islandOrder, islandCoordOrder, isChapterIsland, clusterOrder, clusterOrderKey,
} from '../canvas/order';
import type { CanvasCluster, CanvasIsland } from '../canvasService';

let seq = 0;
const island = (id: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: 'b', projectId: null, title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq, ...over,
});
const clu = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq, ...over,
});

describe('islandOrder · 章节顺序事实源 = order_index', () => {
  it('按 order_index 升序，与岛坐标无关', () => {
    const a = island('a', { orderIndex: 3000, positionX: 0, positionY: 0 });
    const b = island('b', { orderIndex: 1000, positionX: 0, positionY: 9999 });
    const c = island('c', { orderIndex: 2000, positionX: 999, positionY: 0 });
    expect([a, b, c].sort(islandOrder).map(i => i.id)).toEqual(['b', 'c', 'a']);
  });

  it('order_index 全缺失 → 兜底回退坐标派生序（ensure 之前的老库形态）', () => {
    const a = island('a', { positionX: 0, positionY: 300 });
    const b = island('b', { positionX: 0, positionY: 100 });
    const c = island('c', { positionX: 500, positionY: 100 });
    expect([a, b, c].sort(islandOrder).map(i => i.id)).toEqual(['b', 'c', 'a']);
    expect([a, b, c].sort(islandCoordOrder).map(i => i.id)).toEqual(['b', 'c', 'a']);
  });

  it('一方缺失 → 有序号者在前（缺失的排最后）', () => {
    const withOrder = island('with', { orderIndex: 1000, positionX: 0, positionY: 9999 });
    const without = island('without', { positionX: 0, positionY: 1 });
    expect([without, withOrder].sort(islandOrder).map(i => i.id)).toEqual(['with', 'without']);
  });

  it('inbox 哨兵岛不进章节序（排序前先 filter）', () => {
    const chapter = island('ch', { orderIndex: 2000 });
    const inbox = island('inbox', { kind: 'inbox', orderIndex: 1000 });
    expect(isChapterIsland(chapter)).toBe(true);
    expect(isChapterIsland(inbox)).toBe(false);
    expect([inbox, chapter].filter(isChapterIsland).sort(islandOrder).map(i => i.id)).toEqual(['ch']);
  });
});

describe('clusterOrder · 章内观点顺序 = sort_key，缺失回退 createdAt', () => {
  it('sort_key 非空按 sort_key', () => {
    const a = clu('a', { sortKey: 3 });
    const b = clu('b', { sortKey: 1 });
    const c = clu('c', { sortKey: 2 });
    expect([a, b, c].sort(clusterOrder).map(x => x.id)).toEqual(['b', 'c', 'a']);
  });

  it('缺失回退 createdAt（毫秒大数 → 未排过序的沉底）', () => {
    const sorted = clu('sorted', { sortKey: 5, createdAt: 1_700_000_000_000 });
    const bare = clu('bare', { sortKey: null, createdAt: 1_600_000_000_000 });
    expect(clusterOrderKey(sorted)).toBe(5);
    expect(clusterOrderKey(bare)).toBe(1_600_000_000_000);
    expect([bare, sorted].sort(clusterOrder).map(x => x.id)).toEqual(['sorted', 'bare']);
  });

  it('同排序键 → 按 createdAt 稳定', () => {
    const late = clu('late', { sortKey: 1, createdAt: 200 });
    const early = clu('early', { sortKey: 1, createdAt: 100 });
    expect([late, early].sort(clusterOrder).map(x => x.id)).toEqual(['early', 'late']);
  });
});

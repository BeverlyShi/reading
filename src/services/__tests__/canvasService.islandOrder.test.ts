/**
 * canvasService.islandOrder.test.ts — 大纲 2.0 阶段 2a：章节顺序事实源翻转的数据层验收
 *
 * 仿 canvasService.island.test.ts：node:sqlite（真实 SQLite）驱动**生产代码**跑真实迁移链，验证：
 *   AC-存量补写：老库岛（order_index 为 NULL）首次 ensure 后，顺序与翻转前的坐标派生序一致。
 *   AC-幂等：二次 ensure 零写入。
 *   AC-新岛追加：建岛路径（insertIsland / createIslandForCluster）把 order_index 排到当前最大值之后。
 *   AC-拖岛不改章序：updateIslandPosition 只动坐标，order_index 不变。
 *   AC-inbox：kind='inbox' 的哨兵岛不补写序号（不进章节序）。
 */

import { describe, it, expect, vi } from 'vitest';

const sqlLog = vi.hoisted(() => [] as string[]);

vi.mock('../env', () => ({ isTauri: () => true }));

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      sqlLog.push(sql);
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return { default: FakeDb };
});

import {
  insertIsland, loadIslands, ensureIslandOrder, updateIslandPosition, createIslandForCluster,
  ensureInboxIsland, insertCluster, islandOrder, islandCoordOrder, isChapterIsland, ISLAND_ORDER_GAP,
  type CanvasIsland, type CanvasCluster,
} from '../canvasService';
import { getDb } from '../db';

let seq = 0;
const mkIsland = (id: string, book: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: book, projectId: null, title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq, ...over,
});

/** 造一个「老库岛」：先按生产路径写入，再把 order_index 抹回 NULL（存量行的真实形态）。 */
async function insertLegacyIsland(island: CanvasIsland): Promise<void> {
  await insertIsland(island);
  const db = await getDb();
  await db.execute('UPDATE canvas_islands SET order_index = NULL WHERE id = ?', [island.id]);
}

const orderWrites = () => sqlLog.filter(s => /UPDATE canvas_islands SET order_index/.test(s)).length;

describe('ensureIslandOrder · 存量补写', () => {
  it('AC-补写后顺序 = 翻转前的坐标派生序，且幂等（二跑零写入）', async () => {
    const BOOK = 'book-order-1';
    const SCOPE = { kind: 'book' as const, id: BOOK };
    // 坐标派生序：b(y=100,x=0) → c(y=100,x=500) → a(y=300) → f(未落位，排最后)
    const a = mkIsland('o-a', BOOK, { positionX: 0, positionY: 300 });
    const b = mkIsland('o-b', BOOK, { positionX: 0, positionY: 100 });
    const c = mkIsland('o-c', BOOK, { positionX: 500, positionY: 100 });
    const f = mkIsland('o-f', BOOK);
    for (const isl of [a, b, c, f]) await insertLegacyIsland(isl);

    expect((await loadIslands(SCOPE)).every(i => i.orderIndex == null)).toBe(true);

    const ensured = await ensureIslandOrder(SCOPE);
    const byOrderIndex = [...ensured].sort(islandOrder).map(i => i.id);
    const byCoord = [a, b, c, f].sort(islandCoordOrder).map(i => i.id);
    expect(byOrderIndex).toEqual(byCoord);
    expect(byOrderIndex).toEqual(['o-b', 'o-c', 'o-a', 'o-f']);
    // 返回值即内存镜像：全部已补上序号
    expect(ensured.every(i => i.orderIndex != null)).toBe(true);
    // 落库了（重读同序）
    expect([...(await loadIslands(SCOPE))].sort(islandOrder).map(i => i.id)).toEqual(byOrderIndex);

    // 幂等：二跑零写入
    const before = orderWrites();
    const again = await ensureIslandOrder(SCOPE);
    expect(orderWrites()).toBe(before);
    expect([...again].sort(islandOrder).map(i => i.id)).toEqual(byOrderIndex);
  });

  it('AC-inbox 哨兵岛不进章节序、不补写序号', async () => {
    const BOOK = 'book-order-inbox';
    const SCOPE = { kind: 'book' as const, id: BOOK };
    await insertLegacyIsland(mkIsland('ib-chapter', BOOK, { positionX: 10, positionY: 10 }));
    await insertLegacyIsland(mkIsland('ib-inbox', BOOK, { kind: 'inbox', positionX: 1, positionY: 1 }));

    const ensured = await ensureIslandOrder(SCOPE);
    expect(ensured.find(i => i.id === 'ib-chapter')?.orderIndex).toBe(ISLAND_ORDER_GAP);
    expect(ensured.find(i => i.id === 'ib-inbox')?.orderIndex).toBeNull();
  });
});

describe('建岛 · order_index 追加到末尾', () => {
  it('AC-insertIsland / createIslandForCluster 都排在当前最大序号之后', async () => {
    const BOOK = 'book-order-append';
    const SCOPE = { kind: 'book' as const, id: BOOK };
    const first = mkIsland('ap-1', BOOK);
    await insertIsland(first);
    const second = mkIsland('ap-2', BOOK);
    await insertIsland(second);

    const cluster: CanvasCluster = {
      id: 'ap-c', bookId: BOOK, projectId: null, sourceBookId: BOOK, sourceMessageId: null, sourceQuote: null,
      title: '新话题', clusterSource: 'ai', parentClusterId: null, islandId: null,
      positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
    };
    await insertCluster(cluster, [], []);
    const third = await createIslandForCluster(SCOPE, cluster.id, '第三岛');

    const islands = await loadIslands(SCOPE);
    const orderOf = (id: string) => islands.find(i => i.id === id)?.orderIndex ?? null;
    expect(orderOf('ap-1')).toBe(ISLAND_ORDER_GAP);
    expect(orderOf('ap-2')).toBe(ISLAND_ORDER_GAP * 2);
    expect(orderOf(third.id)).toBe(ISLAND_ORDER_GAP * 3);
    expect([...islands].sort(islandOrder).map(i => i.id)).toEqual(['ap-1', 'ap-2', third.id]);
  });

  it('AC-快照重建：带 orderIndex 的岛原样写回，不被重新追加', async () => {
    const BOOK = 'book-order-restore';
    const SCOPE = { kind: 'book' as const, id: BOOK };
    await insertIsland(mkIsland('rs-1', BOOK));                       // → 1000
    await insertIsland(mkIsland('rs-0', BOOK, { orderIndex: 500 }));  // 快照原序
    const islands = await loadIslands(SCOPE);
    expect(islands.find(i => i.id === 'rs-0')?.orderIndex).toBe(500);
    expect([...islands].sort(islandOrder).map(i => i.id)).toEqual(['rs-0', 'rs-1']);
  });
});

describe('ensureInboxIsland · 待整理区哨兵岛（大纲 2.0 阶段 3b）', () => {
  it('AC-每主题一个：首次调用建岛，再调复用同一个（懒创建、不重复建）', async () => {
    const BOOK = 'book-inbox-ensure';
    const SCOPE = { kind: 'book' as const, id: BOOK };
    await insertIsland(mkIsland('ix-chapter', BOOK));
    expect((await loadIslands(SCOPE)).some(i => i.kind === 'inbox')).toBe(false); // 装载不建

    const first = await ensureInboxIsland(SCOPE);
    const second = await ensureInboxIsland(SCOPE);
    expect(second.id).toBe(first.id);
    expect((await loadIslands(SCOPE)).filter(i => i.kind === 'inbox')).toHaveLength(1);
  });

  it('AC-哨兵岛 order_index 恒空、不进章节序', async () => {
    const BOOK = 'book-inbox-order';
    const SCOPE = { kind: 'book' as const, id: BOOK };
    await insertIsland(mkIsland('io-1', BOOK));
    const inbox = await ensureInboxIsland(SCOPE);
    await insertIsland(mkIsland('io-2', BOOK));

    const islands = await loadIslands(SCOPE);
    expect(islands.find(i => i.id === inbox.id)?.orderIndex).toBeNull();
    // 建在两章之间也不占号：后建的章仍是第二号
    expect(islands.find(i => i.id === 'io-2')?.orderIndex).toBe(ISLAND_ORDER_GAP * 2);
    expect(islands.filter(isChapterIsland).sort(islandOrder).map(i => i.id)).toEqual(['io-1', 'io-2']);
  });
});

describe('拖岛 · 只改坐标不改章序', () => {
  it('AC-updateIslandPosition 后 order_index 与章节顺序都不变', async () => {
    const BOOK = 'book-order-drag';
    const SCOPE = { kind: 'book' as const, id: BOOK };
    await insertIsland(mkIsland('dg-1', BOOK, { positionX: 0, positionY: 0 }));
    await insertIsland(mkIsland('dg-2', BOOK, { positionX: 0, positionY: 100 }));

    // 把第二个岛拖到第一个岛上方（坐标序会翻转）
    await updateIslandPosition('dg-2', 0, -500, true);

    const islands = await loadIslands(SCOPE);
    expect(islands.find(i => i.id === 'dg-2')?.orderIndex).toBe(ISLAND_ORDER_GAP * 2);
    expect([...islands].sort(islandOrder).map(i => i.id)).toEqual(['dg-1', 'dg-2']);
    // 坐标序确实变了 —— 证明章序不再随坐标走
    expect([...islands].sort(islandCoordOrder).map(i => i.id)).toEqual(['dg-2', 'dg-1']);
  });
});

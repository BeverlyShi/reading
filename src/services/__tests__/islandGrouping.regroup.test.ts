/**
 * islandGrouping.regroup.test.ts — BEV-277 / T6（BEV-283）「整理」尊重用户意图
 *
 * regroupIslands 退为事后清理工具，重跑分组时必须保留用户表达过意图的岛：
 *   - positionLocked（pin 了位置）
 *   - titleLocked（手改过名，T4）——否则整理会冲掉用户起的岛名，半撤销 T4。
 * node:sqlite 真库 + 无 API key → groupClustersIntoIslands 走确定性 fallbackGroup（freeTops≤2 时更直接短路）。
 */

import { describe, it, expect, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));
vi.mock('../translationService', () => ({ getApiKey: async () => null })); // 无 key → 确定性兜底分组

vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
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
  insertCluster, insertIsland, loadIslands, loadScope, assignClusterToIsland,
  CLUSTER_SORT_GAP,
  type CanvasCluster, type CanvasIsland,
} from '../canvasService';
import { regroupIslands } from '../islandGroupingService';

const SCOPE = { kind: 'book' as const, id: 'book-regroup-1' };
const BOOK = 'book-regroup-1';
let seq = 0;

const mkCluster = (id: string, title: string): CanvasCluster => ({
  id, bookId: BOOK, projectId: null, sourceBookId: BOOK, sourceMessageId: `msg-${id}`, sourceQuote: null,
  title, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});
const mkIsland = (id: string, title: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: BOOK, projectId: null, title, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq, ...over,
});

describe('regroupIslands · 整理尊重 pin 与 titleLocked（T6）', () => {
  it('手改名的岛（titleLocked，未 pin）整理后保留名字；自动岛被重组', async () => {
    // 岛 A：用户改过名（titleLocked），但没 pin
    const islA = mkIsland('isl-A', '我的读书法', { titleLocked: true });
    // 岛 B：纯自动名，未锁未 pin
    const islB = mkIsland('isl-B', '自动岛B');
    await insertIsland(islA);
    await insertIsland(islB);

    const cA = mkCluster('c-A', '社科阅读');
    const cB = mkCluster('c-B', '诗歌赏析');
    const cFree = mkCluster('c-free', '番茄工作法');
    await insertCluster(cA, [], []);
    await insertCluster(cB, [], []);
    await insertCluster(cFree, [], []);
    await assignClusterToIsland('c-A', islA.id);
    await assignClusterToIsland('c-B', islB.id);
    // c-free 留未分组

    await regroupIslands(SCOPE);

    const islands = await loadIslands(SCOPE);
    const ids = islands.map(i => i.id);
    // 保留岛 A，名字与锁不变
    expect(ids).toContain('isl-A');
    expect(islands.find(i => i.id === 'isl-A')).toMatchObject({ title: '我的读书法', titleLocked: true });
    // 自动岛 B 被删除（参与重组）
    expect(ids).not.toContain('isl-B');

    // c-A 仍属保留岛 A；c-B、c-free 被分到某个非 A 的新岛
    const { clusters } = await loadScope(SCOPE);
    const islOf = (cid: string) => clusters.find(c => c.id === cid)?.islandId ?? null;
    expect(islOf('c-A')).toBe('isl-A');
    expect(islOf('c-B')).not.toBe('isl-A');
    expect(islOf('c-B')).toBeTruthy();
    expect(islOf('c-free')).toBeTruthy();
  });

  it('大纲 2.0：整理新建的岛拿到 order_index（追加末尾）、其成员簇按分组序落 sort_key', async () => {
    const SCOPE2 = { kind: 'book' as const, id: 'book-regroup-2' };
    const BOOK2 = 'book-regroup-2';
    const mk = (id: string, title: string): CanvasCluster => ({ ...mkCluster(id, title), bookId: BOOK2, sourceBookId: BOOK2 });
    for (const c of [mk('r2-a', '费曼学习法'), mk('r2-b', '费曼学习法实践'), mk('r2-c', '睡眠与记忆')]) {
      await insertCluster(c, [], []);
    }

    await regroupIslands(SCOPE2);

    const islands = await loadIslands(SCOPE2);
    expect(islands.length).toBeGreaterThan(0);
    // 每个新岛都有章节序号，且互不相同（insertIsland 逐个追加到当前最大值之后）
    expect(islands.every(i => i.orderIndex != null)).toBe(true);
    expect(new Set(islands.map(i => i.orderIndex)).size).toBe(islands.length);

    // 成员簇按分组序落 sort_key（留间隔），不再靠 createdAt 兜底
    const { clusters } = await loadScope(SCOPE2);
    const mine = clusters.filter(c => c.id.startsWith('r2-'));
    expect(mine.every(c => c.sortKey != null && c.sortKey % CLUSTER_SORT_GAP === 0)).toBe(true);
  });
});

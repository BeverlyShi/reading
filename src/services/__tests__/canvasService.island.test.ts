/**
 * canvasService.island.test.ts — BEV-277 落岛地基/落地数据层验收（T1 BEV-278 + T3 BEV-280）
 *
 * 仿 canvasService.merge.test.ts：node:sqlite（真实 SQLite）驱动**生产代码**跑真实迁移链，验证：
 *   AC-independent 落地：createIslandForCluster 建岛（titleLocked=false）+ 把簇 island_id 挂上。
 *   AC-岛名锁：setIslandTitleAuto 不锁；renameIslandByUser 置锁；置锁后 auto 仍可改名但锁不解除。
 *   AC-parallel 落地：assignClusterToIsland 把簇挂到既有岛 / null 移出。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../env', () => ({ isTauri: () => true }));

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
  insertCluster, insertIsland, loadIslands, loadScope,
  createIslandForCluster, assignClusterToIsland, setIslandTitleAuto, renameIslandByUser,
  type CanvasCluster, type CanvasIsland,
} from '../canvasService';

const SCOPE = { kind: 'book' as const, id: 'book-island-1' };
const BOOK = 'book-island-1';
let seq = 0;

const mkCluster = (id: string): CanvasCluster => ({
  id, bookId: BOOK, projectId: null, sourceBookId: BOOK, sourceMessageId: `msg-${id}`, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});
const mkIsland = (id: string, title: string): CanvasIsland => ({
  id, bookId: BOOK, projectId: null, title, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: ++seq,
});

const islandById = async (id: string): Promise<CanvasIsland | undefined> =>
  (await loadIslands(SCOPE)).find(i => i.id === id);
const clusterIslandId = async (cid: string): Promise<string | null> =>
  (await loadScope(SCOPE)).clusters.find(c => c.id === cid)?.islandId ?? null;

describe('createIslandForCluster · independent 落地', () => {
  beforeEach(() => { /* 共享内存库，用唯一 id 隔离各用例 */ });

  it('AC-建岛 + 挂簇：返回岛 titleLocked=false、锚点随镜头，簇 island_id 挂上', async () => {
    const c = mkCluster('c-indep');
    await insertCluster(c, [], []);

    const isl = await createIslandForCluster(SCOPE, c.id, '文学类阅读法');
    expect(isl.title).toBe('文学类阅读法');
    expect(isl.titleLocked).toBe(false);
    expect(isl.bookId).toBe(BOOK);
    expect(isl.projectId).toBeNull();

    expect(await islandById(isl.id)).toMatchObject({ title: '文学类阅读法', titleLocked: false });
    expect(await clusterIslandId('c-indep')).toBe(isl.id);
  });

  it('AC-项目镜头：岛锚到镜头(project) 而非簇(book)，loadIslands(project) 查得到（回归：旧实现按簇锚→掉未分组）', async () => {
    const PROJ = { kind: 'project' as const, id: 'proj-X' };
    // 项目镜头下提炼的簇恒锚来源书（book_id 非空、project_id 空，BEV-229）
    const c: CanvasCluster = { ...mkCluster('c-proj'), bookId: 'book-Z', projectId: null };
    await insertCluster(c, [], []);

    const isl = await createIslandForCluster(PROJ, c.id, '项目岛');
    // 岛按镜头锚 → project，不是簇的 book
    expect(isl.projectId).toBe('proj-X');
    expect(isl.bookId).toBeNull();
    // 关键回归：项目镜头能加载到这个岛（旧实现按簇 book 锚 → loadIslands(project) 漏掉 → 簇掉「未分组」）
    expect((await loadIslands(PROJ)).map(i => i.id)).toContain(isl.id);
  });
});

describe('岛名锁 · setIslandTitleAuto vs renameIslandByUser', () => {
  it('AC-auto 不锁 / 用户改名置锁 / 锁后 auto 仍改名但不解锁', async () => {
    const isl = mkIsland('isl-lock', '初始名');
    await insertIsland(isl);

    await setIslandTitleAuto(isl.id, '自动名1');
    expect(await islandById(isl.id)).toMatchObject({ title: '自动名1', titleLocked: false });

    await renameIslandByUser(isl.id, '用户名');
    expect(await islandById(isl.id)).toMatchObject({ title: '用户名', titleLocked: true });

    // 锁后自动改名仍写入 title，但 title_locked 不被解除（T4 据此判断「勤升级」是否覆盖）
    await setIslandTitleAuto(isl.id, '自动名2');
    expect(await islandById(isl.id)).toMatchObject({ title: '自动名2', titleLocked: true });
  });
});

describe('assignClusterToIsland · parallel 落地 / 移出', () => {
  it('AC-挂到既有岛 + 移出（null）', async () => {
    const c = mkCluster('c-par');
    await insertCluster(c, [], []);
    const isl = mkIsland('isl-par', '记忆方法');
    await insertIsland(isl);

    await assignClusterToIsland('c-par', isl.id);
    expect(await clusterIslandId('c-par')).toBe(isl.id);

    await assignClusterToIsland('c-par', null);
    expect(await clusterIslandId('c-par')).toBeNull();
  });
});

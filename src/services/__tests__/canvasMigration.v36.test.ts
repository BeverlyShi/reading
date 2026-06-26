/**
 * canvasMigration.v36.test.ts — BEV-271 / BEV-272 群岛模型地基迁移回归
 *
 * v36 新建 canvas_islands（双锚 book/project，CHECK 恰一个非空）+ 给 canvas_clusters 追加 island_id 列
 * + 索引。纯追加式 DDL（CREATE TABLE/INDEX + ALTER ADD COLUMN），不重建表、不删数据、不回填——
 * 存量簇该列默认 NULL（未分组）。本文件用 node:sqlite 直接驱动生产迁移代码 db.ts，覆盖：
 *
 *   AC-表/列/索引就位：全新空库跑到最新版无错，canvas_islands 表 + canvas_clusters.island_id + 索引存在。
 *   AC-存量未分组 + 零丢失：v35 状态的簇升级后 island_id 全为 NULL，行数与其余字段不变。
 *   AC-岛锚点 CHECK：恰一个锚成功；零锚 / 双锚被拒。
 *   AC-幂等：连跑两次 migrate() 不报错、版本停在最新。
 */

import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

function makeDb() {
  const sqlite = new DatabaseSync(':memory:');
  return {
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    },
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    },
  };
}
type FakeDb = ReturnType<typeof makeDb>;

const mig = (db: FakeDb) => migrate(db as unknown as Parameters<typeof migrate>[0]);

async function version(db: FakeDb): Promise<number> {
  const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
  return rows[0]?.version ?? -1;
}
async function columns(db: FakeDb, table: string): Promise<string[]> {
  const rows = await db.select<Array<{ name: string }>>(`PRAGMA table_info(${table})`);
  return rows.map(r => r.name);
}
async function indexes(db: FakeDb, table: string): Promise<string[]> {
  const rows = await db.select<Array<{ name: string }>>(`PRAGMA index_list(${table})`);
  return rows.map(r => r.name);
}
async function tables(db: FakeDb): Promise<string[]> {
  const rows = await db.select<Array<{ name: string }>>(
    `SELECT name FROM sqlite_master WHERE type='table'`,
  );
  return rows.map(r => r.name);
}
async function applyUpTo(db: FakeDb, target: number) {
  await db.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)');
  await db.execute('INSERT INTO schema_version VALUES (0)');
  for (const m of MIGRATIONS) {
    if (m.version <= target) {
      await db.execute(m.sql);
      await db.execute('UPDATE schema_version SET version = ?', [m.version]);
    }
  }
}
async function islandOf(db: FakeDb, id: string): Promise<string | null> {
  const [r] = await db.select<Array<{ island_id: string | null }>>(
    'SELECT island_id FROM canvas_clusters WHERE id=?', [id],
  );
  return r?.island_id ?? null;
}

/** v35 状态下 seed 两个簇（book 锚 / project 锚）。升级后均应 island_id = NULL。 */
async function seedV35(db: FakeDb) {
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_book_id, source_message_id, source_quote, title, cluster_source, parent_cluster_id, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ['cBook', 'book-A', null, 'book-A', 'msg-A', 'A 原文', '主题A', 'ai', null, 1, 2, 0, 1010],
  );
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_book_id, source_message_id, source_quote, title, cluster_source, parent_cluster_id, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ['cProj', null, 'proj-1', 'book-B', 'msg-B', 'B 原文', '主题B', 'ai', null, 10, 20, 0, 1011],
  );
}

describe('迁移 v36 · 群岛模型地基（canvas_islands + island_id）', () => {
  it('AC-表/列/索引就位：全新空库跑到最新版无错', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await tables(db)).toContain('canvas_islands');
    expect(await columns(db, 'canvas_clusters')).toContain('island_id');
    expect(await indexes(db, 'canvas_clusters')).toContain('idx_canvas_clusters_island');
    expect(await columns(db, 'canvas_islands')).toEqual(
      expect.arrayContaining(['id', 'book_id', 'project_id', 'title', 'position_x', 'position_y', 'position_locked', 'created_at']),
    );
  });

  it('AC-存量未分组 + 零丢失：v35 seed 升级后 island_id 全为 NULL，其余字段不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 35);
    await seedV35(db);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    expect(await islandOf(db, 'cBook')).toBeNull();
    expect(await islandOf(db, 'cProj')).toBeNull();

    const [{ nc }] = await db.select<Array<{ nc: number }>>('SELECT COUNT(*) AS nc FROM canvas_clusters');
    expect(nc).toBe(2);
    const [cBook] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_clusters WHERE id=?', ['cBook']);
    expect(cBook).toMatchObject({
      id: 'cBook', book_id: 'book-A', project_id: null, title: '主题A',
      position_x: 1, position_y: 2, parent_cluster_id: null, island_id: null,
    });
  });

  it('AC-岛锚点 CHECK：恰一个锚成功；零锚 / 双锚被拒', async () => {
    const db = makeDb();
    await mig(db);
    // 恰一个锚（book）
    await expect(db.execute(
      `INSERT INTO canvas_islands (id, book_id, project_id, title, position_x, position_y, position_locked, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      ['i-book', 'book-A', null, '阅读方法', 0, 0, 0, 1],
    )).resolves.toBeDefined();
    // 零锚
    await expect(db.execute(
      `INSERT INTO canvas_islands (id, book_id, project_id, title, position_x, position_y, position_locked, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      ['i-none', null, null, '坏岛', 0, 0, 0, 2],
    )).rejects.toThrow();
    // 双锚
    await expect(db.execute(
      `INSERT INTO canvas_islands (id, book_id, project_id, title, position_x, position_y, position_locked, created_at) VALUES (?,?,?,?,?,?,?,?)`,
      ['i-both', 'book-A', 'proj-1', '坏岛', 0, 0, 0, 3],
    )).rejects.toThrow();
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、值不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 35);
    await seedV35(db);
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await islandOf(db, 'cBook')).toBeNull();
  });
});

/**
 * canvasMigration.v34.test.ts — BEV-259 / BEV-260 多级簇父簇地基迁移回归
 *
 * v34 给 canvas_clusters 追加一列 parent_cluster_id（自引用父簇）+ 索引。纯 ALTER ADD COLUMN，
 * 不重建表、不删数据、不回填——存量簇该列默认 NULL，即「拍平为一级簇」。
 * 本文件用 node:sqlite（真实 SQLite）直接驱动**生产迁移代码** db.ts 的 MIGRATIONS + migrate()，覆盖：
 *
 *   AC-列与索引就位：全新空库跑到最新版无错，parent_cluster_id 列 + idx_canvas_clusters_parent 索引存在。
 *   AC-存量拍平：v33 状态的簇升级后 parent_cluster_id 全为 NULL（一级簇），行数不变、其余字段一致。
 *   AC-幂等：连跑两次 migrate() 不报错、版本停在最新。
 */

import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

/** 与 plugin-sql 的 Database 同构的最小适配器 */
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
async function parentOf(db: FakeDb, id: string): Promise<string | null> {
  const [r] = await db.select<Array<{ parent_cluster_id: string | null }>>(
    'SELECT parent_cluster_id FROM canvas_clusters WHERE id=?', [id],
  );
  return r?.parent_cluster_id ?? null;
}

/** v33 状态下 seed 三个不同来源的簇：book 锚 / project 锚 / user 自建。升级后均应 parent_cluster_id = NULL。 */
async function seedV33(db: FakeDb) {
  // cBook：book 锚簇
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_book_id, source_message_id, source_quote, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ['cBook', 'book-A', null, 'book-A', 'msg-A', 'A 原文', '主题A', 'ai', 0, 0, 0, 1010],
  );
  // cProj：project 锚簇（综合区）
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_book_id, source_message_id, source_quote, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ['cProj', null, 'proj-1', 'book-B', 'msg-B', 'B 原文', '主题B', 'ai', 10, 20, 0, 1011],
  );
  // cUser：用户框选自建
  await db.execute(
    `INSERT INTO canvas_clusters (id, book_id, project_id, source_book_id, source_message_id, source_quote, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ['cUser', 'book-A', null, null, null, null, null, 'user', 50, 60, 1, 1013],
  );
}

describe('迁移 v34 · 多级簇父簇地基（parent_cluster_id）', () => {
  it('AC-列与索引就位：全新空库跑到最新版无错，parent_cluster_id 列 + 索引存在', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await columns(db, 'canvas_clusters')).toContain('parent_cluster_id');
    expect(await indexes(db, 'canvas_clusters')).toContain('idx_canvas_clusters_parent');
  });

  it('AC-存量拍平为一级 + 零丢失：v33 seed 升级后 parent_cluster_id 全为 NULL，其余字段不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 33);
    await seedV33(db);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    // 拍平：所有存量簇父簇为 NULL（一级）
    expect(await parentOf(db, 'cBook')).toBeNull();
    expect(await parentOf(db, 'cProj')).toBeNull();
    expect(await parentOf(db, 'cUser')).toBeNull();

    // 零丢失：行数不变
    const [{ nc }] = await db.select<Array<{ nc: number }>>('SELECT COUNT(*) AS nc FROM canvas_clusters');
    expect(nc).toBe(3);
    // 其余字段一行不动（抽 cProj 校验）
    const [cProj] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_clusters WHERE id=?', ['cProj']);
    expect(cProj).toMatchObject({
      id: 'cProj', book_id: null, project_id: 'proj-1', source_book_id: 'book-B',
      source_message_id: 'msg-B', title: '主题B', position_x: 10, position_y: 20, parent_cluster_id: null,
    });
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、值不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 33);
    await seedV33(db);
    await mig(db);
    await mig(db); // 再跑一次
    expect(await version(db)).toBe(LATEST);
    expect(await parentOf(db, 'cBook')).toBeNull();
  });
});

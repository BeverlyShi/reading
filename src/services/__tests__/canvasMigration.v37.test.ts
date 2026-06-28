/**
 * canvasMigration.v37.test.ts — BEV-277 / T1（BEV-278）落岛重构地基迁移回归
 *
 * v37 给 canvas_islands 追加一列 title_locked（0=自动名、1=用户手改锁定）。纯 ALTER ADD COLUMN，
 * 不重建表、不删数据、不回填——存量岛该列默认 0（都还是自动名）。
 * 用 node:sqlite（真实 SQLite）直接驱动**生产迁移代码** db.ts 的 MIGRATIONS + migrate()，覆盖：
 *
 *   AC-列就位：全新空库跑到最新版无错，canvas_islands.title_locked 列存在。
 *   AC-存量默认 0：v36 状态的岛升级后 title_locked 全为 0，行数不变、其余字段一致。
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
async function lockedOf(db: FakeDb, id: string): Promise<number | null> {
  const [r] = await db.select<Array<{ title_locked: number }>>(
    'SELECT title_locked FROM canvas_islands WHERE id=?', [id],
  );
  return r?.title_locked ?? null;
}

/** v36 状态下 seed 两个不同锚的岛：book 锚 / project 锚。升级后均应 title_locked = 0。 */
async function seedV36(db: FakeDb) {
  // iBook：book 锚岛
  await db.execute(
    `INSERT INTO canvas_islands (id, book_id, project_id, title, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    ['iBook', 'book-A', null, '岛A', 0, 0, 0, 2010],
  );
  // iProj：project 锚岛（综合区），已 pin
  await db.execute(
    `INSERT INTO canvas_islands (id, book_id, project_id, title, position_x, position_y, position_locked, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    ['iProj', null, 'proj-1', '岛B', 10, 20, 1, 2011],
  );
}

describe('迁移 v37 · 群岛落岛地基（title_locked）', () => {
  it('AC-列就位：全新空库跑到最新版无错，canvas_islands.title_locked 列存在', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await columns(db, 'canvas_islands')).toContain('title_locked');
  });

  it('AC-存量默认 0 + 零丢失：v36 seed 升级后 title_locked 全为 0，其余字段不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 36);
    await seedV36(db);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    // 存量岛都是自动名（未锁）
    expect(await lockedOf(db, 'iBook')).toBe(0);
    expect(await lockedOf(db, 'iProj')).toBe(0);

    // 零丢失：行数不变
    const [{ nc }] = await db.select<Array<{ nc: number }>>('SELECT COUNT(*) AS nc FROM canvas_islands');
    expect(nc).toBe(2);
    // 其余字段一行不动（抽 iProj 校验）
    const [iProj] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_islands WHERE id=?', ['iProj']);
    expect(iProj).toMatchObject({
      id: 'iProj', book_id: null, project_id: 'proj-1', title: '岛B',
      position_x: 10, position_y: 20, position_locked: 1, title_locked: 0,
    });
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、值不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 36);
    await seedV36(db);
    await mig(db);
    await mig(db); // 再跑一次
    expect(await version(db)).toBe(LATEST);
    expect(await lockedOf(db, 'iBook')).toBe(0);
  });
});

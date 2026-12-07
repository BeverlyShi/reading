// @vitest-environment node
/**
 * migration.v89.test.ts — 写作卡片「收起」列的迁移冒烟（卡片引用与关联卡 · 批 1）
 *
 * 骨架同 migration.v84.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-加列：canvas_cards 多出 collapsed 列。
 *   AC-默认 0：只给必填列插入的卡，收起位是 0（存量卡都在画布上）。
 *   AC-重放幂等：版本拨回 88 重跑 migrate()（v89 的 ADD COLUMN 会撞 duplicate column），
 *     版本回到最新、存量卡片行不变。
 */
import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '@reading/core/db';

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

async function insertCard(db: FakeDb, id: string, extra?: { collapsed: number }) {
  if (extra) {
    await db.execute(
      `INSERT INTO canvas_cards (id, scope_kind, scope_id, x, y, title, doc_json, collapsed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, 'book', 'bk-1', 10, 20, '术语', '', extra.collapsed, 1000, 1000],
    );
    return;
  }
  await db.execute(
    'INSERT INTO canvas_cards (id, scope_kind, scope_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    [id, 'book', 'bk-1', 1000, 1000],
  );
}

describe('迁移 v89 · 写作卡片收起列', () => {
  it('AC-加列：canvas_cards 有 collapsed，可写可读', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_cards)');
    expect(cols.map(c => c.name)).toContain('collapsed');

    await insertCard(db, 'card-1', { collapsed: 1 });
    const [row] = await db.select<Array<{ collapsed: number }>>(
      'SELECT collapsed FROM canvas_cards WHERE id = ?', ['card-1'],
    );
    expect(row.collapsed).toBe(1);
  });

  it('AC-默认 0：不给收起位的卡默认在画布上', async () => {
    const db = makeDb();
    await mig(db);

    await insertCard(db, 'card-min');
    const [row] = await db.select<Array<{ collapsed: number }>>(
      'SELECT collapsed FROM canvas_cards WHERE id = ?', ['card-min'],
    );
    expect(row.collapsed).toBe(0);
  });

  it('AC-重放幂等：版本拨回 88 重放 v89，版本回到最新、卡片行不变', async () => {
    const db = makeDb();
    await mig(db);
    await insertCard(db, 'card-replay', { collapsed: 1 });
    const before = await db.select('SELECT * FROM canvas_cards ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 88');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_cards ORDER BY id')).toEqual(before);
  });
});

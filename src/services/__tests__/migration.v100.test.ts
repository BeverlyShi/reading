// @vitest-environment node
/**
 * migration.v100.test.ts — 资料「未读」位的迁移冒烟（资料库未读提示，v100 加列 + v101 回填）
 *
 * 骨架同 migration.v89.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-加列：books 多出 first_opened_at。
 *   AC-存量回填：v99 状态下 seed 的书，迁移后 first_opened_at = created_at（算已读）。
 *   AC-新书未读：迁到最新后新插入的书 first_opened_at 为 NULL。
 *   AC-连跑幂等：migrate() 连跑两次，版本仍是最新、行不变。
 *   AC-重放幂等：版本拨回 99 重放（v100 走 duplicate column 窄验证，v101 是 DML 重跑不报错），
 *     版本回到最新；重放会把未读行一并回填成已读，见 v101 注释里的取舍。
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

/** 手工把 schema 铺到指定版本（不走 migrate()，用于制造「升级前」的库） */
async function applyUpTo(db: FakeDb, target: number) {
  await db.execute('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL DEFAULT 0)');
  await db.execute('INSERT INTO schema_version VALUES (0)');
  for (const m of MIGRATIONS) {
    if (m.version > target) break;
    await db.execute(m.sql);
  }
  await db.execute('UPDATE schema_version SET version = ?', [target]);
}

async function insertBook(db: FakeDb, id: string, createdAt: number) {
  await db.execute(
    'INSERT INTO books (id, file_path, title, author, language, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, `/${id}.epub`, id, '作者', 'zh', createdAt],
  );
}

async function firstOpenedAt(db: FakeDb, id: string): Promise<number | null> {
  const [row] = await db.select<Array<{ first_opened_at: number | null }>>(
    'SELECT first_opened_at FROM books WHERE id = ?', [id],
  );
  return row.first_opened_at;
}

describe('迁移 v100 · 资料未读位', () => {
  it('AC-加列：books 有 first_opened_at', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(books)');
    expect(cols.map(c => c.name)).toContain('first_opened_at');
  });

  it('AC-存量回填：v99 的存量书迁移后 first_opened_at = created_at', async () => {
    const db = makeDb();
    await applyUpTo(db, 99);
    await insertBook(db, 'old-book', 1700);

    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await firstOpenedAt(db, 'old-book')).toBe(1700);
  });

  it('AC-新书未读：迁移后新插入的书 first_opened_at 为 NULL', async () => {
    const db = makeDb();
    await mig(db);
    await insertBook(db, 'new-book', 2000);

    expect(await firstOpenedAt(db, 'new-book')).toBeNull();
  });

  it('AC-连跑幂等：再跑一次 migrate()，版本与行都不变', async () => {
    const db = makeDb();
    await mig(db);
    await insertBook(db, 'new-book', 2000);
    const before = await db.select('SELECT * FROM books ORDER BY id');

    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM books ORDER BY id')).toEqual(before);
  });

  it('AC-重放幂等：版本拨回 99 重放，不报错、版本回到最新', async () => {
    const db = makeDb();
    await mig(db);
    await insertBook(db, 'old-book', 1700);
    await db.execute('UPDATE books SET first_opened_at = 1800 WHERE id = ?', ['old-book']);

    await db.execute('UPDATE schema_version SET version = 99');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    // 已读的书重放不会被回填覆盖（WHERE first_opened_at IS NULL）
    expect(await firstOpenedAt(db, 'old-book')).toBe(1800);
  });
});

// @vitest-environment node
/**
 * migration.v61.test.ts — C1 结构感知切块：paragraph_chunks.struct_group_id 列迁移冒烟
 *
 * v61 只对 paragraph_chunks 追加 struct_group_id 列，纯 ALTER ADD COLUMN。覆盖：
 *   AC-列就位：全新空库跑到最新版无错，struct_group_id 列已就位。
 *   AC-存量兼容：v60 状态下 seed 的存量 chunk 迁移后 struct_group_id 为 NULL（无结构组信息）。
 *   AC-幂等：连跑两次 migrate() 版本停在最新，不报错。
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

describe('迁移 v61 · paragraph_chunks.struct_group_id（C1 结构感知切块）', () => {
  it('AC-列就位：全新空库跑到最新版无错，struct_group_id 列已就位', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await columns(db, 'paragraph_chunks')).toContain('struct_group_id');
  });

  it('AC-存量兼容：v60 状态下的存量 chunk 迁移后 struct_group_id 为 NULL', async () => {
    const db = makeDb();
    await applyUpTo(db, 60);
    await db.execute(
      `INSERT INTO books (id, file_path, title, created_at) VALUES (?, ?, ?, ?)`,
      ['book1', '/tmp/book1.epub', '存量书', 1000],
    );
    await db.execute(
      `INSERT INTO chapter_chunks
         (id, book_id, chapter_href, char_count, summary_order, extraction_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['cc1', 'book1', 'ch1.xhtml', 100, 0, 'done', 1000, 1000],
    );
    await db.execute(
      `INSERT INTO paragraph_chunks (id, book_id, chapter_chunk_id, text, char_count, seq)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['pc-old', 'book1', 'cc1', '存量段落', 4, 0],
    );

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const rows = await db.select<Array<{ id: string; struct_group_id: string | null }>>(
      'SELECT id, struct_group_id FROM paragraph_chunks WHERE id = ?', ['pc-old'],
    );
    expect(rows).toEqual([{ id: 'pc-old', struct_group_id: null }]);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新，不报错', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });
});

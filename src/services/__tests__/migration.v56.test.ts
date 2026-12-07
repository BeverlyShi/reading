// @vitest-environment node
/**
 * migration.v56.test.ts — BEV-377 第二步：chunk_fts（FTS5 虚表）迁移冒烟
 *
 * v56 只新建一张虚表，不改动既有结构。覆盖：
 *   AC-建表：全新空库跑到最新版无错，chunk_fts 就位。
 *   AC-可用：node:sqlite（内建 SQLite，含 FTS5）插入 + MATCH + bm25 排序均可用
 *     ——与 Rust 侧 fts.rs 的 fts5_virtual_table_works_in_memory_sqlite 互为印证。
 *   AC-幂等：连跑两次 migrate() 版本停在最新、表不重复报错。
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
async function tableExists(db: FakeDb, name: string): Promise<boolean> {
  const rows = await db.select<Array<{ name: string }>>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name=?", [name],
  );
  return rows.length > 0;
}

describe('迁移 v56 · chunk_fts（BM25 通路 FTS5 虚表）', () => {
  it('AC-建表：全新空库跑到最新版无错，chunk_fts 就位', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await tableExists(db, 'chunk_fts')).toBe(true);
  });

  it('AC-可用：插入 + MATCH + bm25 排序均可用', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute(
      'INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?,?,?)',
      ['英伟达 cuda 生态', 'p1', 'b1'],
    );
    await db.execute(
      'INSERT INTO chunk_fts (tokens, chunk_id, book_id) VALUES (?,?,?)',
      ['今天 天气 不错', 'p2', 'b1'],
    );

    const rows = await db.select<Array<{ chunk_id: string }>>(
      "SELECT chunk_id FROM chunk_fts WHERE chunk_fts MATCH ? ORDER BY bm25(chunk_fts)", ['cuda'],
    );
    expect(rows).toEqual([{ chunk_id: 'p1' }]);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新，不报错', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });
});

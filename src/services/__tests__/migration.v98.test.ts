// @vitest-environment node
/**
 * migration.v98.test.ts — wiki 页面归属表的迁移冒烟（问题导向知识库 · 批 2d）
 *
 * 骨架同 migration.v89.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-建表：wiki_page_state 存在，两个标位默认 0，审查两列可空。
 *   AC-主键：同一 (root, rel) 只有一行，换根同名页各算各的。
 *   AC-重放幂等：版本拨回 97 重跑 migrate()，版本回到最新、存量行不变。
 *   AC-漂移自愈：版本已在最新但表被删掉（多分支共用开发库），migrate() 补建回来。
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

async function insertState(db: FakeDb, root: string, rel: string, hash = 'h1') {
  await db.execute(
    'INSERT INTO wiki_page_state (root, rel, last_seen_hash, updated_at) VALUES (?, ?, ?, ?)',
    [root, rel, hash, 1000],
  );
}

describe('迁移 v98 · wiki 页面归属表', () => {
  it('AC-建表：两个标位默认 0，审查两列默认空', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    await insertState(db, '/wiki', 'questions/a.md');
    const [row] = await db.select<Array<{
      edited_by_user: number; edited_by_ai: number; review_snapshot: string | null; reviewed_at: number | null;
    }>>('SELECT * FROM wiki_page_state WHERE rel = ?', ['questions/a.md']);
    expect(row.edited_by_user).toBe(0);
    expect(row.edited_by_ai).toBe(0);
    expect(row.review_snapshot).toBeNull();
    expect(row.reviewed_at).toBeNull();
  });

  it('AC-主键：同根同页只有一行，换根同名页各算各的', async () => {
    const db = makeDb();
    await mig(db);

    await insertState(db, '/wiki-a', 'questions/a.md');
    await insertState(db, '/wiki-b', 'questions/a.md');
    await expect(insertState(db, '/wiki-a', 'questions/a.md')).rejects.toThrow();

    const rows = await db.select<Array<{ root: string }>>('SELECT root FROM wiki_page_state ORDER BY root');
    expect(rows.map(r => r.root)).toEqual(['/wiki-a', '/wiki-b']);
  });

  it('AC-重放幂等：版本拨回 97 重跑，版本回到最新、存量行不变', async () => {
    const db = makeDb();
    await mig(db);
    await insertState(db, '/wiki', 'questions/a.md');
    const before = await db.select('SELECT * FROM wiki_page_state ORDER BY rel');

    await db.execute('UPDATE schema_version SET version = 97');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM wiki_page_state ORDER BY rel')).toEqual(before);
  });

  it('AC-漂移自愈：版本已最新但表没了，重跑 migrate() 补建回来', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute('DROP TABLE wiki_page_state');

    await mig(db);
    await insertState(db, '/wiki', 'questions/a.md');
    const rows = await db.select<Array<{ rel: string }>>('SELECT rel FROM wiki_page_state');
    expect(rows).toHaveLength(1);
  });
});

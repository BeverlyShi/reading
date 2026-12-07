// @vitest-environment node
/**
 * migration.v60.test.ts — 提炼框架型分支：维度簇二级提纲列迁移冒烟
 *
 * v60 只对 canvas_clusters 追加 outline_json 列，纯 ALTER ADD COLUMN。覆盖：
 *   AC-列就位：全新空库跑到最新版无错，outline_json 列已就位。
 *   AC-存量兼容：v59 状态下 seed 的存量簇迁移后 outline_json 为 NULL（无提纲）。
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

describe('迁移 v60 · canvas_clusters.outline_json（维度簇二级提纲）', () => {
  it('AC-列就位：全新空库跑到最新版无错，outline_json 列已就位', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await columns(db, 'canvas_clusters')).toContain('outline_json');
  });

  it('AC-存量兼容：v59 状态下的存量簇迁移后 outline_json 为 NULL', async () => {
    const db = makeDb();
    await applyUpTo(db, 59);
    await db.execute(
      `INSERT INTO canvas_clusters
         (id, book_id, project_id, title, cluster_source, position_x, position_y, position_locked, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['clu-old', 'book1', null, '存量簇', 'ai', 0, 0, 0, 1000],
    );

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const rows = await db.select<Array<{ id: string; outline_json: string | null }>>(
      'SELECT id, outline_json FROM canvas_clusters WHERE id = ?', ['clu-old'],
    );
    expect(rows).toEqual([{ id: 'clu-old', outline_json: null }]);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新，不报错', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });
});

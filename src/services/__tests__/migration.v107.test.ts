// @vitest-environment node
/**
 * migration.v107.test.ts — 订阅未看消息一次性清零的迁移冒烟
 *
 * 骨架同 migration.v98.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-清零：停在 v106 的库里 unseen/seen/saved/ignored/archived 各一条，升到最新后只有 unseen
 *            变成 seen，其余状态原样。
 *   AC-之后新到：迁移完成后新插入的条目仍按默认 unseen 入库（只清「这一刻之前」的）。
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

async function insertItem(db: FakeDb, id: string, status?: string) {
  if (status) {
    await db.execute(
      'INSERT INTO feed_items (id, feed_id, guid, title, fetched_at, status) VALUES (?, ?, ?, ?, ?, ?)',
      [id, 'f1', id, id, 1000, status],
    );
  } else {
    await db.execute(
      'INSERT INTO feed_items (id, feed_id, guid, title, fetched_at) VALUES (?, ?, ?, ?, ?)',
      [id, 'f1', id, id, 1000],
    );
  }
}

describe('迁移 v107 · 订阅未看消息一次性清零', () => {
  it('AC-清零：只有 unseen 变 seen，其余状态不动', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute(
      'INSERT INTO feeds (id, title, url, created_at) VALUES (?, ?, ?, ?)',
      ['f1', 'f1', 'https://f1.example.com/feed.xml', 0],
    );
    for (const s of ['unseen', 'seen', 'saved', 'ignored', 'archived']) {
      await insertItem(db, s, s);
    }

    await db.execute('UPDATE schema_version SET version = 106');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    const rows = await db.select<Array<{ id: string; status: string }>>(
      'SELECT id, status FROM feed_items ORDER BY id',
    );
    expect(rows).toEqual([
      { id: 'archived', status: 'archived' },
      { id: 'ignored', status: 'ignored' },
      { id: 'saved', status: 'saved' },
      { id: 'seen', status: 'seen' },
      { id: 'unseen', status: 'seen' },
    ]);
  });

  it('AC-之后新到：迁移完成后新入库的条目仍是 unseen', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute(
      'INSERT INTO feeds (id, title, url, created_at) VALUES (?, ?, ?, ?)',
      ['f1', 'f1', 'https://f1.example.com/feed.xml', 0],
    );
    await insertItem(db, 'fresh');

    const [row] = await db.select<Array<{ status: string }>>("SELECT status FROM feed_items WHERE id = 'fresh'");
    expect(row.status).toBe('unseen');
  });
});

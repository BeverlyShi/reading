// @vitest-environment node
/**
 * migration.v83.test.ts — 画布写作卡片表的迁移冒烟（画布交互重构 · 批 1）
 *
 * 骨架同 migration.v81.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-建表：canvas_cards 就位、列齐、可写可读，范围索引在。
 *   AC-默认值：只给必填列也能插入（标题 / 正文 / 坐标各有默认）。
 *   AC-重放幂等：版本拨回 82 重跑 migrate()，版本回到最新、存量卡片行不变。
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

const DOC = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] });

describe('迁移 v83 · 画布写作卡片表', () => {
  it('AC-建表：列齐、可写可读，范围索引在', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_cards)');
    // collapsed 是 v89 后加的（migration.v89.test.ts）：这里跑的是整条迁移链，列表得带上它
    expect(cols.map(c => c.name)).toEqual(
      ['id', 'scope_kind', 'scope_id', 'x', 'y', 'title', 'doc_json', 'created_at', 'updated_at', 'collapsed'],
    );

    await db.execute(
      `INSERT INTO canvas_cards (id, scope_kind, scope_id, x, y, title, doc_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['card-1', 'project', 'prj-1', 120.5, -40, '压力三连症', DOC, 1000, 2000],
    );
    const [row] = await db.select<Array<{ x: number; title: string; doc_json: string }>>(
      'SELECT x, title, doc_json FROM canvas_cards WHERE id = ?', ['card-1'],
    );
    expect(row.x).toBe(120.5);
    expect(row.title).toBe('压力三连症');
    expect(JSON.parse(row.doc_json)).toMatchObject({ type: 'doc' });

    const idx = await db.select<Array<{ name: string }>>('PRAGMA index_list(canvas_cards)');
    expect(idx.map(i => i.name)).toContain('idx_canvas_cards_scope');
  });

  it('AC-默认值：只给必填列也能插入，空白卡就是空标题空正文', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute(
      'INSERT INTO canvas_cards (id, scope_kind, scope_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['card-blank', 'book', 'bk-1', 1000, 1000],
    );
    const [row] = await db.select<Array<{ x: number; y: number; title: string; doc_json: string }>>(
      'SELECT x, y, title, doc_json FROM canvas_cards WHERE id = ?', ['card-blank'],
    );
    expect(row).toEqual({ x: 0, y: 0, title: '', doc_json: '' });
  });

  it('AC-重放幂等：版本拨回 82 重放 v83，版本回到最新、卡片行不变', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute(
      `INSERT INTO canvas_cards (id, scope_kind, scope_id, x, y, title, doc_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['card-replay', 'project', 'prj-1', 10, 20, '重放前后都该一样', DOC, 1000, 1000],
    );
    const before = await db.select('SELECT * FROM canvas_cards ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 82');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_cards ORDER BY id')).toEqual(before);
  });
});

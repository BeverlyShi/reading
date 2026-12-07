// @vitest-environment node
/**
 * migration.v84.test.ts — 画布组件库表的迁移冒烟（画布交互重构 · 批 2）
 *
 * 骨架同 migration.v83.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-建表：canvas_components 就位、列齐、可写可读。
 *   AC-默认值：只给必填列也能插入（高度 160、字段空数组）。
 *   AC-重放幂等：版本拨回 83 重跑 migrate()，版本回到最新、存量组件行不变。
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

const FIELDS = JSON.stringify([{ key: 'date', label: '日期', default: '2025-02-02' }]);

describe('迁移 v84 · 画布组件库表', () => {
  it('AC-建表：列齐、可写可读', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_components)');
    // version / origin 是 v96 加的、status 是 v97 加的：存量行吃 DEFAULT（1 / 'user' / 'published'）
    expect(cols.map(c => c.name)).toEqual(
      ['id', 'name', 'height', 'fields_json', 'body', 'source', 'created_at',
        'version', 'origin', 'status'],
    );

    await db.execute(
      `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['comp-1', '旅行行程', 220, FIELDS, '<div>体</div>', '<!--@component-->', 1000],
    );
    const [row] = await db.select<Array<{ name: string; height: number; fields_json: string }>>(
      'SELECT name, height, fields_json FROM canvas_components WHERE id = ?', ['comp-1'],
    );
    expect(row.name).toBe('旅行行程');
    expect(row.height).toBe(220);
    expect(JSON.parse(row.fields_json)).toHaveLength(1);
  });

  it('AC-默认值：不给高度与字段也能插入', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute(
      'INSERT INTO canvas_components (id, name, body, source, created_at) VALUES (?, ?, ?, ?, ?)',
      ['comp-min', '极简', '<div>体</div>', '原文', 1000],
    );
    const [row] = await db.select<Array<{ height: number; fields_json: string }>>(
      'SELECT height, fields_json FROM canvas_components WHERE id = ?', ['comp-min'],
    );
    expect(row).toEqual({ height: 160, fields_json: '[]' });
  });

  it('AC-重放幂等：版本拨回 83 重放 v84，版本回到最新、组件行不变', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute(
      `INSERT INTO canvas_components (id, name, height, fields_json, body, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ['comp-replay', '旅行行程', 220, FIELDS, '<div>体</div>', '原文', 1000],
    );
    const before = await db.select('SELECT * FROM canvas_components ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 83');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_components ORDER BY id')).toEqual(before);
  });
});

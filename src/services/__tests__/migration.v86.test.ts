// @vitest-environment node
/**
 * migration.v86.test.ts — 画布模板区域表的迁移冒烟（画布布局模板 · 批 2）
 *
 * 骨架同 migration.v85.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-建表：canvas_regions 就位、列齐、可写可读。
 *   AC-默认值：只给必填列也能插入（名字空串、模型 list、参数 {}、槽位 []、格数 1×1）。
 *   AC-重放幂等：版本拨回 85 重跑 migrate()，版本回到最新、存量区域行不变。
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

const SOURCE = "({ name: '时间轴', slotModel: 'list', layout: function(){}, skin: function(){} })";
const SLOTS = '[{"id":"s1","label":"一周后"}]';
const COLS = [
  'id', 'scope_kind', 'scope_id', 'name', 'slot_model', 'source',
  'x', 'y', 'params_json', 'slots_json', 'rows', 'cols', 'created_at', 'updated_at',
];

describe('迁移 v86 · 画布模板区域表', () => {
  it('AC-建表：列齐、可写可读', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_regions)');
    expect(cols.map(c => c.name)).toEqual(COLS);

    await db.execute(
      `INSERT INTO canvas_regions
         (id, scope_kind, scope_id, name, slot_model, source, x, y, params_json, slots_json, rows, cols, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['rg-1', 'project', 'p-1', '时间轴', 'list', SOURCE, 120, -40, '{"spacing":200}', SLOTS, 1, 1, 1000, 1000],
    );
    const [row] = await db.select<Array<{ scope_id: string; name: string; x: number; slots_json: string }>>(
      'SELECT scope_id, name, x, slots_json FROM canvas_regions WHERE id = ?', ['rg-1'],
    );
    expect(row).toEqual({ scope_id: 'p-1', name: '时间轴', x: 120, slots_json: SLOTS });
  });

  it('AC-默认值：只给 id / 范围 / 时间也能插入', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute(
      'INSERT INTO canvas_regions (id, scope_kind, scope_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      ['rg-min', 'book', 'b-1', 1000, 1000],
    );
    const [row] = await db.select<Array<Record<string, unknown>>>(
      'SELECT name, slot_model, source, x, y, params_json, slots_json, rows, cols FROM canvas_regions WHERE id = ?',
      ['rg-min'],
    );
    expect(row).toEqual({
      name: '', slot_model: 'list', source: '', x: 0, y: 0,
      params_json: '{}', slots_json: '[]', rows: 1, cols: 1,
    });
  });

  it('AC-重放幂等：版本拨回 85 重放 v86，版本回到最新、区域行不变', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute(
      `INSERT INTO canvas_regions (id, scope_kind, scope_id, name, slot_model, source, slots_json, rows, cols, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['rg-replay', 'project', 'p-1', '四象限', 'grid', SOURCE, SLOTS, 2, 2, 1000, 1000],
    );
    const before = await db.select('SELECT * FROM canvas_regions ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 85');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_regions ORDER BY id')).toEqual(before);
  });
});

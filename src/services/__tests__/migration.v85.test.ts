// @vitest-environment node
/**
 * migration.v85.test.ts — 画布模板库表的迁移冒烟（画布布局模板 · 批 1）
 *
 * 骨架同 migration.v84.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-建表：canvas_templates 就位、列齐、可写可读。
 *   AC-默认值：只给必填列也能插入（名字空串、槽位模型 list、代码空串）。
 *   AC-重放幂等：版本拨回 84 重跑 migrate()，版本回到最新、存量模板行不变。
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

describe('迁移 v85 · 画布模板库表', () => {
  it('AC-建表：列齐、可写可读', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_templates)');
    // version / origin 是 v96 加的、status 是 v97 加的：存量行吃 DEFAULT（1 / 'user' / 'published'）
    expect(cols.map(c => c.name)).toEqual(
      ['id', 'name', 'slot_model', 'source', 'created_at', 'version', 'origin', 'status'],
    );

    await db.execute(
      'INSERT INTO canvas_templates (id, name, slot_model, source, created_at) VALUES (?, ?, ?, ?, ?)',
      ['tpl-1', '时间轴', 'list', SOURCE, 1000],
    );
    const [row] = await db.select<Array<{ name: string; slot_model: string; source: string }>>(
      'SELECT name, slot_model, source FROM canvas_templates WHERE id = ?', ['tpl-1'],
    );
    expect(row).toEqual({ name: '时间轴', slot_model: 'list', source: SOURCE });
  });

  it('AC-默认值：只给 id 与时间也能插入', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute('INSERT INTO canvas_templates (id, created_at) VALUES (?, ?)', ['tpl-min', 1000]);
    const [row] = await db.select<Array<{ name: string; slot_model: string; source: string }>>(
      'SELECT name, slot_model, source FROM canvas_templates WHERE id = ?', ['tpl-min'],
    );
    expect(row).toEqual({ name: '', slot_model: 'list', source: '' });
  });

  it('AC-重放幂等：版本拨回 84 重放 v85，版本回到最新、模板行不变', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute(
      'INSERT INTO canvas_templates (id, name, slot_model, source, created_at) VALUES (?, ?, ?, ?, ?)',
      ['tpl-replay', '四象限', 'grid', SOURCE, 1000],
    );
    const before = await db.select('SELECT * FROM canvas_templates ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 84');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_templates ORDER BY id')).toEqual(before);
  });
});

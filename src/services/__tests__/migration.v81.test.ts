// @vitest-environment node
/**
 * migration.v81.test.ts — 材料积木列（大纲 2.0 · 批次二）的迁移冒烟
 *
 * 骨架同 migration.v74_v78.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-列就位：canvas_materials 多出 block_json，且可写可读。
 *   AC-存量不回填：v79 状态下 seed 的纯文本材料，迁移后 block_json 为 NULL、content 一个字不动
 *     （空列语义上就是一块文本积木，读取侧降级）。
 *   AC-重放幂等：版本拨回 79 重跑 migrate()，版本回到最新、数据不变。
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

const BLOCK = JSON.stringify({ type: 'list', title: '三连症的表现', items: ['注意力涣散', '情绪易激惹'] });

describe('迁移 v81 · 材料积木列', () => {
  it('AC-列就位：block_json 可写可读，与 content 双写并存', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_materials)');
    expect(cols.map(c => c.name)).toContain('block_json');

    await db.execute(
      `INSERT INTO canvas_materials
         (id, cluster_id, content, block_json, role, source_message_id, origin, order_index, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['mat-block', 'clu-1', '三连症的表现\n注意力涣散\n情绪易激惹', BLOCK, 'evidence', 'msg-1', 'ai', 1000, 2000],
    );
    const [row] = await db.select<Array<{ content: string; block_json: string }>>(
      'SELECT content, block_json FROM canvas_materials WHERE id = ?', ['mat-block'],
    );
    expect(JSON.parse(row.block_json)).toMatchObject({ type: 'list', title: '三连症的表现' });
    expect(row.content).toBe('三连症的表现\n注意力涣散\n情绪易激惹');
  });

  it('AC-存量不回填：v79 的纯文本材料迁移后 block_json 为空、content 不动', async () => {
    const db = makeDb();
    await applyUpTo(db, 79);
    await db.execute(
      `INSERT INTO canvas_materials
         (id, cluster_id, content, role, source_message_id, origin, order_index, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['mat-old', 'clu-old', '存量的一段纯文本材料', null, null, 'ai', 1000, 1000],
    );

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const [row] = await db.select<Array<{ content: string; block_json: string | null }>>(
      'SELECT content, block_json FROM canvas_materials WHERE id = ?', ['mat-old'],
    );
    expect(row).toEqual({ content: '存量的一段纯文本材料', block_json: null });
  });

  it('AC-重放幂等：版本拨回 79 重放 v81，版本回到最新、材料行不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 79);
    await db.execute(
      `INSERT INTO canvas_materials
         (id, cluster_id, content, role, source_message_id, origin, order_index, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['mat-replay', 'clu-old', '重放前后都该一样', 'example', 'msg-1', 'ai', 1000, 1000],
    );
    await mig(db);
    const before = await db.select('SELECT * FROM canvas_materials ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 79');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_materials ORDER BY id')).toEqual(before);
  });
});

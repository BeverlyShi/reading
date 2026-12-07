// @vitest-environment node
/**
 * migration.v88.test.ts — 写作卡片媒体登记表的迁移冒烟（写作卡片内嵌媒体块 · 批 1）
 *
 * 骨架同 migration.v84.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-建表：canvas_card_media 就位、列齐、可写可读。
 *   AC-默认值：只给必填列也能插入（mime / file_name 空串、size 0）。
 *   AC-单卡去重：同卡同 hash 插第二条被 UNIQUE 拦下；换张卡照插不误。
 *   AC-重放幂等：版本拨回 87 重跑 migrate()，版本回到最新、存量行不变。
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

const INSERT = `INSERT INTO canvas_card_media (id, card_id, hash, kind, ext, mime, file_name, size, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

describe('迁移 v88 · 写作卡片媒体登记表', () => {
  it('AC-建表：列齐、可写可读', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_card_media)');
    expect(cols.map(c => c.name)).toEqual(
      ['id', 'card_id', 'hash', 'kind', 'ext', 'mime', 'file_name', 'size', 'created_at'],
    );

    await db.execute(INSERT, ['m-1', 'card-1', 'abc123', 'image', 'png', 'image/png', '截图.png', 4096, 1000]);
    const [row] = await db.select<Array<{ kind: string; ext: string; mime: string; size: number }>>(
      'SELECT kind, ext, mime, size FROM canvas_card_media WHERE id = ?', ['m-1'],
    );
    expect(row).toEqual({ kind: 'image', ext: 'png', mime: 'image/png', size: 4096 });
  });

  it('AC-默认值：不给 mime / 文件名 / 大小也能插入', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute(
      'INSERT INTO canvas_card_media (id, card_id, hash, kind, ext, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['m-min', 'card-1', 'hash-min', 'audio', 'mp3', 1000],
    );
    const [row] = await db.select<Array<{ mime: string; file_name: string; size: number }>>(
      'SELECT mime, file_name, size FROM canvas_card_media WHERE id = ?', ['m-min'],
    );
    expect(row).toEqual({ mime: '', file_name: '', size: 0 });
  });

  it('AC-单卡去重：同卡同 hash 插不进第二条，换张卡照插', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute(INSERT, ['m-a', 'card-1', 'same-hash', 'image', 'png', '', '', 0, 1000]);
    await expect(
      db.execute(INSERT, ['m-b', 'card-1', 'same-hash', 'image', 'png', '', '', 0, 1001]),
    ).rejects.toThrow();

    await db.execute(INSERT, ['m-c', 'card-2', 'same-hash', 'image', 'png', '', '', 0, 1002]);
    const rows = await db.select<Array<{ id: string }>>('SELECT id FROM canvas_card_media ORDER BY id');
    expect(rows.map(r => r.id)).toEqual(['m-a', 'm-c']);
  });

  it('AC-重放幂等：版本拨回 87 重放 v88，版本回到最新、登记行不变', async () => {
    const db = makeDb();
    await mig(db);
    await db.execute(INSERT, ['m-replay', 'card-1', 'h', 'video', 'mp4', 'video/mp4', 'a.mp4', 99, 1000]);
    const before = await db.select('SELECT * FROM canvas_card_media ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 87');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_card_media ORDER BY id')).toEqual(before);
  });
});

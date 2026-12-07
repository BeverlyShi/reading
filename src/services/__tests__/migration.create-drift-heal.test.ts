// @vitest-environment node
/**
 * migration.create-drift-heal.test.ts — 纯建表迁移的结构漂移自愈（写作卡片内嵌媒体块 · 批 1 修）
 *
 * 背景：多条开发分支共用同一个开发库。甲分支先把 schema_version 推到 88，乙分支上的 v88
 * 迁移就被 migrate() 主循环的 `m.version > current` 永远跳过——版本号说建过了，表其实
 * 从没建出来，运行时一路 "no such table: canvas_card_media"。
 *
 * 骨架同 migration.v88.test.ts：node:sqlite 直接驱动生产迁移代码。覆盖：
 *   AC-自愈：版本人为设成最新且一张表都没有 → migrate() 把表和两条索引补回来，版本不动。
 *   AC-不空转：正常迁移出来的库再跑一次，不触发任何补建（无「漂移自愈」告警）。
 *   AC-解析器不越界：混有 ALTER / INSERT 的迁移返回 null，不参与自愈。
 *   AC-解析器识别：CREATE TABLE + CREATE [UNIQUE] INDEX 的批次解析出建表名。
 */
import { describe, it, expect, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate, parseCreateIfNotExistsStatements } from '@reading/core/db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;
// 建 canvas_card_media 的那条迁移未必是最后一条（并行分支的迁移会排在它后面），
// 自愈告警报的是那一条的版本号，按 sql 现找而不是写死
const MEDIA_VERSION = MIGRATIONS.find(m => m.sql.includes('canvas_card_media'))!.version;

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

describe('纯建表迁移的结构漂移自愈', () => {
  it('AC-自愈：版本已是最新但表没建 → 补建 canvas_card_media 与两条索引，版本不动', async () => {
    const db = makeDb();
    // 共用开发库的现场：版本号被别的分支推到了最新，本分支的建表却从没跑过
    await db.execute('CREATE TABLE schema_version (version INTEGER NOT NULL DEFAULT 0)');
    await db.execute('INSERT INTO schema_version VALUES (?)', [LATEST]);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mig(db);
    const healed = warn.mock.calls.map(c => String(c[0]));
    warn.mockRestore();

    expect(await version(db)).toBe(LATEST);
    expect(healed.some(msg => msg.includes(`v${MEDIA_VERSION} 漂移自愈`))).toBe(true);

    const cols = await db.select<Array<{ name: string }>>('PRAGMA table_info(canvas_card_media)');
    expect(cols.map(c => c.name)).toEqual(
      ['id', 'card_id', 'hash', 'kind', 'ext', 'mime', 'file_name', 'size', 'created_at'],
    );

    const idx = await db.select<Array<{ name: string }>>(
      `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='canvas_card_media'
         AND name LIKE 'idx_%' ORDER BY name`,
    );
    expect(idx.map(r => r.name)).toEqual(
      ['idx_canvas_card_media_card', 'idx_canvas_card_media_dedup'],
    );

    // 补建出来的表真能用（去重索引也真生效）
    const INSERT = `INSERT INTO canvas_card_media (id, card_id, hash, kind, ext, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)`;
    await db.execute(INSERT, ['m-1', 'card-1', 'h', 'image', 'png', 1000]);
    await expect(db.execute(INSERT, ['m-2', 'card-1', 'h', 'image', 'png', 1001])).rejects.toThrow();
  });

  it('AC-不空转：表都在时不重复补建', async () => {
    const db = makeDb();
    await mig(db);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mig(db);
    const calls = warn.mock.calls.map(c => String(c[0]));
    warn.mockRestore();

    expect(calls.filter(msg => msg.includes('漂移自愈'))).toEqual([]);
    expect(await version(db)).toBe(LATEST);
  });

  it('AC-解析器不越界：混有 ALTER / INSERT 的 sql 返回 null', () => {
    expect(parseCreateIfNotExistsStatements(`
      CREATE TABLE IF NOT EXISTS foo (id TEXT PRIMARY KEY);
      ALTER TABLE bar ADD COLUMN baz TEXT;
    `)).toBeNull();

    expect(parseCreateIfNotExistsStatements(`
      CREATE TABLE IF NOT EXISTS foo (id TEXT PRIMARY KEY);
      INSERT INTO foo (id) VALUES ('x');
    `)).toBeNull();

    // 没有 IF NOT EXISTS 的建表重放不幂等，同样不接
    expect(parseCreateIfNotExistsStatements('CREATE TABLE foo (id TEXT);')).toBeNull();
    expect(parseCreateIfNotExistsStatements('  -- 只有注释\n')).toBeNull();
  });

  it('AC-解析器识别：CREATE TABLE + CREATE [UNIQUE] INDEX 批次解析出建表名', () => {
    const parsed = parseCreateIfNotExistsStatements(`
      -- 注释不算语句
      CREATE TABLE IF NOT EXISTS foo (id TEXT PRIMARY KEY, k TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS bar (id TEXT PRIMARY KEY);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_foo_k ON foo(k);
      CREATE INDEX IF NOT EXISTS idx_bar_id ON bar(id);
    `);
    expect(parsed).toEqual({ tables: ['foo', 'bar'] });

    // 只建索引的批次：解析得出但 tables 为空，自愈按设计跳过
    expect(parseCreateIfNotExistsStatements(
      'CREATE INDEX IF NOT EXISTS idx_foo_k ON foo(k);',
    )).toEqual({ tables: [] });
  });
});

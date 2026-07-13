/**
 * canvasMigration.v26.test.ts — BEV-200 / 去重①（BEV-202）数据层迁移回归
 *
 * v26 给 canvas_nodes 追加三列（birth_batch_id / merge_group_id / merge_is_primary），全部 ALTER ADD COLUMN，
 * 不重建表、不删数据，对现有画布零破坏。本文件用 node:sqlite（真实 SQLite）直接驱动**生产迁移代码**
 * db.ts 的 MIGRATIONS + migrate()，覆盖 BEV-202 验收：
 *
 *   AC-列就位：全新空库跑到最新版无错，三新列真实存在。
 *   AC-回填：升级时 birth_batch_id 回填 = cluster_id（一次提炼=一个簇=一个批次）；
 *            非提炼节点（cluster_id 为 NULL）批次留空。
 *   AC-零丢失：v25 seed 的簇/节点/边升级后逐行一致、行数不变（簇盒子与连线都在）。
 *   AC-默认：merge_group_id 默认 NULL、merge_is_primary 默认 0（升级后无任何节点处于合并态）。
 *   AC-幂等：连跑两次 migrate() 不报错、版本停在最新、数据不变。
 */

import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

/** 与 plugin-sql 的 Database 同构的最小适配器 */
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

/** 在 v25 状态下 seed 一套 book 锚画布：簇 + 两个簇内节点 + 一个游离节点（cluster_id 为 NULL）+ 一条边 */
async function seedV25Canvas(db: FakeDb) {
  await db.execute(
    `INSERT INTO books (id, file_path, title, author, language, format, created_at) VALUES (?,?,?,?,?,?,?)`,
    ['book-1', '/tmp/book-1.epub', '测试书', '作者', 'zh', 'epub', 900],
  );
  await db.execute(
    `INSERT INTO canvas_clusters
       (id, book_id, source_message_id, source_quote, position_x, position_y, position_locked, created_at, title, cluster_source)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ['c1', 'book-1', 'msg-1', 'quote', 100, 200, 1, 1000, '主题T', 'ai'],
  );
  await db.execute(
    `INSERT INTO canvas_nodes
       (id, book_id, cluster_id, label, position_x, position_y, position_locked, created_at, detail_json, node_source)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ['n1', 'book-1', 'c1', '多巴胺', 11, 22, 1, 1001, '{"role":"concept"}', 'ai'],
  );
  await db.execute(
    `INSERT INTO canvas_nodes
       (id, book_id, cluster_id, label, position_x, position_y, position_locked, created_at, detail_json, node_source)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ['n2', 'book-1', 'c1', '奖赏回路', 33, 44, 0, 1002, null, 'ai'],
  );
  // 游离节点：cluster_id 为 NULL（如内容节点 / 历史游离节点）→ 回填后 birth_batch_id 应仍为 NULL
  await db.execute(
    `INSERT INTO canvas_nodes
       (id, book_id, cluster_id, label, position_x, position_y, position_locked, created_at, detail_json, node_source)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ['n3', 'book-1', null, '游离节点', 55, 66, 0, 1003, null, 'user'],
  );
  await db.execute(
    `INSERT INTO canvas_edges
       (id, book_id, source_node_id, target_node_id, source_kind, target_kind, relationship_label, relationship_type, evidence_quote, edge_source, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ['e1', 'book-1', 'n1', 'n2', 'node', 'node', '导致', 'caused_by', '原文证据', 'batch', 1004],
  );
}

describe('迁移 v26 · 节点去重数据层（出生批次 + 软合并字段）', () => {
  it('AC-列就位：全新空库跑到最新版无错，三新列存在', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);
    expect(await columns(db, 'canvas_nodes')).toEqual(
      expect.arrayContaining(['birth_batch_id', 'merge_group_id', 'merge_is_primary']),
    );
  });

  it('AC-回填 + 零丢失：v25 seed 升级后 birth_batch_id = cluster_id，簇/节点/边逐行无损', async () => {
    const db = makeDb();
    await applyUpTo(db, 25);
    await seedV25Canvas(db);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    // 簇内节点：出生批次回填 = 所属簇 id；合并字段为初始态
    const [n1] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_nodes WHERE id=?', ['n1']);
    expect(n1).toMatchObject({
      id: 'n1', cluster_id: 'c1', birth_batch_id: 'c1',
      merge_group_id: null, merge_is_primary: 0,
      label: '多巴胺', position_x: 11, position_y: 22, position_locked: 1, detail_json: '{"role":"concept"}',
    });
    const [n2] = await db.select<Array<{ birth_batch_id: string | null }>>('SELECT birth_batch_id FROM canvas_nodes WHERE id=?', ['n2']);
    expect(n2.birth_batch_id).toBe('c1');

    // 游离节点 → 出生批次仍为 NULL；v48 公民统一后被包进单卡簇（cluster_id 非空、birth_batch_id 不回填）
    const [n3] = await db.select<Array<{ cluster_id: string | null; birth_batch_id: string | null }>>(
      'SELECT cluster_id, birth_batch_id FROM canvas_nodes WHERE id=?', ['n3'],
    );
    expect(n3.cluster_id).toBeTruthy();
    expect(n3.birth_batch_id).toBeNull();

    // 簇盒子与连线都在（v48 给游离节点 n3 补了 1 个包壳簇 → 簇数 1+1）
    const [{ nc }] = await db.select<Array<{ nc: number }>>('SELECT COUNT(*) AS nc FROM canvas_clusters');
    const [{ nn }] = await db.select<Array<{ nn: number }>>('SELECT COUNT(*) AS nn FROM canvas_nodes');
    const [{ ne }] = await db.select<Array<{ ne: number }>>('SELECT COUNT(*) AS ne FROM canvas_edges');
    expect([nc, nn, ne]).toEqual([2, 3, 1]);
    const [e1] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_edges WHERE id=?', ['e1']);
    expect(e1).toMatchObject({ id: 'e1', source_node_id: 'n1', target_node_id: 'n2', relationship_type: 'caused_by' });
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新、数据不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 25);
    await seedV25Canvas(db);
    await mig(db);
    await mig(db); // 再跑一次
    expect(await version(db)).toBe(LATEST);
    const [n1] = await db.select<Array<{ birth_batch_id: string | null }>>('SELECT birth_batch_id FROM canvas_nodes WHERE id=?', ['n1']);
    expect(n1.birth_batch_id).toBe('c1');
  });
});

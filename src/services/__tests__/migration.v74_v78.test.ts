// @vitest-environment node
/**
 * migration.v74_v78.test.ts — 大纲 2.0 数据模型地基（阶段 1）的迁移冒烟
 *
 * 骨架同 migration.v60.test.ts：用 node:sqlite 直接驱动生产迁移代码 db.ts 的 MIGRATIONS +
 * migrate()。覆盖：
 *   AC-结构就位：全新空库跑到最新版，五个迁移的列/表/索引全部就位。
 *   AC-存量默认值：v73 状态下 seed 的存量簇 / 岛 / 项目，迁移后按默认值落地
 *     （node_kind='claim'、kind='chapter'、order_index=NULL、outline_version=0），
 *     即「加列迁移不回填」的直接体现。
 *   AC-新表可写：canvas_materials / canvas_change_sets / canvas_change_ops 三张新表能按
 *     设计写入与回读，(change_set_id, seq) 主键拦住重复序号。
 *   AC-重放幂等：把 schema_version 拨回 73 后重跑 migrate()（存量库升级后再次重放的场景），
 *     版本回到最新、数据不变——加列批次靠 db.ts 的 duplicate column 窄验证过关。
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
  await applyRange(db, 0, target);
}
/** 手工补跑 (from, target] 区间的迁移（不经 migrate()，故不触发任何兜底逻辑）。 */
async function applyRange(db: FakeDb, from: number, target: number) {
  for (const m of MIGRATIONS) {
    if (m.version > from && m.version <= target) {
      await db.execute(m.sql);
      await db.execute('UPDATE schema_version SET version = ?', [m.version]);
    }
  }
}

/** v73 状态下 seed 一簇一岛一项目：三者都会被 v74/v76/v78 加列 */
async function seedV73(db: FakeDb) {
  await db.execute(
    `INSERT INTO canvas_clusters
       (id, book_id, project_id, title, cluster_source, position_x, position_y, position_locked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['clu-old', 'book1', null, '存量簇', 'ai', 0, 0, 0, 1000],
  );
  await db.execute(
    `INSERT INTO canvas_islands
       (id, book_id, project_id, title, title_locked, position_x, position_y, position_locked, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ['isl-old', 'book1', null, '存量岛', 0, 10, 20, 0, 1000],
  );
  await db.execute(
    'INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ['prj-old', '存量主题', null, 0, 1000, 1000],
  );
}

describe('迁移 v74–v78 · 大纲 2.0 数据模型地基', () => {
  it('AC-结构就位：全新空库跑到最新版，五个迁移的列与表全部就位', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    expect(await columns(db, 'canvas_clusters')).toContain('node_kind');
    expect(await columns(db, 'canvas_islands')).toEqual(expect.arrayContaining(['order_index', 'kind']));
    expect(await columns(db, 'projects')).toContain('outline_version');
    // 末尾的 block_json 是 v81 加的积木列（见 migration.v81.test.ts），跑到最新版自然带上
    expect(await columns(db, 'canvas_materials')).toEqual(
      ['id', 'cluster_id', 'content', 'role', 'source_message_id', 'origin', 'order_index', 'created_at',
        'block_json'],
    );
    expect(await columns(db, 'canvas_change_sets')).toEqual(
      ['id', 'task_id', 'topic_id', 'status', 'based_on_version', 'source_message_ids', 'summary_json', 'created_at'],
    );
    expect(await columns(db, 'canvas_change_ops')).toEqual(
      ['change_set_id', 'seq', 'op_type', 'target_id', 'payload_json', 'risk', 'reason', 'status', 'applied_result_json'],
    );

    const idx = await db.select<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_canvas_materials_cluster', 'idx_canvas_change_ops_set')",
    );
    expect(idx.map(r => r.name).sort()).toEqual(['idx_canvas_change_ops_set', 'idx_canvas_materials_cluster']);
  });

  it('AC-存量默认值：v73 存量簇 / 岛 / 项目按默认值落地，迁移不回填任何一行', async () => {
    const db = makeDb();
    await applyUpTo(db, 73);
    await seedV73(db);

    await mig(db);
    expect(await version(db)).toBe(LATEST);

    const [cluster] = await db.select<Array<{ node_kind: string }>>(
      'SELECT node_kind FROM canvas_clusters WHERE id = ?', ['clu-old'],
    );
    expect(cluster.node_kind).toBe('claim');

    // order_index 留空：章节顺序此刻仍由岛坐标派生，补写是后续阶段的代码侧 ensure
    const [island] = await db.select<Array<{ order_index: number | null; kind: string }>>(
      'SELECT order_index, kind FROM canvas_islands WHERE id = ?', ['isl-old'],
    );
    expect(island).toEqual({ order_index: null, kind: 'chapter' });

    const [project] = await db.select<Array<{ outline_version: number }>>(
      'SELECT outline_version FROM projects WHERE id = ?', ['prj-old'],
    );
    expect(project.outline_version).toBe(0);
  });

  it('AC-新表可写：材料与 ChangeSet 两表按设计写读，(change_set_id, seq) 拦住重复序号', async () => {
    const db = makeDb();
    await mig(db);

    await db.execute(
      `INSERT INTO canvas_materials
         (id, cluster_id, content, role, source_message_id, origin, order_index, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['mat-1', 'clu-1', '归纳出来的一段材料', 'evidence', 'msg-1', 'ai', 1, 2000],
    );
    const mats = await db.select<Array<{ id: string; cluster_id: string; role: string | null }>>(
      'SELECT id, cluster_id, role FROM canvas_materials WHERE cluster_id = ?', ['clu-1'],
    );
    expect(mats).toEqual([{ id: 'mat-1', cluster_id: 'clu-1', role: 'evidence' }]);

    await db.execute(
      `INSERT INTO canvas_change_sets
         (id, task_id, topic_id, status, based_on_version, source_message_ids, summary_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ['plan-1', 'task-1', 'prj-1', 'applied', 7, '["msg-1","msg-2"]', '{"added":2}', 2000],
    );
    await db.execute(
      `INSERT INTO canvas_change_ops
         (change_set_id, seq, op_type, target_id, payload_json, risk, reason, status, applied_result_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['plan-1', 0, 'add_claim', null, '{"text":"一句判断"}', 'low', '这轮讨论得出的新结论', 'applied', '{"id":"clu-9"}'],
    );
    const [set] = await db.select<Array<{ status: string; based_on_version: number; source_message_ids: string }>>(
      'SELECT status, based_on_version, source_message_ids FROM canvas_change_sets WHERE id = ?', ['plan-1'],
    );
    expect(set).toEqual({ status: 'applied', based_on_version: 7, source_message_ids: '["msg-1","msg-2"]' });

    // 同一 ChangeSet 内 seq 唯一：重复提交同一条不会写成两行
    await expect(db.execute(
      `INSERT INTO canvas_change_ops (change_set_id, seq, op_type, status) VALUES (?, ?, ?, ?)`,
      ['plan-1', 0, 'add_claim', 'pending'],
    )).rejects.toThrow();
  });

  it('AC-重放幂等：版本拨回 73 重放 v74–v78，版本回到最新、存量数据不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 73);
    await seedV73(db);
    // 只手工铺到 78（不跑 migrate、不触发兜底）：v99（agent 退役）DROP 掉了 v79 要改的
    // ai_conversations，先跑到最新版再拨回 73 会撞「no such table」，验不到本用例要验的
    // 「v74–v78 重放靠 duplicate column 窄验证过关」。
    await applyRange(db, 73, 78);

    const before = await db.select('SELECT * FROM canvas_clusters ORDER BY id');
    const beforeIslands = await db.select('SELECT * FROM canvas_islands ORDER BY id');

    await db.execute('UPDATE schema_version SET version = 73');
    await mig(db);

    expect(await version(db)).toBe(LATEST);
    expect(await db.select('SELECT * FROM canvas_clusters ORDER BY id')).toEqual(before);
    expect(await db.select('SELECT * FROM canvas_islands ORDER BY id')).toEqual(beforeIslands);
  });

  it('AC-幂等：连跑两次 migrate() 版本停在最新，不报错', async () => {
    const db = makeDb();
    await mig(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);
  });
});

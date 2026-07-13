/**
 * canvasMigration.v20.test.ts — A-2（BEV-170）迁移 v20 回归
 *
 * v20 把画布三表（canvas_clusters/nodes/edges）「锚点多态化」+ 软删，并新增 projects/成员层/
 * 范围布局/覆写/归纳来源 5 张表。这是一次**破坏性重建**（RENAME→CREATE→INSERT→DROP），
 * 风险点是「升级时把老画布数据搬丢」。本文件用 Node 内置 node:sqlite（真实 SQLite 引擎）
 * 直接驱动**生产迁移代码** db.ts 的 MIGRATIONS + migrate()，覆盖 BEV-170 验收：
 *
 *   AC-迁移成功：全新空库跑 v1→v20 无错，三表新列/新表真实存在。
 *   AC-零丢失/行为不变（G7）：v19 状态 seed 的 book 锚簇/节点/边，升 v20 后逐行读回完全一致
 *                            —— 重点盯 position_x/y/position_locked/detail_json，spike 有损 INSERT 丢的就是这几列。
 *   AC-多态 CHECK 生效：canvas_nodes 与 canvas_clusters 双锚/无锚均被拒，单锚 project 通过。
 *   AC-幂等：连跑两次 migrate() 不报错、版本停在最新版、数据不变。
 *   G3 一致性：迁移末校验「节点锚 == 所属簇锚」零违例。
 *
 * 注：plugin-sql（sqlx）对多语句串的真机事务行为已据源码确认（整串单连接、不自动包事务，
 *     故 v20 自带 PRAGMA+BEGIN/COMMIT 成立）。node:sqlite 单连接同样按串顺序执行 PRAGMA/BEGIN/COMMIT，
 *     可驱动同一份迁移 SQL；真机最终行为以 pnpm tauri dev 存量库手验为准。
 */

import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, migrate } from '../db';

// migrate() 跑完整链，版本停在最新一条迁移（v20 之后又叠了 v21 等）——按最新版断言，避免后续加版即破。
const LATEST = MIGRATIONS[MIGRATIONS.length - 1].version;

/** 与 plugin-sql 的 Database 同构的最小适配器：execute(带参→prepare.run / 无参→exec)、select→prepare.all */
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

/** 适配器结构上满足 migrate 用到的 execute/select，但缺 path/close；调用处窄化转型 */
const mig = (db: FakeDb) => migrate(db as unknown as Parameters<typeof migrate>[0]);

/** 手动把库升到指定版本（复刻 migrate 的版本守卫循环），用于在 v19 与 v20 之间插入 seed */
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

async function version(db: FakeDb): Promise<number> {
  const rows = await db.select<Array<{ version: number }>>('SELECT version FROM schema_version LIMIT 1');
  return rows[0]?.version ?? -1;
}

async function columns(db: FakeDb, table: string): Promise<string[]> {
  const rows = await db.select<Array<{ name: string }>>(`PRAGMA table_info(${table})`);
  return rows.map(r => r.name);
}

/** 在 v19 状态下 seed 一套 book 锚画布（含非零坐标 / 锁定 / detail_json / 来源标记） */
async function seedV19Canvas(db: FakeDb) {
  // v19 画布三表仍 FK 指向 books，且 node:sqlite 默认开启 FK，故先建出处书
  await db.execute(
    `INSERT INTO books (id, file_path, title, author, language, format, created_at) VALUES (?,?,?,?,?,?,?)`,
    ['book-1', '/tmp/book-1.epub', '测试书', '作者', 'zh', 'epub', 900]
  );
  await db.execute(
    `INSERT INTO canvas_clusters
       (id, book_id, source_message_id, source_quote, position_x, position_y, position_locked, created_at, title, cluster_source)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ['c1', 'book-1', 'msg-1', 'quote', 100, 200, 1, 1000, '主题T', 'user']
  );
  await db.execute(
    `INSERT INTO canvas_nodes
       (id, book_id, cluster_id, label, position_x, position_y, position_locked, created_at, detail_json, node_source)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ['n1', 'book-1', 'c1', '节点一', 11, 22, 1, 1001, '{"role":"concept"}', 'user']
  );
  await db.execute(
    `INSERT INTO canvas_nodes
       (id, book_id, cluster_id, label, position_x, position_y, position_locked, created_at, detail_json, node_source)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ['n2', 'book-1', null, '游离节点', 33, 44, 0, 1002, null, 'ai']
  );
  await db.execute(
    `INSERT INTO canvas_edges
       (id, book_id, source_node_id, target_node_id, source_kind, target_kind, relationship_label, relationship_type, evidence_quote, edge_source, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ['e1', 'book-1', 'n1', 'n2', 'node', 'node', '导致', 'caused_by', '原文证据', 'user', 1003]
  );
}

describe('迁移 v20 · 锚点多态化 + 软删 + 成员层', () => {
  it('AC-迁移成功：全新空库 v1→v20 无错，新表 / 新列就位', async () => {
    const db = makeDb();
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    // 5 张新表存在
    for (const t of ['projects', 'project_books', 'canvas_layout', 'project_node_overrides', 'synthesis_sources']) {
      const rows = await db.select<Array<{ name: string }>>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [t]
      );
      expect(rows.length, `表 ${t} 应存在`).toBe(1);
    }

    // 三表多态/软删新列就位
    const nodeCols = await columns(db, 'canvas_nodes');
    expect(nodeCols).toEqual(expect.arrayContaining(['project_id', 'is_deleted', 'derived_from_node_id']));
    expect(await columns(db, 'canvas_clusters')).toEqual(expect.arrayContaining(['project_id', 'is_deleted']));
    expect(await columns(db, 'canvas_edges')).toEqual(expect.arrayContaining(['project_id', 'is_deleted']));
  });

  it('AC-零丢失/行为不变（G7）：v19 seed 的画布升 v20 后逐行一致，坐标/锁定/detail 不丢', async () => {
    const db = makeDb();
    await applyUpTo(db, 19);
    await seedV19Canvas(db);

    await mig(db); // 仅升 v20
    expect(await version(db)).toBe(LATEST);

    // G7：旧列一列不少（重点盯坐标/锁定三列 + detail_json/node_source）
    const nodeCols = await columns(db, 'canvas_nodes');
    for (const c of ['position_x', 'position_y', 'position_locked', 'detail_json', 'node_source', 'cluster_id', 'label']) {
      expect(nodeCols, `canvas_nodes 应保留列 ${c}`).toContain(c);
    }

    // 簇逐字段一致 + 新列默认
    const [c1] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_clusters WHERE id=?', ['c1']);
    expect(c1).toMatchObject({
      id: 'c1', book_id: 'book-1', title: '主题T', cluster_source: 'user',
      position_x: 100, position_y: 200, position_locked: 1,
      project_id: null, is_deleted: 0,
    });

    // 节点 n1（带坐标/锁定/detail/user 来源）逐字段一致
    const [n1] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_nodes WHERE id=?', ['n1']);
    expect(n1).toMatchObject({
      id: 'n1', book_id: 'book-1', cluster_id: 'c1', label: '节点一',
      position_x: 11, position_y: 22, position_locked: 1,
      detail_json: '{"role":"concept"}', node_source: 'user',
      project_id: null, is_deleted: 0, derived_from_node_id: null,
    });

    // 游离节点 n2：v48 公民统一后被包进单卡簇+单簇岛（游离退役），内容无损、原坐标转移到岛上
    const [n2] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_nodes WHERE id=?', ['n2']);
    expect(n2).toMatchObject({ id: 'n2', position_x: 0, position_y: 0, position_locked: 0, detail_json: null, order_index: 0 });
    expect(n2.cluster_id).toBeTruthy();
    const [wrapC] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_clusters WHERE id=?', [n2.cluster_id as string]);
    expect(wrapC).toMatchObject({ archetype: 'card', cluster_source: 'user', parent_cluster_id: null });
    const [wrapI] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_islands WHERE id=?', [wrapC.island_id as string]);
    expect(wrapI).toMatchObject({ position_x: 33, position_y: 44, position_locked: 0 });

    // 边无损 + 端点 kind 保留 + 新列默认
    const [e1] = await db.select<Array<Record<string, unknown>>>('SELECT * FROM canvas_edges WHERE id=?', ['e1']);
    expect(e1).toMatchObject({
      id: 'e1', book_id: 'book-1', source_node_id: 'n1', target_node_id: 'n2',
      source_kind: 'node', target_kind: 'node', relationship_label: '导致',
      relationship_type: 'caused_by', evidence_quote: '原文证据', edge_source: 'user',
      project_id: null, is_deleted: 0,
    });

    // 行数零丢失
    const [{ n }] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM canvas_nodes');
    expect(n).toBe(2);
  });

  it('AC-多态 CHECK：canvas_nodes 双锚/无锚被拒，单锚 project 通过', async () => {
    const db = makeDb();
    await mig(db);

    // 双锚（book_id + project_id 同时有）→ 拒
    await expect(db.execute(
      `INSERT INTO canvas_nodes (id, book_id, project_id, label, created_at) VALUES (?,?,?,?,?)`,
      ['bad1', 'book-1', 'proj-1', 'x', 1]
    )).rejects.toThrow();

    // 无锚（都 NULL）→ 拒
    await expect(db.execute(
      `INSERT INTO canvas_nodes (id, label, created_at) VALUES (?,?,?)`,
      ['bad2', 'x', 1]
    )).rejects.toThrow();

    // 单锚 project → 通过
    await db.execute(
      `INSERT INTO canvas_nodes (id, project_id, label, created_at) VALUES (?,?,?,?)`,
      ['ok1', 'proj-1', '归纳节点', 1]
    );
    const [{ n }] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM canvas_nodes WHERE id=?', ['ok1']);
    expect(n).toBe(1);
  });

  it('AC-多态 CHECK：canvas_clusters 同样生效（领地/综合区实体簇）', async () => {
    const db = makeDb();
    await mig(db);

    await expect(db.execute(
      `INSERT INTO canvas_clusters (id, book_id, project_id, created_at) VALUES (?,?,?,?)`,
      ['cbad', 'book-1', 'proj-1', 1]
    )).rejects.toThrow();

    await expect(db.execute(
      `INSERT INTO canvas_clusters (id, created_at) VALUES (?,?)`,
      ['cbad2', 1]
    )).rejects.toThrow();

    await db.execute(
      `INSERT INTO canvas_clusters (id, project_id, created_at) VALUES (?,?,?)`,
      ['csynth', 'proj-1', 1]
    );
    const [{ n }] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM canvas_clusters WHERE id=?', ['csynth']);
    expect(n).toBe(1);
  });

  it('AC-幂等：连跑两次 migrate() 不报错、版本停在最新版、数据不变', async () => {
    const db = makeDb();
    await applyUpTo(db, 19);
    await seedV19Canvas(db);
    await mig(db);
    expect(await version(db)).toBe(LATEST);

    await expect(mig(db)).resolves.toBeUndefined(); // 第二次：版本守卫跳过 v20，不重建
    expect(await version(db)).toBe(LATEST);
    const [{ n }] = await db.select<Array<{ n: number }>>('SELECT COUNT(*) AS n FROM canvas_nodes');
    expect(n).toBe(2); // 数据未被二次重建动过
  });

  it('G3 一致性校验：节点锚 == 所属簇锚，零违例', async () => {
    const db = makeDb();
    await applyUpTo(db, 19);
    await seedV19Canvas(db);
    await mig(db);

    const violations = await db.select<Array<{ id: string }>>(`
      SELECT n.id FROM canvas_nodes n
      JOIN canvas_clusters c ON c.id = n.cluster_id
      WHERE n.cluster_id IS NOT NULL
        AND ( (n.book_id IS NOT NULL) <> (c.book_id IS NOT NULL) )
    `);
    expect(violations.length).toBe(0);
  });
});

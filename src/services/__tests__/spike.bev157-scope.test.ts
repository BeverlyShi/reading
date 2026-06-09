/**
 * spike.bev157-scope.test.ts — A-1（BEV-169）技术 spike · 可丢弃代码
 *
 * 目的：在真实 SQLite 上验证 BEV-157 推荐数据模型的 4 个核心场景成立，
 *       给 A-2~A-5 工时定标、暴露坑；不碰任何生产代码。
 *
 * 载体：复用 canvasService.acceptance.test.ts 的 node:sqlite fake-DB 模式，
 *       先跑真实迁移链 v1–v19 拿到生产 canvas_nodes，再叠「实验 DDL」
 *       （重建 canvas_nodes + 新增 projects/project_books/canvas_layout/synthesis_sources），
 *       用裸 SQL 验证模型本身（不 import 生产写函数——它们仍按单书 book_id NOT NULL）。
 *
 * 验证（对应 BEV-157 技术评审 R1–R4）：
 *   场景1：2 本书 live 引用 → 项目全景合并视图，且原书加节点自动进全景（live、非快照）。
 *   场景2：project 锚的归纳节点（book_id 空）+ 多态 CHECK（双锚/无锚被拒）。
 *   场景3：范围化坐标——同一节点在 book / project 两套独立坐标。
 *   场景4：删书降级（议题2）——归纳节点不被物理删，出处全失则降级「未接地」。
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';

// isTauri 守卫放行
vi.mock('../env', () => ({ isTauri: () => true }));

// 用真实 node:sqlite 内存库冒充 tauri-plugin-sql 的 Database（照搬 acceptance 测试模式）
vi.mock('@tauri-apps/plugin-sql', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  class FakeDb {
    static async load() { return new FakeDb(); }
    async execute(sql: string, params?: unknown[]) {
      if (params && params.length) {
        const r = sqlite.prepare(sql).run(...(params as never[]));
        return { rowsAffected: Number(r.changes), lastInsertId: Number(r.lastInsertRowid) };
      }
      sqlite.exec(sql);
      return { rowsAffected: 0, lastInsertId: 0 };
    }
    async select<T>(sql: string, params: unknown[] = []): Promise<T> {
      return sqlite.prepare(sql).all(...(params as never[])) as T;
    }
  }
  return { default: FakeDb };
});

import { getDb } from '../db';

const now = () => Date.now();

// ── 实验 schema（spike 内联，不进生产 MIGRATIONS）─────────────────────────────
// 重点验证 A-2 最危险那一步：在真实 canvas_nodes 上「重建表 + 放松 book_id NOT NULL
// + 加 project_id + 多态 CHECK + is_deleted 软删」。
const EXPERIMENTAL_DDL = `
  CREATE TABLE projects(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, source_topic_id TEXT, created_at INTEGER NOT NULL
  );
  CREATE TABLE project_books(
    project_id TEXT NOT NULL, book_id TEXT NOT NULL, added_at INTEGER NOT NULL,
    PRIMARY KEY(project_id, book_id)
  );

  ALTER TABLE canvas_nodes RENAME TO canvas_nodes_old;
  CREATE TABLE canvas_nodes(
    id              TEXT PRIMARY KEY,
    book_id         TEXT,                              -- 放松为可空：内容节点锚 book
    project_id      TEXT,                              -- 研究产出锚 project
    cluster_id      TEXT,
    label           TEXT NOT NULL,
    detail_json     TEXT,
    node_source     TEXT NOT NULL DEFAULT 'ai',
    is_deleted      INTEGER NOT NULL DEFAULT 0,        -- 软删（议题2）
    grounded        INTEGER NOT NULL DEFAULT 1,        -- 接地态（议题2 降级）
    derived_from_node_id TEXT,                         -- 派生溯源（议题1）
    created_at      INTEGER NOT NULL,
    CHECK( ((book_id IS NOT NULL) + (project_id IS NOT NULL)) = 1 )  -- 恰好一个锚点（SQLite 无 XOR）
  );
  INSERT INTO canvas_nodes(id,book_id,cluster_id,label,detail_json,node_source,created_at)
    SELECT id,book_id,cluster_id,label,detail_json,node_source,created_at FROM canvas_nodes_old;
  DROP TABLE canvas_nodes_old;

  CREATE TABLE canvas_layout(
    scope_kind TEXT, scope_id TEXT, target_kind TEXT, target_id TEXT,
    x REAL, y REAL, locked INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(scope_kind, scope_id, target_kind, target_id)
  );

  CREATE TABLE synthesis_sources(
    synth_node_id TEXT, book_id TEXT, PRIMARY KEY(synth_node_id, book_id)
  );
`;

// 插一本书（FK 父行）
async function seedBook(id: string) {
  const db = await getDb();
  await db.execute(
    'INSERT INTO books (id, file_path, title, created_at) VALUES (?, ?, ?, ?)',
    [id, `/tmp/${id}.epub`, `书-${id}`, now()],
  );
}
// 插一个内容节点（锚 book）
async function seedContentNode(id: string, bookId: string) {
  const db = await getDb();
  await db.execute(
    'INSERT INTO canvas_nodes (id, book_id, label, created_at) VALUES (?, ?, ?, ?)',
    [id, bookId, id, now()],
  );
}
// 项目全景：成员书 live 内容节点 ∪ 该项目锚的研究节点（均排除软删）
async function panorama(projectId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<Array<{ id: string }>>(
    `SELECT id FROM canvas_nodes
       WHERE is_deleted = 0
         AND ( project_id = ?
               OR book_id IN (SELECT book_id FROM project_books WHERE project_id = ?) )`,
    [projectId, projectId],
  );
  return rows.map(r => r.id).sort();
}

beforeAll(async () => {
  await getDb();                       // 触发真实迁移链 v1–v19
  for (const b of ['A', 'B', 'C', 'D']) await seedBook(b);
  const db = await getDb();
  await db.execute(EXPERIMENTAL_DDL);  // 叠加实验 schema（含 canvas_nodes 重建）
});

describe('BEV-169 spike · scope 化最小闭环（真实 SQLite）', () => {
  it('迁移可行：canvas_nodes 重建后含 project_id / is_deleted / grounded，且旧列保留', async () => {
    const db = await getDb();
    const cols = (await db.select<Array<{ name: string }>>("PRAGMA table_info('canvas_nodes')"))
      .map(c => c.name);
    expect(cols).toEqual(expect.arrayContaining(
      ['id', 'book_id', 'project_id', 'cluster_id', 'label', 'detail_json', 'node_source', 'is_deleted', 'grounded'],
    ));
  });

  it('场景1 · 2 本书 live 引用 → 项目全景合并视图，加节点自动进全景', async () => {
    // book A: a1/a2/a3   book B: b1/b2
    for (const n of ['a1', 'a2', 'a3']) await seedContentNode(n, 'A');
    for (const n of ['b1', 'b2']) await seedContentNode(n, 'B');
    const db = await getDb();
    await db.execute('INSERT INTO projects (id, name, created_at) VALUES (?,?,?)', ['P', '注意力与睡眠', now()]);
    await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['P', 'A', now()]);
    await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['P', 'B', now()]);

    expect(await panorama('P')).toEqual(['a1', 'a2', 'a3', 'b1', 'b2']);

    // live：给 book A 追加节点 → 重查全景自动包含（非快照）
    await seedContentNode('a4', 'A');
    expect(await panorama('P')).toContain('a4');
  });

  it('场景2 · project 锚的归纳节点 + 多态 CHECK（双锚/无锚被拒）', async () => {
    const db = await getDb();
    // 归纳节点：book_id 空、project_id=P
    await db.execute(
      'INSERT INTO canvas_nodes (id, project_id, label, node_source, created_at) VALUES (?,?,?,?,?)',
      ['syn1', 'P', '跨书归纳：屏幕→节律→注意力', 'ai', now()],
    );
    expect(await panorama('P')).toContain('syn1');   // 全景含项目锚研究节点

    // 双锚（book_id 和 project_id 都有）→ CHECK 拒绝
    await expect(db.execute(
      'INSERT INTO canvas_nodes (id, book_id, project_id, label, created_at) VALUES (?,?,?,?,?)',
      ['bad-dual', 'A', 'P', '双锚非法', now()],
    )).rejects.toThrow();

    // 无锚（两者都空）→ CHECK 拒绝
    await expect(db.execute(
      'INSERT INTO canvas_nodes (id, label, created_at) VALUES (?,?,?)',
      ['bad-none', '无锚非法', now()],
    )).rejects.toThrow();
  });

  it('场景3 · 范围化坐标：同一节点在 book / project 两套独立坐标', async () => {
    const db = await getDb();
    await db.execute(
      'INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y) VALUES (?,?,?,?,?,?)',
      ['book', 'A', 'node', 'a1', 10, 20],
    );
    await db.execute(
      'INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y) VALUES (?,?,?,?,?,?)',
      ['project', 'P', 'node', 'a1', 300, 400],
    );
    const at = async (kind: string, id: string) =>
      (await db.select<Array<{ x: number; y: number }>>(
        'SELECT x, y FROM canvas_layout WHERE scope_kind=? AND scope_id=? AND target_id=?',
        [kind, id, 'a1'],
      ))[0];

    expect(await at('book', 'A')).toEqual({ x: 10, y: 20 });
    expect(await at('project', 'P')).toEqual({ x: 300, y: 400 });
  });

  it('场景4 · 删书降级（议题2）：归纳节点不被物理删，出处全失则降级「未接地」', async () => {
    const db = await getDb();
    // 隔离数据：项目 P2 引用 C/D，归纳节点 syn2 出处 = {C, D}
    await seedContentNode('c1', 'C');
    await seedContentNode('d1', 'D');
    await db.execute('INSERT INTO projects (id, name, created_at) VALUES (?,?,?)', ['P2', '降级验证', now()]);
    await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['P2', 'C', now()]);
    await db.execute('INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)', ['P2', 'D', now()]);
    await db.execute(
      'INSERT INTO canvas_nodes (id, project_id, label, created_at) VALUES (?,?,?,?)',
      ['syn2', 'P2', '跨 C/D 归纳', now()],
    );
    await db.execute('INSERT INTO synthesis_sources (synth_node_id, book_id) VALUES (?,?)', ['syn2', 'C']);
    await db.execute('INSERT INTO synthesis_sources (synth_node_id, book_id) VALUES (?,?)', ['syn2', 'D']);

    const remainingSources = async (syn: string) =>
      (await db.select<Array<{ id: string }>>(
        'SELECT book_id AS id FROM synthesis_sources WHERE synth_node_id=?', [syn],
      )).length;
    const groundedOf = async (id: string) =>
      (await db.select<Array<{ grounded: number }>>(
        'SELECT grounded FROM canvas_nodes WHERE id=?', [id],
      ))[0].grounded;

    // 删 book C（软删内容节点 + 撤引用 + 摘掉一条溯源）—— 归纳节点仍在、部分来源缺失
    await db.execute('UPDATE canvas_nodes SET is_deleted=1 WHERE book_id=?', ['C']);
    await db.execute('DELETE FROM project_books WHERE project_id=? AND book_id=?', ['P2', 'C']);
    await db.execute('DELETE FROM synthesis_sources WHERE synth_node_id=? AND book_id=?', ['syn2', 'C']);
    expect(await remainingSources('syn2')).toBe(1);          // 还剩 D
    expect(await groundedOf('syn2')).toBe(1);                // 仍已接地（部分缺失）
    expect(await panorama('P2')).toContain('syn2');          // 归纳节点未被物理删

    // 删 book D —— 出处全失 → 降级未接地
    await db.execute('UPDATE canvas_nodes SET is_deleted=1 WHERE book_id=?', ['D']);
    await db.execute('DELETE FROM project_books WHERE project_id=? AND book_id=?', ['P2', 'D']);
    await db.execute('DELETE FROM synthesis_sources WHERE synth_node_id=? AND book_id=?', ['syn2', 'D']);
    if (await remainingSources('syn2') === 0) {
      await db.execute('UPDATE canvas_nodes SET grounded=0 WHERE id=?', ['syn2']);   // 降级
    }
    expect(await remainingSources('syn2')).toBe(0);
    expect(await groundedOf('syn2')).toBe(0);                // 已降级未接地
    // 行仍在、无悬空崩溃：syn2 依然能查到
    expect(await panorama('P2')).toContain('syn2');
  });
});

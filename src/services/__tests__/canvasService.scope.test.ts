/**
 * canvasService.scope.test.ts — A-3（BEV-171）读写层 scope 化验收
 *
 * 用 node:sqlite（真实 SQLite + 真实迁移链 v1–v20）驱动**生产 loadScope**，覆盖：
 *   - book 镜头：`is_deleted=1` 节点不返回（A-5 软删前置，难点1）。
 *   - project 镜头合并视图：成员书 live 节点 ∪ project 锚（归纳）节点；非成员书被排除。
 *   - override 排除（难点/G1 空安全子句）：项目内被 override 的原节点不出现在全景。
 *   - canvas_layout 坐标覆盖（难点2 读侧）：project 镜头坐标取自 layout，无 layout 行的留列坐标。
 *   - 边端点降级（G2/难点4）：端点节点不可见（软删/override/越界）→ 该边不返回。
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// isTauri 守卫放行
vi.mock('../env', () => ({ isTauri: () => true }));

// 真实 node:sqlite 内存库冒充 plugin-sql（与 acceptance 测试同款适配）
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
import {
  loadScope, upsertLayout, insertEdge,
  addBookToProject, removeBookFromProject, excludeReferenceNode, restoreExcludedNode,
} from '../canvasService';
import type { CanvasEdge } from '../canvasService';

type Db = Awaited<ReturnType<typeof getDb>>;

async function seedNode(db: Db, o: {
  id: string; bookId?: string | null; projectId?: string | null; clusterId?: string | null;
  isDeleted?: 0 | 1; x?: number; y?: number; locked?: 0 | 1; label?: string;
}) {
  await db.execute(
    `INSERT INTO canvas_nodes (id, book_id, project_id, cluster_id, label, node_source, position_x, position_y, position_locked, is_deleted, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [o.id, o.bookId ?? null, o.projectId ?? null, o.clusterId ?? null, o.label ?? o.id, 'ai',
     o.x ?? 0, o.y ?? 0, o.locked ?? 0, o.isDeleted ?? 0, 0],
  );
}
async function seedEdge(db: Db, o: {
  id: string; bookId?: string | null; projectId?: string | null; source: string; target: string;
  sk?: 'node' | 'cluster'; tk?: 'node' | 'cluster'; isDeleted?: 0 | 1;
}) {
  await db.execute(
    `INSERT INTO canvas_edges (id, book_id, project_id, source_node_id, target_node_id, source_kind, target_kind, edge_source, is_deleted, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    [o.id, o.bookId ?? null, o.projectId ?? null, o.source, o.target, o.sk ?? 'node', o.tk ?? 'node', 'batch', o.isDeleted ?? 0, 0],
  );
}
async function seedProject(db: Db, projectId: string, bookIds: string[]) {
  await db.execute(`INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)`, [projectId, projectId, 0, 0]);
  for (const b of bookIds) {
    await db.execute(`INSERT INTO project_books (project_id, book_id, added_at) VALUES (?,?,?)`, [projectId, b, 0]);
  }
}

const ids = (data: { nodes: { id: string }[] }) => data.nodes.map(n => n.id).sort();

beforeEach(async () => {
  const db = await getDb();
  for (const t of ['canvas_edges', 'canvas_nodes', 'canvas_clusters', 'canvas_layout',
                   'project_node_overrides', 'project_books', 'synthesis_sources', 'projects']) {
    await db.execute(`DELETE FROM ${t}`);
  }
});

describe('loadScope · book 镜头', () => {
  it('软删节点（is_deleted=1）不返回', async () => {
    const db = await getDb();
    await seedNode(db, { id: 'live', bookId: 'A' });
    await seedNode(db, { id: 'gone', bookId: 'A', isDeleted: 1 });
    const data = await loadScope({ kind: 'book', id: 'A' });
    expect(ids(data)).toEqual(['live']);
  });
});

describe('loadScope · project 镜头合并视图', () => {
  it('成员书 live 节点 ∪ project 锚节点；非成员书排除', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A', 'B']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'b1', bookId: 'B' });
    await seedNode(db, { id: 'synth', projectId: 'P' });   // 项目锚归纳节点
    await seedNode(db, { id: 'c1', bookId: 'C' });          // 非成员书 → 排除
    const data = await loadScope({ kind: 'project', id: 'P' });
    expect(ids(data)).toEqual(['a1', 'b1', 'synth']);
  });

  it('成员书软删节点 + 被 override 的原节点都不出现', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'a2', bookId: 'A', isDeleted: 1 });           // 软删 → 排除
    await seedNode(db, { id: 'a3', bookId: 'A' });
    await db.execute(
      `INSERT INTO project_node_overrides (project_id, original_node_id, kind, created_at) VALUES (?,?,?,?)`,
      ['P', 'a3', 'exclude', 0],
    );                                                                      // override → 排除
    const data = await loadScope({ kind: 'project', id: 'P' });
    expect(ids(data)).toEqual(['a1']);
  });
});

describe('loadScope · canvas_layout 坐标覆盖（难点2 读侧）', () => {
  it('project 镜头：有 layout 行用绝对坐标，无 layout 行留列坐标', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'withLayout', bookId: 'A', x: 11, y: 22, locked: 0 });
    await seedNode(db, { id: 'noLayout', bookId: 'A', x: 7, y: 8, locked: 1 });
    await db.execute(
      `INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y, locked) VALUES ('project',?,?,?,?,?,?)`,
      ['P', 'node', 'withLayout', 500, 600, 1],
    );
    const data = await loadScope({ kind: 'project', id: 'P' });
    const byId = Object.fromEntries(data.nodes.map(n => [n.id, n]));
    expect(byId.withLayout).toMatchObject({ positionX: 500, positionY: 600, positionLocked: true });
    expect(byId.noLayout).toMatchObject({ positionX: 7, positionY: 8, positionLocked: true });
  });

  it('book 镜头不读 canvas_layout：坐标恒为列坐标', async () => {
    const db = await getDb();
    await seedNode(db, { id: 'a1', bookId: 'A', x: 7, y: 8 });
    await db.execute(
      `INSERT INTO canvas_layout (scope_kind, scope_id, target_kind, target_id, x, y, locked) VALUES ('book',?,?,?,?,?,?)`,
      ['A', 'node', 'a1', 999, 999, 1],
    );
    const data = await loadScope({ kind: 'book', id: 'A' });
    expect(data.nodes[0]).toMatchObject({ positionX: 7, positionY: 8 });
  });
});

describe('upsertLayout · project 坐标写入不污染列坐标（难点2 写侧）', () => {
  it('project 镜头写坐标进 canvas_layout，node 列坐标原封不动；book 镜头读列不受影响', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A', x: 7, y: 8, locked: 0 });

    await upsertLayout({ kind: 'project', id: 'P' }, 'node', 'a1', 500, 600, true);

    // project 镜头读到的是 layout 绝对坐标
    const proj = await loadScope({ kind: 'project', id: 'P' });
    expect(proj.nodes[0]).toMatchObject({ positionX: 500, positionY: 600, positionLocked: true });

    // node 自带列坐标未被污染
    const [row] = await db.select<Array<{ position_x: number; position_y: number; position_locked: number }>>(
      'SELECT position_x, position_y, position_locked FROM canvas_nodes WHERE id = ?', ['a1'],
    );
    expect(row).toMatchObject({ position_x: 7, position_y: 8, position_locked: 0 });

    // book 镜头仍读列坐标，与 project layout 无关
    const book = await loadScope({ kind: 'book', id: 'A' });
    expect(book.nodes[0]).toMatchObject({ positionX: 7, positionY: 8 });
  });

  it('upsert 幂等：同一目标二次写覆盖坐标', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await upsertLayout({ kind: 'project', id: 'P' }, 'node', 'a1', 100, 100, false);
    await upsertLayout({ kind: 'project', id: 'P' }, 'node', 'a1', 250, 350, true);
    const [{ n }] = await db.select<Array<{ n: number }>>(
      `SELECT COUNT(*) AS n FROM canvas_layout WHERE scope_kind='project' AND scope_id='P' AND target_id='a1'`,
    );
    expect(n).toBe(1);
    const proj = await loadScope({ kind: 'project', id: 'P' });
    expect(proj.nodes[0]).toMatchObject({ positionX: 250, positionY: 350, positionLocked: true });
  });
});

describe('边锚点（难点3 / G3）：跨书边锚 project，双锚/无锚被拒', () => {
  const edge = (o: Partial<CanvasEdge> & { id: string; source: string; target: string }): CanvasEdge => ({
    id: o.id, bookId: o.bookId ?? null, projectId: o.projectId ?? null,
    sourceNodeId: o.source, targetNodeId: o.target, sourceKind: 'node', targetKind: 'node',
    relationshipLabel: null, relationshipType: null, evidenceQuote: null, edgeSource: 'user', createdAt: 0,
  });

  it('跨两本成员书的边锚 project，写入成功且出现在全景', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A', 'B']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'b1', bookId: 'B' });
    await insertEdge(edge({ id: 'cross', projectId: 'P', source: 'a1', target: 'b1' }));
    const data = await loadScope({ kind: 'project', id: 'P' });
    expect(data.edges.map(e => e.id)).toEqual(['cross']);
  });

  it('双锚（book + project 同设）→ 服务层友好报错', async () => {
    await expect(insertEdge(edge({ id: 'bad', bookId: 'A', projectId: 'P', source: 'x', target: 'y' })))
      .rejects.toThrow(/锚点非法/);
  });

  it('无锚（book/project 皆空）→ 服务层友好报错', async () => {
    await expect(insertEdge(edge({ id: 'bad2', source: 'x', target: 'y' })))
      .rejects.toThrow(/锚点非法/);
  });
});

describe('A-4 · 加书 live 引用（成员层）', () => {
  it('加书 → 该书 live 节点进项目全景；移除书 → 撤下（可逆）', async () => {
    const db = await getDb();
    // 项目 P 起初只含书 A
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'b1', bookId: 'B' });   // B 尚未加入
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1']);

    // 加入 B → b1 自动出现（live，非复制）
    await addBookToProject('P', 'B');
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1', 'b1']);

    // 原书 B 新增节点 b2 → 自动出现在项目（实时 SELECT）
    await seedNode(db, { id: 'b2', bookId: 'B' });
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1', 'b1', 'b2']);

    // 移除 B → 其引用节点撤下；重加可逆
    await removeBookFromProject('P', 'B');
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1']);
    await addBookToProject('P', 'B');
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1', 'b1', 'b2']);
  });
});

describe('A-4 · exclude 项目内隐藏引用节点（可撤销）', () => {
  it('exclude → 项目隐藏、书不受影响；restore → 重新出现', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'a2', bookId: 'A' });

    await excludeReferenceNode('P', 'a2');
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1']);
    // 书镜头不受项目内隐藏影响
    expect(ids(await loadScope({ kind: 'book', id: 'A' }))).toEqual(['a1', 'a2']);

    await restoreExcludedNode('P', 'a2');
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1', 'a2']);
  });
});

describe('A-4 · derive 派生副本读侧契约（seed fork 产出态）', () => {
  it('原引用节点隐藏、project 锚副本出现、改连后的研究边连到副本', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'orig', bookId: 'A' });        // 被 fork 的引用节点
    await seedNode(db, { id: 'synth', projectId: 'P' });    // 归纳节点
    // 模拟 fork_canvas_node 的产出：项目锚副本 + derive override + 研究边已改连到副本
    await db.execute(
      `INSERT INTO canvas_nodes (id, book_id, project_id, cluster_id, label, node_source, position_x, position_y, position_locked, is_deleted, derived_from_node_id, created_at)
       VALUES ('copy', NULL, 'P', NULL, '改后', 'user', 0, 0, 0, 0, 'orig', 0)`,
    );
    await db.execute(
      `INSERT INTO project_node_overrides (project_id, original_node_id, kind, replacement_node_id, created_at) VALUES ('P','orig','derive','copy',0)`,
    );
    await seedEdge(db, { id: 'research', projectId: 'P', source: 'synth', target: 'copy' });

    const data = await loadScope({ kind: 'project', id: 'P' });
    const nodeIds = data.nodes.map(n => n.id).sort();
    expect(nodeIds).toEqual(['copy', 'synth']);            // orig 隐藏、copy 出现
    const copy = data.nodes.find(n => n.id === 'copy')!;
    expect(copy.projectId).toBe('P');
    expect(copy.derivedFromNodeId).toBe('orig');           // 溯源映射
    expect(data.edges.map(e => e.id)).toEqual(['research']); // 研究边连到副本，端点可见
  });
});

describe('loadScope · 边端点降级（G2/难点4）', () => {
  it('端点节点软删 → 该边不返回；端点都在 → 边保留', async () => {
    const db = await getDb();
    await seedNode(db, { id: 'n1', bookId: 'A' });
    await seedNode(db, { id: 'n2', bookId: 'A' });
    await seedNode(db, { id: 'n3', bookId: 'A', isDeleted: 1 });
    await seedEdge(db, { id: 'eKeep', bookId: 'A', source: 'n1', target: 'n2' });  // 两端可见 → 保留
    await seedEdge(db, { id: 'eDrop', bookId: 'A', source: 'n1', target: 'n3' });  // n3 软删 → 隐藏
    const data = await loadScope({ kind: 'book', id: 'A' });
    expect(data.edges.map(e => e.id)).toEqual(['eKeep']);
  });

  it('project 镜头：被 override 的端点也触发边降级', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'n1', bookId: 'A' });
    await seedNode(db, { id: 'n2', bookId: 'A' });
    await db.execute(
      `INSERT INTO project_node_overrides (project_id, original_node_id, kind, created_at) VALUES (?,?,?,?)`,
      ['P', 'n2', 'exclude', 0],
    );
    await seedEdge(db, { id: 'e1', bookId: 'A', source: 'n1', target: 'n2' });
    const data = await loadScope({ kind: 'project', id: 'P' });
    expect(data.edges).toEqual([]);   // n2 被 override 不可见 → 边降级隐藏
  });
});

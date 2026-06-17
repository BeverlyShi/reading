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
// BEV-233：本测试 import moveBookToTopic（bookService 顶层 import parsers/fileService → pdfjs 需 DOMMatrix）。
// canvasService 不用这两者，挡掉避免加载浏览器侧依赖。
vi.mock('../parsers', () => ({ getParser: () => { throw new Error('not used in test'); } }));
vi.mock('../fileService', () => ({ getFileName: (p: string) => p.split('/').pop() ?? p }));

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
  getBookDeletionImpact, getIncludedBookIds, setBookIncluded,
} from '../canvasService';
import { moveBookToTopic } from '../bookService';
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
/**
 * 并入（BEV-230 · 书粒度）：把成员书并入主题画布——可见 = book ∈ project_included_books（默认干净）。
 * 旧 per-node project_node_inclusions「策展纳入」语义作废；本 helper 按 items 的 bookId 去重、并入整本书
 * （id/kind 字段保留只为兼容旧调用，不再使用）。凡期望成员书节点出现在全景的用例，都需先并入其书。
 */
async function seedInclude(db: Db, projectId: string, items: Array<{ id: string; kind?: 'node' | 'cluster'; bookId?: string }>) {
  for (const bookId of [...new Set(items.map(it => it.bookId ?? 'X'))]) {
    await db.execute(
      `INSERT OR IGNORE INTO project_included_books (project_id, book_id, added_at) VALUES (?,?,?)`,
      [projectId, bookId, 0],
    );
  }
}
/** 造一个 derive 派生副本（模拟 A-4 fork 产出）：项目锚副本 + derive override（隐藏原节点）。 */
async function seedDerivedCopy(db: Db, o: { projectId: string; copyId: string; originalId: string }) {
  await db.execute(
    `INSERT INTO canvas_nodes (id, book_id, project_id, label, node_source, derived_from_node_id, is_deleted, created_at)
     VALUES (?, NULL, ?, ?, 'user', ?, 0, 0)`,
    [o.copyId, o.projectId, o.copyId, o.originalId],
  );
  await db.execute(
    `INSERT INTO project_node_overrides (project_id, original_node_id, kind, replacement_node_id, created_at)
     VALUES (?, ?, 'derive', ?, 0)`,
    [o.projectId, o.originalId, o.copyId],
  );
}

const ids = (data: { nodes: { id: string }[] }) => data.nodes.map(n => n.id).sort();

beforeEach(async () => {
  const db = await getDb();
  for (const t of ['canvas_edges', 'canvas_nodes', 'canvas_clusters', 'canvas_layout',
                   'project_node_overrides', 'project_node_inclusions', 'project_included_books',
                   'project_books', 'synthesis_sources', 'projects']) {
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
    await seedInclude(db, 'P', [{ id: 'a1', bookId: 'A' }, { id: 'b1', bookId: 'B' }]); // 策展纳入成员书节点
    const data = await loadScope({ kind: 'project', id: 'P' });
    expect(ids(data)).toEqual(['a1', 'b1', 'synth']);
  });

  it('成员书软删节点 + 被 override 的原节点都不出现', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'a2', bookId: 'A', isDeleted: 1 });           // 软删 → 排除
    await seedNode(db, { id: 'a3', bookId: 'A' });
    await seedInclude(db, 'P', [{ id: 'a1', bookId: 'A' }, { id: 'a2', bookId: 'A' }, { id: 'a3', bookId: 'A' }]);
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
    await seedInclude(db, 'P', [{ id: 'withLayout', bookId: 'A' }, { id: 'noLayout', bookId: 'A' }]);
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
    await seedInclude(db, 'P', [{ id: 'a1', bookId: 'A' }]);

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
    await seedInclude(db, 'P', [{ id: 'a1', bookId: 'A' }]);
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
    sourceHandle: null, targetHandle: null,
    relationshipLabel: null, relationshipType: null, evidenceQuote: null, edgeSource: 'user', createdAt: 0,
  });

  it('跨两本成员书的边锚 project，写入成功且出现在全景', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A', 'B']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'b1', bookId: 'B' });
    await seedInclude(db, 'P', [{ id: 'a1', bookId: 'A' }, { id: 'b1', bookId: 'B' }]);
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

describe('BEV-230 · 主题画布可见性 = 书粒度「并入」（默认干净）', () => {
  it('默认干净（未并入的书不展开）；并入整本书后该书节点全显、含后续新增', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A', 'B']);   // A、B 都是成员书
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'b1', bookId: 'B' });
    // 默认干净：没并入任何书 → 成员书的概念节点都不展开（无 project 锚节点 → 空）
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual([]);

    // 并入 A → a1 出现；B 未并入 → b1 仍不出现（书粒度闸门）
    await seedInclude(db, 'P', [{ id: '_', bookId: 'A' }]);
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1']);

    // 并入 B → b1 出现
    await seedInclude(db, 'P', [{ id: '_', bookId: 'B' }]);
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1', 'b1']);

    // 书粒度：B 并入后新增 b2 → 自动出现（整本书进，含后续新增；区别于旧 per-node 策展）
    await seedNode(db, { id: 'b2', bookId: 'B' });
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1', 'b1', 'b2']);
  });
});

describe('A-4 · exclude 项目内隐藏引用节点（可撤销）', () => {
  it('exclude → 项目隐藏、书不受影响；restore → 重新出现', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'a2', bookId: 'A' });
    await seedInclude(db, 'P', [{ id: 'a1', bookId: 'A' }, { id: 'a2', bookId: 'A' }]);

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

describe('A-5 · 接地状态 grounding（读时派生）', () => {
  it('派生副本：源书在场=grounded；删书(软删原节点+清成员)=ungrounded', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'orig', bookId: 'A' });            // 被 fork 的原引用节点
    await seedDerivedCopy(db, { projectId: 'P', copyId: 'copy', originalId: 'orig' });

    // 源书在场 → 接地
    let copy = (await loadScope({ kind: 'project', id: 'P' })).nodes.find(n => n.id === 'copy')!;
    expect(copy.grounding).toBe('grounded');

    // 模拟 delete_book_with_degrade 的产出：软删原节点 + 清成员行
    await db.execute(`UPDATE canvas_nodes SET is_deleted = 1 WHERE id = 'orig'`);
    await db.execute(`DELETE FROM project_books WHERE book_id = 'A'`);

    const data = await loadScope({ kind: 'project', id: 'P' });
    copy = data.nodes.find(n => n.id === 'copy')!;
    expect(copy.grounding).toBe('ungrounded');     // 出处全失 → 未接地
    expect(data.nodes.map(n => n.id)).toContain('copy');   // 研究产出仍在（思考永远留下）
  });

  it('从项目移除源书 → 副本 ungrounded；重加 → 回 grounded（可逆）', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'orig', bookId: 'A' });
    await seedDerivedCopy(db, { projectId: 'P', copyId: 'copy', originalId: 'orig' });

    await removeBookFromProject('P', 'A');
    expect((await loadScope({ kind: 'project', id: 'P' })).nodes.find(n => n.id === 'copy')!.grounding).toBe('ungrounded');

    await addBookToProject('P', 'A');
    expect((await loadScope({ kind: 'project', id: 'P' })).nodes.find(n => n.id === 'copy')!.grounding).toBe('grounded');
  });

  it('多源归纳 synthesis_sources：全/部分/全失 → grounded/partial/ungrounded', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A', 'B']);
    await seedNode(db, { id: 'synth', projectId: 'P' });
    await db.execute(`INSERT INTO synthesis_sources (synth_node_id, book_id) VALUES ('synth','A'),('synth','B')`);
    expect((await loadScope({ kind: 'project', id: 'P' })).nodes.find(n => n.id === 'synth')!.grounding).toBe('grounded');

    await removeBookFromProject('P', 'B');   // 掉一个来源
    expect((await loadScope({ kind: 'project', id: 'P' })).nodes.find(n => n.id === 'synth')!.grounding).toBe('partial');

    await removeBookFromProject('P', 'A');   // 来源全失
    expect((await loadScope({ kind: 'project', id: 'P' })).nodes.find(n => n.id === 'synth')!.grounding).toBe('ungrounded');
  });

  it('book 镜头不标 grounding；无来源映射的项目节点也不标', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });          // 书锚引用节点
    await seedNode(db, { id: 'plain', projectId: 'P' });    // 项目锚但无来源映射
    await seedInclude(db, 'P', [{ id: 'a1', bookId: 'A' }]);
    const proj = await loadScope({ kind: 'project', id: 'P' });
    expect(proj.nodes.find(n => n.id === 'a1')!.grounding).toBeUndefined();
    expect(proj.nodes.find(n => n.id === 'plain')!.grounding).toBeUndefined();
    const book = await loadScope({ kind: 'book', id: 'A' });
    expect(book.nodes[0].grounding).toBeUndefined();
  });
});

describe('A-5 · getBookDeletionImpact 影响预览', () => {
  it('返回引用项目 + 受影响归纳节点 / 连线计数', async () => {
    const db = await getDb();
    await seedProject(db, 'P1', ['A']);
    await seedProject(db, 'P2', ['A']);
    await seedNode(db, { id: 'orig', bookId: 'A' });
    await seedNode(db, { id: 'b1', bookId: 'B' });
    await seedDerivedCopy(db, { projectId: 'P1', copyId: 'copy', originalId: 'orig' }); // fork 副本依赖 A
    await seedNode(db, { id: 'synth', projectId: 'P2' });
    await db.execute(`INSERT INTO synthesis_sources (synth_node_id, book_id) VALUES ('synth','A')`); // 多源依赖 A
    await seedEdge(db, { id: 'cross', projectId: 'P1', source: 'synth', target: 'orig' }); // project 边端点为 A 的 book 锚节点

    const impact = await getBookDeletionImpact('A');
    expect(impact.projects.sort()).toEqual(['P1', 'P2']);
    expect(impact.affectedSynthNodes).toBe(2);   // copy(derived) + synth(synthesis_sources)
    expect(impact.affectedEdges).toBe(1);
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

describe('BEV-232 · 书卡「并入/收起」服务（project_included_books 往返）', () => {
  it('setBookIncluded 写/删 + getIncludedBookIds 读 + 主题画布显隐随之变化', async () => {
    const db = await getDb();
    await seedProject(db, 'P', ['A']);
    await seedNode(db, { id: 'a1', bookId: 'A' });
    await seedNode(db, { id: 'a2', bookId: 'A' });

    // 默认未并入：列表空、主题画布看不到该书概念
    expect(await getIncludedBookIds('P')).toEqual([]);
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual([]);

    // 并入 A → 列表含 A、a1/a2 出现
    await setBookIncluded('P', 'A', true);
    expect(await getIncludedBookIds('P')).toEqual(['A']);
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual(['a1', 'a2']);

    // 幂等：再并入一次仍只一行
    await setBookIncluded('P', 'A', true);
    expect(await getIncludedBookIds('P')).toEqual(['A']);

    // 收起 A → 列表空、概念消失（书锚节点本身不删，仅不展示）
    await setBookIncluded('P', 'A', false);
    expect(await getIncludedBookIds('P')).toEqual([]);
    expect(ids(await loadScope({ kind: 'project', id: 'P' }))).toEqual([]);
    const [{ n }] = await db.select<Array<{ n: number }>>(
      `SELECT COUNT(*) AS n FROM canvas_nodes WHERE book_id='A' AND is_deleted=0`,
    );
    expect(n).toBe(2);   // 收起只摘并入标记，不动书的节点
  });
});

describe('BEV-233 · 移动书·节点跟随 + 旧主题清理', () => {
  it('跨主题移动：旧项目撤成员/并入/书卡 + 节点跟随；新项目补成员', async () => {
    const db = await getDb();
    await db.execute(`DELETE FROM books`);
    await db.execute(`DELETE FROM topics`);
    // 两个主题（books.topic_id 有 FK→topics）+ 各自项目
    await db.execute(`INSERT INTO topics (id, name, created_at, updated_at) VALUES ('tA','主题A',0,0)`);
    await db.execute(`INSERT INTO topics (id, name, created_at, updated_at) VALUES ('tB','主题B',0,0)`);
    // 书 X 在主题 tA（项目 Pa）；主题 tB 已建项目 Pb
    await db.execute(
      `INSERT INTO books (id, file_path, title, author, language, format, topic_id, created_at) VALUES ('X','/x.epub','X书','a','zh','epub','tA',0)`,
    );
    await db.execute(`INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES ('Pa','A','tA',0,0,0)`);
    await db.execute(`INSERT INTO projects (id, name, source_topic_id, is_deleted, created_at, updated_at) VALUES ('Pb','B','tB',0,0,0)`);
    await db.execute(`INSERT INTO project_books (project_id, book_id, added_at) VALUES ('Pa','X',0)`);
    await db.execute(`INSERT INTO project_included_books (project_id, book_id, added_at) VALUES ('Pa','X',0)`);
    // X 的概念节点（书锚）+ Pa 里的内容书卡（项目锚）
    await seedNode(db, { id: 'x1', bookId: 'X' });
    await seedNode(db, { id: 'x2', bookId: 'X' });
    await db.execute(
      `INSERT INTO canvas_nodes (id, book_id, project_id, node_type, content_book_id, label, node_source, position_x, position_y, position_locked, is_deleted, created_at)
       VALUES ('card', NULL, 'Pa', 'content', 'X', 'X书', 'user', 0, 0, 1, 0, 0)`,
    );

    // 移动前：Pa 主题画布含 X 的概念 + 书卡
    expect(ids(await loadScope({ kind: 'project', id: 'Pa' }))).toEqual(['card', 'x1', 'x2']);

    await moveBookToTopic('X', 'tB');

    // 旧项目 Pa：撤成员、撤并入、书卡软删、主题画布不再含 X
    expect(await getIncludedBookIds('Pa')).toEqual([]);
    const paBooks = await db.select<Array<{ book_id: string }>>(`SELECT book_id FROM project_books WHERE project_id='Pa'`);
    expect(paBooks).toEqual([]);
    expect(ids(await loadScope({ kind: 'project', id: 'Pa' }))).toEqual([]);
    const [{ del }] = await db.select<Array<{ del: number }>>(`SELECT is_deleted AS del FROM canvas_nodes WHERE id='card'`);
    expect(del).toBe(1);

    // 新项目 Pb：补成员
    const pbBooks = await db.select<Array<{ book_id: string }>>(`SELECT book_id FROM project_books WHERE project_id='Pb'`);
    expect(pbBooks.map(r => r.book_id)).toEqual(['X']);

    // 节点跟随：X 的 book 锚概念节点仍在（未丢）
    const [{ n }] = await db.select<Array<{ n: number }>>(`SELECT COUNT(*) AS n FROM canvas_nodes WHERE book_id='X' AND is_deleted=0`);
    expect(n).toBe(2);

    // books.topic_id 已切到 tB
    const [{ topic_id }] = await db.select<Array<{ topic_id: string }>>(`SELECT topic_id FROM books WHERE id='X'`);
    expect(topic_id).toBe('tB');
  });
});

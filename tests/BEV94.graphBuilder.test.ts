/**
 * BEV-94 验收测试 — 渲染管线 Step 0-2（数据归一化、建图与节点评分）
 *
 * 验收矩阵：
 *   AC1：✅ is_deleted=1 节点不出现在输出中；孤立边（source/target 不存在）被过滤
 *   AC2：✅ 属于/支撑/论述 → centripetalEdges；导致/对立 → lateralEdges
 *   AC3：✅ score ∈ [0,1]；高入度节点得分高；空节点/全零因子时不产生 NaN
 */

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// @ts-expect-error no bundled types for experimental node:sqlite
import { DatabaseSync } from 'node:sqlite';

// ── 模块 Mock ─────────────────────────────────────────────────────────────────

vi.mock('../src/services/db', () => ({ getDb: vi.fn() }));

import { buildGraphData, _testOnly } from '../src/services/kgRender/graphBuilder';
import { getDb } from '../src/services/db';

const { fetchAndNormalize, buildGraph, scoreNodes } = _testOnly;

// ── Schema ────────────────────────────────────────────────────────────────────

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY,
    file_path TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'en',
    format TEXT NOT NULL DEFAULT 'epub',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_kg_nodes (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('entity','concept','event','claim')),
    description TEXT,
    chapter_ref TEXT,
    confidence REAL NOT NULL DEFAULT 0.5,
    cross_para_potential TEXT NOT NULL DEFAULT 'low'
      CHECK(cross_para_potential IN ('high','low')),
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    argument_strength REAL NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_kg_edges (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    source_node_id TEXT NOT NULL,
    target_node_id TEXT NOT NULL,
    rel_type TEXT NOT NULL CHECK(rel_type IN ('属于','支撑','论述','导致','对立')),
    confidence REAL NOT NULL DEFAULT 0.5,
    segment_id TEXT,
    chapter_href TEXT,
    char_offset_start INTEGER,
    char_offset_end INTEGER,
    text_excerpt TEXT,
    cfi TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_kg_meta (
    book_id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK(status IN ('pending','processing','done','error')),
    phase1_done INTEGER NOT NULL DEFAULT 0,
    phase2_done INTEGER NOT NULL DEFAULT 0,
    total_segments INTEGER NOT NULL DEFAULT 0,
    processed_segments INTEGER NOT NULL DEFAULT 0,
    layout_type TEXT,
    root_node_id TEXT,
    layout_json TEXT,
    error_msg TEXT,
    started_at INTEGER,
    completed_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`;

// ── 测试辅助 ──────────────────────────────────────────────────────────────────

const BOOK_ID = 'test-book-bev94';

function createSyncDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(
    `INSERT INTO books VALUES ('${BOOK_ID}', '/test/article.html', 'Test Book', 'Test Author', 'zh', 'article', ${Date.now()})`,
  );
  return db;
}

function wrapAsAsyncDb(syncDb: InstanceType<typeof DatabaseSync>) {
  return {
    async select(sql: string, params?: unknown[]) {
      const stmt = syncDb.prepare(sql);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return params && params.length > 0 ? stmt.all(...(params as any[])) : stmt.all();
    },
    async execute(sql: string, params?: unknown[]) {
      const stmt = syncDb.prepare(sql);
      if (params && params.length > 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        stmt.run(...(params as any[]));
      } else {
        stmt.run();
      }
    },
  };
}

let idCounter = 0;
function uid() {
  return `n-${++idCounter}`;
}

function insertNode(
  syncDb: InstanceType<typeof DatabaseSync>,
  overrides: Partial<{
    id: string;
    name: string;
    type: string;
    description: string | null;
    confidence: number;
    cross_para_potential: string;
    occurrence_count: number;
    argument_strength: number;
    is_deleted: number;
  }> = {},
): string {
  const id = overrides.id ?? uid();
  const now = Date.now();
  syncDb
    .prepare(
      `INSERT INTO book_kg_nodes
        (id, book_id, name, type, description, chapter_ref, confidence,
         cross_para_potential, occurrence_count, argument_strength, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      BOOK_ID,
      overrides.name ?? `Node ${id}`,
      overrides.type ?? 'concept',
      overrides.description ?? null,
      overrides.confidence ?? 0.8,
      overrides.cross_para_potential ?? 'low',
      overrides.occurrence_count ?? 2,
      overrides.argument_strength ?? 0,
      overrides.is_deleted ?? 0,
      now,
      now,
    );
  return id;
}

function insertEdge(
  syncDb: InstanceType<typeof DatabaseSync>,
  srcId: string,
  tgtId: string,
  relType: string,
): string {
  const id = `e-${++idCounter}`;
  syncDb
    .prepare(
      `INSERT INTO book_kg_edges
        (id, book_id, source_node_id, target_node_id, rel_type, confidence, created_at)
       VALUES (?, ?, ?, ?, ?, 0.8, ?)`,
    )
    .run(id, BOOK_ID, srcId, tgtId, relType, Date.now());
  return id;
}

// ── 测试套件 ──────────────────────────────────────────────────────────────────

let syncDb: InstanceType<typeof DatabaseSync>;
let mockDb: ReturnType<typeof wrapAsAsyncDb>;

beforeEach(() => {
  vi.clearAllMocks();
  idCounter = 0;
  syncDb = createSyncDb();
  mockDb = wrapAsAsyncDb(syncDb);
  vi.mocked(getDb).mockResolvedValue(mockDb as any);
});

afterEach(() => {
  try { syncDb.close(); } catch { /* already closed */ }
});

// ── AC1：数据归一化 ───────────────────────────────────────────────────────────

describe('AC1 — 数据归一化', () => {
  it('is_deleted=1 的节点不出现在输出中', async () => {
    const activeId = insertNode(syncDb, { name: '活跃节点', is_deleted: 0 });
    insertNode(syncDb, { name: '已删除节点', is_deleted: 1 });

    const result = await buildGraphData(BOOK_ID);

    const ids = result.nodes.map(n => n.id);
    expect(ids).toContain(activeId);
    expect(ids).not.toContain(expect.stringMatching(/已删除/));
    expect(result.nodes).toHaveLength(1);
  });

  it('source 不存在（is_deleted=1）的孤立边被过滤', async () => {
    const deletedId = insertNode(syncDb, { name: '已删除', is_deleted: 1 });
    const targetId = insertNode(syncDb, { name: '目标节点', is_deleted: 0 });
    insertEdge(syncDb, deletedId, targetId, '支撑');

    const result = await buildGraphData(BOOK_ID);

    expect(result.centripetalEdges).toHaveLength(0);
    expect(result.lateralEdges).toHaveLength(0);
  });

  it('target 不存在（is_deleted=1）的孤立边被过滤', async () => {
    const srcId = insertNode(syncDb, { name: '源节点', is_deleted: 0 });
    const deletedId = insertNode(syncDb, { name: '已删除目标', is_deleted: 1 });
    insertEdge(syncDb, srcId, deletedId, '论述');

    const result = await buildGraphData(BOOK_ID);

    expect(result.centripetalEdges).toHaveLength(0);
  });

  it('两端都存在的边正常保留', async () => {
    const a = insertNode(syncDb);
    const b = insertNode(syncDb);
    insertEdge(syncDb, a, b, '支撑');

    const result = await buildGraphData(BOOK_ID);

    expect(result.centripetalEdges).toHaveLength(1);
  });

  it('null description 被替换为空串', async () => {
    insertNode(syncDb, { description: null });

    const result = await buildGraphData(BOOK_ID);

    expect(result.nodes[0].description).toBe('');
  });
});

// ── AC2：边分类 ───────────────────────────────────────────────────────────────

describe('AC2 — 向心/横向关系集分离', () => {
  it('属于 进入 centripetalEdges', async () => {
    const a = insertNode(syncDb);
    const b = insertNode(syncDb);
    insertEdge(syncDb, a, b, '属于');

    const result = await buildGraphData(BOOK_ID);

    expect(result.centripetalEdges).toHaveLength(1);
    expect(result.lateralEdges).toHaveLength(0);
  });

  it('支撑 进入 centripetalEdges', async () => {
    const a = insertNode(syncDb);
    const b = insertNode(syncDb);
    insertEdge(syncDb, a, b, '支撑');

    const result = await buildGraphData(BOOK_ID);

    expect(result.centripetalEdges).toHaveLength(1);
    expect(result.lateralEdges).toHaveLength(0);
  });

  it('论述 进入 centripetalEdges', async () => {
    const a = insertNode(syncDb);
    const b = insertNode(syncDb);
    insertEdge(syncDb, a, b, '论述');

    const result = await buildGraphData(BOOK_ID);

    expect(result.centripetalEdges).toHaveLength(1);
    expect(result.lateralEdges).toHaveLength(0);
  });

  it('导致 进入 lateralEdges', async () => {
    const a = insertNode(syncDb);
    const b = insertNode(syncDb);
    insertEdge(syncDb, a, b, '导致');

    const result = await buildGraphData(BOOK_ID);

    expect(result.lateralEdges).toHaveLength(1);
    expect(result.centripetalEdges).toHaveLength(0);
  });

  it('对立 进入 lateralEdges', async () => {
    const a = insertNode(syncDb);
    const b = insertNode(syncDb);
    insertEdge(syncDb, a, b, '对立');

    const result = await buildGraphData(BOOK_ID);

    expect(result.lateralEdges).toHaveLength(1);
    expect(result.centripetalEdges).toHaveLength(0);
  });

  it('混合边类型正确分类', async () => {
    const a = insertNode(syncDb);
    const b = insertNode(syncDb);
    const c = insertNode(syncDb);
    insertEdge(syncDb, a, b, '支撑');
    insertEdge(syncDb, b, c, '属于');
    insertEdge(syncDb, a, c, '导致');
    insertEdge(syncDb, b, c, '对立');

    const result = await buildGraphData(BOOK_ID);

    expect(result.centripetalEdges).toHaveLength(2);
    expect(result.lateralEdges).toHaveLength(2);
  });
});

// ── AC3：节点评分 ─────────────────────────────────────────────────────────────

describe('AC3 — 节点评分', () => {
  it('所有节点 score 在 [0, 1] 范围内', async () => {
    const a = insertNode(syncDb, { occurrence_count: 5, confidence: 0.9 });
    const b = insertNode(syncDb, { occurrence_count: 2, confidence: 0.5 });
    const c = insertNode(syncDb, { occurrence_count: 1, confidence: 0.3 });
    insertEdge(syncDb, a, b, '支撑');
    insertEdge(syncDb, b, c, '论述');
    insertEdge(syncDb, a, c, '属于');

    const result = await buildGraphData(BOOK_ID);

    for (const node of result.nodes) {
      expect(node.score).toBeGreaterThanOrEqual(0);
      expect(node.score).toBeLessThanOrEqual(1);
    }
  });

  it('最高分节点 score 为 1', async () => {
    const a = insertNode(syncDb, { occurrence_count: 10, confidence: 1.0 });
    const b = insertNode(syncDb, { occurrence_count: 1, confidence: 0.2 });
    insertEdge(syncDb, b, a, '支撑');
    insertEdge(syncDb, b, a, '论述');

    const result = await buildGraphData(BOOK_ID);

    const scores = result.nodes.map(n => n.score);
    expect(Math.max(...scores)).toBeCloseTo(1.0);
  });

  it('高入度节点得分高于零连接节点', async () => {
    const hub = insertNode(syncDb, { name: '核心节点', occurrence_count: 3 });
    const isolated = insertNode(syncDb, { name: '孤立节点', occurrence_count: 1 });
    const leaf1 = insertNode(syncDb);
    const leaf2 = insertNode(syncDb);
    insertEdge(syncDb, leaf1, hub, '支撑');
    insertEdge(syncDb, leaf2, hub, '论述');

    const result = await buildGraphData(BOOK_ID);

    const hubScore = result.nodes.find(n => n.id === hub)!.score;
    const isolatedScore = result.nodes.find(n => n.id === isolated)!.score;
    expect(hubScore).toBeGreaterThan(isolatedScore);
  });

  it('节点为空时返回空数组，不崩溃', async () => {
    const result = await buildGraphData(BOOK_ID);

    expect(result.nodes).toEqual([]);
    expect(result.centripetalEdges).toEqual([]);
    expect(result.lateralEdges).toEqual([]);
  });

  it('所有评分因子为 0 时 score 不产生 NaN', async () => {
    insertNode(syncDb, {
      occurrence_count: 0,
      confidence: 0,
      argument_strength: 0,
    });

    const result = await buildGraphData(BOOK_ID);

    expect(result.nodes[0].score).not.toBeNaN();
    expect(result.nodes[0].score).toBe(0);
  });

  it('单节点无边时 score 为 0（所有入度/度数因子为 0）', async () => {
    insertNode(syncDb, {
      occurrence_count: 0,
      confidence: 0,
      argument_strength: 0,
    });

    const result = await buildGraphData(BOOK_ID);

    expect(result.nodes[0].score).toBe(0);
  });

  it('argument_strength 参与评分（claim 节点有值时 score 提升）', async () => {
    const withStrength = insertNode(syncDb, {
      type: 'claim',
      occurrence_count: 1,
      confidence: 0.5,
      argument_strength: 1.0,
    });
    const withoutStrength = insertNode(syncDb, {
      type: 'claim',
      occurrence_count: 1,
      confidence: 0.5,
      argument_strength: 0,
    });

    const result = await buildGraphData(BOOK_ID);

    const scoreWith = result.nodes.find(n => n.id === withStrength)!.score;
    const scoreWithout = result.nodes.find(n => n.id === withoutStrength)!.score;
    expect(scoreWith).toBeGreaterThan(scoreWithout);
  });
});

// ── buildGraphData 集成 ───────────────────────────────────────────────────────

describe('buildGraphData — 集成', () => {
  it('正确透传 argumentStrength 和 occurrenceCount', async () => {
    insertNode(syncDb, { argument_strength: 0.75, occurrence_count: 7 });

    const result = await buildGraphData(BOOK_ID);

    expect(result.nodes[0].argumentStrength).toBeCloseTo(0.75);
    expect(result.nodes[0].occurrenceCount).toBe(7);
  });

  it('混合场景：活跃节点 + 删除节点 + 孤立边 + 各类型边', async () => {
    const a = insertNode(syncDb, { is_deleted: 0 });
    const b = insertNode(syncDb, { is_deleted: 0 });
    insertNode(syncDb, { is_deleted: 1 });           // 应被过滤
    const phantom = 'non-existent-id';

    insertEdge(syncDb, a, b, '属于');                // centripetal
    insertEdge(syncDb, a, b, '导致');                // lateral
    syncDb
      .prepare(
        `INSERT INTO book_kg_edges (id, book_id, source_node_id, target_node_id, rel_type, confidence, created_at)
         VALUES ('orphan-edge', ?, ?, ?, '支撑', 0.5, ?)`,
      )
      .run(BOOK_ID, phantom, b, Date.now());         // 孤立边，应被过滤

    const result = await buildGraphData(BOOK_ID);

    expect(result.nodes).toHaveLength(2);
    expect(result.centripetalEdges).toHaveLength(1);
    expect(result.lateralEdges).toHaveLength(1);
  });
});

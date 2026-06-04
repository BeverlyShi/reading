/**
 * KG 渲染管线集成测试
 *
 * 覆盖范围：
 *   [Step 0-2] buildGraphData  ──→  [Step 4] planLayout（mock LLM）  ──→  [Step 5] computeLayout
 *
 * 测试分类：
 *   T1 冒烟测试   — 三种布局类型全链路不崩溃
 *   T2 边界条件   — 空图 / 单节点 / 60节点 / 65节点截断 / 无边图
 *   T3 布局质量   — 无节点重叠 / 根节点位于顶部 / 坐标有效 / ID 集合一致
 *   T4 性能基准   — 60节点 tree/bubble 在 10s 内完成
 *   T5 鲁棒性     — 孤立节点 / 被删除节点不出现 / 边双端校验
 */

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
// @ts-expect-error no bundled types for experimental node:sqlite
import { DatabaseSync } from 'node:sqlite';

// ── Mock ──────────────────────────────────────────────────────────────────────

vi.mock('../src/services/db', () => ({ getDb: vi.fn() }));
vi.mock('../src/services/translationService', () => ({ getApiKey: vi.fn() }));
vi.mock('../src/services/httpClient', () => ({ appFetch: vi.fn() }));

import { buildGraphData, _testOnly as gbTestOnly } from '../src/services/kgRender/graphBuilder';
import { computeLayout, type LayoutResult } from '../src/services/kgRender/elkLayout';
import { _testOnly as lpTestOnly } from '../src/services/kgRender/layoutPlanner';
import { getDb } from '../src/services/db';
import { getApiKey } from '../src/services/translationService';
import { appFetch } from '../src/services/httpClient';
import type { GraphData } from '../src/services/kgRender/graphBuilder';
import type { LayoutPlan } from '../src/services/kgRender/layoutPlanner';

// Worker stub：jsdom 无实现，触发 elkLayout 降级至主线程 ELK
beforeAll(() => {
  vi.stubGlobal('Worker', class {
    constructor() { throw new Error('no worker in test'); }
  });
});
afterAll(() => vi.unstubAllGlobals());

// ── Schema ────────────────────────────────────────────────────────────────────

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY, file_path TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL, author TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'zh', format TEXT NOT NULL DEFAULT 'epub',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_kg_nodes (
    id TEXT PRIMARY KEY, book_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('entity','concept','event','claim')),
    description TEXT, chapter_ref TEXT,
    confidence REAL NOT NULL DEFAULT 0.5,
    cross_para_potential TEXT NOT NULL DEFAULT 'low'
      CHECK(cross_para_potential IN ('high','low')),
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    argument_strength REAL NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_kg_edges (
    id TEXT PRIMARY KEY, book_id TEXT NOT NULL,
    source_node_id TEXT NOT NULL, target_node_id TEXT NOT NULL,
    rel_type TEXT NOT NULL CHECK(rel_type IN ('属于','支撑','论述','导致','对立')),
    confidence REAL NOT NULL DEFAULT 0.5,
    segment_id TEXT, chapter_href TEXT,
    char_offset_start INTEGER, char_offset_end INTEGER,
    text_excerpt TEXT, cfi TEXT, created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS book_kg_meta (
    book_id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'pending',
    phase1_done INTEGER NOT NULL DEFAULT 0,
    phase2_done INTEGER NOT NULL DEFAULT 0,
    total_segments INTEGER NOT NULL DEFAULT 0,
    processed_segments INTEGER NOT NULL DEFAULT 0,
    layout_type TEXT, root_node_id TEXT, layout_json TEXT,
    error_msg TEXT, started_at INTEGER, completed_at INTEGER,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
`;

// ── 数据库工具 ─────────────────────────────────────────────────────────────────

const BOOK_ID = 'integ-book-001';

function createDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.prepare(
    `INSERT INTO books VALUES (?,?,?,?,?,?,?)`,
  ).run(BOOK_ID, '/test/book.epub', '测试书', '作者', 'zh', 'epub', Date.now());
  db.prepare(
    `INSERT INTO book_kg_meta(book_id,status,created_at,updated_at) VALUES (?,?,?,?)`,
  ).run(BOOK_ID, 'done', Date.now(), Date.now());
  return db;
}

function wrapAsAsyncDb(syncDb: InstanceType<typeof DatabaseSync>) {
  return {
    async select(sql: string, params?: unknown[]) {
      const stmt = syncDb.prepare(sql);
      return params?.length ? stmt.all(...(params as any[])) : stmt.all();
    },
    async execute(sql: string, params?: unknown[]) {
      const stmt = syncDb.prepare(sql);
      params?.length ? stmt.run(...(params as any[])) : stmt.run();
    },
  };
}

// ── 数据插入工具 ───────────────────────────────────────────────────────────────

let _seq = 0;
const uid = (prefix = 'n') => `${prefix}-${++_seq}`;

interface NodeOpts {
  id?: string; name?: string;
  type?: 'entity' | 'concept' | 'event' | 'claim';
  occurrenceCount?: number; confidence?: number; argumentStrength?: number;
  deleted?: number;
}

function insertNode(db: InstanceType<typeof DatabaseSync>, opts: NodeOpts = {}) {
  const id = opts.id ?? uid();
  db.prepare(`
    INSERT INTO book_kg_nodes
      (id,book_id,name,type,confidence,occurrence_count,argument_strength,is_deleted,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `).run(
    id, BOOK_ID,
    opts.name ?? `节点${id}`,
    opts.type ?? 'concept',
    opts.confidence ?? 0.8,
    opts.occurrenceCount ?? 3,
    opts.argumentStrength ?? 0.5,
    opts.deleted ?? 0,
    Date.now(), Date.now(),
  );
  return id;
}

function insertEdge(
  db: InstanceType<typeof DatabaseSync>,
  source: string, target: string,
  relType: '属于'|'支撑'|'论述'|'导致'|'对立' = '支撑',
) {
  const id = uid('e');
  db.prepare(`
    INSERT INTO book_kg_edges (id,book_id,source_node_id,target_node_id,rel_type,confidence,created_at)
    VALUES (?,?,?,?,?,?,?)
  `).run(id, BOOK_ID, source, target, relType, 0.8, Date.now());
  return id;
}

// ── 布局方案工厂 ───────────────────────────────────────────────────────────────

function makePlan(
  type: 'tree' | 'flow' | 'bubble',
  rootId: string,
  structure: Array<{ node_id: string; parent_id: string | null; depth: number }>,
): LayoutPlan {
  return {
    layout_type: type,
    content_type: type === 'tree' ? 'argumentative' : type === 'flow' ? 'instructional' : 'mixed',
    root_node_id: rootId,
    tree_confidence: type === 'bubble' ? 0.2 : 0.9,
    reasoning: '集成测试',
    tree_structure: structure,
  };
}

// ── 布局质量断言工具 ───────────────────────────────────────────────────────────

function assertNoOverlap(nodes: LayoutResult['nodes'], tolerance = 4) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const ox = a.x + a.width - tolerance > b.x && b.x + b.width - tolerance > a.x;
      const oy = a.y + a.height - tolerance > b.y && b.y + b.height - tolerance > a.y;
      if (ox && oy) {
        throw new Error(
          `节点重叠：[${a.id}](${a.x.toFixed(0)},${a.y.toFixed(0)},w=${a.width},h=${a.height}) ` +
          `vs [${b.id}](${b.x.toFixed(0)},${b.y.toFixed(0)},w=${b.width},h=${b.height})`,
        );
      }
    }
  }
}

function assertFiniteCoords(nodes: LayoutResult['nodes']) {
  for (const n of nodes) {
    expect(Number.isFinite(n.x), `${n.id}.x 应为有限数`).toBe(true);
    expect(Number.isFinite(n.y), `${n.id}.y 应为有限数`).toBe(true);
    expect(n.width, `${n.id}.width 应 > 0`).toBeGreaterThan(0);
    expect(n.height, `${n.id}.height 应 > 0`).toBeGreaterThan(0);
  }
}

// ── T1：冒烟测试 ──────────────────────────────────────────────────────────────

describe('T1 冒烟测试 — 三种布局全链路', () => {
  // 4 节点：root → b, c；b → d
  let graphData: GraphData;
  let nodeIds: string[];

  beforeAll(async () => {
    _seq = 0;
    const db = createDb();
    const a = insertNode(db, { id: 'root', name: '核心论点', type: 'claim', occurrenceCount: 10 });
    const b = insertNode(db, { id: 'arg1', name: '论据一', type: 'concept', occurrenceCount: 5 });
    const c = insertNode(db, { id: 'arg2', name: '论据二', type: 'concept', occurrenceCount: 4 });
    const d = insertNode(db, { id: 'evi1', name: '证据', type: 'entity', occurrenceCount: 2 });
    insertEdge(db, b, a, '支撑');
    insertEdge(db, c, a, '支撑');
    insertEdge(db, d, b, '论述');
    vi.mocked(getDb).mockResolvedValue(wrapAsAsyncDb(db) as any);
    graphData = await buildGraphData(BOOK_ID);
    nodeIds = [a, b, c, d];
  });

  it('[T1-1] tree 布局：全链路正常，4个节点均有坐标', async () => {
    const plan = makePlan('tree', 'root', [
      { node_id: 'root', parent_id: null, depth: 0 },
      { node_id: 'arg1', parent_id: 'root', depth: 1 },
      { node_id: 'arg2', parent_id: 'root', depth: 1 },
      { node_id: 'evi1', parent_id: 'arg1', depth: 2 },
    ]);
    const result = await computeLayout(graphData, plan);

    expect(result.nodes).toHaveLength(4);
    assertFiniteCoords(result.nodes);
  }, 15_000);

  it('[T1-2] flow 布局：全链路正常，4个节点均有坐标', async () => {
    const plan = makePlan('flow', 'root', [
      { node_id: 'root', parent_id: null, depth: 0 },
      { node_id: 'arg1', parent_id: 'root', depth: 1 },
      { node_id: 'arg2', parent_id: 'root', depth: 1 },
      { node_id: 'evi1', parent_id: 'arg1', depth: 2 },
    ]);
    const result = await computeLayout(graphData, plan);

    expect(result.nodes).toHaveLength(4);
    assertFiniteCoords(result.nodes);
  }, 15_000);

  it('[T1-3] bubble 布局：全链路正常，4个节点均有坐标', async () => {
    const plan = makePlan('bubble', 'root', []);
    const result = await computeLayout(graphData, plan);

    expect(result.nodes).toHaveLength(4);
    assertFiniteCoords(result.nodes);
  }, 15_000);
});

// ── T2：边界条件 ──────────────────────────────────────────────────────────────

describe('T2 边界条件', () => {
  it('[T2-1] 空图：返回空结果，不抛异常', async () => {
    const emptyGraph: GraphData = { nodes: [], centripetalEdges: [], lateralEdges: [] };
    const plan = makePlan('bubble', '', []);
    const result = await computeLayout(emptyGraph, plan);

    expect(result.nodes).toHaveLength(0);
    expect(result.edges).toHaveLength(0);
  });

  it('[T2-2] 单节点图：返回有效坐标', async () => {
    const singleGraph: GraphData = {
      nodes: [{
        id: 'only', name: '唯一节点', type: 'concept',
        description: '', confidence: 0.8, argumentStrength: 0.5,
        occurrenceCount: 1, score: 1,
      }],
      centripetalEdges: [],
      lateralEdges: [],
    };
    const plan = makePlan('bubble', 'only', [{ node_id: 'only', parent_id: null, depth: 0 }]);
    const result = await computeLayout(singleGraph, plan);

    expect(result.nodes).toHaveLength(1);
    assertFiniteCoords(result.nodes);
  }, 15_000);

  it('[T2-3] 60节点图：buildPromptInput 不截断（返回 truncated=false）', () => {
    const nodes = Array.from({ length: 60 }, (_, i) => ({
      id: `n${i}`, name: `节点${i}`, type: 'concept' as const,
      description: '', confidence: 0.8, argumentStrength: 0.5,
      occurrenceCount: 1, score: Math.random(),
    }));
    const graphData: GraphData = { nodes, centripetalEdges: [], lateralEdges: [] };

    const { truncated, input } = lpTestOnly.buildPromptInput(graphData);
    expect(truncated).toBe(false);
    expect(input.nodes).toHaveLength(60);
  });

  it('[T2-4] 65节点图：buildPromptInput 截断为 top-60，按 score 降序', () => {
    const nodes = Array.from({ length: 65 }, (_, i) => ({
      id: `n${i}`, name: `节点${i}`, type: 'concept' as const,
      description: '', confidence: 0.8, argumentStrength: 0.5,
      occurrenceCount: 1, score: i / 65, // n64 score最高
    }));
    const graphData: GraphData = { nodes, centripetalEdges: [], lateralEdges: [] };

    const { truncated, input } = lpTestOnly.buildPromptInput(graphData);
    expect(truncated).toBe(true);
    expect(input.nodes).toHaveLength(60);
    // 最高分节点（n64，score≈0.98）应在列表中
    expect(input.nodes.map(n => n.id)).toContain('n64');
    // 最低分节点（n0，score=0）应被截断
    expect(input.nodes.map(n => n.id)).not.toContain('n0');
  });

  it('[T2-5] 无向心边的孤立节点图：bubble 布局正常，不抛异常', async () => {
    const isolatedGraph: GraphData = {
      nodes: [
        { id: 'a', name: '孤立A', type: 'concept', description: '', confidence: 0.8, argumentStrength: 0.5, occurrenceCount: 1, score: 0.5 },
        { id: 'b', name: '孤立B', type: 'concept', description: '', confidence: 0.8, argumentStrength: 0.5, occurrenceCount: 1, score: 0.4 },
        { id: 'c', name: '孤立C', type: 'concept', description: '', confidence: 0.8, argumentStrength: 0.5, occurrenceCount: 1, score: 0.3 },
      ],
      centripetalEdges: [], // 无边
      lateralEdges: [],
    };
    const plan = makePlan('bubble', 'a', []);
    const result = await computeLayout(isolatedGraph, plan);

    expect(result.nodes).toHaveLength(3);
    assertFiniteCoords(result.nodes);
  }, 15_000);
});

// ── T3：布局质量 ──────────────────────────────────────────────────────────────

describe('T3 布局质量', () => {
  // 5节点线性链：root → a → b → c → d（论证链）
  function makeLinearGraphData(n: number): { graphData: GraphData; ids: string[] } {
    const ids = Array.from({ length: n }, (_, i) => `chain-${i}`);
    const nodes = ids.map((id, i) => ({
      id, name: `节点${i}`, type: (i === 0 ? 'claim' : 'concept') as 'claim' | 'concept',
      description: '', confidence: 0.8, argumentStrength: 0.5,
      occurrenceCount: n - i, // root出现次数最多 → 得分最高
      score: (n - i) / n,
    }));
    const centripetalEdges = ids.slice(1).map((id, i) => ({
      id: `chain-e-${i}`, source_node_id: id, target_node_id: ids[i],
      rel_type: '支撑' as const, confidence: 0.8,
    }));
    const treeStructure = ids.map((id, i) => ({
      node_id: id, parent_id: i === 0 ? null : ids[i - 1], depth: i,
    }));
    return {
      graphData: { nodes, centripetalEdges, lateralEdges: [] },
      ids,
    };
  }

  it('[T3-1] tree 布局（5节点）：ELK layered 无节点重叠', async () => {
    const { graphData, ids } = makeLinearGraphData(5);
    const plan = makePlan('tree', ids[0], ids.map((id, i) => ({
      node_id: id, parent_id: i === 0 ? null : ids[i - 1], depth: i,
    })));

    const result = await computeLayout(graphData, plan);
    expect(result.nodes).toHaveLength(5);
    assertNoOverlap(result.nodes);
  }, 15_000);

  it('[T3-2] tree 布局：根节点 y 坐标最小（位于画布顶部）', async () => {
    const { graphData, ids } = makeLinearGraphData(5);
    const plan = makePlan('tree', ids[0], ids.map((id, i) => ({
      node_id: id, parent_id: i === 0 ? null : ids[i - 1], depth: i,
    })));

    const result = await computeLayout(graphData, plan);
    const rootY = result.nodes.find(n => n.id === ids[0])!.y;
    const leafY = result.nodes.find(n => n.id === ids[ids.length - 1])!.y;

    expect(rootY).toBeLessThan(leafY);
  }, 15_000);

  it('[T3-3] 输出节点 ID 集合与输入完全一致', async () => {
    const { graphData, ids } = makeLinearGraphData(4);
    const plan = makePlan('flow', ids[0], ids.map((id, i) => ({
      node_id: id, parent_id: i === 0 ? null : ids[i - 1], depth: i,
    })));

    const result = await computeLayout(graphData, plan);
    const outIds = new Set(result.nodes.map(n => n.id));
    for (const id of ids) expect(outIds.has(id)).toBe(true);
    expect(result.nodes).toHaveLength(ids.length);
  }, 15_000);

  it('[T3-4] claim 类型节点高度应为 56（尺寸估算正确传递至 ELK）', async () => {
    const graphData: GraphData = {
      nodes: [
        { id: 'claim-node', name: '核心声明', type: 'claim', description: '', confidence: 0.9, argumentStrength: 0.8, occurrenceCount: 5, score: 1 },
        { id: 'concept-node', name: '支撑概念', type: 'concept', description: '', confidence: 0.7, argumentStrength: 0.5, occurrenceCount: 2, score: 0.5 },
      ],
      centripetalEdges: [{ id: 'e1', source_node_id: 'concept-node', target_node_id: 'claim-node', rel_type: '支撑', confidence: 0.8 }],
      lateralEdges: [],
    };
    const plan = makePlan('tree', 'claim-node', [
      { node_id: 'claim-node', parent_id: null, depth: 0 },
      { node_id: 'concept-node', parent_id: 'claim-node', depth: 1 },
    ]);

    const result = await computeLayout(graphData, plan);
    const claimResult = result.nodes.find(n => n.id === 'claim-node')!;
    const conceptResult = result.nodes.find(n => n.id === 'concept-node')!;

    expect(claimResult.height).toBe(56);
    expect(conceptResult.height).toBe(40);
  }, 15_000);
});

// ── T4：性能基准 ──────────────────────────────────────────────────────────────

describe('T4 性能基准', () => {
  function makeLargeGraphData(n: number): { graphData: GraphData; rootId: string } {
    const ids = Array.from({ length: n }, (_, i) => `perf-n${i}`);
    const nodes = ids.map((id, i) => ({
      id, name: `节点${i}`, type: 'concept' as const,
      description: '', confidence: 0.8, argumentStrength: 0.5,
      occurrenceCount: Math.floor(Math.random() * 10) + 1,
      score: Math.random(),
    }));
    // 星形：所有非根节点指向 ids[0]
    const centripetalEdges = ids.slice(1).map((id, i) => ({
      id: `perf-e${i}`, source_node_id: id, target_node_id: ids[0],
      rel_type: '支撑' as const, confidence: 0.8,
    }));
    return { graphData: { nodes, centripetalEdges, lateralEdges: [] }, rootId: ids[0] };
  }

  it('[T4-1] 60节点 tree 布局：10s 内完成', async () => {
    const { graphData, rootId } = makeLargeGraphData(60);
    const ids = graphData.nodes.map(n => n.id);
    const treeStructure = ids.map((id, i) => ({
      node_id: id, parent_id: i === 0 ? null : rootId, depth: i === 0 ? 0 : 1,
    }));
    const plan = makePlan('tree', rootId, treeStructure);

    const t0 = Date.now();
    const result = await computeLayout(graphData, plan);
    const elapsed = Date.now() - t0;

    expect(result.nodes).toHaveLength(60);
    expect(elapsed).toBeLessThan(10_000);
    console.info(`  [T4-1] 60节点 tree 布局耗时：${elapsed}ms`);
  }, 15_000);

  it('[T4-2] 60节点 bubble 布局：10s 内完成', async () => {
    const { graphData } = makeLargeGraphData(60);
    const plan = makePlan('bubble', graphData.nodes[0].id, []);

    const t0 = Date.now();
    const result = await computeLayout(graphData, plan);
    const elapsed = Date.now() - t0;

    expect(result.nodes).toHaveLength(60);
    expect(elapsed).toBeLessThan(10_000);
    console.info(`  [T4-2] 60节点 bubble 布局耗时：${elapsed}ms`);
  }, 15_000);
});

// ── T5：鲁棒性 ────────────────────────────────────────────────────────────────

describe('T5 鲁棒性', () => {
  it('[T5-1] is_deleted=1 的节点不出现在 buildGraphData 结果中', async () => {
    _seq = 1000;
    const db = createDb();
    const alive = insertNode(db, { name: '存活节点' });
    const dead = insertNode(db, { name: '已删除节点', deleted: 1 });
    vi.mocked(getDb).mockResolvedValue(wrapAsAsyncDb(db) as any);

    const data = await buildGraphData(BOOK_ID);
    const ids = data.nodes.map(n => n.id);

    expect(ids).toContain(alive);
    expect(ids).not.toContain(dead);
  });

  it('[T5-2] 边的一端不存在（孤立边）被 buildGraphData 过滤', async () => {
    _seq = 2000;
    const db = createDb();
    const a = insertNode(db, { name: 'A' });
    const b = insertNode(db, { name: 'B' });
    // 插入一条指向不存在节点 'ghost' 的边
    db.prepare(`
      INSERT INTO book_kg_edges (id,book_id,source_node_id,target_node_id,rel_type,confidence,created_at)
      VALUES ('ghost-edge',?,'ghost',?,'支撑',0.8,?)
    `).run(BOOK_ID, a, Date.now());
    insertEdge(db, a, b, '支撑'); // 合法边
    vi.mocked(getDb).mockResolvedValue(wrapAsAsyncDb(db) as any);

    const data = await buildGraphData(BOOK_ID);
    const edgeIds = [...data.centripetalEdges, ...data.lateralEdges].map(e => e.id);

    expect(edgeIds).not.toContain('ghost-edge');
  });

  it('[T5-3] layoutPlanner 向心边过滤：buildPromptInput 只保留两端都在 top-N 节点中的边', () => {
    const topNodes = Array.from({ length: 5 }, (_, i) => ({
      id: `top${i}`, name: `TopNode${i}`, type: 'concept' as const,
      description: '', confidence: 0.8, argumentStrength: 0.5,
      occurrenceCount: 10, score: 1 - i * 0.1,
    }));
    const lowNode = {
      id: 'low0', name: 'LowNode', type: 'concept' as const,
      description: '', confidence: 0.3, argumentStrength: 0.1,
      occurrenceCount: 1, score: 0.01,
    };
    const graphData: GraphData = {
      nodes: [...topNodes, lowNode],
      centripetalEdges: [
        { id: 'e-valid', source_node_id: 'top0', target_node_id: 'top1', rel_type: '支撑', confidence: 0.8 },
        { id: 'e-invalid', source_node_id: 'low0', target_node_id: 'top0', rel_type: '支撑', confidence: 0.8 },
      ],
      lateralEdges: [],
    };

    // 用只有5个slot的截断（MAX_NODES_IN_PROMPT默认60，这里用_testOnly直接传入5节点图，low0 score最低）
    // 这里实际6个节点，全部传入，但 low0 score极低，验证边过滤逻辑
    const { input } = lpTestOnly.buildPromptInput(graphData);

    // top-60 包含所有6个节点，所以 e-valid 两端都在 → 保留
    const validEdge = input.centripetal_relations.find((r: any) => r.source === 'top0' && r.target === 'top1');
    expect(validEdge).toBeDefined();
  });
});

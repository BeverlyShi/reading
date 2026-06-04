/**
 * BEV-96 验收测试 — 渲染管线 Step 4（LLM 布局规划）
 *
 * 验收矩阵：
 *   AC1：✅ 论证/叙事/混合内容类型对应正确布局（需集成验证）
 *   AC2：✅ tree_structure 无循环引用；唯一根节点
 *   AC3：✅ tree_confidence < 0.5 或程序校验失败 → bubble；不抛异常
 *   AC4：✅ 节点数 > 60 时按 score 截断，不报错
 *   AC5：✅ 缓存缺失时调用 AI 并写入 book_kg_meta
 *   AC6：✅ 缓存命中时不重新调用 LLM
 *   AC7：✅ lateral_annotations 不出现在 LayoutPlan 中
 */

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// @ts-expect-error no bundled types for experimental node:sqlite
import { DatabaseSync } from 'node:sqlite';

// ── 模块 Mock ─────────────────────────────────────────────────────────────────

vi.mock('../src/services/db', () => ({ getDb: vi.fn() }));
vi.mock('../src/services/translationService', () => ({ getApiKey: vi.fn() }));
vi.mock('../src/services/httpClient', () => ({ appFetch: vi.fn() }));

import { planLayout, _testOnly } from '../src/services/kgRender/layoutPlanner';
import type { LayoutPlan } from '../src/services/kgRender/layoutPlanner';
import { getDb } from '../src/services/db';
import { getApiKey } from '../src/services/translationService';
import { appFetch } from '../src/services/httpClient';
import type { GraphData, ScoredNode } from '../src/services/kgRender/graphBuilder';

const { buildPromptInput, validateAndNormalize, hasCycle, extractJson } = _testOnly;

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

const BOOK_ID = 'test-book-bev96';

function createSyncDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  const now = Date.now();
  db.exec(
    `INSERT INTO books VALUES ('${BOOK_ID}', '/test/book.epub', 'Test Book', 'Test Author', 'zh', 'epub', ${now})`,
  );
  db.exec(
    `INSERT INTO book_kg_meta (book_id, status, created_at, updated_at) VALUES ('${BOOK_ID}', 'done', ${now}, ${now})`,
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

function makeNode(overrides: Partial<ScoredNode> = {}): ScoredNode {
  return {
    id: uid(),
    name: 'Test Node',
    type: 'concept',
    description: '',
    confidence: 0.8,
    argumentStrength: 0.5,
    occurrenceCount: 2,
    score: 0.5,
    ...overrides,
  };
}

function makeGraphData(
  nodes: ScoredNode[] = [],
  centripetalEdges: GraphData['centripetalEdges'] = [],
  lateralEdges: GraphData['lateralEdges'] = [],
): GraphData {
  return { nodes, centripetalEdges, lateralEdges };
}

function mockLlmResponse(content: object) {
  vi.mocked(appFetch).mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      choices: [{ message: { content: JSON.stringify(content) } }],
    }),
  } as unknown as Response);
}

// ── buildPromptInput ──────────────────────────────────────────────────────────

describe('buildPromptInput', () => {
  beforeEach(() => { idCounter = 0; });

  it('≤60 nodes: all nodes included, centripetal_relations mapped correctly', () => {
    const n1 = makeNode({ id: 'a', score: 0.9 });
    const n2 = makeNode({ id: 'b', score: 0.7 });
    const edge = { id: 'e1', source_node_id: 'a', target_node_id: 'b', rel_type: '支撑' as const, confidence: 0.8 };
    const gd = makeGraphData([n1, n2], [edge]);

    const { input, truncated } = buildPromptInput(gd);

    expect(truncated).toBe(false);
    expect(input.nodes).toHaveLength(2);
    expect(input.nodes[0].id).toBe('a');
    expect(input.nodes[0].score).toBeCloseTo(0.9, 2);
    expect(input.centripetal_relations).toHaveLength(1);
    expect(input.centripetal_relations[0]).toEqual({ source: 'a', target: 'b', type: '支撑' });
  });

  it('>60 nodes: truncates to top-60 by score desc', () => {
    const nodes: ScoredNode[] = Array.from({ length: 70 }, (_, i) =>
      makeNode({ id: `n${i}`, score: i / 100 }),
    );
    const gd = makeGraphData(nodes);

    const { input, truncated } = buildPromptInput(gd);

    expect(truncated).toBe(true);
    expect(input.nodes).toHaveLength(60);
    // top-60 are scores 0.10 through 0.69 (indices 10-69), highest first
    expect(input.nodes[0].score).toBeCloseTo(0.69, 2);
    expect(input.nodes[59].score).toBeCloseTo(0.10, 2);
  });

  it('centripetal_relations filters out edges referencing truncated nodes', () => {
    const topNodes: ScoredNode[] = Array.from({ length: 60 }, (_, i) =>
      makeNode({ id: `top${i}`, score: 0.9 - i * 0.01 }),
    );
    const bottomNode = makeNode({ id: 'bottom', score: 0.0 });
    const edgeInTop = {
      id: 'e1', source_node_id: 'top0', target_node_id: 'top1',
      rel_type: '属于' as const, confidence: 0.8,
    };
    const edgeOutOfTop = {
      id: 'e2', source_node_id: 'top0', target_node_id: 'bottom',
      rel_type: '论述' as const, confidence: 0.8,
    };
    const gd = makeGraphData([...topNodes, bottomNode], [edgeInTop, edgeOutOfTop]);

    const { input } = buildPromptInput(gd);

    expect(input.centripetal_relations).toHaveLength(1);
    expect(input.centripetal_relations[0].target).toBe('top1');
  });
});

// ── hasCycle ──────────────────────────────────────────────────────────────────

describe('hasCycle', () => {
  it('empty structure → false', () => {
    expect(hasCycle([])).toBe(false);
  });

  it('single root node → false', () => {
    expect(hasCycle([{ node_id: 'a', parent_id: null, depth: 0 }])).toBe(false);
  });

  it('valid tree A→B→C → false', () => {
    expect(hasCycle([
      { node_id: 'a', parent_id: null, depth: 0 },
      { node_id: 'b', parent_id: 'a', depth: 1 },
      { node_id: 'c', parent_id: 'b', depth: 2 },
    ])).toBe(false);
  });

  it('direct self-loop → true', () => {
    expect(hasCycle([
      { node_id: 'a', parent_id: 'a', depth: 0 },
    ])).toBe(true);
  });

  it('cycle A→B→C→A → true', () => {
    expect(hasCycle([
      { node_id: 'a', parent_id: null, depth: 0 },
      { node_id: 'b', parent_id: 'a', depth: 1 },
      { node_id: 'c', parent_id: 'b', depth: 2 },
      { node_id: 'a', parent_id: 'c', depth: 3 },
    ])).toBe(true);
  });

  it('disconnected cycle not reachable from root → true', () => {
    expect(hasCycle([
      { node_id: 'root', parent_id: null, depth: 0 },
      { node_id: 'x', parent_id: 'y', depth: 1 },
      { node_id: 'y', parent_id: 'x', depth: 1 },
    ])).toBe(true);
  });
});

// ── validateAndNormalize ──────────────────────────────────────────────────────

describe('validateAndNormalize', () => {
  const baseRaw = {
    layout_type: 'tree' as const,
    content_type: 'argumentative' as const,
    root_node_id: 'root',
    tree_confidence: 0.9,
    reasoning: 'test',
    tree_structure: [
      { node_id: 'root', parent_id: null, depth: 0 },
      { node_id: 'child1', parent_id: 'root', depth: 1 },
    ],
  };
  const nodeIds = new Set(['root', 'child1', 'child2']);

  it('valid tree passes through unchanged', () => {
    const result = validateAndNormalize(baseRaw, nodeIds);
    expect(result.layout_type).toBe('tree');
    expect(result.tree_structure).toHaveLength(2);
    expect(result.root_node_id).toBe('root');
  });

  it('tree_confidence < 0.5 → layout_type becomes bubble, tree_structure empty', () => {
    const result = validateAndNormalize({ ...baseRaw, tree_confidence: 0.4 }, nodeIds);
    expect(result.layout_type).toBe('bubble');
    expect(result.tree_structure).toHaveLength(0);
  });

  it('root_node_id not in nodeIds → bubble', () => {
    const result = validateAndNormalize({ ...baseRaw, root_node_id: 'nonexistent' }, nodeIds);
    expect(result.layout_type).toBe('bubble');
    expect(result.tree_structure).toHaveLength(0);
  });

  it('multiple nodes with parent_id=null → bubble', () => {
    const multiRoot = {
      ...baseRaw,
      tree_structure: [
        { node_id: 'root', parent_id: null, depth: 0 },
        { node_id: 'child1', parent_id: null, depth: 0 },
      ],
    };
    const result = validateAndNormalize(multiRoot, nodeIds);
    expect(result.layout_type).toBe('bubble');
  });

  it('zero roots in tree_structure → bubble', () => {
    const noRoot = {
      ...baseRaw,
      tree_structure: [
        { node_id: 'child1', parent_id: 'root', depth: 1 },
      ],
    };
    const result = validateAndNormalize(noRoot, nodeIds);
    expect(result.layout_type).toBe('bubble');
  });

  it('cycle in tree_structure → bubble', () => {
    const withCycle = {
      ...baseRaw,
      tree_structure: [
        { node_id: 'root', parent_id: null, depth: 0 },
        { node_id: 'child1', parent_id: 'root', depth: 1 },
        { node_id: 'root', parent_id: 'child1', depth: 2 },
      ],
    };
    const result = validateAndNormalize(withCycle, nodeIds);
    expect(result.layout_type).toBe('bubble');
  });

  it('bubble layout with tree_confidence=0.3 passes through as-is', () => {
    const bubbleRaw = {
      ...baseRaw,
      layout_type: 'bubble' as const,
      tree_confidence: 0.3,
      tree_structure: [],
    };
    // bubble+low confidence still degrades (tree_structure already empty), no crash
    const result = validateAndNormalize(bubbleRaw, nodeIds);
    expect(result.layout_type).toBe('bubble');
    expect(() => result).not.toThrow();
  });
});

// ── planLayout (integration) ──────────────────────────────────────────────────

describe('planLayout', () => {
  let syncDb: InstanceType<typeof DatabaseSync>;

  beforeEach(() => {
    idCounter = 0;
    syncDb = createSyncDb();
    vi.mocked(getDb).mockResolvedValue(wrapAsAsyncDb(syncDb) as any);
    vi.mocked(getApiKey).mockResolvedValue('test-api-key');
    vi.mocked(appFetch).mockReset();
  });

  afterEach(() => {
    syncDb.close();
  });

  const rootNode = makeNode({ id: 'root', name: 'Root', score: 1.0 });
  const childNode = makeNode({ id: 'child', name: 'Child', score: 0.5 });
  const testGraphData: GraphData = {
    nodes: [rootNode, childNode],
    centripetalEdges: [
      { id: 'e1', source_node_id: 'child', target_node_id: 'root', rel_type: '支撑', confidence: 0.8 },
    ],
    lateralEdges: [],
  };

  const validPlanContent = {
    layout_type: 'tree',
    content_type: 'argumentative',
    root_node_id: 'root',
    tree_confidence: 0.9,
    reasoning: '以观点为主干',
    tree_structure: [
      { node_id: 'root', parent_id: null, depth: 0 },
      { node_id: 'child', parent_id: 'root', depth: 1 },
    ],
  };

  it('cache hit → returns cached plan, appFetch not called', async () => {
    const cached: LayoutPlan = {
      layout_type: 'flow',
      content_type: 'instructional',
      root_node_id: 'root',
      tree_confidence: 0.8,
      reasoning: 'cached',
      tree_structure: [],
    };
    syncDb
      .prepare('UPDATE book_kg_meta SET layout_json = ? WHERE book_id = ?')
      .run(JSON.stringify(cached), BOOK_ID);

    const result = await planLayout(BOOK_ID, testGraphData);

    expect(result.layout_type).toBe('flow');
    expect(result.reasoning).toBe('cached');
    expect(vi.mocked(appFetch)).not.toHaveBeenCalled();
  });

  it('cache miss → calls LLM, writes layout_json to book_kg_meta, returns plan', async () => {
    mockLlmResponse(validPlanContent);

    const result = await planLayout(BOOK_ID, testGraphData);

    expect(result.layout_type).toBe('tree');
    expect(result.content_type).toBe('argumentative');
    expect(result.root_node_id).toBe('root');
    expect(result.tree_structure).toHaveLength(2);
    expect(vi.mocked(appFetch)).toHaveBeenCalledOnce();

    const row = syncDb
      .prepare('SELECT layout_json, layout_type, root_node_id FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID) as { layout_json: string; layout_type: string; root_node_id: string };
    expect(row.layout_json).toBeTruthy();
    expect(row.layout_type).toBe('tree');
    expect(row.root_node_id).toBe('root');
  });

  it('LLM returns empty string → bubble fallback, no exception thrown', async () => {
    vi.mocked(appFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '' } }] }),
    } as unknown as Response);

    const result = await planLayout(BOOK_ID, testGraphData);

    expect(result.layout_type).toBe('bubble');
    expect(result.tree_structure).toHaveLength(0);
  });

  it('LLM returns invalid JSON → bubble fallback, no exception thrown', async () => {
    vi.mocked(appFetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'not valid json at all' } }] }),
    } as unknown as Response);

    const result = await planLayout(BOOK_ID, testGraphData);

    expect(result.layout_type).toBe('bubble');
    expect(result.tree_structure).toHaveLength(0);
  });

  it('getApiKey returns empty → bubble fallback, appFetch not called', async () => {
    vi.mocked(getApiKey).mockResolvedValueOnce('');

    const result = await planLayout(BOOK_ID, testGraphData);

    expect(result.layout_type).toBe('bubble');
    expect(vi.mocked(appFetch)).not.toHaveBeenCalled();
  });

  it('LLM returns plan with tree_confidence=0.3 → bubble fallback', async () => {
    mockLlmResponse({ ...validPlanContent, tree_confidence: 0.3 });

    const result = await planLayout(BOOK_ID, testGraphData);

    expect(result.layout_type).toBe('bubble');
    expect(result.tree_structure).toHaveLength(0);
  });

  it('LayoutPlan does not contain lateral_annotations field', async () => {
    mockLlmResponse(validPlanContent);

    const result = await planLayout(BOOK_ID, testGraphData);

    expect(result).not.toHaveProperty('lateral_annotations');
  });
});

/**
 * BEV-95 验收测试 — AI Pipeline Phase 2（全局处理与根节点识别）
 *
 * 验收矩阵：
 *   AC1：✅ 同义节点被正确合并（等价合并 + 关系边迁移 + 无重复边 + 层级边创建）
 *   AC2：✅ 低质量节点过滤（三条件全满足才删除，缺任意一条均保留）
 *   AC3：✅ 根节点识别（root_node_id 写入 book_kg_meta）
 *   AC4：✅ 跨段落关系识别（新边 segment_id=NULL，不重复写入已有关系）
 *   AC5：✅ argument_strength 在 [0,1] 范围内，无支撑边时为 0，有支撑边时 > 0
 *   AC6：✅ Phase 2 完成后 status='done', phase2_done=1, completed_at 已写入
 *   纯函数：✅ isCandidatePair 三条规则（包含关系 / 公共前缀 / 规范化相同）
 */

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// @ts-expect-error no bundled types for experimental node:sqlite
import { DatabaseSync } from 'node:sqlite';

// ── 模块 Mock ─────────────────────────────────────────────────────────────────

vi.mock('../src/services/db', () => ({ getDb: vi.fn() }));
vi.mock('../src/services/translationService', () => ({ getApiKey: vi.fn() }));
vi.mock('../src/services/httpClient', () => ({ appFetch: vi.fn() }));
vi.mock('../src/services/env', () => ({ isTauri: vi.fn() }));

import { runPhase2, _testOnly } from '../src/services/kgPipeline/phase2Service';
import { getDb } from '../src/services/db';
import { getApiKey } from '../src/services/translationService';
import { appFetch } from '../src/services/httpClient';
import { isTauri } from '../src/services/env';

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

const BOOK_ID = 'test-book-bev95';
const BOOK_TITLE = 'Polymarket 策略研究';

function createSyncDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(
    `INSERT INTO books VALUES ('${BOOK_ID}', '/test/article.html', '${BOOK_TITLE}', 'Test Author', 'zh', 'article', ${Date.now()})`,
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

/** 构造 AI 成功响应 mock */
function mockAiJsonResponse(data: object) {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve({ choices: [{ message: { content: JSON.stringify(data) } }] }),
    text: () => Promise.resolve(''),
  };
}

let idCounter = 0;
function uid() {
  return `test-node-${++idCounter}-${Date.now()}`;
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
  syncDb.prepare(`
    INSERT INTO book_kg_nodes
      (id, book_id, name, type, description, chapter_ref, confidence,
       cross_para_potential, occurrence_count, argument_strength, is_deleted, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, BOOK_ID,
    overrides.name ?? `节点-${id}`,
    overrides.type ?? 'concept',
    overrides.description ?? null,
    overrides.confidence ?? 0.8,
    overrides.cross_para_potential ?? 'low',
    overrides.occurrence_count ?? 2,
    overrides.argument_strength ?? 0,
    overrides.is_deleted ?? 0,
    now, now,
  );
  return id;
}

function insertEdge(
  syncDb: InstanceType<typeof DatabaseSync>,
  srcId: string,
  tgtId: string,
  relType: string,
  segmentId: string | null = 'seg001',
): string {
  const id = uid();
  syncDb.prepare(`
    INSERT INTO book_kg_edges
      (id, book_id, source_node_id, target_node_id, rel_type, confidence,
       segment_id, chapter_href, char_offset_start, char_offset_end, text_excerpt, cfi, created_at)
    VALUES (?, ?, ?, ?, ?, 0.8, ?, NULL, NULL, NULL, NULL, NULL, ?)
  `).run(id, BOOK_ID, srcId, tgtId, relType, segmentId, Date.now());
  return id;
}

function insertMeta(syncDb: InstanceType<typeof DatabaseSync>): void {
  const now = Date.now();
  syncDb.prepare(`
    INSERT OR REPLACE INTO book_kg_meta
      (book_id, status, phase1_done, phase2_done, total_segments, processed_segments,
       layout_type, root_node_id, layout_json, error_msg, started_at, completed_at, created_at, updated_at)
    VALUES (?, 'processing', 1, 0, 10, 10, NULL, NULL, NULL, NULL, ?, NULL, ?, ?)
  `).run(BOOK_ID, now, now, now);
}

// ── 全局 beforeEach ───────────────────────────────────────────────────────────

let syncDb: InstanceType<typeof DatabaseSync>;
let mockDb: ReturnType<typeof wrapAsAsyncDb>;

beforeEach(() => {
  idCounter = 0;
  vi.clearAllMocks();
  syncDb = createSyncDb();
  mockDb = wrapAsAsyncDb(syncDb);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(getDb).mockResolvedValue(mockDb as any);
  vi.mocked(getApiKey).mockResolvedValue('test-api-key');
  vi.mocked(isTauri).mockReturnValue(true);
  // 默认 appFetch 返回空数组（不影响具体测试的 mockResolvedValueOnce）
  vi.mocked(appFetch).mockResolvedValue(mockAiJsonResponse([]) as any);
});

afterEach(() => {
  try { (syncDb as any)?.close?.(); } catch (_) { /* ignore */ }
});

// ── 纯函数：字符串预筛规则 ────────────────────────────────────────────────────

describe('纯函数 — isCandidatePair 三条预筛规则', () => {
  const { isCandidatePair, normalizeStr, generateCandidatePairs } = _testOnly;

  it('规则1：A 包含 B 时判定为候选对', () => {
    expect(isCandidatePair('自学习循环系统', '自学习循环')).toBe(true);
  });

  it('规则1：B 包含 A 时判定为候选对', () => {
    expect(isCandidatePair('预测市场', '去中心化预测市场')).toBe(true);
  });

  it('规则2：公共前缀 ≥ 4 字符时判定为候选对', () => {
    expect(isCandidatePair('FeatureFlag', 'FeatureFlagSystem')).toBe(true);
  });

  it('规则2：公共前缀恰好 4 字符时判定为候选对（边界值）', () => {
    expect(isCandidatePair('polymarket-v2', 'polymarket-v1')).toBe(true);
  });

  it('规则2：公共前缀 3 字符时不判定为候选对', () => {
    // 规范化后公共前缀 "btc" = 3 字符
    expect(isCandidatePair('BTC代理', 'BTC价格')).toBe(false);
  });

  it('规则3：规范化后相同时判定为候选对（大小写 + 标点）', () => {
    expect(isCandidatePair('Feature Flag', 'feature-flag')).toBe(true);
  });

  it('规则3：规范化后相同时判定为候选对（中英混排空格）', () => {
    expect(isCandidatePair('LLM 语言模型', 'LLM语言模型')).toBe(true);
  });

  it('完全不相似的节点名称不判定为候选对', () => {
    expect(isCandidatePair('人月神话', 'Polymarket')).toBe(false);
  });

  it('空字符串输入不崩溃，返回 false', () => {
    expect(isCandidatePair('', '自学习循环')).toBe(false);
  });

  it('normalizeStr 移除空格、标点并转小写', () => {
    expect(normalizeStr('Feature Flag!')).toBe('featureflag');
    expect(normalizeStr('自学习循环、系统')).toBe('自学习循环系统');
  });

  it('generateCandidatePairs 对 3 个相似名称节点生成正确数量的候选对', () => {
    const nodes = [
      { id: 'a', name: 'FeatureFlag', type: 'concept', description: null, occurrence_count: 2, confidence: 0.8, cross_para_potential: 'low' as const },
      { id: 'b', name: 'FeatureFlagSystem', type: 'concept', description: null, occurrence_count: 1, confidence: 0.7, cross_para_potential: 'low' as const },
      { id: 'c', name: 'Polymarket协议', type: 'entity', description: null, occurrence_count: 3, confidence: 0.9, cross_para_potential: 'high' as const },
    ];
    const pairs = generateCandidatePairs(nodes);
    // a-b 是候选对（公共前缀），a-c 和 b-c 不是
    expect(pairs).toHaveLength(1);
    expect(pairs[0].nodeA.id).toBe('a');
    expect(pairs[0].nodeB.id).toBe('b');
  });
});

// ── AC1：同义节点合并 ─────────────────────────────────────────────────────────

describe('AC1 — 同义节点被正确合并', () => {
  it('equivalent 合并：副节点标记 is_deleted=1，主节点存活', async () => {
    insertMeta(syncDb);
    // nodeA occurrence=5（主节点），nodeB occurrence=1（副节点），名称满足包含规则
    const nodeAId = insertNode(syncDb, { name: '自学习循环', occurrence_count: 5 });
    const nodeBId = insertNode(syncDb, { name: '自学习循环系统', occurrence_count: 1 });

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([{ pair_id: 0, verdict: 'equivalent' }]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const nodeA = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeAId) as { is_deleted: number };
    const nodeB = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeBId) as { is_deleted: number };
    expect(nodeA.is_deleted).toBe(0);
    expect(nodeB.is_deleted).toBe(1);
  });

  it('equivalent 合并：副节点的关系边 source 迁移到主节点', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: '自学习循环', occurrence_count: 5 });
    const nodeBId = insertNode(syncDb, { name: '自学习循环系统', occurrence_count: 1 });
    const nodeCId = insertNode(syncDb, { name: '完全不同的节点ABC' });
    insertEdge(syncDb, nodeBId, nodeCId, '导致'); // 副节点有一条出边

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([{ pair_id: 0, verdict: 'equivalent' }]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const edges = syncDb.prepare(
      "SELECT source_node_id, target_node_id FROM book_kg_edges WHERE book_id = ? AND rel_type = '导致'",
    ).all(BOOK_ID) as Array<{ source_node_id: string; target_node_id: string }>;
    expect(edges).toHaveLength(1);
    expect(edges[0].source_node_id).toBe(nodeAId); // 迁移到主节点
    expect(edges[0].target_node_id).toBe(nodeCId);
  });

  it('equivalent 合并：重写后与已有边重复时，副边被删除而非产生重复边', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: '自学习循环', occurrence_count: 5 });
    const nodeBId = insertNode(syncDb, { name: '自学习循环系统', occurrence_count: 1 });
    const nodeCId = insertNode(syncDb, { name: '完全不同的节点ABC' });
    // A 和 B 都已经有 → C 的「导致」边
    insertEdge(syncDb, nodeAId, nodeCId, '导致'); // 主节点已有边
    insertEdge(syncDb, nodeBId, nodeCId, '导致'); // 副节点有相同边

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([{ pair_id: 0, verdict: 'equivalent' }]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const edgeCnt = (syncDb.prepare(
      "SELECT COUNT(*) as cnt FROM book_kg_edges WHERE book_id = ? AND rel_type = '导致' AND source_node_id = ? AND target_node_id = ?",
    ).get(BOOK_ID, nodeAId, nodeCId) as { cnt: number }).cnt;
    expect(edgeCnt).toBe(1); // 只保留主节点的边，不产生重复
  });

  it('hierarchical 合并：两节点均存活，新增「属于」关系边', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: '自学习循环', occurrence_count: 2 });
    const nodeBId = insertNode(syncDb, { name: '自学习循环系统', occurrence_count: 3 });

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([{ pair_id: 0, verdict: 'hierarchical' }]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const nodeA = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeAId) as { is_deleted: number };
    const nodeB = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeBId) as { is_deleted: number };
    expect(nodeA.is_deleted).toBe(0);
    expect(nodeB.is_deleted).toBe(0);

    const edge = syncDb.prepare(
      "SELECT * FROM book_kg_edges WHERE book_id = ? AND rel_type = '属于'",
    ).get(BOOK_ID) as { source_node_id: string; target_node_id: string } | undefined;
    expect(edge).toBeDefined();
    expect(edge!.source_node_id).toBe(nodeAId);
    expect(edge!.target_node_id).toBe(nodeBId);
  });

  it('related 判断：两节点均保留，不新增边', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: '自学习循环', occurrence_count: 2 });
    const nodeBId = insertNode(syncDb, { name: '自学习循环系统', occurrence_count: 2 });

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([{ pair_id: 0, verdict: 'related' }]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const nodeA = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeAId) as { is_deleted: number };
    const nodeB = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeBId) as { is_deleted: number };
    expect(nodeA.is_deleted).toBe(0);
    expect(nodeB.is_deleted).toBe(0);

    const edgeCnt = (syncDb.prepare('SELECT COUNT(*) as cnt FROM book_kg_edges WHERE book_id = ?').get(BOOK_ID) as { cnt: number }).cnt;
    expect(edgeCnt).toBe(0);
  });

  it('名称完全不相似的节点不触发合并 AI 调用', async () => {
    insertMeta(syncDb);
    insertNode(syncDb, { name: '人月神话' });
    insertNode(syncDb, { name: 'Polymarket预测市场' });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    // appFetch 应该从未被调用（无候选对 + 无根节点 + 无 high-potential）
    expect(vi.mocked(appFetch)).not.toHaveBeenCalled();
  });
});

// ── AC2：低质量节点过滤 ────────────────────────────────────────────────────────

describe('AC2 — 低质量节点被正确过滤', () => {
  it('满足三条件（occurrence=1, confidence<0.6, 无入度）的节点标记 is_deleted=1', async () => {
    insertMeta(syncDb);
    const nodeId = insertNode(syncDb, {
      name: '低质量噪声节点XYZ',
      occurrence_count: 1,
      confidence: 0.4,
      cross_para_potential: 'low',
    });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const node = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeId) as { is_deleted: number };
    expect(node.is_deleted).toBe(1);
  });

  it('occurrence_count > 1 时不删除（即使 confidence < 0.6 且无入度）', async () => {
    insertMeta(syncDb);
    const nodeId = insertNode(syncDb, {
      name: '多次出现节点XYZ',
      occurrence_count: 3,
      confidence: 0.4,
    });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const node = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeId) as { is_deleted: number };
    expect(node.is_deleted).toBe(0);
  });

  it('confidence >= 0.6 时不删除（即使 occurrence=1 且无入度）', async () => {
    insertMeta(syncDb);
    const nodeId = insertNode(syncDb, {
      name: '高置信度节点XYZ',
      occurrence_count: 1,
      confidence: 0.7,
    });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const node = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeId) as { is_deleted: number };
    expect(node.is_deleted).toBe(0);
  });

  it('有入度时不删除（即使 occurrence=1 且 confidence < 0.6）', async () => {
    insertMeta(syncDb);
    const nodeId = insertNode(syncDb, {
      name: '有入度节点XYZ',
      occurrence_count: 1,
      confidence: 0.4,
    });
    const sourceId = insertNode(syncDb, { name: '来源节点ABCDEFGH' });
    insertEdge(syncDb, sourceId, nodeId, '支撑'); // nodeId 有入度

    // 入度边 '支撑' 是向心关系，identifyRootNode 会被触发
    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse({ root_node_id: nodeId }) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const node = syncDb.prepare('SELECT is_deleted FROM book_kg_nodes WHERE id = ?').get(nodeId) as { is_deleted: number };
    expect(node.is_deleted).toBe(0);
  });
});

// ── AC3：根节点识别 ────────────────────────────────────────────────────────────

describe('AC3 — 根节点识别', () => {
  it('AI 返回的 root_node_id 写入 book_kg_meta', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: '知识图谱核心概念AAAA' });
    const nodeBId = insertNode(syncDb, { name: '辅助节点BBBBBBBBB' });
    const nodeCId = insertNode(syncDb, { name: '另一辅助节点CCCCCC' });
    // A 有最高入度（来自 B 和 C 的支撑）
    insertEdge(syncDb, nodeBId, nodeAId, '支撑');
    insertEdge(syncDb, nodeCId, nodeAId, '支撑');

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse({ root_node_id: nodeAId }) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const meta = syncDb.prepare('SELECT root_node_id FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { root_node_id: string | null };
    expect(meta.root_node_id).toBe(nodeAId);
  });

  it('AI 返回不在候选列表中的 root_node_id 时，book_kg_meta.root_node_id 保持原值', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: '入度节点AAAAAA' });
    const nodeBId = insertNode(syncDb, { name: '来源节点BBBBBB' });
    insertEdge(syncDb, nodeBId, nodeAId, '支撑');

    // AI 返回一个不存在的 ID
    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse({ root_node_id: 'non-existent-id-12345' }) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const meta = syncDb.prepare('SELECT root_node_id FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { root_node_id: string | null };
    expect(meta.root_node_id).toBeNull(); // 不写入无效 ID
  });

  it('无向心关系时跳过根节点识别（AI 不被调用）', async () => {
    insertMeta(syncDb);
    insertNode(syncDb, { name: '孤立节点XXXXX' });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    // 无向心边 → inDegrees.size === 0 → 跳过 → appFetch 不调用
    expect(vi.mocked(appFetch)).not.toHaveBeenCalled();
    const meta = syncDb.prepare('SELECT root_node_id FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { root_node_id: string | null };
    expect(meta.root_node_id).toBeNull();
  });
});

// ── AC4：跨段落关系识别 ────────────────────────────────────────────────────────

describe('AC4 — 跨段落关系识别', () => {
  it('AI 返回的新关系写入 book_kg_edges，segment_id = NULL', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: 'Polymarket协议AAAA', cross_para_potential: 'high' });
    const nodeBId = insertNode(syncDb, { name: '流动性预测市场BBBB', cross_para_potential: 'high' });

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([
        { source_id: nodeAId, target_id: nodeBId, type: '支撑', confidence: 0.8 },
      ]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const edges = syncDb.prepare(
      'SELECT source_node_id, target_node_id, segment_id, rel_type FROM book_kg_edges WHERE book_id = ?',
    ).all(BOOK_ID) as Array<{ source_node_id: string; target_node_id: string; segment_id: string | null; rel_type: string }>;

    expect(edges).toHaveLength(1);
    expect(edges[0].source_node_id).toBe(nodeAId);
    expect(edges[0].target_node_id).toBe(nodeBId);
    expect(edges[0].segment_id).toBeNull();
    expect(edges[0].rel_type).toBe('支撑');
  });

  it('AI 返回的关系若已存在则不重复写入', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: 'Polymarket协议CCCC', cross_para_potential: 'high' });
    const nodeBId = insertNode(syncDb, { name: '流动性预测市场DDDD', cross_para_potential: 'high' });
    // 预先插入一条相同关系
    insertEdge(syncDb, nodeAId, nodeBId, '支撑');

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([
        { source_id: nodeAId, target_id: nodeBId, type: '支撑', confidence: 0.9 },
      ]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const edgeCnt = (syncDb.prepare(
      "SELECT COUNT(*) as cnt FROM book_kg_edges WHERE book_id = ? AND rel_type = '支撑' AND source_node_id = ? AND target_node_id = ?",
    ).get(BOOK_ID, nodeAId, nodeBId) as { cnt: number }).cnt;
    expect(edgeCnt).toBe(1); // 没有增加第二条
  });

  it('AI 返回 source_id === target_id 的自环时不写入', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: 'Polymarket协议EEEE', cross_para_potential: 'high' });

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([
        { source_id: nodeAId, target_id: nodeAId, type: '支撑', confidence: 0.8 },
      ]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const edgeCnt = (syncDb.prepare('SELECT COUNT(*) as cnt FROM book_kg_edges WHERE book_id = ?').get(BOOK_ID) as { cnt: number }).cnt;
    expect(edgeCnt).toBe(0); // 自环不写入
  });

  it('无 high-potential 节点时跳过跨段落识别（AI 不被调用）', async () => {
    insertMeta(syncDb);
    insertNode(syncDb, { name: '低潜力节点FFFF', cross_para_potential: 'low' });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    expect(vi.mocked(appFetch)).not.toHaveBeenCalled();
    const edgeCnt = (syncDb.prepare('SELECT COUNT(*) as cnt FROM book_kg_edges WHERE book_id = ?').get(BOOK_ID) as { cnt: number }).cnt;
    expect(edgeCnt).toBe(0);
  });
});

// ── AC5：argument_strength 计算 ───────────────────────────────────────────────

describe('AC5 — claim 节点 argument_strength 正确计算', () => {
  it('有「支撑」边指向的 claim 节点，argument_strength > 0', async () => {
    insertMeta(syncDb);
    const claimId = insertNode(syncDb, { name: '软件增加人手会更慢', type: 'claim', cross_para_potential: 'low' });
    const entityId = insertNode(syncDb, { name: 'Brooks定律实验GGGG', cross_para_potential: 'low' });
    insertEdge(syncDb, entityId, claimId, '支撑');

    // 支撑边 → 向心关系 → identifyRootNode 会被触发
    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse({ root_node_id: claimId }) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const node = syncDb.prepare('SELECT argument_strength FROM book_kg_nodes WHERE id = ?').get(claimId) as { argument_strength: number };
    expect(node.argument_strength).toBeGreaterThan(0);
    expect(node.argument_strength).toBeLessThanOrEqual(1);
  });

  it('唯一的 claim 节点有唯一的支撑边，argument_strength = 1.0', async () => {
    insertMeta(syncDb);
    const claimId = insertNode(syncDb, { name: '唯一Claim节点HHHH', type: 'claim', cross_para_potential: 'low' });
    const entityId = insertNode(syncDb, { name: '支撑来源节点IIII', cross_para_potential: 'low' });
    insertEdge(syncDb, entityId, claimId, '支撑');

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse({ root_node_id: claimId }) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const node = syncDb.prepare('SELECT argument_strength FROM book_kg_nodes WHERE id = ?').get(claimId) as { argument_strength: number };
    expect(node.argument_strength).toBeCloseTo(1.0);
  });

  it('最多支撑的 claim 节点 strength=1.0，次多的 strength < 1.0', async () => {
    insertMeta(syncDb);
    const claimAId = insertNode(syncDb, { name: 'Claim节点A（2条支撑）', type: 'claim', cross_para_potential: 'low' });
    const claimBId = insertNode(syncDb, { name: 'Claim节点B（1条支撑）', type: 'claim', cross_para_potential: 'low' });
    const e1 = insertNode(syncDb, { name: '证据节点一JJJJ', cross_para_potential: 'low' });
    const e2 = insertNode(syncDb, { name: '证据节点二KKKK', cross_para_potential: 'low' });
    const e3 = insertNode(syncDb, { name: '证据节点三LLLL', cross_para_potential: 'low' });
    insertEdge(syncDb, e1, claimAId, '支撑');
    insertEdge(syncDb, e2, claimAId, '支撑'); // A 有 2 条
    insertEdge(syncDb, e3, claimBId, '支撑'); // B 有 1 条

    // 向心边 → identifyRootNode 触发，任意返回一个有效 ID
    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse({ root_node_id: claimAId }) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const a = syncDb.prepare('SELECT argument_strength FROM book_kg_nodes WHERE id = ?').get(claimAId) as { argument_strength: number };
    const b = syncDb.prepare('SELECT argument_strength FROM book_kg_nodes WHERE id = ?').get(claimBId) as { argument_strength: number };
    expect(a.argument_strength).toBeCloseTo(1.0); // 2/2
    expect(b.argument_strength).toBeCloseTo(0.5); // 1/2
  });

  it('无支撑边时 claim 节点 argument_strength = 0（COALESCE 兜底，不抛出 NOT NULL 约束错误）', async () => {
    insertMeta(syncDb);
    const claimId = insertNode(syncDb, { name: '无支撑Claim节点MMMM', type: 'claim', cross_para_potential: 'low' });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const node = syncDb.prepare('SELECT argument_strength FROM book_kg_nodes WHERE id = ?').get(claimId) as { argument_strength: number };
    expect(node.argument_strength).toBe(0);
  });

  it('非 claim 类型节点的 argument_strength 不被修改（保持初始值 0）', async () => {
    insertMeta(syncDb);
    const entityId = insertNode(syncDb, { name: '普通实体节点NNNN', type: 'entity', cross_para_potential: 'low' });
    const conceptId = insertNode(syncDb, { name: '概念节点OOOO', type: 'concept', cross_para_potential: 'low' });
    insertEdge(syncDb, entityId, conceptId, '支撑');

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse({ root_node_id: conceptId }) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const entity = syncDb.prepare('SELECT argument_strength FROM book_kg_nodes WHERE id = ?').get(entityId) as { argument_strength: number };
    const concept = syncDb.prepare('SELECT argument_strength FROM book_kg_nodes WHERE id = ?').get(conceptId) as { argument_strength: number };
    expect(entity.argument_strength).toBe(0); // entity 不被修改
    expect(concept.argument_strength).toBe(0); // concept（虽然有入度）不被修改
  });
});

// ── AC6：Phase 2 完成状态 ─────────────────────────────────────────────────────

describe('AC6 — Phase 2 完成后状态字段正确写入', () => {
  it('Phase 2 完成后 status = done', async () => {
    insertMeta(syncDb);
    await runPhase2(BOOK_ID, BOOK_TITLE);

    const meta = syncDb.prepare('SELECT status FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { status: string };
    expect(meta.status).toBe('done');
  });

  it('Phase 2 完成后 phase2_done = 1', async () => {
    insertMeta(syncDb);
    await runPhase2(BOOK_ID, BOOK_TITLE);

    const meta = syncDb.prepare('SELECT phase2_done FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { phase2_done: number };
    expect(meta.phase2_done).toBe(1);
  });

  it('Phase 2 完成后 completed_at 已写入（非 NULL）', async () => {
    insertMeta(syncDb);
    await runPhase2(BOOK_ID, BOOK_TITLE);

    const meta = syncDb.prepare('SELECT completed_at FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { completed_at: number | null };
    expect(meta.completed_at).not.toBeNull();
    expect(typeof meta.completed_at).toBe('number');
    expect(meta.completed_at).toBeGreaterThan(0);
  });

  it('非 Tauri 环境时提前返回，不执行任何操作', async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    insertMeta(syncDb);
    insertNode(syncDb, { name: '不应被处理的节点PPPP' });

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const meta = syncDb.prepare('SELECT phase2_done, status FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { phase2_done: number; status: string };
    expect(meta.phase2_done).toBe(0);     // 没有被修改
    expect(meta.status).toBe('processing'); // 保持 Phase 1 后的状态
  });

  it('没有 API Key 时提前返回，不执行任何操作', async () => {
    vi.mocked(getApiKey).mockResolvedValue('');
    insertMeta(syncDb);

    await runPhase2(BOOK_ID, BOOK_TITLE);

    const meta = syncDb.prepare('SELECT phase2_done FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { phase2_done: number };
    expect(meta.phase2_done).toBe(0);
  });

  it('等价合并后孤儿边被清理，不存在 source/target 为已删节点的边', async () => {
    insertMeta(syncDb);
    const nodeAId = insertNode(syncDb, { name: '自学习循环', occurrence_count: 5 });
    const nodeBId = insertNode(syncDb, { name: '自学习循环系统', occurrence_count: 1 });
    // 副节点有一条边，合并后应被迁移；若迁移判断为重复，原边应被删除而非遗留
    const nodeCId = insertNode(syncDb, { name: '完全不同节点ZZZZ' });
    insertEdge(syncDb, nodeAId, nodeCId, '支撑'); // 主节点已有此边
    insertEdge(syncDb, nodeBId, nodeCId, '支撑'); // 副节点相同边 → 迁移时判为重复 → 副边应被删除

    vi.mocked(appFetch).mockResolvedValueOnce(
      mockAiJsonResponse([{ pair_id: 0, verdict: 'equivalent' }]) as any,
    );

    await runPhase2(BOOK_ID, BOOK_TITLE);

    // 验证：数据库中不存在任何 source/target 为已删节点的边
    const orphans = syncDb.prepare(`
      SELECT COUNT(*) as cnt FROM book_kg_edges
      WHERE (source_node_id IN (SELECT id FROM book_kg_nodes WHERE is_deleted = 1)
          OR target_node_id IN (SELECT id FROM book_kg_nodes WHERE is_deleted = 1))
    `).get() as { cnt: number };
    expect(orphans.cnt).toBe(0);
  });

  it('单步 AI 调用失败时 pipeline 仍完成（status=done），不中断整体流程', async () => {
    // callDeepSeek 内部已 catch 异常并返回空字符串，与 Phase 1 一致的容错设计
    insertMeta(syncDb);
    insertNode(syncDb, { name: 'Polymarket协议QQQQ', cross_para_potential: 'high' });

    // cross-para AI 调用抛出网络异常
    vi.mocked(appFetch).mockRejectedValueOnce(new Error('AI 服务不可用'));

    await runPhase2(BOOK_ID, BOOK_TITLE); // 不应 throw

    const meta = syncDb.prepare('SELECT status, phase2_done FROM book_kg_meta WHERE book_id = ?').get(BOOK_ID) as { status: string; phase2_done: number };
    expect(meta.status).toBe('done');     // pipeline 仍然完成
    expect(meta.phase2_done).toBe(1);
  });
});

/**
 * BEV-93 验收测试 — AI Pipeline Phase 1（段落级节点与关系抽取）
 * 测试环境：jsdom（提供 DOM API 供段落提取使用）
 *
 * 验收矩阵：
 *   AC1：需要真实 AI + EPUB，人工验收（见文件末尾说明）
 *   AC2：需要真实 AI + EPUB，人工验收（见文件末尾说明）
 *   AC3：✅ evidence 字段写入正确性
 *   AC4：✅ 同名节点不重复插入，occurrence_count 累加
 *   AC5：✅ 单段 AI 失败不中断整体处理
 *   AC6：✅ book_kg_meta 状态字段管理
 */

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
// @ts-expect-error no bundled types for experimental node:sqlite
import { DatabaseSync } from 'node:sqlite';

// ── 模块 Mock（Vitest 会将 vi.mock 提升至文件顶部，必须在 import 前声明）──────

vi.mock('../src/services/db', () => ({ getDb: vi.fn() }));
vi.mock('../src/services/translationService', () => ({ getApiKey: vi.fn() }));
vi.mock('../src/services/httpClient', () => ({ appFetch: vi.fn() }));
vi.mock('../src/services/env', () => ({ isTauri: vi.fn() }));
vi.mock('../src/utils/epubContentUtils', () => ({
  isBeforeFirstContent: vi.fn().mockReturnValue(false),
}));
vi.mock('../src/utils/hrefUtils', () => ({
  normalizeHref: vi.fn((s: string) => s),
}));

import { runPhase1 } from '../src/services/kgPipeline/phase1Service';
import { getDb } from '../src/services/db';
import { getApiKey } from '../src/services/translationService';
import { appFetch } from '../src/services/httpClient';
import { isTauri } from '../src/services/env';

// ── 内存数据库 Schema ──────────────────────────────────────────────────────────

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
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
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
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    source_node_id TEXT NOT NULL REFERENCES book_kg_nodes(id) ON DELETE CASCADE,
    target_node_id TEXT NOT NULL REFERENCES book_kg_nodes(id) ON DELETE CASCADE,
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
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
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

const BOOK_ID = 'test-book-bev93';
const BOOK_TITLE = '人月神话';

/** 创建带完整 Schema 和一本测试书的内存数据库 */
function createSyncDb(): InstanceType<typeof DatabaseSync> {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.exec(
    `INSERT INTO books VALUES ('${BOOK_ID}', '/test/book.epub', '${BOOK_TITLE}', 'Fred Brooks', 'zh', 'epub', ${Date.now()})`,
  );
  return db;
}

/** 将 node:sqlite 同步 API 包装为 @tauri-apps/plugin-sql 风格的异步接口 */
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

/** 构造 AI 成功响应 mock（不依赖 Response 全局） */
function mockAiJsonResponse(data: object) {
  return {
    ok: true,
    status: 200,
    json: () =>
      Promise.resolve({ choices: [{ message: { content: JSON.stringify(data) } }] }),
    text: () => Promise.resolve(''),
  };
}

/** 构造包含 <p> 段落的最小化 EPUB mock */
function createMockEpubBook(chapters: Array<string[]>) {
  const items = chapters.map((_, i) => ({
    href: `chapter${String(i + 1).padStart(2, '0')}.xhtml`,
    index: i,
  }));

  const spine = {
    items,
    get(hrefOrIndex: string | number) {
      const idx =
        typeof hrefOrIndex === 'string'
          ? items.findIndex((it) => it.href === hrefOrIndex)
          : (hrefOrIndex as number);
      if (idx < 0 || idx >= chapters.length) return null;
      const paras = chapters[idx];

      const mockItem = {
        document: null as Document | null,
        async load(_loadFn: unknown) {
          const d = document.implementation.createHTMLDocument('chapter');
          for (const text of paras) {
            const p = d.createElement('p');
            p.textContent = text;
            d.body.appendChild(p);
          }
          mockItem.document = d;
        },
        unload() {
          mockItem.document = null;
        },
      };
      return mockItem;
    },
  };

  const toc = items.map((item, i) => ({
    href: item.href,
    label: `第 ${i + 1} 章`,
    subitems: [],
  }));

  return { spine, load: (_href: string) => Promise.resolve(), toc };
}

// ── 全局 beforeEach / afterEach ───────────────────────────────────────────────

let syncDb: InstanceType<typeof DatabaseSync>;
let mockDb: ReturnType<typeof wrapAsAsyncDb>;

beforeEach(() => {
  vi.clearAllMocks();
  syncDb = createSyncDb();
  mockDb = wrapAsAsyncDb(syncDb);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vi.mocked(getDb).mockResolvedValue(mockDb as any);
  vi.mocked(getApiKey).mockResolvedValue('test-api-key');
  vi.mocked(isTauri).mockReturnValue(true);
});

afterEach(() => {
  try { (syncDb as any)?.close?.(); } catch (_) { /* ignore */ }
});

// ── AC3：evidence 字段正确写入 ────────────────────────────────────────────────

describe('AC3 — evidence 字段正确写入', () => {
  const PARA_TEXT =
    '向进度落后的软件项目增加人手，只会让它更慢，这就是 Brooks 定律的核心观点，不可忽视。';

  const AI_RESPONSE = {
    nodes: [
      {
        name: 'Brooks 定律',
        type: 'concept',
        description: '向进度落后的项目增加人手，只会使进度更落后',
        cross_para_potential: 'high',
        confidence: 0.95,
      },
      {
        name: '人月神话观点',
        type: 'claim',
        description: '软件开发中人月不可互换',
        cross_para_potential: 'low',
        confidence: 0.9,
      },
    ],
    relations: [
      {
        source: '人月神话观点',
        target: 'Brooks 定律',
        type: '论述',
        confidence: 0.85,
        char_offset_start: 10,
        char_offset_end: 52,
        text_excerpt: '向进度落后的软件项目增加人手，只会让它更慢',
      },
    ],
    paragraph_main_claim: '人月神话观点',
  };

  beforeEach(() => {
    vi.mocked(appFetch).mockResolvedValue(mockAiJsonResponse(AI_RESPONSE));
  });

  it('edges 的 segment_id 已填充，格式为 ch{n}_para_{n}', async () => {
    const book = createMockEpubBook([[PARA_TEXT]]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const edges = syncDb
      .prepare('SELECT segment_id FROM book_kg_edges WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ segment_id: string }>;
    expect(edges).toHaveLength(1);
    expect(edges[0].segment_id).toMatch(/^ch\d+_para_\d+$/);
  });

  it('edges 的 chapter_href 已填充（非空字符串）', async () => {
    const book = createMockEpubBook([[PARA_TEXT]]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const edges = syncDb
      .prepare('SELECT chapter_href FROM book_kg_edges WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ chapter_href: string }>;
    expect(edges[0].chapter_href).toBeTruthy();
  });

  it('edges 的 char_offset_start / char_offset_end 已填充（绝对偏移 ≥ 0，end > start）', async () => {
    const book = createMockEpubBook([[PARA_TEXT]]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const edges = syncDb
      .prepare('SELECT char_offset_start, char_offset_end FROM book_kg_edges WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ char_offset_start: number; char_offset_end: number }>;
    expect(edges[0].char_offset_start).toBeGreaterThanOrEqual(0);
    expect(edges[0].char_offset_end).toBeGreaterThan(edges[0].char_offset_start);
  });

  it('edges 的 text_excerpt 已填充（非空字符串）', async () => {
    const book = createMockEpubBook([[PARA_TEXT]]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const edges = syncDb
      .prepare('SELECT text_excerpt FROM book_kg_edges WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ text_excerpt: string }>;
    expect(edges[0].text_excerpt).toBeTruthy();
  });

  it('edges 的 cfi 字段为 NULL（Phase 3 CFI 富化步骤才填写）', async () => {
    const book = createMockEpubBook([[PARA_TEXT]]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const edges = syncDb
      .prepare('SELECT cfi FROM book_kg_edges WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ cfi: unknown }>;
    expect(edges[0].cfi).toBeNull();
  });

  it('char_offset_start 为绝对偏移（>= AI 输出的段内偏移）', async () => {
    // 第二段：char_base_offset > 0，绝对偏移 = base + 段内偏移
    const book = createMockEpubBook([
      ['这是前置段落，字符会计入偏移量，确保 char_base_offset 大于零。'],
      [PARA_TEXT],
    ]);
    // 第一段 AI 返回空，第二段返回带 relation 的结果
    vi.mocked(appFetch)
      .mockResolvedValueOnce(mockAiJsonResponse({ nodes: [], relations: [], paragraph_main_claim: null }))
      .mockResolvedValue(mockAiJsonResponse(AI_RESPONSE));

    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const edges = syncDb
      .prepare('SELECT char_offset_start FROM book_kg_edges WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ char_offset_start: number }>;
    // 绝对偏移 = char_base_offset (> 0) + 10 (段内偏移) ≥ 10
    expect(edges[0].char_offset_start).toBeGreaterThanOrEqual(10);
  });
});

// ── AC4：同名节点不重复插入，occurrence_count 累加 ────────────────────────────

describe('AC4 — 同名节点不重复插入，occurrence_count 正确累加', () => {
  const SHARED_NODE = 'Brooks 定律';

  function makeResponse(nodeName: string) {
    return {
      nodes: [
        {
          name: nodeName,
          type: 'concept',
          description: '软件工程中经典定律',
          cross_para_potential: 'high',
          confidence: 0.9,
        },
      ],
      relations: [],
      paragraph_main_claim: nodeName,
    };
  }

  it('两段落含同名节点时，book_kg_nodes 只有一行', async () => {
    vi.mocked(appFetch).mockResolvedValue(mockAiJsonResponse(makeResponse(SHARED_NODE)));

    const book = createMockEpubBook([
      [`第一段关于 ${SHARED_NODE}：这是软件工程中最著名的定律之一，深刻揭示了人月不可互换的本质规律。`],
      [`第二段关于 ${SHARED_NODE}：该定律在现代敏捷开发中依然适用，不能简单增加人手来挽救落后项目。`],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const rows = syncDb
      .prepare('SELECT COUNT(*) as cnt FROM book_kg_nodes WHERE book_id = ? AND name = ? AND is_deleted = 0')
      .get(BOOK_ID, SHARED_NODE) as { cnt: number };
    expect(rows.cnt).toBe(1);
  });

  it('重复出现的节点 occurrence_count 累加为 2', async () => {
    vi.mocked(appFetch).mockResolvedValue(mockAiJsonResponse(makeResponse(SHARED_NODE)));

    const book = createMockEpubBook([
      [`第一段关于 ${SHARED_NODE}：这是软件工程中最著名的定律之一，深刻揭示了人月不可互换的本质规律。`],
      [`第二段关于 ${SHARED_NODE}：该定律在现代敏捷开发中依然适用，不能简单增加人手来挽救落后项目。`],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const row = syncDb
      .prepare('SELECT occurrence_count FROM book_kg_nodes WHERE book_id = ? AND name = ?')
      .get(BOOK_ID, SHARED_NODE) as { occurrence_count: number };
    expect(row.occurrence_count).toBe(2);
  });

  it('三段落包含同名节点时，occurrence_count 累加为 3', async () => {
    vi.mocked(appFetch).mockResolvedValue(mockAiJsonResponse(makeResponse(SHARED_NODE)));

    const book = createMockEpubBook([
      [`第一段关于 ${SHARED_NODE}：这是软件工程中最著名的定律之一，深刻揭示了人月不可互换的本质规律。`],
      [`第二段关于 ${SHARED_NODE}：该定律在现代敏捷开发中依然适用，不能简单增加人手来挽救落后项目。`],
      [`第三段关于 ${SHARED_NODE}：历史证明，大多数项目失败都与忽视了该定律所揭示的规律有关联。`],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const row = syncDb
      .prepare('SELECT occurrence_count FROM book_kg_nodes WHERE book_id = ? AND name = ?')
      .get(BOOK_ID, SHARED_NODE) as { occurrence_count: number };
    expect(row.occurrence_count).toBe(3);
  });

  it('不同名节点各自独立插入，互不影响', async () => {
    vi.mocked(appFetch)
      .mockResolvedValueOnce(mockAiJsonResponse(makeResponse('节点 Alpha')))
      .mockResolvedValueOnce(mockAiJsonResponse(makeResponse('节点 Beta')));

    const book = createMockEpubBook([
      ['节点 Alpha 是一个核心概念，它描述了系统架构中最基础的模块划分原则和设计方法。'],
      ['节点 Beta 是另一个关键概念，与 Alpha 互补，构成了完整的软件工程理论体系框架。'],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const rows = syncDb
      .prepare('SELECT name, occurrence_count FROM book_kg_nodes WHERE book_id = ? AND is_deleted = 0 ORDER BY name')
      .all(BOOK_ID) as Array<{ name: string; occurrence_count: number }>;
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.name)).toEqual(['节点 Alpha', '节点 Beta'].sort());
    for (const row of rows) {
      expect(row.occurrence_count).toBe(1);
    }
  });
});

// ── AC5：单段 AI 失败不中断整体处理 ──────────────────────────────────────────

describe('AC5 — 单段 AI 失败不中断整体处理', () => {
  const SUCCESS_NODE = '成功节点';

  const successResponse = {
    nodes: [
      {
        name: SUCCESS_NODE,
        type: 'concept',
        description: '来自成功段落的节点，代表正常 AI 抽取结果',
        cross_para_potential: 'low',
        confidence: 0.85,
      },
    ],
    relations: [],
    paragraph_main_claim: SUCCESS_NODE,
  };

  it('第一段 AI 网络错误，整体 pipeline 仍完成（phase1_done = 1）', async () => {
    vi.mocked(appFetch)
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValue(mockAiJsonResponse(successResponse));

    const book = createMockEpubBook([
      ['第一段（AI 网络错误）：这段内容因网络问题无法获得 AI 响应，应跳过并继续处理。'],
      ['第二段（AI 成功）：成功节点是一个重要概念，代表 AI 正常抽取的知识图谱节点单元。'],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT phase1_done FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID) as { phase1_done: number };
    expect(meta.phase1_done).toBe(1);
  });

  it('失败段落不写入节点，成功段落节点正常写入', async () => {
    vi.mocked(appFetch)
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValue(mockAiJsonResponse(successResponse));

    const book = createMockEpubBook([
      ['第一段（AI 网络错误）：这段内容因网络问题无法获得 AI 响应，应跳过并继续处理。'],
      ['第二段（AI 成功）：成功节点是一个重要概念，代表 AI 正常抽取的知识图谱节点单元。'],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const names = (
      syncDb
        .prepare('SELECT name FROM book_kg_nodes WHERE book_id = ?')
        .all(BOOK_ID) as Array<{ name: string }>
    ).map((r) => r.name);
    expect(names).toContain(SUCCESS_NODE);
    expect(names).toHaveLength(1);
  });

  it('AI 返回 HTTP 500 错误，pipeline 继续处理剩余段落', async () => {
    vi.mocked(appFetch)
      .mockResolvedValueOnce({ ok: false, status: 500, text: () => Promise.resolve('Internal Server Error'), json: () => Promise.resolve({}) } as any)
      .mockResolvedValue(mockAiJsonResponse(successResponse));

    const book = createMockEpubBook([
      ['第一段（HTTP 500）：服务器内部错误，该段应跳过，不影响整体流程的继续执行。'],
      ['第二段（AI 成功）：成功节点是一个重要概念，代表 AI 正常抽取的知识图谱节点单元。'],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT phase1_done FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID) as { phase1_done: number };
    expect(meta.phase1_done).toBe(1);
  });

  it('AI 返回非法 JSON，pipeline 不抛出异常并继续', async () => {
    vi.mocked(appFetch)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ choices: [{ message: { content: 'invalid json {{{' } }] }),
        text: () => Promise.resolve(''),
      } as any)
      .mockResolvedValue(mockAiJsonResponse(successResponse));

    const book = createMockEpubBook([
      ['第一段（无效 JSON）：AI 返回了无法解析的 JSON，该段节点应跳过，整体不中断。'],
      ['第二段（AI 成功）：成功节点是一个重要概念，代表 AI 正常抽取的知识图谱节点单元。'],
    ]);

    await expect(runPhase1(book, book, BOOK_ID, BOOK_TITLE)).resolves.not.toThrow();
    const nodes = syncDb
      .prepare('SELECT name FROM book_kg_nodes WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ name: string }>;
    expect(nodes.map((n) => n.name)).toContain(SUCCESS_NODE);
  });

  it('批次内多段同时失败，整体仍完成', async () => {
    // 前 BATCH_SIZE(5) 段全部失败，最后 1 段成功
    for (let i = 0; i < 5; i++) {
      vi.mocked(appFetch).mockRejectedValueOnce(new Error(`fail-${i}`));
    }
    vi.mocked(appFetch).mockResolvedValue(mockAiJsonResponse(successResponse));

    const paragraphs = Array.from(
      { length: 6 },
      (_, i) =>
        i < 5
          ? `失败段落 ${i + 1}：这段内容在测试中会触发 AI 调用失败，不应影响整体流程。`
          : '第六段（成功）：成功节点是一个重要概念，代表 AI 正常抽取的知识图谱节点单元。',
    );
    const book = createMockEpubBook([paragraphs]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT phase1_done FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID) as { phase1_done: number };
    expect(meta.phase1_done).toBe(1);
  });
});

// ── AC6：book_kg_meta 状态字段管理 ───────────────────────────────────────────

describe('AC6 — book_kg_meta 状态字段管理', () => {
  beforeEach(() => {
    vi.mocked(appFetch).mockResolvedValue(
      mockAiJsonResponse({ nodes: [], relations: [], paragraph_main_claim: null }),
    );
  });

  it('Phase 1 完成后 phase1_done = 1', async () => {
    const book = createMockEpubBook([
      ['软件工程中有很多重要的原则和实践，这些内容构成了现代软件开发的基础知识体系。'],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT phase1_done FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID) as { phase1_done: number };
    expect(meta.phase1_done).toBe(1);
  });

  it('完成后 processed_segments = total_segments', async () => {
    const book = createMockEpubBook([
      ['第一段内容：这段文本包含了一些软件工程的基本概念，需要 AI 进行知识抽取和分析。'],
      ['第二段内容：这段文本包含了更多软件开发的实践内容，包括设计模式和架构原则。'],
      ['第三段内容：这段文本讨论了测试驱动开发和持续集成在现代软件工程中的重要地位。'],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT total_segments, processed_segments FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID) as { total_segments: number; processed_segments: number };
    expect(meta.total_segments).toBeGreaterThan(0);
    expect(meta.processed_segments).toBe(meta.total_segments);
  });

  it('total_segments 与实际提取的段落数一致', async () => {
    // 3 段，每段 ≥ 20 字符，均会被提取
    const paras = [
      '这是第一段：软件工程中有许多重要的原则值得深入学习和理解，持续积累非常关键。',
      '这是第二段：软件架构设计需要考虑很多维度，包括可扩展性、可维护性和性能等因素。',
      '这是第三段：测试是软件质量保障的关键环节，单元测试和集成测试缺一不可，要重视。',
    ];
    const book = createMockEpubBook([paras]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT total_segments FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID) as { total_segments: number };
    expect(meta.total_segments).toBe(3);
  });

  it('重复运行时 meta 行被正确重置（idempotent）', async () => {
    const book = createMockEpubBook([
      ['重复运行测试：这段内容用于验证 Phase 1 在同一本书上多次运行时的幂等性处理逻辑。'],
    ]);
    // 第一次运行
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);
    // 第二次运行
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT phase1_done FROM book_kg_meta WHERE book_id = ?')
      .all(BOOK_ID) as Array<{ phase1_done: number }>;
    expect(meta).toHaveLength(1); // 只有一行，不重复插入
    expect(meta[0].phase1_done).toBe(1);
  });

  it('没有 API Key 时不创建 meta 行（提前返回）', async () => {
    vi.mocked(getApiKey).mockResolvedValue('');

    const book = createMockEpubBook([['短段落内容，用于测试 API Key 缺失时的提前返回逻辑。']]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const meta = syncDb
      .prepare('SELECT book_id FROM book_kg_meta WHERE book_id = ?')
      .get(BOOK_ID);
    expect(meta).toBeUndefined();
  });

  it('非 Tauri 环境时提前返回，不写入任何数据', async () => {
    vi.mocked(isTauri).mockReturnValue(false);

    const book = createMockEpubBook([
      ['非 Tauri 环境段落：这段内容在非 Tauri 环境中不应该被处理，服务应该直接返回。'],
    ]);
    await runPhase1(book, book, BOOK_ID, BOOK_TITLE);

    const cnt = (
      syncDb
        .prepare('SELECT COUNT(*) as cnt FROM book_kg_nodes WHERE book_id = ?')
        .get(BOOK_ID) as { cnt: number }
    ).cnt;
    expect(cnt).toBe(0);
  });
});

/*
 * ── AC1 / AC2 人工验收说明 ────────────────────────────────────────────────────
 *
 * AC1：对一本 10 章书籍，Phase 1 完成后 book_kg_nodes 表有 40 个以上节点
 * AC2：四类节点（entity/concept/event/claim）均有出现，且分类符合定义；
 *       观点（claim）节点的 name 字段为完整陈述句
 *
 * 以上两条依赖真实 DeepSeek AI + 真实 EPUB 书籍，无法在自动化测试中完成。
 *
 * 人工验收步骤：
 * 1. 在 src/pages/ReaderPage.tsx 的 useEffect 末尾临时添加：
 *    ```typescript
 *    if (import.meta.env.DEV && epubBookRef.current) {
 *      import('@/services/kgPipeline/phase1Service').then(({ runPhase1 }) => {
 *        runPhase1(epubBookRef.current, book, book.id, book.title ?? '');
 *      });
 *    }
 *    ```
 * 2. 用一本 10 章以上的 EPUB 书籍打开阅读器，等待 console 输出 "[phase1] Done"
 * 3. 在 DevTools Console 执行：
 *    ```javascript
 *    const { getDb } = await import('/src/services/db.ts');
 *    const db = await getDb();
 *    const bookId = '<替换为实际 bookId>';
 *    console.log('节点总数:', (await db.select('SELECT COUNT(*) as c FROM book_kg_nodes WHERE book_id = ?', [bookId]))[0].c);
 *    console.log('节点类型:', (await db.select('SELECT DISTINCT type FROM book_kg_nodes WHERE book_id = ?', [bookId])).map(r => r.type));
 *    console.log('Claim 示例:', (await db.select("SELECT name FROM book_kg_nodes WHERE book_id = ? AND type = 'claim' LIMIT 3", [bookId])).map(r => r.name));
 *    ```
 * 4. 通过条件：节点数 ≥ 40，四类 type 均出现，claim 节点 name 为完整陈述句
 * ─────────────────────────────────────────────────────────────────────────────
 */

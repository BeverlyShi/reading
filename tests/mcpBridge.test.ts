/**
 * MCP 工具调用 · app 侧执行端（MCP 接入批次 1）
 *
 * 覆盖：
 *   - 只读工具的分发与出参形状（逛书库 / 跨书检索 / 某书摘录）
 *   - 一件写入工具（导入文章）：成功路径、入参非法、已存在的 URL
 *   - id 名字空间翻译：book → 承载画布的 project（有项目 / 没项目两侧都覆盖）
 *   - 结果回传：执行成功回 ok:true + result
 *   - 错误回传：参数缺失、未知工具都回 ok:false + 说明，不把异常抛给监听器
 *   - payload 不合法（缺 id / tool）时不回执、不炸
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import {
  executeMcpTool,
  handleMcpToolCall,
  type McpProjectRef,
  type McpToolDeps,
  type McpToolReply,
} from '../src/services/mcpBridgeService';
import type { Book } from '../src/types/book';
import type { CardDoc } from '../src/services/canvas/cardDocs';
import type { CanvasScope } from '../src/services/canvas/types';
import type { NormalizedSearchResult } from '../src/services/agentV2/protocol';
import type { ChatImportOutcome } from '../src/services/chatImportService';
import {
  PRESENTATION_SCHEMA_VERSION,
  buildCanvasPresentationState,
  buildPresentationCatalog,
  type PresentationApplyResult,
  type PresentOutlineRequest,
} from '@reading/core/presentation';

function book(patch: Partial<Book> = {}): Book {
  return {
    id: 'b1',
    filePath: '/tmp/b1',
    title: '活着',
    author: '余华',
    language: 'zh',
    format: 'epub',
    createdAt: 1700000000000,
    ...patch,
  };
}

function hit(patch: Partial<NormalizedSearchResult> = {}): NormalizedSearchResult {
  return {
    resultRef: 'res_1',
    actionId: 'a1',
    questionId: 'mcp',
    source: 'book',
    title: '活着',
    snippet: '人是为活着本身而活着的。',
    citable: true,
    book: {
      bookRef: 'book:b1',
      bookTitle: '活着',
      chapterTitle: '第三章',
      chunkId: 'c1',
      text: '人是为活着本身而活着的。',
    },
    ...patch,
  };
}

/** 画布写作卡片：docJson 是 TipTap 文档 JSON 原文，read_excerpts 只把 text 叶子摊平 */
function card(patch: Partial<CardDoc> = {}): CardDoc {
  return {
    id: 'cd1',
    scope: { kind: 'book', id: 'b1' },
    x: 0,
    y: 0,
    title: '苦难不是意义本身',
    docJson: JSON.stringify({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '一段摘录' }] }],
    }),
    createdAt: 1,
    updatedAt: 1700000000000,
    ...patch,
  };
}

/** 按范围分发卡片的取数桩：book 锚与 project 锚各给一份 */
function cardsByScope(map: { book?: CardDoc[]; project?: CardDoc[] }) {
  return vi.fn(async (scope: CanvasScope) => map[scope.kind] ?? []);
}

/**
 * 库里的项目：t1 这个主题升级出的多书研究项目 + 「活着」这本书自己的单成员项目。
 * 画布全挂在 projects 上，books 的 id 得先翻译过来才查得到东西。
 */
const projects: McpProjectRef[] = [
  { id: 'p_topic', name: '活着研究', sourceTopicId: 't1', sourceBookIds: ['b1', 'b2'] },
  { id: 'p_book', name: '活着', sourceTopicId: null, sourceBookIds: ['b1'] },
];

/** 导入编排层的结局（默认成功入库一篇文章） */
function importOutcome(patch: Partial<ChatImportOutcome> = {}): ChatImportOutcome {
  return {
    source: 'https://x.com/a',
    status: 'imported',
    title: '如何阅读一本书',
    bookId: 'b9',
    format: 'article',
    topicName: '阅读方法',
    ...patch,
  };
}

/** 大纲的空快照：读写两件工具的默认桩都从它起步（真正的结构语义在 core 的单测里） */
const emptyOutline = { nodes: [], links: [] };

let reported: McpToolReply[] = [];

function deps(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    listBooks: vi.fn().mockResolvedValue([book()]),
    listTopics: vi.fn().mockResolvedValue([{ id: 't1', name: '余华', source: 'ai' }]),
    listIndexStatus: vi.fn().mockResolvedValue([
      { bookId: 'b1', embeddingStatus: 'done', chunked: true },
      { bookId: 'b2', embeddingStatus: 'done', chunked: true },
    ]),
    findChunk: vi.fn().mockResolvedValue(null),
    listChapterChunks: vi.fn().mockResolvedValue([]),
    listProjects: vi.fn().mockResolvedValue(projects),
    searchBooks: vi.fn().mockResolvedValue([hit()]),
    loadCardDocs: vi.fn().mockResolvedValue([]),
    findBookBySourceUrl: vi.fn().mockResolvedValue(null),
    readOutline: vi.fn().mockResolvedValue({ snapshot: emptyOutline, latestVersion: null }),
    inspectCanvasPresentation: vi.fn().mockImplementation(async (topicId: string) => ({
      schema_version: PRESENTATION_SCHEMA_VERSION,
      topic_id: topicId,
      outline_version: 1,
      catalog: buildPresentationCatalog(),
      state: buildCanvasPresentationState({
        topic_id: topicId, outline_version: 1, presentation_version: null, is_empty: true,
        regions: [], cards: [], blocks: [],
        unmanaged_summary: { free_regions: 0, free_cards: 0, user_blocks: 0 },
      }),
    })),
    writeOutline: vi.fn().mockResolvedValue({ seq: 1, snapshot: emptyOutline }),
    applyOutlinePresentation: vi.fn().mockImplementation(async (request: PresentOutlineRequest) => ({
      schema_version: PRESENTATION_SCHEMA_VERSION,
      plan_id: request.plan.plan_id,
      topic_id: request.topic_id,
      outline_version: request.plan.outline_version,
      presentation_version: null,
      status: 'needs_decision',
      conflicts: [], created: [], updated: [], preserved: [], removed: [], skipped: [], warnings: [],
    } satisfies PresentationApplyResult)),
    importToBookshelf: vi.fn().mockResolvedValue([importOutcome()]),
    reportResult: vi.fn(async (reply: McpToolReply) => { reported.push(reply); }),
    ...patch,
  };
}

beforeEach(() => { reported = []; });

describe('browse_library', () => {
  it('不带参数时给主题总览 + 最近导入的书，字段对外语义化', async () => {
    const books = [
      book({ id: 'b1', createdAt: 100 }),
      book({ id: 'b2', title: '许三观卖血记', createdAt: 300, format: 'article', sourceUrl: 'https://x.com/a' }),
    ];
    const result = await executeMcpTool('browse_library', {}, deps({
      listBooks: vi.fn().mockResolvedValue(books),
    })) as {
      total_books: number;
      topics: Array<Record<string, unknown>>;
      recent_books: Array<Record<string, unknown>>;
    };

    expect(result.total_books).toBe(2);
    expect(result.topics).toEqual([{ topic_id: 't1', name: '余华', books: 0, source: 'ai' }]);
    expect(result.recent_books.map(b => b.book_id)).toEqual(['b2', 'b1']);
    expect(result.recent_books[0]).toMatchObject({
      title: '许三观卖血记',
      type: 'article',
      source_url: 'https://x.com/a',
      index_status: '可搜',
    });
    expect(result.recent_books[0].imported_at).toBe(new Date(300).toISOString());
  });

  it('带 query 时走 find_books 的匹配口径，limit 夹在上限内', async () => {
    const books = [book({ id: 'b1', title: '活着' }), book({ id: 'b2', title: '许三观卖血记' })];
    const result = await executeMcpTool('browse_library', { query: '余华 活着', limit: 999 }, deps({
      listBooks: vi.fn().mockResolvedValue(books),
    })) as { matched: number; books: Array<{ book_id: string }> };

    expect(result.matched).toBe(1);
    expect(result.books[0].book_id).toBe('b1');
  });
});

describe('search_library', () => {
  it('把书库全集喂给检索执行体，出参含书名、章节、名次', async () => {
    const searchBooks = vi.fn().mockResolvedValue([hit()]);
    const result = await executeMcpTool('search_library', { query: '活着的意义' }, deps({ searchBooks })) as {
      searched_books: number;
      passages: Array<Record<string, unknown>>;
    };

    const input = searchBooks.mock.calls[0][0];
    expect(input.action.query).toBe('活着的意义');
    expect(input.action.targetRefs).toEqual(['book:b1']);
    expect(input.searchableBookIds).toEqual(['b1']);
    expect(result.searched_books).toBe(1);
    expect(result.passages[0]).toMatchObject({
      rank: 1,
      // chunk_id 原样透出：read_source_context 靠它接力，断了模型就读不到上下文
      chunk_id: 'c1',
      book_id: 'b1',
      book_title: '活着',
      chapter: '第三章',
      quotable: true,
    });
  });

  it('限定 book_ids 时只搜这几本，单条正文超长截断', async () => {
    const long = 'あ'.repeat(3000);
    const searchBooks = vi.fn().mockResolvedValue([hit({ snippet: long })]);
    const result = await executeMcpTool(
      'search_library',
      { query: 'q', book_ids: ['b1', 'nope'] },
      deps({ searchBooks }),
    ) as { passages: Array<{ text: string }> };

    expect(searchBooks.mock.calls[0][0].searchableBookIds).toEqual(['b1']);
    expect(result.passages[0].text.length).toBe(2001); // 2000 字 + 省略号
  });

  it('book_ids 全部不在书库里 → 报错而不是全库乱搜', async () => {
    const searchBooks = vi.fn();
    await expect(
      executeMcpTool('search_library', { query: 'q', book_ids: ['zzz'] }, deps({ searchBooks })),
    ).rejects.toThrow(/browse_library/);
    expect(searchBooks).not.toHaveBeenCalled();
  });
});

describe('read_excerpts', () => {
  it('返回这本书画布上的写作卡片，正文摊平成纯文本', async () => {
    const result = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps({
      loadCardDocs: cardsByScope({ book: [card()] }),
    })) as { book_id: string; total_cards: number; cards: Array<Record<string, unknown>> };

    expect(result.book_id).toBe('b1');
    expect(result.total_cards).toBe(1);
    expect(result.cards[0]).toMatchObject({ id: 'cd1', title: '苦难不是意义本身', text: '一段摘录' });
  });

  it('卡片没写标题时给占位名；一张都没有时如实说明', async () => {
    const unnamed = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps({
      loadCardDocs: cardsByScope({ book: [card({ title: '   ' })] }),
    })) as { cards: Array<{ title: string }> };
    expect(unnamed.cards[0].title).toBe('（未命名）');

    const empty = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps()) as {
      cards: unknown[]; note: string;
    };
    expect(empty.cards).toEqual([]);
    expect(empty.note).toContain('还没有写作卡片');
  });

  it('卡片挂在这本书自己的项目下 → 翻译到该项目取数，与 book 锚的老卡合并去重', async () => {
    const loadCardDocs = cardsByScope({
      project: [card({ id: 'cd1', scope: { kind: 'project', id: 'p_book' } }), card({ id: 'cd2' })],
      book: [card({ id: 'cd2' }), card({ id: 'cd3', title: '仅存的 book 锚老卡' })],
    });
    const result = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps({ loadCardDocs })) as {
      project_id: string; project_name: string; total_cards: number; cards: Array<{ id: string }>;
    };

    // 单成员项目（p_book）胜出，而不是同样含这本书的多书项目 p_topic
    expect(loadCardDocs).toHaveBeenCalledWith({ kind: 'project', id: 'p_book' });
    expect(result.project_id).toBe('p_book');
    expect(result.project_name).toBe('活着');
    expect(result.total_cards).toBe(3);
    expect(result.cards.map(c => c.id)).toEqual(['cd1', 'cd2', 'cd3']);
  });

  it('没有单书项目时退回含这本书的多书项目', async () => {
    const loadCardDocs = cardsByScope({ project: [card({ id: 'cd7', title: '这本书的归纳' })] });
    const result = await executeMcpTool('read_excerpts', { book_id: 'b2' }, deps({
      listProjects: vi.fn().mockResolvedValue([
        { id: 'p_topic', name: '活着研究', sourceTopicId: 't1', sourceBookIds: ['b1', 'b2'] },
      ] satisfies McpProjectRef[]),
      loadCardDocs,
    })) as { project_id: string; cards: Array<{ id: string }> };

    expect(loadCardDocs).toHaveBeenCalledWith({ kind: 'project', id: 'p_topic' });
    expect(result.project_id).toBe('p_topic');
    expect(result.cards.map(c => c.id)).toEqual(['cd7']);
  });

  it('这本书还没有画布项目 → 不查项目镜头，回执带说明', async () => {
    const loadCardDocs = cardsByScope({});
    const result = await executeMcpTool('read_excerpts', { book_id: 'b9' }, deps({ loadCardDocs })) as {
      project_id?: string; cards: unknown[]; note: string;
    };

    expect(loadCardDocs).toHaveBeenCalledTimes(1);
    expect(loadCardDocs).toHaveBeenCalledWith({ kind: 'book', id: 'b9' });
    expect(result.project_id).toBeUndefined();
    expect(result.cards).toEqual([]);
    expect(result.note).toContain('还没有写作卡片');
  });

  it('缺 book_id → 报错', async () => {
    await expect(executeMcpTool('read_excerpts', {}, deps())).rejects.toThrow('缺少 book_id 参数');
  });
});

describe('read_source_context', () => {
  it('按 chunk_id 取同章相邻块，命中块被标出来', async () => {
    const chunks = [0, 1, 2].map(seq => ({
      id: `c${seq}`, bookId: 'b1', chapterChunkId: 'ch1', seq, text: `第${seq}块`, chapterTitle: '第三章',
    }));
    const result = await executeMcpTool('read_source_context', { chunk_id: 'c1' }, deps({
      findChunk: vi.fn(async (id: string) => chunks.find(c => c.id === id) ?? null),
      listChapterChunks: vi.fn().mockResolvedValue(chunks),
    })) as { book_title: string; chapter: string; position: string; text: string };

    expect(result.book_title).toBe('活着');
    expect(result.chapter).toBe('第三章');
    expect(result.position).toContain('命中块为第 2 块');
    expect(result.text).toBe('第0块\n\n>>>\n第1块\n<<<\n\n第2块');
  });

  it('chunk_id 查不到 → 报错并指回 search_library', async () => {
    await expect(executeMcpTool('read_source_context', { chunk_id: 'zzz' }, deps()))
      .rejects.toThrow(/search_library/);
  });
});

describe('import_article', () => {
  it('导入成功 → 报书 id、书名与归入的主题', async () => {
    const importToBookshelf = vi.fn().mockResolvedValue([importOutcome()]);
    const result = await executeMcpTool(
      'import_article',
      { url: 'https://x.com/a', topic_hint: '阅读' },
      deps({ importToBookshelf }),
    ) as { status: string; book_id: string; title: string; topic: string; topic_hint_note: string };

    expect(importToBookshelf).toHaveBeenCalledWith([{ kind: 'url', value: 'https://x.com/a' }]);
    expect(result).toMatchObject({
      status: 'imported', book_id: 'b9', title: '如何阅读一本书', topic: '阅读方法',
    });
    // topic_hint 收下但不生效，出参里明说，不让 Claude 以为归类听它的
    expect(result.topic_hint_note).toContain('未生效');
  });

  it('这个 URL 已经在书库里 → 报已有那本，不再导一遍', async () => {
    const importToBookshelf = vi.fn();
    const existing = book({ id: 'b7', title: '旧文章', topicId: 't1' });
    const result = await executeMcpTool('import_article', { url: 'https://x.com/a' }, deps({
      findBookBySourceUrl: vi.fn().mockResolvedValue(existing),
      importToBookshelf,
    })) as { status: string; book_id: string; title: string; topic_id: string };

    expect(importToBookshelf).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: 'exists', book_id: 'b7', title: '旧文章', topic_id: 't1' });
  });

  it('缺 url / 不是网址 → 报错且不执行导入', async () => {
    const importToBookshelf = vi.fn();
    const d = deps({ importToBookshelf });
    await expect(executeMcpTool('import_article', {}, d)).rejects.toThrow('缺少 url 参数');
    await expect(executeMcpTool('import_article', { url: '/tmp/a.pdf' }, d)).rejects.toThrow(/http/);
    expect(importToBookshelf).not.toHaveBeenCalled();
  });
});

describe('outline / presentation · 分发冒烟', () => {
  it('read_outline 按 topic_id 取大纲，主题名从 topics 来', async () => {
    const readOutline = vi.fn().mockResolvedValue({ snapshot: emptyOutline, latestVersion: null });
    const result = await executeMcpTool('read_outline', { topic_id: 't1' }, deps({ readOutline })) as {
      topic: string; outline: unknown[]; note: string;
    };

    expect(readOutline).toHaveBeenCalledWith('t1');
    expect(result.topic).toBe('余华');
    // 还没有大纲不是错误，出参里指路 revise_outline
    expect(result.outline).toEqual([]);
    expect(result.note).toContain('revise_outline');
  });

  it('revise_outline 只写大纲，出参指向显式呈现工具', async () => {
    const writeOutline = vi.fn().mockResolvedValue({ seq: 4, snapshot: emptyOutline });
    const ops = [{ op: 'add', parent_id: null, text: '衰退的成因' }];
    const result = await executeMcpTool(
      'revise_outline',
      { topic_id: 't1', note: '起个头', ops },
      deps({ writeOutline }),
    ) as { version: number; applied_ops: number; confirmation: string };

    expect(writeOutline).toHaveBeenCalledWith('t1', ops, '起个头');
    expect(result).toMatchObject({ version: 4, applied_ops: 1 });
    expect(result.confirmation).toContain('present_outline');
  });

  it('缺 note / ops 非法 → 报错且不写库', async () => {
    const writeOutline = vi.fn();
    const d = deps({ writeOutline });
    await expect(executeMcpTool('revise_outline', { topic_id: 't1', ops: [] }, d)).rejects.toThrow(/note/);
    await expect(executeMcpTool('revise_outline', { topic_id: 't1', note: 'x', ops: [] }, d))
      .rejects.toThrow(/非空/);
    expect(writeOutline).not.toHaveBeenCalled();
  });

  it('inspect_canvas_presentation 走 app 状态端口，present_outline 的 needs_decision 正常透传', async () => {
    const readOutline = vi.fn().mockResolvedValue({
      snapshot: {
        nodes: [{ id: 'issue1', topicId: 't1', parentId: null, kind: 'issue', position: 0, text: '议题' }],
        links: [],
      },
      latestVersion: { seq: 1, note: '创建', author: 'agent', createdAt: 1 },
    });
    const inspect = vi.fn().mockImplementation(deps().inspectCanvasPresentation);
    const inspected = await executeMcpTool(
      'inspect_canvas_presentation', { topic_id: 't1' }, deps({ readOutline, inspectCanvasPresentation: inspect }),
    ) as { state: { is_empty: boolean } };
    expect(inspect).toHaveBeenCalledWith('t1');
    expect(inspected.state.is_empty).toBe(true);

    const request: PresentOutlineRequest = {
      schema_version: 1,
      topic_id: 't1',
      note: '首次呈现',
      plan: {
        schema_version: 1, plan_id: 'plan1', topic_id: 't1', outline_version: 1,
        base_presentation_version: null, catalog_version: 1, issues: [],
      },
      policy: { preauthorized_overwrites: [], conflict_resolutions: [] },
    };
    const apply = vi.fn().mockImplementation(deps().applyOutlinePresentation);
    const result = await executeMcpTool('present_outline', request, deps({ applyOutlinePresentation: apply })) as {
      status: string;
    };
    expect(apply).toHaveBeenCalledWith(request);
    expect(result.status).toBe('needs_decision');
  });
});

describe('handleMcpToolCall · 回执', () => {
  it('执行成功 → ok:true + result', async () => {
    const d = deps();
    await handleMcpToolCall({ id: 3, tool: 'browse_library', args: {} }, d);
    expect(reported).toHaveLength(1);
    expect(reported[0].id).toBe(3);
    expect(reported[0].ok).toBe(true);
    expect((reported[0].result as { total_books: number }).total_books).toBe(1);
  });

  it('工具抛错 → ok:false + 错误信息，不往外抛', async () => {
    const d = deps({ listBooks: vi.fn().mockRejectedValue(new Error('数据库炸了')) });
    await handleMcpToolCall({ id: 4, tool: 'browse_library', args: {} }, d);
    expect(reported[0]).toMatchObject({ id: 4, ok: false, error: '数据库炸了' });
  });

  it('未知工具 → ok:false，并列出可用工具', async () => {
    await handleMcpToolCall({ id: 5, tool: 'delete_everything', args: {} }, deps());
    expect(reported[0].ok).toBe(false);
    expect(reported[0].error).toContain('browse_library');
  });

  it('payload 缺 id / tool → 忽略，不回执', async () => {
    const d = deps();
    await handleMcpToolCall({ tool: 'browse_library' }, d);
    await handleMcpToolCall({ id: 1 }, d);
    await handleMcpToolCall(null, d);
    expect(reported).toHaveLength(0);
  });
});

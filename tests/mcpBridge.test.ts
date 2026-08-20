/**
 * MCP 工具调用 · app 侧执行端（MCP 接入批次 1）
 *
 * 覆盖：
 *   - 四件只读工具的分发与出参形状（书目 / 跨书检索 / 某书摘录 / 画布大纲）
 *   - id 名字空间翻译：topic / book → 承载画布的 project（有项目 / 没项目两侧都覆盖）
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
import type { CanvasCluster, CanvasData, CanvasMaterial, CanvasNode } from '../src/services/canvas/types';
import type { NormalizedSearchResult } from '../src/services/agentV2/protocol';
import type { OutlineNodeDetail, OutlineSkeleton } from '../src/services/canvas/outlineRead';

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

const cluster = (patch: Partial<CanvasCluster> = {}) => ({
  id: 'cl1',
  title: '苦难不是意义本身',
  nodeKind: 'claim',
  ...patch,
}) as unknown as CanvasCluster;

const emptyCanvas: CanvasData = { clusters: [], nodes: [], edges: [] };

/**
 * 库里的项目：t1 这个主题升级出的多书研究项目 + 「活着」这本书自己的单成员项目。
 * 画布全挂在 projects 上，topics / books 的 id 都得先翻译过来才查得到东西。
 */
const projects: McpProjectRef[] = [
  { id: 'p_topic', name: '活着研究', sourceTopicId: 't1', sourceBookIds: ['b1', 'b2'] },
  { id: 'p_book', name: '活着', sourceTopicId: null, sourceBookIds: ['b1'] },
];

const skeleton: OutlineSkeleton = {
  topicId: 't1',
  outlineVersion: 7,
  chapters: [{
    id: 'is1',
    title: '第一章 活着的重量',
    nodes: [{ id: 'cl1', kind: 'claim', text: '苦难不是意义本身', materials: 2, relations: 1, userEdited: true }],
  }],
  inbox: [{ id: 'cl9', kind: 'question', text: '福贵为什么不恨？', materials: 0, relations: 0 }],
};

const detail: OutlineNodeDetail = {
  id: 'cl1',
  kind: 'claim',
  text: '苦难不是意义本身',
  chapterTitle: '第一章 活着的重量',
  materials: [{ id: 'm1', content: '原文摘录一段', title: '原文', role: 'evidence' }],
  relations: [{ direction: 'out', type: 'supports', otherId: 'cl2', otherText: '活着即目的' }],
};

let reported: McpToolReply[] = [];

function deps(patch: Partial<McpToolDeps> = {}): McpToolDeps {
  return {
    listBooks: vi.fn().mockResolvedValue([book()]),
    listProjects: vi.fn().mockResolvedValue(projects),
    searchBooks: vi.fn().mockResolvedValue([hit()]),
    loadBookCanvas: vi.fn().mockResolvedValue(emptyCanvas),
    loadProjectCanvas: vi.fn().mockResolvedValue(emptyCanvas),
    loadMaterials: vi.fn().mockResolvedValue([]),
    loadOutlineSkeleton: vi.fn().mockResolvedValue(skeleton),
    loadOutlineNodeDetails: vi.fn().mockResolvedValue([detail]),
    reportResult: vi.fn(async (reply: McpToolReply) => { reported.push(reply); }),
    ...patch,
  };
}

beforeEach(() => { reported = []; });

describe('list_books', () => {
  it('不带 query 时按导入时间倒序，字段对外语义化', async () => {
    const books = [
      book({ id: 'b1', createdAt: 100 }),
      book({ id: 'b2', title: '许三观卖血记', createdAt: 300, format: 'article', sourceUrl: 'https://x.com/a' }),
    ];
    const result = await executeMcpTool('list_books', {}, deps({
      listBooks: vi.fn().mockResolvedValue(books),
    })) as { total: number; books: Array<Record<string, unknown>> };

    expect(result.total).toBe(2);
    expect(result.books.map(b => b.id)).toEqual(['b2', 'b1']);
    expect(result.books[0]).toMatchObject({
      title: '许三观卖血记',
      type: 'article',
      source_url: 'https://x.com/a',
    });
    expect(result.books[0].imported_at).toBe(new Date(300).toISOString());
  });

  it('带 query 时走 find_books 的匹配口径，limit 夹在上限内', async () => {
    const books = [book({ id: 'b1', title: '活着' }), book({ id: 'b2', title: '许三观卖血记' })];
    const result = await executeMcpTool('list_books', { query: '余华 活着', limit: 999 }, deps({
      listBooks: vi.fn().mockResolvedValue(books),
    })) as { matched: number; books: Array<{ id: string }> };

    expect(result.matched).toBe(1);
    expect(result.books[0].id).toBe('b1');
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
    ).rejects.toThrow(/list_books/);
    expect(searchBooks).not.toHaveBeenCalled();
  });
});

describe('read_excerpts', () => {
  it('返回这本书的卡片与材料原文', async () => {
    const canvas: CanvasData = { clusters: [cluster()], nodes: [], edges: [] };
    const materials = [
      { id: 'm1', clusterId: 'cl1', content: '  一段摘录  ', role: 'evidence', sourceMessageId: null, createdAt: 1 },
    ] as unknown as CanvasMaterial[];
    const result = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps({
      loadBookCanvas: vi.fn().mockResolvedValue(canvas),
      loadMaterials: vi.fn().mockResolvedValue(materials),
    })) as { book_id: string; cards: Array<{ statement: string; excerpts: Array<Record<string, unknown>> }> };

    expect(result.book_id).toBe('b1');
    expect(result.cards[0].statement).toBe('苦难不是意义本身');
    expect(result.cards[0].excerpts[0]).toMatchObject({ text: '一段摘录', role: 'evidence' });
  });

  it('簇未命名时回退簇内首个节点 label；没有卡片时如实说明', async () => {
    const nodes = [{ id: 'n1', clusterId: 'cl1', label: '福贵的忍耐', nodeType: 'concept' }] as unknown as CanvasNode[];
    const canvas: CanvasData = { clusters: [cluster({ title: null })], nodes, edges: [] };
    const named = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps({
      loadBookCanvas: vi.fn().mockResolvedValue(canvas),
    })) as { cards: Array<{ statement: string }> };
    expect(named.cards[0].statement).toBe('福贵的忍耐');

    const empty = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps()) as { cards: unknown[]; note: string };
    expect(empty.cards).toEqual([]);
    expect(empty.note).toContain('还没有');
  });

  it('卡片挂在这本书自己的项目下 → 翻译到该项目取数，与 book 锚的老卡合并去重', async () => {
    const projectCanvas: CanvasData = {
      clusters: [
        cluster({ id: 'cl1', bookId: null, projectId: 'p_book', title: '苦难不是意义本身' }),
        cluster({ id: 'cl2', bookId: 'b1', projectId: null, title: '重复的卡' }),
      ],
      nodes: [], edges: [],
    };
    const bookCanvas: CanvasData = {
      clusters: [
        cluster({ id: 'cl2', bookId: 'b1', projectId: null, title: '重复的卡' }),
        cluster({ id: 'cl3', bookId: 'b1', projectId: null, title: '仅存的 book 锚老卡' }),
      ],
      nodes: [], edges: [],
    };
    const loadProjectCanvas = vi.fn().mockResolvedValue(projectCanvas);
    const result = await executeMcpTool('read_excerpts', { book_id: 'b1' }, deps({
      loadProjectCanvas,
      loadBookCanvas: vi.fn().mockResolvedValue(bookCanvas),
    })) as { project_id: string; total_cards: number; cards: Array<{ id: string }> };

    // 单成员项目（p_book）胜出，而不是同样含这本书的多书项目 p_topic
    expect(loadProjectCanvas).toHaveBeenCalledWith('p_book');
    expect(result.project_id).toBe('p_book');
    expect(result.total_cards).toBe(3);
    expect(result.cards.map(c => c.id)).toEqual(['cl1', 'cl2', 'cl3']);
  });

  it('多书项目下只认来源是这本书的 project 锚卡', async () => {
    const projectCanvas: CanvasData = {
      clusters: [
        cluster({ id: 'cl1', bookId: null, projectId: 'p_topic', sourceBookId: 'b2', title: '来自另一本书' }),
        cluster({ id: 'cl2', bookId: null, projectId: 'p_topic', sourceBookId: 'b2x', title: '这本书的归纳' }),
      ],
      nodes: [], edges: [],
    };
    const result = await executeMcpTool('read_excerpts', { book_id: 'b2x' }, deps({
      listProjects: vi.fn().mockResolvedValue([
        { id: 'p_topic', name: '活着研究', sourceTopicId: 't1', sourceBookIds: ['b1', 'b2x'] },
      ] satisfies McpProjectRef[]),
      loadProjectCanvas: vi.fn().mockResolvedValue(projectCanvas),
    })) as { project_id: string; cards: Array<{ id: string }> };

    expect(result.project_id).toBe('p_topic');
    expect(result.cards.map(c => c.id)).toEqual(['cl2']);
  });

  it('这本书还没有画布项目 → 不查项目镜头，回执带说明', async () => {
    const loadProjectCanvas = vi.fn();
    const result = await executeMcpTool('read_excerpts', { book_id: 'b9' }, deps({ loadProjectCanvas })) as {
      project_id?: string; cards: unknown[]; note: string;
    };

    expect(loadProjectCanvas).not.toHaveBeenCalled();
    expect(result.project_id).toBeUndefined();
    expect(result.cards).toEqual([]);
    expect(result.note).toContain('还没有画布');
  });

  it('缺 book_id → 报错', async () => {
    await expect(executeMcpTool('read_excerpts', {}, deps())).rejects.toThrow('缺少 book_id 参数');
  });
});

describe('read_outline', () => {
  it('不传 node_ids 走骨架，topic_id 先翻成承载画布的项目', async () => {
    const loadOutlineSkeleton = vi.fn().mockResolvedValue(skeleton);
    const result = await executeMcpTool('read_outline', { topic_id: 't1' }, deps({ loadOutlineSkeleton })) as {
      topic_id: string;
      project_id: string;
      outline_version: number;
      chapters: Array<{ title: string; nodes: Array<Record<string, unknown>> }>;
      inbox: unknown[];
    };
    expect(loadOutlineSkeleton).toHaveBeenCalledWith('p_topic');
    expect(result.topic_id).toBe('t1');
    expect(result.project_id).toBe('p_topic');
    expect(result.outline_version).toBe(7);
    expect(result.chapters[0].nodes[0]).toMatchObject({
      id: 'cl1', text: '苦难不是意义本身', material_count: 2, relation_count: 1, user_edited: true,
    });
    expect(result.inbox).toHaveLength(1);
  });

  it('传 node_ids 走详情档，查不到的 id 如实回报', async () => {
    const loadOutlineNodeDetails = vi.fn().mockResolvedValue([detail]);
    const result = await executeMcpTool(
      'read_outline',
      { topic_id: 't1', node_ids: ['cl1', 'missing'] },
      deps({ loadOutlineNodeDetails }),
    ) as { nodes: Array<Record<string, unknown>>; not_found: string[] };

    expect(loadOutlineNodeDetails).toHaveBeenCalledWith('p_topic', ['cl1', 'missing']);
    expect(result.nodes[0]).toMatchObject({ id: 'cl1', chapter: '第一章 活着的重量' });
    expect(result.not_found).toEqual(['missing']);
  });

  it('直接传项目 id 也认（两个名字空间都叫「主题」）', async () => {
    const loadOutlineSkeleton = vi.fn().mockResolvedValue(skeleton);
    const result = await executeMcpTool('read_outline', { topic_id: 'p_topic' }, deps({ loadOutlineSkeleton })) as
      { project_id: string };
    expect(loadOutlineSkeleton).toHaveBeenCalledWith('p_topic');
    expect(result.project_id).toBe('p_topic');
  });

  it('这个主题还没升级出项目 → 不查画布，回 ok + 说明而不是报错', async () => {
    const loadOutlineSkeleton = vi.fn();
    const result = await executeMcpTool('read_outline', { topic_id: 't9' }, deps({ loadOutlineSkeleton })) as {
      topic_id: string; chapters: unknown[]; inbox: unknown[]; note: string;
    };

    expect(loadOutlineSkeleton).not.toHaveBeenCalled();
    expect(result.topic_id).toBe('t9');
    expect(result.chapters).toEqual([]);
    expect(result.inbox).toEqual([]);
    expect(result.note).toContain('还没有画布');
  });
});

describe('handleMcpToolCall · 回执', () => {
  it('执行成功 → ok:true + result', async () => {
    const d = deps();
    await handleMcpToolCall({ id: 3, tool: 'list_books', args: {} }, d);
    expect(reported).toHaveLength(1);
    expect(reported[0].id).toBe(3);
    expect(reported[0].ok).toBe(true);
    expect((reported[0].result as { total: number }).total).toBe(1);
  });

  it('工具抛错 → ok:false + 错误信息，不往外抛', async () => {
    const d = deps({ listBooks: vi.fn().mockRejectedValue(new Error('数据库炸了')) });
    await handleMcpToolCall({ id: 4, tool: 'list_books', args: {} }, d);
    expect(reported[0]).toMatchObject({ id: 4, ok: false, error: '数据库炸了' });
  });

  it('未知工具 → ok:false，并列出可用工具', async () => {
    await handleMcpToolCall({ id: 5, tool: 'delete_everything', args: {} }, deps());
    expect(reported[0].ok).toBe(false);
    expect(reported[0].error).toContain('list_books');
  });

  it('payload 缺 id / tool → 忽略，不回执', async () => {
    const d = deps();
    await handleMcpToolCall({ tool: 'list_books' }, d);
    await handleMcpToolCall({ id: 1 }, d);
    await handleMcpToolCall(null, d);
    expect(reported).toHaveLength(0);
  });
});

/**
 * MCP 工具调用 · app 侧执行端（MCP 接入批次 1）
 *
 * 覆盖：
 *   - 四件只读工具的分发与出参形状（书目 / 跨书检索 / 某书摘录 / 画布大纲）
 *   - 三件写入工具（导入文章 / 落卡到画布 / 生成文章）：成功路径、入参非法、已存在的 URL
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
import type {
  CanvasArticle, CanvasCluster, CanvasData, CanvasMaterial, CanvasNode,
} from '../src/services/canvas/types';
import type { NormalizedSearchResult } from '../src/services/agentV2/protocol';
import type { OutlineNodeDetail, OutlineSkeleton } from '../src/services/canvas/outlineRead';
import type { ChangePlanResult } from '../src/services/canvas/changeSetExecutor';
import type { ChatImportOutcome } from '../src/services/chatImportService';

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

/** ChangeSet 执行器的回执（默认一条观点 + 一条材料全部直接写入） */
function planResult(patch: Partial<ChangePlanResult> = {}): ChangePlanResult {
  return {
    planId: 'plan_1',
    status: 'applied',
    executed: [
      { seq: 0, op: 'create_claim', risk: 'low', reason: '', riskNote: '', ref: 'mcp_c1', createdId: 'new_cl1' },
      { seq: 1, op: 'append_material', risk: 'low', reason: '', riskNote: '', ref: 'mcp_m1', createdId: 'new_m1' },
    ],
    pending: [],
    rejected: [],
    summary: '已更新大纲\n新增观点 1 项\n补充材料 1 项',
    outlineVersion: 8,
    duplicate: false,
    ...patch,
  };
}

const article: CanvasArticle = {
  id: 'art1',
  topicId: 'p_topic',
  islandId: '',
  title: '整份大纲',
  content: '一'.repeat(1200),
  status: 'done',
  instruction: '',
  createdAt: 1,
  updatedAt: 2,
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
    findBookBySourceUrl: vi.fn().mockResolvedValue(null),
    importToBookshelf: vi.fn().mockResolvedValue([importOutcome()]),
    ensureInboxIsland: vi.fn().mockResolvedValue({ id: 'inbox1' }),
    submitChangePlan: vi.fn().mockResolvedValue(planResult()),
    writeArticle: vi.fn().mockResolvedValue({ status: 'done', scopeLabel: '整份大纲', chars: 1200 }),
    loadArticles: vi.fn().mockResolvedValue([article]),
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

describe('distill_to_canvas', () => {
  it('观点 + 摘录打包成一份变更计划，落到该主题画布的待整理区', async () => {
    const submitChangePlan = vi.fn().mockResolvedValue(planResult());
    const result = await executeMcpTool('distill_to_canvas', {
      topic_id: 't1',
      items: [{ statement: '苦难不是意义本身', excerpt: { text: '人是为活着本身而活着', source_book_id: 'b1' } }],
    }, deps({ submitChangePlan })) as {
      project_id: string; project_name: string; node_ids: string[]; material_count: number;
    };

    const { plan, sessionMessageIds } = submitChangePlan.mock.calls[0][0];
    expect(plan.topicId).toBe('p_topic');
    expect(plan.basedOnVersion).toBe(7); // 现读现填，不让外部抄一个可能过期的版本号
    expect(plan.sourceMessageIds).toEqual([]);
    expect(sessionMessageIds).toEqual([]);
    expect(plan.operations[0]).toMatchObject({
      op: 'create_claim', ref: 'mcp_c1', parentRef: 'inbox1', content: { text: '苦难不是意义本身' },
    });
    expect(plan.operations[1]).toMatchObject({
      op: 'append_material',
      parentRef: 'mcp_c1',
      content: { role: 'evidence', block: { type: 'quote', content: '人是为活着本身而活着', source: '活着' } },
    });
    expect(result).toMatchObject({
      project_id: 'p_topic', project_name: '活着研究', node_ids: ['new_cl1'], material_count: 1,
    });
  });

  it('计划被整批驳回 → 回错误而不是报成写好了', async () => {
    const submitChangePlan = vi.fn().mockResolvedValue(planResult({
      status: 'rejected',
      executed: [],
      rejected: [{ seq: null, op: null, code: 'version_conflict', message: '大纲版本已过期' }],
    }));
    await expect(executeMcpTool(
      'distill_to_canvas',
      { topic_id: 't1', items: [{ statement: '一句观点' }] },
      deps({ submitChangePlan }),
    )).rejects.toThrow('大纲版本已过期');
  });

  it('缺 items / 主题没有画布 → 报错且一个字节都不写', async () => {
    const submitChangePlan = vi.fn();
    const d = deps({ submitChangePlan });
    await expect(executeMcpTool('distill_to_canvas', { topic_id: 't1', items: [] }, d))
      .rejects.toThrow('缺少 items 参数');
    await expect(executeMcpTool('distill_to_canvas', { topic_id: 't1', items: [{ excerpt: { text: 'x' } }] }, d))
      .rejects.toThrow('缺少 items 参数');
    await expect(executeMcpTool('distill_to_canvas', { topic_id: 't9', items: [{ statement: '一句观点' }] }, d))
      .rejects.toThrow('还没有画布');
    expect(submitChangePlan).not.toHaveBeenCalled();
  });
});

describe('write_article', () => {
  it('生成成功 → 报文章节点 id、标题、字数与开头预览，不带全文', async () => {
    const writeArticle = vi.fn().mockResolvedValue({ status: 'done', scopeLabel: '整份大纲', chars: 1200 });
    const result = await executeMcpTool(
      'write_article',
      { topic_id: 't1', instructions: '口语化一点' },
      deps({ writeArticle }),
    ) as { article_id: string; title: string; chars: number; preview: string; project_name: string };

    expect(writeArticle).toHaveBeenCalledWith({ topicId: 'p_topic', instruction: '口语化一点' });
    expect(result).toMatchObject({ article_id: 'art1', title: '整份大纲', chars: 1200, project_name: '活着研究' });
    expect(result.preview.length).toBe(501); // 500 字 + 省略号
  });

  it('范围里没有观点 → 回 empty_scope 说明，不编一篇出来', async () => {
    const result = await executeMcpTool('write_article', { topic_id: 't1', island_id: 'is9' }, deps({
      writeArticle: vi.fn().mockResolvedValue({ status: 'empty_scope', scopeLabel: '所选章节', chars: 0 }),
    })) as { status: string; note: string };

    expect(result.status).toBe('empty_scope');
    expect(result.note).toContain('还没有观点');
  });

  it('缺 topic_id / 主题没有画布 → 报错且不发起生成', async () => {
    const writeArticle = vi.fn();
    const d = deps({ writeArticle });
    await expect(executeMcpTool('write_article', {}, d)).rejects.toThrow('缺少 topic_id 参数');
    await expect(executeMcpTool('write_article', { topic_id: 't9' }, d)).rejects.toThrow('还没有画布');
    expect(writeArticle).not.toHaveBeenCalled();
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

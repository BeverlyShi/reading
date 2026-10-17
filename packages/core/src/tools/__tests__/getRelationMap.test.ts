/**
 * get_relation_map：地图 tab 的两档（整库概览 / 邻域子图）。
 *
 * 覆盖：概览的各字段（按类型数节点、按种类数边、枢纽排序、冲突边人话）、
 * 邻域一跳与两跳、hops 超上限被拒、center 不命中给候选（分「没有这个东西」与「匹配到多个」）、
 * center 按资料短 ID 认、重名规则（不同类型带类型与短 ID 并可用 kind 限定、同类型列所属与关联并可用路径回传、
 * 无关联列修改时间与空白页）、topic 限范围、50 个节点的截断尾行、七种边的措辞与方向
 * （主题 → 原文改记「主题收录资料」）、
 * 精简 / 详细两档的差别，以及 app 没开时整件工具的拒绝文案。
 *
 * 图由前端的 relationMap.ts 建（边已按两端 id 排序合并，方向在 relations 里），
 * 这里照那个形状手搓夹具，断言的是**出参语义**。
 */

import { describe, it, expect } from 'vitest';

import { getRelationMap, withMaterialEdges } from '../getRelationMap.js';
import { McpToolError } from '../types.js';
import type {
  McpRelationKind,
  McpRelationMap,
  McpRelationMapEdge,
  McpRelationMapNode,
  McpToolDeps,
} from '../types.js';
import { deps, wikiPage } from './stubs.js';

const HARNESS = 'page:questions/Harness.md';
const SOURCE = 'page:sources/工具即提示词.md';
const CONCEPT = 'page:concepts/工具描述即提示词.md';
const LLM = 'page:concepts/增强型 LLM.md';
const ANTHROPIC = 'page:entities/Anthropic.md';
const OUTPUT = 'page:outputs/评测方法笔记.md';
const LONELY = 'page:concepts/孤岛.md';
const LONELY_WITH_BOOK = 'page:concepts/挂了原文的孤岛.md';
const INVEST = 'page:questions/投资.md';
const VALUE = 'page:concepts/价值投资.md';
const BOOK_TOOLS = 'book:bk0001aaaa';
const BOOK_AGENTS = 'book:bk0002bbbb';
const BOOK_INVEST = 'book:bk0005eeee';
const BOOK_GONE = 'book:bk0009zzzz';

function node(patch: Partial<McpRelationMapNode> & { id: string }): McpRelationMapNode {
  const isBook = patch.id.startsWith('book:');
  return {
    type: isBook ? 'book' : 'concept',
    title: (patch.id.split('/').pop() ?? patch.id).replace(/\.md$/i, ''),
    ...(isBook ? { bookId: patch.id.slice('book:'.length) } : {}),
    available: true,
    ...patch,
  };
}

/** 一条合并边：两端按 id 排序存（同 buildRelationMap），方向与种类在 relations 里 */
function edge(
  relations: Array<[string, string, McpRelationKind]>,
): McpRelationMapEdge {
  const [source, target] = [relations[0][0], relations[0][1]].sort();
  return {
    source,
    target,
    relations: relations.map(([from, to, kind]) => ({ source: from, target: to, kind })),
    conflict: relations.some(([, , kind]) => kind === 'conflict'),
  };
}

const graph: McpRelationMap = {
  nodes: [
    node({ id: HARNESS, type: 'question', title: 'Harness' }),
    node({ id: SOURCE, type: 'source', title: '工具即提示词' }),
    node({ id: CONCEPT, title: '工具描述即提示词' }),
    node({ id: LLM, title: '增强型 LLM' }),
    node({ id: ANTHROPIC, type: 'entity', title: 'Anthropic' }),
    node({ id: OUTPUT, type: 'output', title: '评测方法笔记' }),
    node({ id: LONELY, title: '孤岛' }),
    node({ id: LONELY_WITH_BOOK, title: '挂了原文的孤岛' }),
    node({ id: INVEST, type: 'question', title: '投资' }),
    node({ id: VALUE, title: '价值投资' }),
    node({ id: BOOK_TOOLS, title: 'Writing effective tools for agents' }),
    node({ id: BOOK_AGENTS, title: 'Building effective agents' }),
    node({ id: BOOK_INVEST, title: '价值投资实战' }),
    node({ id: BOOK_GONE, title: '原书已不可用（bk0009zzzz）', available: false }),
  ],
  edges: [
    edge([[HARNESS, OUTPUT, 'parent']]),
    edge([[CONCEPT, SOURCE, 'related']]),
    edge([[CONCEPT, LLM, 'depends']]),
    edge([[CONCEPT, ANTHROPIC, 'conflict']]),
    edge([[OUTPUT, CONCEPT, 'link']]),
    edge([[SOURCE, BOOK_TOOLS, 'book']]),
    edge([[CONCEPT, BOOK_TOOLS, 'book']]),
    edge([[ANTHROPIC, BOOK_TOOLS, 'book']]),
    edge([[HARNESS, BOOK_TOOLS, 'book']]),
    edge([[HARNESS, BOOK_AGENTS, 'book']]),
    edge([[LLM, BOOK_AGENTS, 'book']]),
    edge([[LONELY_WITH_BOOK, BOOK_GONE, 'book']]),
    edge([[VALUE, BOOK_INVEST, 'book']]),
    edge([[INVEST, BOOK_INVEST, 'book']]),
  ],
};

/** 主题限范围要读一遍 wiki 页面：Harness 名下两份资料，投资名下一份 */
const pages = [
  wikiPage({
    rel: 'questions/Harness.md',
    type: 'question',
    materialBookIds: ['bk0001aaaa', 'bk0002bbbb'],
  }),
  wikiPage({ rel: 'questions/投资.md', type: 'question', materialBookIds: ['bk0005eeee'] }),
  wikiPage({ rel: 'sources/工具即提示词.md', type: 'source', bookId: 'bk0001aaaa' }),
  wikiPage({ rel: 'concepts/工具描述即提示词.md', bookIds: ['bk0001aaaa'], topicNames: ['Harness'] }),
  wikiPage({ rel: 'concepts/增强型 LLM.md', bookIds: ['bk0002bbbb'], topicNames: ['Harness'] }),
  wikiPage({ rel: 'entities/Anthropic.md', type: 'entity', bookIds: ['bk0001aaaa'], topicNames: ['Harness'] }),
  wikiPage({ rel: 'outputs/评测方法笔记.md', type: 'output', topicNames: ['Harness'] }),
  wikiPage({ rel: 'concepts/孤岛.md' }),
  wikiPage({ rel: 'concepts/挂了原文的孤岛.md', bookIds: ['bk0009zzzz'] }),
  wikiPage({ rel: 'concepts/价值投资.md', bookIds: ['bk0005eeee'], topicNames: ['投资'] }),
];

const mapDeps = (patch: Partial<McpToolDeps> = {}) => deps({
  getRelationMap: async () => graph,
  listWikiPages: async () => pages,
  ...patch,
});

interface NodeView {
  title: string;
  type: string;
  book_id?: string;
  path?: string;
  available?: boolean;
  hops?: number;
  edges?: number;
}

interface Overview {
  scope?: string;
  topic?: string;
  nodes: { total: number; by_type: Array<{ type: string; count: number }> };
  edges: { total: number; by_kind: Array<{ kind: string; count: number }> };
  hubs: NodeView[];
  conflicts: { count: number; edges: string[] };
  note: string;
}

interface Neighborhood {
  center: NodeView;
  hops: number;
  topic?: string;
  node_count: number;
  nodes: NodeView[];
  edges: Array<{ kind: string; count: number; relations: string[] }>;
  truncated?: string;
  note: string;
}

const overview = async (args: Record<string, unknown> = {}, toolDeps = mapDeps()) =>
  await getRelationMap({ action: 'overview', ...args }, toolDeps) as Overview;
const around = async (args: Record<string, unknown>, toolDeps = mapDeps()) =>
  await getRelationMap({ action: 'neighborhood', ...args }, toolDeps) as Neighborhood;

describe('action 必传与无关参数', () => {
  it('缺 action 或写错：报错并列出两个 action 与各自要传什么，不猜', async () => {
    await expect(getRelationMap({ center: 'Harness' }, mapDeps()))
      .rejects.toThrow(/get_relation_map 缺少 action 参数（必传）[\s\S]*overview（整库概览，topic 可选）[\s\S]*neighborhood（邻域子图，必传 center/);
    await expect(getRelationMap({ action: 'map' }, mapDeps())).rejects.toThrow(/action「map」认不出来/);
    await expect(getRelationMap({ action: 'neighborhood' }, mapDeps())).rejects.toThrow(/action=neighborhood 要传 center/);
  });

  it('overview 用不上 center / hops：照常给概览，返回里注明忽略了谁（hops 超限也不再拒）', async () => {
    const result = await overview({ center: 'Harness', hops: 3 }) as Overview & { ignored: string };
    expect(result.scope).toBe('整库');
    expect(result.ignored).toBe('action=overview 用不上这些参数，这次忽略了：center、hops。');
  });
});

describe('第 1 档 · 整库概览', () => {
  it('不传参给节点数按类型、边数按种类，不返回全量边表', async () => {
    const result = await overview();
    expect(result.scope).toBe('整库');
    expect(result.nodes.total).toBe(14);
    expect(result.nodes.by_type).toContainEqual({ type: '概念', count: 5 });
    expect(result.nodes.by_type).toContainEqual({ type: '原文', count: 4 });
    expect(result.nodes.by_type).toContainEqual({ type: '主题', count: 2 });
    expect(result.edges.total).toBe(14);
    expect(result.edges.by_kind).toEqual([
      { kind: '父子', count: 1 },
      { kind: '相关', count: 1 },
      { kind: '依赖', count: 1 },
      { kind: '冲突', count: 1 },
      { kind: '正文链接', count: 1 },
      { kind: '页面挂原文', count: 6 },
      { kind: '主题收录资料', count: 3 },
    ]);
    expect(result).not.toHaveProperty('relations');
    expect(result).not.toHaveProperty('unconnected_pages');
  });

  it('枢纽按边数从多到少排，最多十个，没有边的不进榜', async () => {
    const result = await overview();
    expect(result.hubs.length).toBeLessThanOrEqual(10);
    expect(result.hubs[0]).toMatchObject({ title: '工具描述即提示词', type: '概念', edges: 5 });
    expect(result.hubs[1]).toMatchObject({ title: 'Writing effective tools for agents', edges: 4 });
    expect(result.hubs.map(hub => hub.title)).not.toContain('孤岛');
  });

  it('冲突边用人话列出来，方向照声明方', async () => {
    const result = await overview();
    expect(result.conflicts.count).toBe(1);
    expect(result.conflicts.edges).toEqual(['「工具描述即提示词」将「Anthropic」标记为冲突']);
  });

  it('尾句把下一步写清楚：看邻域传 center、改关系去 edit_page', async () => {
    const result = await overview();
    expect(result.note).toMatch(/center/);
    expect(result.note).toMatch(/edit_page/);
  });
});

describe('第 2 档 · 邻域子图', () => {
  it('默认一跳：只给直接相邻的节点与边，每个节点带跳数', async () => {
    const result = await around({ center: '工具描述即提示词' });
    expect(result.hops).toBe(1);
    expect(result.center).toMatchObject({ title: '工具描述即提示词', type: '概念' });
    expect(result.nodes.map(item => item.title).sort()).toEqual([
      'Anthropic', 'Writing effective tools for agents', '增强型 LLM',
      '工具即提示词', '工具描述即提示词', '评测方法笔记',
    ].sort());
    expect(result.nodes.find(item => item.title === '工具描述即提示词')?.hops).toBe(0);
    expect(result.nodes.find(item => item.title === 'Anthropic')?.hops).toBe(1);
    expect(result.nodes.map(item => item.title)).not.toContain('Harness');
  });

  it('两跳把「相关的相关」也带进来', async () => {
    const result = await around({ center: '工具描述即提示词', hops: 2 });
    expect(result.hops).toBe(2);
    expect(result.nodes.map(item => item.title)).toContain('Harness');
    expect(result.nodes.find(item => item.title === 'Harness')?.hops).toBe(2);
    expect(result.nodes.map(item => item.title)).toContain('Building effective agents');
    expect(result.nodes.map(item => item.title)).not.toContain('孤岛');
  });

  it('原文节点带短 ID，模型照它接着调 browse_topics', async () => {
    const result = await around({ center: '工具描述即提示词' });
    expect(result.nodes.find(item => item.title === 'Writing effective tools for agents')?.book_id)
      .toBe('b_bk0001');
  });

  it('center 也认资料短 ID', async () => {
    const result = await around({ center: 'b_bk0002' });
    expect(result.center).toMatchObject({ title: 'Building effective agents', type: '原文' });
  });

  it('边按种类分组，七种措辞与方向：前六种照 app 里的图例，主题 → 原文说成收录', async () => {
    const result = await around({ center: '工具描述即提示词', hops: 2 });
    const lines = result.edges.flatMap(group => group.relations);
    expect(result.edges.map(group => group.kind))
      .toEqual(['父子', '相关', '依赖', '冲突', '正文链接', '页面挂原文', '主题收录资料']);
    expect(lines).toContain('「Harness」主题收录了「Writing effective tools for agents」');
    expect(lines).not.toContain('「Harness」的原文书籍是「Writing effective tools for agents」');
    expect(lines).toContain('「Harness」是「评测方法笔记」的父级');
    expect(lines).toContain('「工具描述即提示词」将「工具即提示词」标记为相关');
    expect(lines).toContain('「工具描述即提示词」依赖「增强型 LLM」');
    expect(lines).toContain('「工具描述即提示词」将「Anthropic」标记为冲突');
    expect(lines).toContain('「评测方法笔记」在正文中链接「工具描述即提示词」');
    expect(lines).toContain('「工具即提示词」的原文书籍是「Writing effective tools for agents」');
  });

  it('尾句说清工具不做归纳，梳理成文是模型自己的事', async () => {
    const result = await around({ center: 'Harness' });
    expect(result.note).toMatch(/不做归纳/);
  });

  it('hops 超过 2 直接拒绝并说明上限，不悄悄夹回去', async () => {
    await expect(getRelationMap({ action: 'neighborhood', center: 'Harness', hops: 3 }, mapDeps()))
      .rejects.toThrow(/hops 最多 2/);
    await expect(getRelationMap({ action: 'neighborhood', center: 'Harness', hops: 3 }, mapDeps()))
      .rejects.toThrow(McpToolError);
  });

  it('center 不命中：没有这个东西就给相近的候选', async () => {
    await expect(getRelationMap({ action: 'neighborhood', center: '增强型 LLN' }, mapDeps()))
      .rejects.toThrow(/没有叫「增强型 LLN」的页面或资料，相近的有：增强型 LLM/);
  });

  it('center 匹配到多个：把选择权交回用户，不替他挑一个', async () => {
    await expect(getRelationMap({ action: 'neighborhood', center: '工具' }, mapDeps()))
      .rejects.toThrow(/匹配到多个页面或资料/);
  });

  it('center 同名不同类型：候选带类型（原文再带短 ID），传 kind 限定后直接命中', async () => {
    const twins: McpRelationMap = {
      nodes: [
        node({ id: 'book:bk634eb7aa', title: 'The Busy Brain Cure' }),
        node({ id: 'page:sources/The Busy Brain Cure.md', type: 'source', title: 'The Busy Brain Cure' }),
      ],
      edges: [edge([['page:sources/The Busy Brain Cure.md', 'book:bk634eb7aa', 'book']])],
    };
    const twinDeps = mapDeps({ getRelationMap: async () => twins });
    const failure = await getRelationMap({ action: 'neighborhood', center: 'The Busy Brain Cure' }, twinDeps)
      .catch(error => error as Error) as Error;
    expect(failure.message).toContain('The Busy Brain Cure（原文 b_bk634e）');
    expect(failure.message).toContain('The Busy Brain Cure（总结）');
    expect(failure.message).toMatch(/kind/);

    const page = await around({ center: 'The Busy Brain Cure', kind: '总结页' }, twinDeps);
    expect(page.center).toMatchObject({ title: 'The Busy Brain Cure', type: '总结' });
    const book = await around({ center: 'The Busy Brain Cure', kind: '原文' }, twinDeps);
    expect(book.center).toMatchObject({ title: 'The Busy Brain Cure', type: '原文', book_id: 'b_bk634e' });
  });

  it('center 同名同类型：每个候选列所属与关联页面、带路径，路径原样传回就能定位', async () => {
    const twins: McpRelationMap = {
      nodes: [
        ...graph.nodes,
        node({ id: 'page:outputs/未命名文档.md', type: 'output', title: '未命名文档' }),
        node({ id: 'page:outputs/未命名 2.md', type: 'output', title: '未命名 2' }),
      ],
      edges: [
        ...graph.edges,
        edge([['page:outputs/未命名文档.md', CONCEPT, 'link']]),
        edge([['page:outputs/未命名文档.md', LLM, 'related']]),
        edge([['page:outputs/未命名文档.md', ANTHROPIC, 'related']]),
        edge([['page:outputs/未命名文档.md', SOURCE, 'related']]),
      ],
    };
    const twinDeps = mapDeps({
      getRelationMap: async () => twins,
      listWikiPages: async () => [
        ...pages,
        wikiPage({ rel: 'outputs/未命名文档.md', type: 'output', topicNames: ['Harness'] }),
        wikiPage({ rel: 'outputs/未命名 2.md', type: 'output', topicNames: ['投资'] }),
      ],
      readWikiPage: async () => '---\ntype: output\n---\n',
    });
    const failure = await getRelationMap({ action: 'neighborhood', center: '未命名' }, twinDeps)
      .catch(error => error as Error) as Error;
    expect(failure).toBeInstanceOf(McpToolError);
    expect(failure.message).toContain('「未命名」匹配到 2 篇总结，请让用户选');
    expect(failure.message).toContain(
      '① 未命名文档 · 属于 Harness 主题 · 关联了《工具描述即提示词》《增强型 LLM》《Anthropic》 等 4 个 · 路径 outputs/未命名文档.md',
    );
    expect(failure.message).toContain('② 未命名 2 · 属于 投资 主题 · 没有关联页面 · 空白页 · 路径 outputs/未命名 2.md');
    expect(failure.message).toMatch(/原样填回 center；路径只用于回传，不必念给用户/);

    const picked = await around({ center: 'outputs/未命名 2.md' }, twinDeps);
    expect(picked.center).toMatchObject({ title: '未命名 2', type: '总结' });
  });

  it('同名同类型且没有关联：列最后修改时间与正文第一句', async () => {
    const edited = new Date(2026, 8, 21, 17, 12).getTime();
    const twins: McpRelationMap = {
      nodes: [
        node({ id: 'page:concepts/草稿甲.md', title: '草稿甲' }),
        node({ id: 'page:concepts/草稿乙.md', title: '草稿乙' }),
      ],
      edges: [],
    };
    const failure = await getRelationMap({ action: 'neighborhood', center: '草稿' }, mapDeps({
      getRelationMap: async () => twins,
      listWikiPages: async () => [
        wikiPage({ rel: 'concepts/草稿甲.md', updatedAt: edited }),
        wikiPage({ rel: 'concepts/草稿乙.md' }),
      ],
      readWikiPage: async rel => (rel === 'concepts/草稿甲.md'
        ? '---\ntype: concept\n---\n\n# 标题\n\n先看 [[Harness]] 怎么拆任务。后面还有一句。 ^abcd12\n'
        : ''),
    })).catch(error => error as Error) as Error;
    expect(failure.message).toContain(
      '① 草稿甲 · 不属于任何主题 · 没有关联页面 · 2026-09-21 17:12 修改 · 「先看 Harness 怎么拆任务。」 · 路径 concepts/草稿甲.md',
    );
    expect(failure.message).toContain('② 草稿乙 · 不属于任何主题 · 没有关联页面 · 空白页 · 路径 concepts/草稿乙.md');
  });

  it('kind 不在枚举里直接拒绝', async () => {
    await expect(getRelationMap({ action: 'neighborhood', center: 'Harness', kind: '书' }, mapDeps()))
      .rejects.toThrow(/kind「书」认不出来/);
  });

  it('超过 50 个节点只留边最多的那些，尾行说还有多少、怎么缩小范围', async () => {
    const hub = 'page:concepts/枢纽.md';
    const leaves = Array.from({ length: 60 }, (_, at) => `page:concepts/叶子${at}.md`);
    const big: McpRelationMap = {
      nodes: [node({ id: hub, title: '枢纽' }), ...leaves.map(id => node({ id }))],
      edges: leaves.map(id => edge([[hub, id, 'related']])),
    };
    const result = await around({ center: '枢纽' }, mapDeps({ getRelationMap: async () => big }));
    expect(result.node_count).toBe(61);
    expect(result.nodes).toHaveLength(50);
    expect(result.nodes[0].title).toBe('枢纽');
    expect(result.truncated).toMatch(/还有 11 条/);
    expect(result.truncated).toMatch(/减 hops 或加 topic/);
  });
});

describe('topic 限范围', () => {
  it('概览只数这个主题里的东西：别的主题的资料与页面都不算', async () => {
    const result = await overview({ topic: 'Harness' });
    expect(result.topic).toBe('Harness');
    expect(result.nodes.total).toBe(8);
    expect(result.hubs.map(hub => hub.title)).not.toContain('价值投资');
    expect(result.hubs.map(hub => hub.title)).not.toContain('价值投资实战');
  });

  it('邻域也吃 topic：范围外的邻居不会被带出来', async () => {
    const outside = await around({ center: '价值投资' });
    expect(outside.nodes.map(item => item.title)).toContain('价值投资实战');
    await expect(getRelationMap({ action: 'neighborhood', center: '价值投资', topic: 'Harness' }, mapDeps()))
      .rejects.toThrow(/没有叫「价值投资」的页面或资料/);
  });

  it('主题名不命中给候选，不乱选一个', async () => {
    await expect(getRelationMap({ action: 'overview', topic: 'Harnes5' }, mapDeps()))
      .rejects.toThrow(/没有叫「Harnes5」的主题，相近的有：Harness/);
  });
});

describe('两档格式', () => {
  it('精简档只给标题与类型，不带路径与可用性说明', async () => {
    const result = await around({ center: '挂了原文的孤岛' });
    expect(result.center).toEqual({ title: '挂了原文的孤岛', type: '概念' });
    const gone = result.nodes.find(item => item.type === '原文');
    expect(gone).not.toHaveProperty('available');
    expect(gone).not.toHaveProperty('path');
  });

  it('详细档补页面路径，并注明哪份原文已经不在书库里', async () => {
    const result = await around({ center: '挂了原文的孤岛', format: 'detailed' });
    expect(result.center.path).toBe('concepts/挂了原文的孤岛.md');
    expect(result.nodes.find(item => item.type === '原文')).toMatchObject({
      available: false,
      note: '这份原文已不在书库里，关系仍保留',
    });
  });
});

describe('app 没开', () => {
  it('整件拒绝并让用户打开 app，不给半张图', async () => {
    await expect(getRelationMap({ action: 'overview' }, deps())).rejects.toThrow(/需要 Reading app 在运行/);
    await expect(getRelationMap({ action: 'overview' }, deps())).rejects.toThrow(McpToolError);
  });

  it('限范围要读 wiki 页面，读不到同样如实说', async () => {
    const half = deps({ getRelationMap: async () => graph });
    await expect(getRelationMap({ action: 'overview', topic: 'Harness' }, half)).rejects.toThrow(/需要 Reading app 在运行/);
  });
});

describe('withMaterialEdges · 单一归属', () => {
  it('只有主题页头 book_ids（book 边）算收录；主题正文的 [[book:]] 只是引用，照旧是正文链接', () => {
    const map: McpRelationMap = {
      nodes: [node({ id: HARNESS, type: 'question' }), node({ id: BOOK_TOOLS }), node({ id: BOOK_AGENTS })],
      edges: [edge([[HARNESS, BOOK_TOOLS, 'book']]), edge([[HARNESS, BOOK_AGENTS, 'link']])],
    };
    const kinds = withMaterialEdges(map).edges.flatMap(item => item.relations.map(relation => relation.kind));
    expect(kinds.sort()).toEqual(['link', 'material']);
  });
});

describe('英文界面', () => {
  const english = (patch: Partial<McpToolDeps> = {}) => mapDeps({ uiLanguage: async () => 'en', ...patch });

  it('概览的类型、边种类、冲突人话与 note 都是英文', async () => {
    const result = await overview({}, english());
    expect(result.scope).toBe('whole wiki');
    expect(result.nodes.by_type).toContainEqual({ type: 'Concept', count: 5 });
    expect(result.nodes.by_type).toContainEqual({ type: 'Source', count: 4 });
    expect(result.edges.by_kind.map(row => row.kind)).toEqual([
      'Parent / child', 'Related', 'Depends on', 'Conflict', 'Body link', 'Page attached to source', 'Source filed in topic',
    ]);
    expect(result.conflicts.edges).toEqual(['"工具描述即提示词" marks "Anthropic" as conflicting']);
    expect(result.note).toMatch(/^This mode does not return the full edge list/);
  });

  it('kind 认英文写法（Source = 原文），候选与邻域说法是英文', async () => {
    const twins: McpRelationMap = {
      nodes: [
        node({ id: 'book:bk634eb7aa', title: 'The Busy Brain Cure' }),
        node({ id: 'page:sources/The Busy Brain Cure.md', type: 'source', title: 'The Busy Brain Cure' }),
      ],
      edges: [edge([['page:sources/The Busy Brain Cure.md', 'book:bk634eb7aa', 'book']])],
    };
    const twinDeps = english({ getRelationMap: async () => twins });
    const failure = await getRelationMap({ action: 'neighborhood', center: 'The Busy Brain Cure' }, twinDeps)
      .catch(error => error as Error) as Error;
    expect(failure.message).toContain('The Busy Brain Cure (Source b_bk634e)');
    expect(failure.message).toContain('The Busy Brain Cure (Summary)');

    const book = await around({ center: 'The Busy Brain Cure', kind: 'Source' }, twinDeps);
    expect(book.center).toMatchObject({ type: 'Source', book_id: 'b_bk634e' });
    const page = await around({ center: 'The Busy Brain Cure', kind: 'summary' }, twinDeps);
    expect(page.center).toMatchObject({ type: 'Summary' });
    expect(page.edges[0]).toEqual({
      kind: 'Page attached to source',
      count: 1,
      relations: ['"The Busy Brain Cure" is based on the source "The Busy Brain Cure"'],
    });
    expect(page.note).toMatch(/^This is the raw subgraph/);
  });

  it('报错是英文：hops 超限、kind 不认、主题不命中、app 没开', async () => {
    await expect(getRelationMap({ action: 'neighborhood', center: 'Harness', hops: 3 }, english())).rejects.toThrow(/^hops is at most 2/);
    await expect(getRelationMap({ action: 'neighborhood', center: 'Harness', kind: 'Note' }, english()))
      .rejects.toThrow('Unrecognized kind "Note". Options: Topic / Source / Summary / Concept / Entity / Excerpt.');
    await expect(getRelationMap({ action: 'overview', topic: 'Quantum' }, english())).rejects.toThrow(/^No topic named "Quantum"/);
    await expect(getRelationMap({ action: 'overview' }, deps({ uiLanguage: async () => 'en' })))
      .rejects.toThrow(/^The relation map needs the Reading app to be running/);
  });
});

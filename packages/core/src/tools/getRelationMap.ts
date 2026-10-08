/**
 * tools/getRelationMap.ts — get_relation_map 的工具语义层：地图 tab 的唯一读入口。
 *
 * 两档一件，靠传不传 center 区分：不传 = 整库概览（数一数、找枢纽、列冲突），
 * 传了 = 以它为中心的 N 跳邻域子图。**只看不改**——改关系是 edit_page 的 set_meta。
 *
 * 建图不在这里：节点（页面 + 原文）与边（父子 / 相关 / 依赖 / 冲突 / 正文链接 / 页面挂原文）
 * 由前端的 relationMap.ts 算好，经 deps.getRelationMap 交过来一张窄图。前端那张图把主题收录
 * 资料也记成「页面挂原文」或正文链接，取进来时改记成第七种「主题收录资料」（见 withMaterialEdges）。那是 **app 独有的能力**
 * （页面关系存在 wiki 文件里），缺席 = app 没开：整件直接拒绝并让用户打开 app，不做降级——
 * 没有页面就没有关系可言，半张图比没有更误导。
 *
 * 边的方向在 relations 里（合并边同时可能带好几条），出参一律翻成人话：前六种的措辞与 app 里
 * describeMapEdge 的六句一致，同一条关系在两处读到的说法是同一句。
 *
 * 纯函数，取数一律走 deps。
 */

import { asString } from './args.js';
import { PAGE_TYPE_LABEL, bookShortId, canonicalKind, pageBookIds, wikiBody } from './browseTopics.js';
import { formatArg } from './format.js';
import { matchByName, unmatchedMessage } from './fuzzy.js';
import { pickNamed, type CandidateFacts } from './pickNamed.js';
import { toPlainText } from './plainText.js';
import { truncateList } from './truncate.js';
import {
  McpToolError,
  type McpRelationKind,
  type McpRelationMap,
  type McpRelationMapNode,
  type McpRelationMapRelation,
  type McpToolDeps,
} from './types.js';

/** 邻域最多两跳：一跳是直接相关，两跳是相关的相关，三跳在小库里就等于整库 */
const MAX_HOPS = 2;
const DEFAULT_HOPS = 1;
/** 邻域单次最多几个节点（PRD：超了只留边最多的那些，尾行说怎么缩小范围） */
const NEIGHBOR_LIMIT = 50;
/** 概览里枢纽列前几个、冲突边列多少条 */
const HUB_LIMIT = 10;
const CONFLICT_LIMIT = 20;

/** app 没开时整件工具说的那句话（server.ts 的本地降级档也用它，两处不各写一遍） */
export const RELATION_MAP_APP_REQUIRED =
  '关系地图需要 Reading app 在运行（页面之间的关系存在 wiki 文件里，读它要走 app 内的 wiki 服务）。'
  + '请用户打开 Reading 后重试；资料库那一侧的信息用 browse_topics 照常查得到。';

/** 七种边 → 对外说法（前六种同 app 里图例那套词） */
const KIND_LABEL: Record<McpRelationKind, string> = {
  parent: '父子',
  related: '相关',
  depends: '依赖',
  conflict: '冲突',
  link: '正文链接',
  book: '页面挂原文',
  material: '主题收录资料',
};

/** 出参里边分组的固定顺序：结构性的排前面，正文链接与归属沉底 */
const KIND_ORDER: McpRelationKind[] = [
  'parent', 'related', 'depends', 'conflict', 'link', 'book', 'material',
];

// ── 小零件 ──────────────────────────────────────────────────────────────────

const PAGE_PREFIX = 'page:';

const nodeTypeLabel = (node: McpRelationMapNode) =>
  node.type === 'book' ? '原文' : PAGE_TYPE_LABEL[node.type];

/** 页面节点的 rel（详细档给 path，模型拿它接着调 browse_topics 读正文） */
const pageRel = (node: McpRelationMapNode) =>
  node.id.startsWith(PAGE_PREFIX) ? node.id.slice(PAGE_PREFIX.length) : undefined;

/**
 * 一个节点的清单视图。原文一律带短 ID（PRD：节点列表带类型和短 ID）；
 * 详细档再加页面路径与「原文已不在书库」那句——精简档不带这些说明。
 */
function nodeView(node: McpRelationMapNode, detailed: boolean): Record<string, unknown> {
  const rel = pageRel(node);
  return {
    title: node.title,
    type: nodeTypeLabel(node),
    ...(node.bookId ? { book_id: bookShortId(node.bookId) } : {}),
    ...(detailed && rel ? { path: rel } : {}),
    ...(detailed && !node.available
      ? { available: false, note: '这份原文已不在书库里，关系仍保留' }
      : {}),
  };
}

/**
 * 一条关系的人话。**前六句措辞照抄 app 的 describeMapEdge**：同一条关系在地图界面与工具里
 * 读到的是同一句，方向也是同一个（父子从父指向子，页面挂原文从页面指向原文，
 * 正文链接从引用方指向被引用方）。主题收录资料是工具这边单拆出来的，从主题指向原文。
 */
export function describeRelation(
  relation: McpRelationMapRelation,
  titles: Map<string, string>,
): string {
  const source = `「${titles.get(relation.source) ?? relation.source}」`;
  const target = `「${titles.get(relation.target) ?? relation.target}」`;
  switch (relation.kind) {
    case 'parent': return `${source}是${target}的父级`;
    case 'related': return `${source}将${target}标记为相关`;
    case 'depends': return `${source}依赖${target}`;
    case 'conflict': return `${source}将${target}标记为冲突`;
    case 'link': return `${source}在正文中链接${target}`;
    case 'book': return `${source}的原文书籍是${target}`;
    case 'material': return `${source}主题收录了${target}`;
  }
}

/** 节点 id → 标题，出参里所有人话都靠它 */
const titleIndex = (graph: McpRelationMap) =>
  new Map(graph.nodes.map(node => [node.id, node.title]));

/** 每个节点连了几条边（枢纽排序与邻域截断的尺子，合并边算一条） */
function degrees(graph: McpRelationMap): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (id: string) => counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const edge of graph.edges) {
    if (edge.source === edge.target) continue;
    bump(edge.source);
    bump(edge.target);
  }
  return counts;
}

/** 只留 keep 里的节点，两端都在里面的边才留（限范围与邻域截断共用） */
function subgraph(graph: McpRelationMap, keep: ReadonlySet<string>): McpRelationMap {
  return {
    nodes: graph.nodes.filter(node => keep.has(node.id)),
    edges: graph.edges.filter(edge => keep.has(edge.source) && keep.has(edge.target)),
  };
}

/**
 * 主题 → 原文的边改记成「主题收录资料」。前端的图把主题页头 book_ids 记成「页面挂原文」、
 * 正文 `[[book:]]` 记成正文链接，可那两种都是主题的收录关系（即 materialBookIds），
 * 说成「X 的原文书籍是 Y」会把主题当成页面。两种同时存在时合成一条。
 */
export function withMaterialEdges(graph: McpRelationMap): McpRelationMap {
  const typeOf = new Map(graph.nodes.map(node => [node.id, node.type]));
  const isMaterial = (relation: McpRelationMapRelation) =>
    (relation.kind === 'book' || relation.kind === 'link')
    && typeOf.get(relation.source) === 'question'
    && typeOf.get(relation.target) === 'book';
  return {
    nodes: graph.nodes,
    edges: graph.edges.map(edge => {
      if (!edge.relations.some(isMaterial)) return edge;
      const relations: McpRelationMapRelation[] = [];
      for (const relation of edge.relations) {
        const next = isMaterial(relation) ? { ...relation, kind: 'material' as const } : relation;
        const seen = relations.some(item =>
          item.source === next.source && item.target === next.target && item.kind === next.kind);
        if (!seen) relations.push(next);
      }
      return { ...edge, relations };
    }),
  };
}

// ── 取数与限范围 ────────────────────────────────────────────────────────────

async function loadGraph(deps: McpToolDeps): Promise<McpRelationMap> {
  if (!deps.getRelationMap) throw new McpToolError(RELATION_MAP_APP_REQUIRED);
  return withMaterialEdges(await deps.getRelationMap());
}

/**
 * topic 限范围：只留该主题的原文（materialBookIds）、挂在这些原文上的页面、
 * 归属于它的主题页，以及主题文件本身，边只留两端都在范围内的——这个主题自己的「主题收录资料」
 * 边因此全留，别的主题收录同一份原文的那几条随别的主题文件一起出范围。
 * 主题按主题文件（question 页）模糊匹配，不命中给候选不乱选。
 */
async function scopeToTopic(
  graph: McpRelationMap,
  name: string,
  deps: McpToolDeps,
): Promise<{ graph: McpRelationMap; topic: string }> {
  if (!deps.listWikiPages) throw new McpToolError(RELATION_MAP_APP_REQUIRED);
  const pages = await deps.listWikiPages();
  const questions = pages.filter(page => page.type === 'question');
  const match = matchByName(name, questions, page => page.title);
  if (!match.hit) throw new McpToolError(unmatchedMessage('主题', name, match, page => page.title));

  const question = match.hit;
  const bookIds = new Set(question.materialBookIds ?? []);
  const keep = new Set<string>([
    `${PAGE_PREFIX}${question.rel}`,
    ...[...bookIds].map(id => `book:${id}`),
  ]);
  for (const page of pages) {
    if (page.type === 'question') continue;
    const mine = page.type === 'output'
      ? (page.topicNames ?? []).includes(question.title)
      : pageBookIds(page).some(id => bookIds.has(id));
    if (mine) keep.add(`${PAGE_PREFIX}${page.rel}`);
  }
  return { graph: subgraph(graph, keep), topic: question.title };
}

// ── 第 1 档：整库概览 ───────────────────────────────────────────────────────

/** 按出现次数从多到少数一数，空的种类不列 */
function tally(entries: readonly string[], key: string): Array<Record<string, unknown>> {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ [key]: name, count }));
}

function overview(graph: McpRelationMap, topic: string, detailed: boolean): unknown {
  const titles = titleIndex(graph);
  const degree = degrees(graph);

  const relations = graph.edges.flatMap(edge => edge.relations);
  const byKind = KIND_ORDER
    .map(kind => ({ kind: KIND_LABEL[kind], count: relations.filter(item => item.kind === kind).length }))
    .filter(row => row.count > 0);

  const hubs = [...graph.nodes]
    .filter(node => (degree.get(node.id) ?? 0) > 0)
    .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
    .slice(0, HUB_LIMIT);
  const conflicts = truncateList(
    graph.edges.filter(edge => edge.conflict),
    CONFLICT_LIMIT,
    '先看这些，要全部就加 topic 分主题看',
  );

  return {
    ...(topic ? { topic } : { scope: '整库' }),
    nodes: {
      total: graph.nodes.length,
      by_type: tally(graph.nodes.map(nodeTypeLabel), 'type'),
    },
    edges: {
      total: graph.edges.length,
      by_kind: byKind,
    },
    hubs: hubs.map(node => ({ ...nodeView(node, detailed), edges: degree.get(node.id) ?? 0 })),
    conflicts: {
      count: conflicts.total,
      edges: conflicts.items.flatMap(edge => edge.relations
        .filter(relation => relation.kind === 'conflict')
        .map(relation => describeRelation(relation, titles))),
      ...(conflicts.note ? { truncated: conflicts.note } : {}),
    },
    note: '这一档不返回全量边表。要看某个东西周围有什么，把它的标题传给 center；'
      + '只想看一个主题里的关系就传 topic。改关系用 edit_page 的 set_meta，本工具只看不改。',
  };
}

// ── 第 2 档：邻域子图 ───────────────────────────────────────────────────────

/** hops 归一：默认 1，超过上限**拒绝**而不是夹回去——夹回去模型不知道自己要少了 */
export function hopsArg(raw: unknown): number {
  const text = typeof raw === 'number' ? raw : asString(raw).trim();
  const value = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(value)) return DEFAULT_HOPS;
  const hops = Math.floor(value);
  if (hops > MAX_HOPS) {
    throw new McpToolError(
      `hops 最多 ${MAX_HOPS}（一跳是直接相关，两跳是相关的相关）：再往外在小库里等于整库、`
      + `在大库里会撑爆上下文。改传 hops=${MAX_HOPS}，或者加 topic 把范围限定在一个主题里。`,
    );
  }
  return Math.max(1, hops);
}

/** kind 入参：同 browse_topics 那套中文类型，限定 center 是哪一类 */
const CENTER_KINDS = ['主题', '原文', '总结页', '概念', '实体', '摘录', '主题总结'];

export function centerKindArg(raw: unknown): string {
  const text = canonicalKind(asString(raw).trim());
  if (text && !CENTER_KINDS.includes(text)) {
    throw new McpToolError(`kind「${text}」认不出来。可选：${CENTER_KINDS.join(' / ')}。`);
  }
  return text;
}

/** 页面之间的五种关系（不含归属）：重名候选里「关联的其他页面」只数这些 */
const PAGE_KINDS = new Set<McpRelationKind>(['parent', 'related', 'depends', 'conflict', 'link']);

/**
 * 同名同类型时一个候选的事实，从图上读：页面的关联 = 五种页面关系的邻居，所属 = 挂的原文
 * （主题页说归属的主题）；原文的关联 = 挂在它上面的页面，所属 = 收录它的主题。
 * 修改时间与正文另取（页面走 wiki 索引与 readWikiPage，原文走书库的导入时间与原文正文）。
 */
async function centerFacts(
  node: McpRelationMapNode,
  graph: McpRelationMap,
  deps: McpToolDeps,
): Promise<CandidateFacts> {
  const nodes = new Map(graph.nodes.map(item => [item.id, item]));
  const neighbors = (kinds: ReadonlySet<McpRelationKind>, type?: (other: McpRelationMapNode) => boolean) => {
    const titles: string[] = [];
    for (const edge of graph.edges) {
      if (edge.source === edge.target || (edge.source !== node.id && edge.target !== node.id)) continue;
      if (!edge.relations.some(relation => kinds.has(relation.kind))) continue;
      const other = nodes.get(edge.source === node.id ? edge.target : edge.source);
      if (other && (!type || type(other)) && !titles.includes(other.title)) titles.push(other.title);
    }
    return titles;
  };
  const isBook = (other: McpRelationMapNode) => other.type === 'book';

  if (node.type === 'book') {
    const topics = neighbors(new Set(['material']));
    const book = node.bookId ? (await deps.listBooks()).find(item => item.id === node.bookId) : undefined;
    const text = node.bookId ? toPlainText(await deps.getBookRawText(node.bookId).catch(() => '')) : '';
    return {
      ...(topics.length ? { owner: `属于 ${topics.join('、')} 主题` } : {}),
      related: neighbors(new Set(['book']), other => !isBook(other)),
      updatedAt: book?.createdAt,
      timeVerb: '导入',
      body: text,
    };
  }

  const rel = pageRel(node) ?? '';
  const page = (await deps.listWikiPages?.())?.find(item => item.rel === rel);
  let owner: string | undefined;
  if (node.type === 'output') {
    owner = page?.topicNames?.length ? `属于 ${page.topicNames.join('、')} 主题` : '不属于任何主题';
  } else if (node.type !== 'question') {
    const books = neighbors(new Set(['book']), isBook);
    owner = books.length ? `挂在${books.map(title => `《${title}》`).join('')}上` : '没挂原文';
  }
  const raw = deps.readWikiPage ? await deps.readWikiPage(rel).catch(() => undefined) : undefined;
  return {
    owner,
    related: neighbors(PAGE_KINDS, other => !isBook(other)),
    updatedAt: page?.updatedAt,
    body: raw === undefined ? undefined : wikiBody(raw),
  };
}

/**
 * center 入参 → 图上那个节点：先按资料短 ID / 完整 id 的前缀认，再走三件工具共用的定位规则
 * （pickNamed）：认页面路径与短 ID、按 kind 限类型、按标题模糊匹配，重名时说清楚怎么选。
 */
async function pickCenter(
  ref: string,
  kind: string,
  graph: McpRelationMap,
  deps: McpToolDeps,
): Promise<McpRelationMapNode> {
  const needle = ref.trim().replace(/^b_/i, '').toLowerCase();
  if (/^[a-z0-9-]{4,}$/i.test(needle)) {
    const byId = graph.nodes.filter(node => node.bookId?.toLowerCase().startsWith(needle));
    if (byId.length === 1) return byId[0];
    if (byId.length > 1) {
      throw new McpToolError(
        `短 ID「${ref}」匹配到多份资料：`
        + `${byId.map(node => `${bookShortId(node.bookId!)}（${node.title}）`).join('、')}。`
        + '照清单里的完整短 ID 再传一次。',
      );
    }
  }
  return pickNamed(ref, graph.nodes, {
    noun: '页面或资料',
    param: 'center',
    kind: kind ? { value: kind, matches: node => nodeTypeLabel(node) === kind } : undefined,
    title: node => node.title,
    typeLabel: nodeTypeLabel,
    handle: node => (node.bookId ? bookShortId(node.bookId) : pageRel(node) ?? node.id),
    handleName: node => (node.bookId ? '短 ID' : '路径'),
    tag: node => (node.bookId ? bookShortId(node.bookId) : undefined),
    facts: node => centerFacts(node, graph, deps),
  });
}

/** 从中心 BFS 取 hops 跳以内的节点，顺带记下每个节点离中心几跳 */
function walk(graph: McpRelationMap, center: string, hops: number): Map<string, number> {
  const seen = new Map<string, number>([[center, 0]]);
  let frontier = [center];
  for (let step = 1; step <= hops; step += 1) {
    const next: string[] = [];
    for (const edge of graph.edges) {
      if (edge.source === edge.target) continue;
      for (const [from, to] of [[edge.source, edge.target], [edge.target, edge.source]]) {
        if (!frontier.includes(from) || seen.has(to)) continue;
        seen.set(to, step);
        next.push(to);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  return seen;
}

async function neighborhood(
  graph: McpRelationMap,
  ref: string,
  kind: string,
  hops: number,
  topic: string,
  detailed: boolean,
  deps: McpToolDeps,
): Promise<unknown> {
  const center = await pickCenter(ref, kind, graph, deps);
  const reached = walk(graph, center.id, hops);
  const degree = degrees(graph);

  // 截断按边多少留：中心永远排第一个，不会被自己的邻居挤掉
  const ranked = graph.nodes
    .filter(node => reached.has(node.id) && node.id !== center.id)
    .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));
  const kept = truncateList(
    [center, ...ranked],
    NEIGHBOR_LIMIT,
    '减 hops 或加 topic 缩小范围',
  );
  const keepIds = new Set(kept.items.map(node => node.id));
  const sub = subgraph(graph, keepIds);
  const titles = titleIndex(sub);

  const edges = KIND_ORDER
    .map(kind => {
      const lines = sub.edges.flatMap(edge => edge.relations
        .filter(relation => relation.kind === kind)
        .map(relation => describeRelation(relation, titles)));
      return { kind: KIND_LABEL[kind], count: lines.length, relations: lines };
    })
    .filter(group => group.count > 0);

  return {
    center: nodeView(center, detailed),
    hops,
    ...(topic ? { topic } : {}),
    node_count: kept.total,
    nodes: kept.items.map(node => ({
      ...nodeView(node, detailed),
      hops: reached.get(node.id) ?? 0,
    })),
    edges,
    ...(kept.note ? { truncated: kept.note } : {}),
    note: '这是子图本身，工具不做归纳——要「梳理关联」就照这些关系自己整理成文。'
      + '页面正文用 browse_topics 的 page 读，改关系用 edit_page 的 set_meta。',
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/**
 * 地图 tab 的两档：不传 center = 整库概览，传了 = 邻域子图。两档都能加 topic 限范围。
 * hops 一律先校验：超上限就直说，哪怕这一次走的是概览档——静默忽略它模型下一次还会这么传。
 */
export async function getRelationMap(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const center = asString(args.center).trim();
  const topicName = asString(args.topic).trim();
  const hops = hopsArg(args.hops);
  const kind = centerKindArg(args.kind);
  const detailed = formatArg(args) === 'detailed';

  const full = await loadGraph(deps);
  const scoped = topicName ? await scopeToTopic(full, topicName, deps) : { graph: full, topic: '' };

  return center
    ? neighborhood(scoped.graph, center, kind, hops, scoped.topic, detailed, deps)
    : overview(scoped.graph, scoped.topic, detailed);
}

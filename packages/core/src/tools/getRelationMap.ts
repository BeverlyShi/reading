/**
 * tools/getRelationMap.ts — get_relation_map 的工具语义层：地图 tab 的唯一读入口。
 *
 * 两档一件，action 必传：overview = 整库概览（数一数、找枢纽、列冲突），
 * neighborhood（center）= 以它为中心的 N 跳邻域子图。**只看不改**——改关系是 edit_page 的 set_meta。
 *
 * 建图不在这里：节点（页面 + 原文）与边（父子 / 相关 / 依赖 / 冲突 / 正文链接 / 页面挂原文）
 * 由前端的 relationMap.ts 算好，经 deps.getRelationMap 交过来一张窄图。前端那张图把主题收录
 * 资料也记成「页面挂原文」，取进来时改记成第七种「主题收录资料」（见 withMaterialEdges）。那是 **app 独有的能力**
 * （页面关系存在 wiki 文件里），缺席 = app 没开：整件直接拒绝并让用户打开 app，不做降级——
 * 没有页面就没有关系可言，半张图比没有更误导。
 *
 * 边的方向在 relations 里（合并边同时可能带好几条），出参一律翻成人话：前六种的措辞与 app 里
 * describeMapEdge 的六句一致，同一条关系在两处读到的说法是同一句。
 *
 * 纯函数，取数一律走 deps。
 */

import {
  asString, ignoredArgsText, readActionArg, unusedArgs, withIgnored, type ReadAction,
} from './args.js';
import { PAGE_TYPE_LABEL, bookShortId, canonicalKind, pageBookIds, wikiBody } from './browseTopics.js';
import { formatArg } from './format.js';
import { matchByName } from './fuzzy.js';
import { collapseModules } from './moduleFold.js';
import { pick, type Bilingual } from './lang.js';
import { bookOwnerText, ownedByTopic, pickNamed, topicOwnerText, unmatchedText, type CandidateFacts } from './pickNamed.js';
import { toPlainText } from './plainText.js';
import { truncateList } from './truncate.js';
import {
  McpToolError,
  type McpRelationKind,
  type McpRelationMap,
  type McpRelationMapNode,
  type McpRelationMapRelation,
  type McpToolDeps,
  type McpUiLanguage,
  type McpWikiPageType,
} from './types.js';

/** 邻域最多两跳：一跳是直接相关，两跳是相关的相关，三跳在小库里就等于整库 */
const MAX_HOPS = 2;
const DEFAULT_HOPS = 1;
/** 邻域单次最多几个节点（PRD：超了只留边最多的那些，尾行说怎么缩小范围） */
const NEIGHBOR_LIMIT = 50;
/** 概览里枢纽列前几个、冲突边列多少条 */
const HUB_LIMIT = 10;
const CONFLICT_LIMIT = 20;

/** app 没开时整件工具说的那句话，中英两份（server.ts 的本地降级档也用它，两处不各写一遍） */
export const RELATION_MAP_APP_REQUIRED_TEXT: Bilingual = {
  zh: '关系地图需要 Reading app 在运行（页面之间的关系存在 wiki 文件里，读它要走 app 内的 wiki 服务）。'
    + '请用户打开 Reading 后重试；资料库那一侧的信息用 browse_topics 照常查得到。',
  en: 'The relation map needs the Reading app to be running (relations between pages live in wiki files and are read through the app\'s wiki service). '
    + 'Ask the user to open Reading and try again; library information is still available through browse_topics.',
};

/** 中文那一句（老调用方直接拿字符串用） */
export const RELATION_MAP_APP_REQUIRED = RELATION_MAP_APP_REQUIRED_TEXT.zh;

/** 七种边 → 对外说法（前六种同 app 里图例那套词） */
const KIND_LABEL: Record<McpUiLanguage, Record<McpRelationKind, string>> = {
  zh: {
    parent: '父子',
    related: '相关',
    depends: '依赖',
    conflict: '冲突',
    link: '正文链接',
    book: '页面挂原文',
    material: '主题收录资料',
  },
  en: {
    parent: 'Parent / child',
    related: 'Related',
    depends: 'Depends on',
    conflict: 'Conflict',
    link: 'Body link',
    book: 'Page attached to source',
    material: 'Source filed in topic',
  },
};

/** 出参里边分组的固定顺序：结构性的排前面，正文链接与归属沉底 */
const KIND_ORDER: McpRelationKind[] = [
  'parent', 'related', 'depends', 'conflict', 'link', 'book', 'material',
];

// ── 小零件 ──────────────────────────────────────────────────────────────────

const PAGE_PREFIX = 'page:';

/** 节点类型的英文说法（术语表）；中文走 browse_topics 那张表 */
const NODE_TYPE_EN: Record<McpWikiPageType | 'book', string> = {
  book: 'Source',
  question: 'Topic',
  source: 'Summary',
  excerpt: 'Excerpt',
  concept: 'Concept',
  entity: 'Entity',
  output: 'Summary',
};

/** 节点的中文类型说法：kind 的判定一律按它（英文只是显示） */
const nodeTypeLabel = (node: McpRelationMapNode) =>
  node.type === 'book' ? '原文' : PAGE_TYPE_LABEL[node.type];

const nodeTypeText = (node: McpRelationMapNode, lang: McpUiLanguage) =>
  lang === 'en' ? NODE_TYPE_EN[node.type] : nodeTypeLabel(node);

/** 截断：尾行按语言说，hint 也给中英两份 */
const truncated = <T>(items: readonly T[], limit: number, hint: Bilingual, lang: McpUiLanguage) =>
  truncateList(items, limit, pick(lang, hint), lang);

/** 页面节点的 rel（详细档给 path，模型拿它接着调 browse_topics 读正文） */
const pageRel = (node: McpRelationMapNode) =>
  node.id.startsWith(PAGE_PREFIX) ? node.id.slice(PAGE_PREFIX.length) : undefined;

/**
 * 一个节点的清单视图。原文一律带短 ID（PRD：节点列表带类型和短 ID）；
 * 详细档再加页面路径与「原文已不在书库」那句——精简档不带这些说明。
 */
function nodeView(node: McpRelationMapNode, detailed: boolean, lang: McpUiLanguage): Record<string, unknown> {
  const rel = pageRel(node);
  return {
    title: node.title,
    type: nodeTypeText(node, lang),
    ...(node.bookId ? { book_id: bookShortId(node.bookId) } : {}),
    ...(detailed && rel ? { path: rel } : {}),
    ...(detailed && !node.available
      ? { available: false, note: pick(lang, {
        zh: '这份原文已不在书库里，关系仍保留',
        en: 'This source is no longer in the library; its relations are kept',
      }) }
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
  lang: McpUiLanguage = 'zh',
): string {
  if (lang === 'en') {
    const from = `"${titles.get(relation.source) ?? relation.source}"`;
    const to = `"${titles.get(relation.target) ?? relation.target}"`;
    switch (relation.kind) {
      case 'parent': return `${from} is the parent of ${to}`;
      case 'related': return `${from} marks ${to} as related`;
      case 'depends': return `${from} depends on ${to}`;
      case 'conflict': return `${from} marks ${to} as conflicting`;
      case 'link': return `${from} links to ${to} in its body`;
      case 'book': return `${from} is based on the source ${to}`;
      case 'material': return `Topic ${from} includes ${to}`;
    }
  }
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
 * 主题 → 原文的边改记成「主题收录资料」。前端的图把主题页头 book_ids 记成「页面挂原文」，可那是
 * 主题的收录关系（即 materialBookIds），说成「X 的原文书籍是 Y」会把主题当成页面。
 * 单一归属：只有页头 book_ids 算收录，主题正文里的 `[[book:]]` 只是引用，照旧记正文链接。
 */
export function withMaterialEdges(graph: McpRelationMap): McpRelationMap {
  const typeOf = new Map(graph.nodes.map(node => [node.id, node.type]));
  const isMaterial = (relation: McpRelationMapRelation) =>
    relation.kind === 'book'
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

async function loadGraph(deps: McpToolDeps, lang: McpUiLanguage): Promise<McpRelationMap> {
  if (!deps.getRelationMap) throw new McpToolError(pick(lang, RELATION_MAP_APP_REQUIRED_TEXT));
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
  lang: McpUiLanguage,
): Promise<{ graph: McpRelationMap; topic: string }> {
  if (!deps.listWikiPages) throw new McpToolError(pick(lang, RELATION_MAP_APP_REQUIRED_TEXT));
  const pages = await deps.listWikiPages();
  const questions = pages.filter(page => page.type === 'question');
  const match = matchByName(name, questions, page => page.title);
  if (!match.hit) {
    throw new McpToolError(unmatchedText(lang, pick(lang, { zh: '主题', en: 'topic' }), name, match, page => page.title));
  }

  const question = match.hit;
  const bookIds = new Set(question.materialBookIds ?? []);
  const keep = new Set<string>([
    `${PAGE_PREFIX}${question.rel}`,
    ...[...bookIds].map(id => `book:${id}`),
  ]);
  for (const page of pages) {
    if (page.type === 'question') continue;
    const mine = ownedByTopic(page)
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

function overview(graph: McpRelationMap, topic: string, detailed: boolean, lang: McpUiLanguage): unknown {
  const titles = titleIndex(graph);
  const degree = degrees(graph);

  const relations = graph.edges.flatMap(edge => edge.relations);
  const byKind = KIND_ORDER
    .map(kind => ({ kind: KIND_LABEL[lang][kind], count: relations.filter(item => item.kind === kind).length }))
    .filter(row => row.count > 0);

  const hubs = [...graph.nodes]
    .filter(node => (degree.get(node.id) ?? 0) > 0)
    .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
    .slice(0, HUB_LIMIT);
  const conflicts = truncated(
    graph.edges.filter(edge => edge.conflict),
    CONFLICT_LIMIT,
    { zh: '先看这些，要全部就加 topic 分主题看', en: 'start with these; to see all of them, add topic and look one topic at a time' },
    lang,
  );

  return {
    ...(topic ? { topic } : { scope: pick(lang, { zh: '整库', en: 'whole wiki' }) }),
    nodes: {
      total: graph.nodes.length,
      by_type: tally(graph.nodes.map(node => nodeTypeText(node, lang)), 'type'),
    },
    edges: {
      total: graph.edges.length,
      by_kind: byKind,
    },
    hubs: hubs.map(node => ({ ...nodeView(node, detailed, lang), edges: degree.get(node.id) ?? 0 })),
    conflicts: {
      count: conflicts.total,
      edges: conflicts.items.flatMap(edge => edge.relations
        .filter(relation => relation.kind === 'conflict')
        .map(relation => describeRelation(relation, titles, lang))),
      ...(conflicts.note ? { truncated: conflicts.note } : {}),
    },
    note: pick(lang, {
      zh: '这一档不返回全量边表。要看某个东西周围有什么，用 action=neighborhood 把它的标题传给 center；'
        + '只想看一个主题里的关系就传 topic。改关系用 edit_page 的 set_meta，本工具只看不改。',
      en: 'This mode does not return the full edge list. To see what surrounds something, use action=neighborhood and pass its title as center; '
        + 'to see only the relations inside one topic, pass topic. Relations are changed with edit_page set_meta; this tool only reads.',
    }),
  };
}

// ── 第 2 档：邻域子图 ───────────────────────────────────────────────────────

/** hops 归一：默认 1，超过上限**拒绝**而不是夹回去——夹回去模型不知道自己要少了 */
export function hopsArg(raw: unknown, lang: McpUiLanguage = 'zh'): number {
  const text = typeof raw === 'number' ? raw : asString(raw).trim();
  const value = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(value)) return DEFAULT_HOPS;
  const hops = Math.floor(value);
  if (hops > MAX_HOPS) {
    throw new McpToolError(pick(lang, {
      zh: `hops 最多 ${MAX_HOPS}（一跳是直接相关，两跳是相关的相关）：再往外在小库里等于整库、`
        + `在大库里会撑爆上下文。改传 hops=${MAX_HOPS}，或者加 topic 把范围限定在一个主题里。`,
      en: `hops is at most ${MAX_HOPS} (one hop = directly related, two hops = related to something related): beyond that a small wiki becomes the whole wiki `
        + `and a large one overflows the context. Pass hops=${MAX_HOPS}, or add topic to limit the scope to one topic.`,
    }));
  }
  return Math.max(1, hops);
}

/** kind 入参：同 browse_topics 那套中文类型，限定 center 是哪一类 */
const CENTER_KINDS = ['主题', '原文', '总结', '概念', '实体', '摘录'];

/**
 * kind 入参的英文写法（小写比较）→ 中文类型：英文界面下节点的 type 是英文，模型会照抄回来。
 * 「source」按术语表指原文（与 edit_page 里磁盘类型 id 的 source 不同，这里节点没有磁盘类型 id 一说）。
 * 老叫法「主题总结」「总结页」（及英文 topic summary / summary page）都并成「总结」。
 */
const CENTER_KIND_ALIASES: Record<string, string> = {
  topic: '主题',
  source: '原文',
  book: '原文',
  summary: '总结',
  'summary page': '总结',
  'source summary page': '总结',
  'topic summary': '总结',
  concept: '概念',
  entity: '实体',
  excerpt: '摘录',
};

const CENTER_KINDS_EN = ['Topic', 'Source', 'Summary', 'Concept', 'Entity', 'Excerpt'];

/** kind 入参 → 中文类型（判定用）；空串 = 没传 */
export function centerKindArg(raw: unknown, lang: McpUiLanguage = 'zh'): string {
  const input = asString(raw).trim();
  const text = CENTER_KIND_ALIASES[input.toLowerCase()] ?? canonicalKind(input);
  if (text && !CENTER_KINDS.includes(text)) {
    throw new McpToolError(pick(lang, {
      zh: `kind「${text}」认不出来。可选：${CENTER_KINDS.join(' / ')}。`,
      en: `Unrecognized kind "${text}". Options: ${CENTER_KINDS_EN.join(' / ')}.`,
    }));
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
  lang: McpUiLanguage,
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
      ...(topics.length ? { owner: topicOwnerText(topics, lang) } : {}),
      related: neighbors(new Set(['book']), other => !isBook(other)),
      updatedAt: book?.createdAt,
      timeVerb: pick(lang, { zh: '导入', en: 'imported' }),
      body: text,
    };
  }

  const rel = pageRel(node) ?? '';
  const page = (await deps.listWikiPages?.())?.find(item => item.rel === rel);
  let owner: string | undefined;
  if (node.type === 'output' || node.type === 'concept' || node.type === 'entity') {
    owner = topicOwnerText(page?.topicNames ?? [], lang);
  } else if (node.type !== 'question') {
    owner = bookOwnerText(neighbors(new Set(['book']), isBook), lang);
  }
  const raw = deps.readWikiPage ? await deps.readWikiPage(rel).catch(() => undefined) : undefined;
  return {
    owner,
    related: neighbors(PAGE_KINDS, other => !isBook(other)),
    updatedAt: page?.updatedAt,
    body: raw === undefined ? undefined : collapseModules(wikiBody(raw)).text,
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
  lang: McpUiLanguage,
): Promise<McpRelationMapNode> {
  const needle = ref.trim().replace(/^b_/i, '').toLowerCase();
  if (/^[a-z0-9-]{4,}$/i.test(needle)) {
    const byId = graph.nodes.filter(node => node.bookId?.toLowerCase().startsWith(needle));
    if (byId.length === 1) return byId[0];
    if (byId.length > 1) {
      throw new McpToolError(pick(lang, {
        zh: `短 ID「${ref}」匹配到多份资料：`
          + `${byId.map(node => `${bookShortId(node.bookId!)}（${node.title}）`).join('、')}。`
          + '照清单里的完整短 ID 再传一次。',
        en: `Short ID "${ref}" matches several sources: `
          + `${byId.map(node => `${bookShortId(node.bookId!)} (${node.title})`).join(', ')}. `
          + 'Pass the full short ID from the list again.',
      }));
    }
  }
  // kind 是中文类型（判定用），报错里的说法按语言换成显示名
  const kindText = lang === 'en' && kind ? CENTER_KINDS_EN[CENTER_KINDS.indexOf(kind)] ?? kind : kind;
  return pickNamed(ref, graph.nodes, {
    noun: pick(lang, { zh: '页面或资料', en: 'page or source' }),
    param: 'center',
    lang,
    kind: kind ? { value: kindText, matches: node => nodeTypeLabel(node) === kind } : undefined,
    title: node => node.title,
    typeLabel: node => nodeTypeText(node, lang),
    handle: node => (node.bookId ? bookShortId(node.bookId) : pageRel(node) ?? node.id),
    handleName: node => (node.bookId ? pick(lang, { zh: '短 ID', en: 'short ID' }) : pick(lang, { zh: '路径', en: 'path' })),
    tag: node => (node.bookId ? bookShortId(node.bookId) : undefined),
    facts: node => centerFacts(node, graph, deps, lang),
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
  lang: McpUiLanguage,
): Promise<unknown> {
  const center = await pickCenter(ref, kind, graph, deps, lang);
  const reached = walk(graph, center.id, hops);
  const degree = degrees(graph);

  // 截断按边多少留：中心永远排第一个，不会被自己的邻居挤掉
  const ranked = graph.nodes
    .filter(node => reached.has(node.id) && node.id !== center.id)
    .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0));
  const kept = truncated(
    [center, ...ranked],
    NEIGHBOR_LIMIT,
    { zh: '减 hops 或加 topic 缩小范围', en: 'lower hops or add topic to narrow the scope' },
    lang,
  );
  const keepIds = new Set(kept.items.map(node => node.id));
  const sub = subgraph(graph, keepIds);
  const titles = titleIndex(sub);

  const edges = KIND_ORDER
    .map(kind => {
      const lines = sub.edges.flatMap(edge => edge.relations
        .filter(relation => relation.kind === kind)
        .map(relation => describeRelation(relation, titles, lang)));
      return { kind: KIND_LABEL[lang][kind], count: lines.length, relations: lines };
    })
    .filter(group => group.count > 0);

  return {
    center: nodeView(center, detailed, lang),
    hops,
    ...(topic ? { topic } : {}),
    node_count: kept.total,
    nodes: kept.items.map(node => ({
      ...nodeView(node, detailed, lang),
      hops: reached.get(node.id) ?? 0,
    })),
    edges,
    ...(kept.note ? { truncated: kept.note } : {}),
    note: pick(lang, {
      zh: '这是子图本身，工具不做归纳——要「梳理关联」就照这些关系自己整理成文。'
        + '页面正文用 browse_topics 的 read 读，改关系用 edit_page 的 set_meta。',
      en: 'This is the raw subgraph; the tool does not summarize it. To map out the connections, write them up yourself from these relations. '
        + 'Read page bodies with browse_topics read; change relations with edit_page set_meta.',
    }),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 两个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  { action: 'overview', usage: { zh: '整库概览，topic 可选', en: 'whole-wiki overview; topic optional' } },
  {
    action: 'neighborhood',
    usage: { zh: '邻域子图，必传 center，kind / hops / topic 可选', en: 'neighborhood subgraph; center required, kind / hops / topic optional' },
  },
];

/** 每个 action 认哪些参数，其余传了就忽略并注明 */
const ACTION_ARGS: Record<string, readonly string[]> = {
  overview: ['topic'],
  neighborhood: ['center', 'kind', 'hops', 'topic'],
};

/**
 * 地图 tab 的两档：overview = 整库概览，neighborhood = 邻域子图，action 必传、不猜。两档都能加 topic 限范围。
 * 概览用不上 center / kind / hops，传了就忽略并注明；邻域里 hops 超上限直说，不悄悄夹回去。
 */
export async function getRelationMap(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const action = readActionArg('get_relation_map', args, ACTIONS, lang);
  const note = ignoredArgsText(action, unusedArgs(args, ACTION_ARGS[action]), lang);
  const center = asString(args.center).trim();
  const topicName = asString(args.topic).trim();
  const detailed = formatArg(args) === 'detailed';

  if (action === 'neighborhood') {
    if (!center) {
      throw new McpToolError(pick(lang, {
        zh: 'action=neighborhood 要传 center：页面标题、资料标题、页面路径或资料短 ID。看整库用 action=overview。',
        en: 'action=neighborhood needs center: a page title, source title, page path or source short ID. For the whole wiki use action=overview.',
      }));
    }
    const hops = hopsArg(args.hops, lang);
    const kind = centerKindArg(args.kind, lang);
    const full = await loadGraph(deps, lang);
    const scoped = topicName ? await scopeToTopic(full, topicName, deps, lang) : { graph: full, topic: '' };
    return withIgnored(neighborhood(scoped.graph, center, kind, hops, scoped.topic, detailed, deps, lang), note);
  }

  const full = await loadGraph(deps, lang);
  const scoped = topicName ? await scopeToTopic(full, topicName, deps, lang) : { graph: full, topic: '' };
  return withIgnored(Promise.resolve(overview(scoped.graph, scoped.topic, detailed, lang)), note);
}

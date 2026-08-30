/**
 * localGraph — 局部关系图的图数据（问题导向知识库 · 批 3）
 *
 * 以当前页为中心算一跳邻域：谁指向我（入链）、我牵出了什么（出链）。纯函数，UI 只负责画。
 *
 * 两个口径值得记：
 *   1. 方向不看边的语义方向，看「读者视角」——上级（parent）虽然写在本页页头，仍归入链侧，
 *      因为它是「我从哪来」；children / related / depends_on / conflicts_with / 正文链接归出链侧。
 *      同一邻居两边都占的，只留入链侧一份。
 *   2. 索引的 backlinks 不带关系类型（建索引时把五种关系与正文链接一起反推成了入链），
 *      所以入链的类型要回头读对方页的 relations/outLinks 反查。一个邻居有多重关系时取最强的一种。
 */

import { buildNameIndex, resolveName, type WikiNameIndex } from './pageView';
import type { WikiIndex, WikiPage } from './wikiIndex';

/** 边的五种类型；父子把 parent/children 两个方向合成一种（方向由分区表达，边不画箭头） */
export type RelationKind = 'parent' | 'related' | 'depends' | 'conflict' | 'link';

/** 问题页专用的两种视角：问题视角只看问题邻居，文章视角只看来源 */
export type GraphPerspective = 'question' | 'article';

export interface LocalGraphNode {
  page: WikiPage;
  kind: RelationKind;
}

export interface LocalGraph {
  /** 入链侧上图的节点（至多 GRAPH_MAX_PER_SIDE 个） */
  incoming: LocalGraphNode[];
  outgoing: LocalGraphNode[];
  /** 被截掉的部分，给「还有 N 个」展开成列表 */
  hiddenIn: LocalGraphNode[];
  hiddenOut: LocalGraphNode[];
}

/** 单侧上图的节点上限，超出的折进列表——再多画出来也读不动 */
export const GRAPH_MAX_PER_SIDE = 12;

/** 多重关系取最强的一种：冲突最要紧，正文链接最弱 */
const KIND_RANK: Record<RelationKind, number> = {
  conflict: 0,
  parent: 1,
  depends: 2,
  related: 3,
  link: 4,
};

export const RELATION_KINDS: RelationKind[] = ['parent', 'related', 'depends', 'conflict', 'link'];

/** 图例与节点 title 上的文案：页头里的关系照磁盘键名写，正文链接说人话 */
export const RELATION_KIND_LABEL: Record<RelationKind, string> = {
  parent: '父子',
  related: 'related',
  depends: 'depends_on',
  conflict: 'conflicts_with',
  link: '正文链接',
};

export function emptyLocalGraph(): LocalGraph {
  return { incoming: [], outgoing: [], hiddenIn: [], hiddenOut: [] };
}

function addCandidate(bucket: Map<string, RelationKind>, rel: string, kind: RelationKind) {
  const prev = bucket.get(rel);
  if (prev === undefined || KIND_RANK[kind] < KIND_RANK[prev]) bucket.set(rel, kind);
}

/**
 * 反查一条入链的类型：读对方页声明了什么指向本页，按强弱取第一条命中的。
 * 对方页什么都没声明（不该发生，backlinks 就是这么来的）返回 null，那条入链丢掉。
 */
function kindFromSource(from: WikiPage, target: string, names: WikiNameIndex): RelationKind | null {
  const hits = (list: string[]) => list.some(n => resolveName(names, n, from.type)?.rel === target);
  if (hits(from.relations.conflictsWith)) return 'conflict';
  if (hits(from.relations.parent) || hits(from.relations.children)) return 'parent';
  if (hits(from.relations.dependsOn)) return 'depends';
  if (hits(from.relations.related)) return 'related';
  if (from.outLinks.includes(target)) return 'link';
  return null;
}

function compareNodes(a: LocalGraphNode, b: LocalGraphNode): number {
  const ra = KIND_RANK[a.kind];
  const rb = KIND_RANK[b.kind];
  return ra !== rb ? ra - rb : a.page.title.localeCompare(b.page.title, 'zh');
}

/**
 * 当前页的一跳邻域。页面不在索引里、或压根没有邻居，都返回空图（不报错，UI 出空态）。
 * perspective 只有问题页传：question 留问题邻居，article 留来源邻居并全部归到出链侧。
 */
export function buildLocalGraph(index: WikiIndex, rel: string, perspective?: GraphPerspective): LocalGraph {
  const center = index.byRel.get(rel);
  if (!center) return emptyLocalGraph();
  const names = buildNameIndex(index);

  const incoming = new Map<string, RelationKind>();
  const outgoing = new Map<string, RelationKind>();

  // 出链侧：页头里除 parent 之外的四种关系 + 正文链接（悬空链接不进图，它压根没有页面）
  const declared: Array<[string[], RelationKind]> = [
    [center.relations.children, 'parent'],
    [center.relations.dependsOn, 'depends'],
    [center.relations.conflictsWith, 'conflict'],
    [center.relations.related, 'related'],
  ];
  for (const [list, kind] of declared) {
    for (const name of list) {
      const hit = resolveName(names, name, center.type);
      if (hit && hit.rel !== rel) addCandidate(outgoing, hit.rel, kind);
    }
  }
  for (const target of center.outLinks) {
    if (target !== rel) addCandidate(outgoing, target, 'link');
  }

  // 入链侧：本页的上级 + 索引反推出来的入链（类型逐个反查）
  for (const name of center.relations.parent) {
    const hit = resolveName(names, name, center.type);
    if (hit && hit.rel !== rel) addCandidate(incoming, hit.rel, 'parent');
  }
  for (const fromRel of index.backlinks.get(rel) ?? []) {
    const from = index.byRel.get(fromRel);
    if (!from || fromRel === rel) continue;
    const kind = kindFromSource(from, rel, names);
    if (kind) addCandidate(incoming, fromRel, kind);
  }

  // 两侧都出现的邻居归入链侧
  for (const key of incoming.keys()) outgoing.delete(key);

  const toNodes = (bucket: Map<string, RelationKind>): LocalGraphNode[] => {
    const out: LocalGraphNode[] = [];
    for (const [pageRel, kind] of bucket) {
      const page = index.byRel.get(pageRel);
      if (page) out.push({ page, kind });
    }
    return out.sort(compareNodes);
  };

  let inNodes = toNodes(incoming);
  let outNodes = toNodes(outgoing);

  if (perspective === 'question') {
    inNodes = inNodes.filter(n => n.page.type === 'question');
    outNodes = outNodes.filter(n => n.page.type === 'question');
  } else if (perspective === 'article') {
    // 文章视角只关心「哪些来源支撑了这个问题」，方向没有意义，一律归到出链侧
    outNodes = [...inNodes, ...outNodes].filter(n => n.page.type === 'source').sort(compareNodes);
    inNodes = [];
  }

  return {
    incoming: inNodes.slice(0, GRAPH_MAX_PER_SIDE),
    outgoing: outNodes.slice(0, GRAPH_MAX_PER_SIDE),
    hiddenIn: inNodes.slice(GRAPH_MAX_PER_SIDE),
    hiddenOut: outNodes.slice(GRAPH_MAX_PER_SIDE),
  };
}

/**
 * topicListing — 地图抽屉下方列表的数据：列表就是地图的文字版，固定列当前主题，不跟标签页切换。
 *
 *   · 组 1「本主题」= 地图上主题区域框住的全部内容（topicMembers）：原文在前，每本原文下面缩进挂它的
 *     摘录（地图上贴在原文旁的卫星），然后主题总结 → 概念 → 实体，各类按最近时间倒序。
 *     焦点页（聚焦标签对应的 wiki 页）引用了的条目标「本篇引用」。
 *     焦点页自己标「本页」。
 *   · 其余各组 = 框里的内容与主题页自己用 `[[ ]]` 链接出去、落在框外的一切，按它落在地图上哪块主题区域分组：
 *     一组对应一块区域，组名就是区域名（「挂在哪」由组名交代，行里只写类型）；主题本身被链接的标「被引用」；
 *     不在任何区域里的（没归属的原文 / 概念 / 实体等）收进最后的「其他」。
 *     反向链接与 parent / related / depends / conflict 声明关系不算。
 *
 * 纯函数只吃关系图，与抽屉上半的地图同源：索引一变（含编辑器草稿并进索引）两边同时跟上。
 */

import type { Book } from '@/types/book';
import type { RelationMap, RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import { satelliteBookOf } from '@/services/wiki/satellites';
import { topicMembers } from '@/services/wiki/topicRegions';
import i18n from '@/i18n';
import { bookRecent } from './wikiLinkCandidates';
import { mapCategoryOf } from './wikiVisuals';

export type TopicListRow = {
  /** 图里的节点 id（`page:<rel>` / `book:<id>`） */
  id: string;
  type: RelationMapNodeType;
  title: string;
  /** 页面的 rel；原文没有 */
  rel?: string;
  /** 原文的书 id；页面没有 */
  bookId?: string;
  /** 右侧浅灰小字 */
  label: string;
  /** 原文下面缩进列出的摘录 */
  satellites?: TopicListRow[];
  /** 焦点页本身（标「本页」） */
  current?: boolean;
};

/** 框外的一块主题区域（或最后的「其他」）里被链接到的内容 */
export type TopicListGroup = {
  /** 主题节点 id；「其他」组为 null */
  topicId: string | null;
  title: string;
  /** 主题页的 rel，点组名打开；「其他」组没有 */
  rel?: string;
  /** 主题本身被框里的内容链接了 */
  cited: boolean;
  /** 可以为空：只有主题本身被链接 */
  rows: TopicListRow[];
};

export type TopicListing = {
  members: TopicListRow[];
  /** 框外各区域，按区域名排，「其他」在最后；为空时整块不出 */
  linked: TopicListGroup[];
};

/** 行里的类型小字与地图筛选的六类同名（主题总结叫「总结」） */
const typeLabel = (type: RelationMapNodeType) => mapCategoryOf(type).label;

/** 组 1 原文之后的顺序（摘录挂在原文下面，不单列） */
const MEMBER_ORDER: RelationMapNodeType[] = ['output', 'concept', 'entity'];
/** 组 2 的类型顺序：原文 → 主题总结 → 概念 → 实体 → 主题 → 摘录 */
const LINKED_RANK: Partial<Record<RelationMapNodeType, number>> = {
  book: 0, output: 1, concept: 2, entity: 3, question: 4, excerpt: 5,
};

export function topicListing({ graph, topicId, focusId, books }: {
  graph: RelationMap;
  /** 主题节点 `page:<主题 rel>` */
  topicId: string;
  /** 焦点页节点；停在主题概览或原文标签时为 null，不标「本篇引用」 */
  focusId: string | null;
  books: Book[];
}): TopicListing {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const relations = graph.edges.flatMap(edge => edge.relations);
  const bookById = new Map(books.map(book => [book.id, book]));
  const regions = topicMembers(graph);
  const members = regions.get(topicId) ?? new Set<string>();

  // 焦点页引用的：它连出去的 [[链接]]（含 [[book:…]]）与摘录页头的 book_id
  const cited = new Set(focusId && focusId !== topicId
    ? relations.filter(r => r.source === focusId && (r.kind === 'link' || r.kind === 'book')).map(r => r.target)
    : []);
  const recentOf = (node: RelationMapNode) => node.type === 'book'
    ? (node.bookId && bookById.has(node.bookId) ? bookRecent(bookById.get(node.bookId)!) : 0)
    : node.page?.mtimeMs ?? 0;
  const byRecent = (a: RelationMapNode, b: RelationMapNode) => recentOf(b) - recentOf(a) || a.title.localeCompare(b.title);
  const titleOf = (node: RelationMapNode) => (node.bookId && bookById.get(node.bookId)?.title) || node.title;
  const row = (node: RelationMapNode, label: string): TopicListRow => ({
    id: node.id, type: node.type, title: titleOf(node), label,
    ...(node.page ? { rel: node.page.rel } : {}),
    ...(node.bookId ? { bookId: node.bookId } : {}),
  });
  // 照片集仍归「原文」，只是行里的类型小字写「照片集」
  const memberRow = (node: RelationMapNode): TopicListRow => {
    const type = node.bookId && bookById.get(node.bookId)?.format === 'photos'
      ? i18n.t('materials:format.photos')
      : typeLabel(node.type);
    if (node.id === focusId) return { ...row(node, i18n.t('map:listing.currentPage')), current: true };
    return row(node, cited.has(node.id) ? i18n.t('map:listing.citedHere', { type }) : type);
  };

  const memberNodes = [...members].map(id => nodes.get(id)).filter((node): node is RelationMapNode => !!node);
  const satelliteBook = satelliteBookOf(graph);
  const memberRows: TopicListRow[] = memberNodes.filter(node => node.type === 'book').sort(byRecent).map(book => {
    const satellites = memberNodes.filter(node => satelliteBook.get(node.id) === book.id);
    return {
      ...memberRow(book),
      satellites: satellites.filter(node => node.type === 'excerpt').sort(byRecent).map(memberRow),
    };
  });
  for (const type of MEMBER_ORDER) {
    memberRows.push(...memberNodes.filter(node => node.type === type).sort(byRecent).map(memberRow));
  }

  // 框里来源链接出去、落在框外的目标
  const sources = new Set([...members, topicId]);
  const linkedNodes = [...new Set(relations
    .filter(r => r.kind === 'link' && sources.has(r.source) && !sources.has(r.target))
    .map(r => r.target))]
    .map(id => nodes.get(id))
    .filter((node): node is RelationMapNode => !!node && LINKED_RANK[node.type] !== undefined)
    // 书库里已经删掉的原文不再列：正文里那处引用只是断了（删除时的撤销提示已交代），不该还像一份资料挂在这
    .filter(node => !(node.type === 'book' && node.available === false))
    .sort((a, b) => LINKED_RANK[a.type]! - LINKED_RANK[b.type]! || byRecent(a, b));

  // 按落在哪块区域分组：主题本身被链接 = 组名标「被引用」；落在多块区域交叠处的，归名字排前的那块
  const regionTitles = new Map([...regions.keys()].map(id => [id, nodes.get(id)?.title ?? id]));
  const byTitle = (a: string, b: string) => regionTitles.get(a)!.localeCompare(regionTitles.get(b)!);
  const groups = new Map<string | null, TopicListGroup>();
  const groupOf = (id: string | null): TopicListGroup => {
    let group = groups.get(id);
    if (!group) {
      const page = id ? nodes.get(id)?.page : undefined;
      group = { topicId: id, title: id ? regionTitles.get(id)! : i18n.t('map:listing.otherGroup'), ...(page ? { rel: page.rel } : {}), cited: false, rows: [] };
      groups.set(id, group);
    }
    return group;
  };
  for (const node of linkedNodes) {
    if (node.type === 'question' && regions.has(node.id)) {
      groupOf(node.id).cited = true;
      continue;
    }
    const home = [...regions.entries()].filter(([id, set]) => id !== topicId && set.has(node.id)).map(([id]) => id).sort(byTitle)[0] ?? null;
    groupOf(home).rows.push(row(node, typeLabel(node.type)));
  }
  const linked = [...groups.values()].sort((a, b) => {
    if (!a.topicId || !b.topicId) return a.topicId ? -1 : b.topicId ? 1 : 0;
    return byTitle(a.topicId, b.topicId);
  });

  return { members: memberRows, linked };
}

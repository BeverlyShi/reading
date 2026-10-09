/**
 * topicListing — 地图抽屉下方列表的数据：列表就是地图的文字版，固定列当前主题，不跟标签页切换。
 *
 *   · 组 1「本主题」= 地图上主题区域框住的全部内容（topicMembers）：原文在前，每本原文下面缩进挂它的
 *     内容总结与摘录（地图上贴在原文旁的卫星），然后主题总结 → 概念 → 实体，各类按最近时间倒序。
 *     焦点页（聚焦标签对应的 wiki 页）引用了的条目标「本篇引用」。
 *   · 组 2「关联的内容」= 框里的内容与主题页自己用 `[[ ]]` 链接出去、落在框外的一切；反向链接与
 *     parent / related / depends / conflict 声明关系不算。右侧文字与 `[[` 菜单同一口径。
 *
 * 纯函数吃关系图，与抽屉上半的地图同源：索引一变（含编辑器草稿并进索引）两边同时跟上。
 */

import type { Book } from '@/types/book';
import type { RelationMap, RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { satelliteBookOf } from '@/services/wiki/satellites';
import { topicMembers } from '@/services/wiki/topicRegions';
import { bookRecent, bookReferenceDetail, pageReferenceDetail, referenceDetailContext } from './wikiLinkCandidates';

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
  /** 原文下面缩进列出的内容总结与摘录 */
  satellites?: TopicListRow[];
};

export type TopicListing = {
  members: TopicListRow[];
  /** 为空时整组不出 */
  linked: TopicListRow[];
};

const TYPE_LABEL: Partial<Record<RelationMapNodeType, string>> = {
  book: '原文', source: '内容总结', excerpt: '摘录', output: '总结', concept: '概念', entity: '实体', question: '主题',
};

/** 组 1 原文之后的顺序（内容总结与摘录挂在原文下面，不单列） */
const MEMBER_ORDER: RelationMapNodeType[] = ['output', 'concept', 'entity'];
/** 组 2 的类型顺序：原文 → 总结（内容总结 + 主题总结）→ 概念 → 实体 → 主题 → 摘录 */
const LINKED_RANK: Partial<Record<RelationMapNodeType, number>> = {
  book: 0, source: 1, output: 1, concept: 2, entity: 3, question: 4, excerpt: 5,
};

export function topicListing({ graph, topicId, focusId, books, index }: {
  graph: RelationMap;
  /** 主题节点 `page:<主题 rel>` */
  topicId: string;
  /** 焦点页节点；停在主题概览或原文标签时为 null，不标「本篇引用」 */
  focusId: string | null;
  books: Book[];
  index: WikiIndex;
}): TopicListing {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const relations = graph.edges.flatMap(edge => edge.relations);
  const bookById = new Map(books.map(book => [book.id, book]));
  const members = topicMembers(graph).get(topicId) ?? new Set<string>();

  // 焦点页引用的：它连出去的 [[链接]]（含 [[book:…]]）与页头 book_ids 归属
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
  const memberRow = (node: RelationMapNode): TopicListRow => {
    const type = TYPE_LABEL[node.type] ?? '';
    return row(node, cited.has(node.id) ? `本篇引用 · ${type}` : type);
  };

  const memberNodes = [...members].map(id => nodes.get(id)).filter((node): node is RelationMapNode => !!node);
  const satelliteBook = satelliteBookOf(graph);
  const memberRows: TopicListRow[] = memberNodes.filter(node => node.type === 'book').sort(byRecent).map(book => {
    const satellites = memberNodes.filter(node => satelliteBook.get(node.id) === book.id);
    return {
      ...memberRow(book),
      satellites: (['source', 'excerpt'] as const)
        .flatMap(type => satellites.filter(node => node.type === type).sort(byRecent)).map(memberRow),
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
    .sort((a, b) => LINKED_RANK[a.type]! - LINKED_RANK[b.type]! || byRecent(a, b));
  const detailContext = referenceDetailContext(index, books);
  const linked = linkedNodes.map(node => row(node, node.type === 'book'
    ? bookReferenceDetail(node.bookId!, detailContext)
    : node.page ? pageReferenceDetail(node.page, detailContext) : TYPE_LABEL[node.type] ?? ''));

  return { members: memberRows, linked };
}

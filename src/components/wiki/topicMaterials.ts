/**
 * topicMaterials — 一个主题里「有什么」的分类口径：主题首页的五张分类卡与主题内「资料」标签的表格共用。
 *
 * 成员取地图上主题区域框住的内容（topicMembers，与地图、抽屉清单同源）：
 *   · 总结 summary = 总结页（output）
 *   · 文档 doc = 文字原文（epub / pdf / article）
 *   · 音视频 media = 转写类原文（transcript）
 *   · 照片集 photos = 照片集原文（photos）
 *   · 摘录 · 概念 · 实体 parts = 三类合一
 * 每类按最近编辑倒序（原文取 bookRecent，页面取 mtime）。纯函数，不碰盘。
 */

import type { Book } from '@/types/book';
import type { RelationMap, RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import { topicMembers } from '@/services/wiki/topicRegions';
import { bookRecent } from './wikiLinkCandidates';

export type TopicMaterialCategory = 'summary' | 'doc' | 'media' | 'photos' | 'parts';

/** 首页卡片与表格筛选的固定顺序 */
export const TOPIC_MATERIAL_CATEGORIES: TopicMaterialCategory[] = ['summary', 'doc', 'media', 'photos', 'parts'];

export type TopicMaterialItem = {
  /** 图里的节点 id（`page:<rel>` / `book:<id>`） */
  id: string;
  category: TopicMaterialCategory;
  type: RelationMapNodeType;
  title: string;
  /** 页面的 rel；原文没有 */
  rel?: string;
  /** 原文的书 id；页面没有 */
  bookId?: string;
  book?: Book;
  /** 最近编辑（ms），排序与「编辑时间」列用；拿不到为 0 */
  editedAt: number;
  /** 加入时间（ms）：原文取导入时间；页面拿不到创建时间，退回编辑时间 */
  addedAt: number;
};

export function categoryOfBook(book: Pick<Book, 'format'> | undefined): TopicMaterialCategory {
  if (book?.format === 'transcript') return 'media';
  if (book?.format === 'photos') return 'photos';
  return 'doc';
}

function categoryOfNode(node: RelationMapNode, book: Book | undefined): TopicMaterialCategory | null {
  switch (node.type) {
    case 'book': return categoryOfBook(book ?? (node.bookFormat ? { format: node.bookFormat } : undefined));
    case 'output': return 'summary';
    case 'excerpt':
    case 'concept':
    case 'entity': return 'parts';
    default: return null;
  }
}

/** 本主题的全部资料，按最近编辑倒序（各类的先后由调用方按 TOPIC_MATERIAL_CATEGORIES 分） */
export function topicMaterialItems({ graph, topicId, books }: {
  graph: RelationMap;
  /** 主题节点 `page:<主题 rel>` */
  topicId: string;
  books: Book[];
}): TopicMaterialItem[] {
  const members = topicMembers(graph).get(topicId) ?? new Set<string>();
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const bookById = new Map(books.map(book => [book.id, book]));
  const items: TopicMaterialItem[] = [];
  for (const id of members) {
    const node = nodes.get(id);
    if (!node) continue;
    // 书库里已经删掉的原文不再算资料
    if (node.type === 'book' && node.available === false) continue;
    const book = node.bookId ? bookById.get(node.bookId) : undefined;
    const category = categoryOfNode(node, book);
    if (!category) continue;
    const editedAt = node.type === 'book' ? (book ? bookRecent(book) : 0) : node.page?.mtimeMs ?? 0;
    items.push({
      id: node.id,
      category,
      type: node.type,
      title: book?.title || node.title,
      ...(node.page ? { rel: node.page.rel } : {}),
      ...(node.bookId ? { bookId: node.bookId } : {}),
      ...(book ? { book } : {}),
      editedAt,
      addedAt: book?.createdAt ?? editedAt,
    });
  }
  return items.sort((a, b) => b.editedAt - a.editedAt || a.title.localeCompare(b.title));
}

/** 按分类分组（每组仍是最近编辑倒序） */
export function groupTopicMaterials(items: TopicMaterialItem[]): Record<TopicMaterialCategory, TopicMaterialItem[]> {
  const groups = Object.fromEntries(TOPIC_MATERIAL_CATEGORIES.map(category => [category, [] as TopicMaterialItem[]])) as Record<TopicMaterialCategory, TopicMaterialItem[]>;
  for (const item of items) groups[item.category].push(item);
  return groups;
}

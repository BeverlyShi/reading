import type { Book } from '@/types/book';
import { outputTopicRels, topicMaterialBookIds, topicOutputs } from '@/services/topics/topicStats';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

export type ReferenceTarget = { target: string; title: string; bookId?: string; type: WikiPage['type'] | 'book' };
export type ReferenceLibrary = { books: Book[]; index: WikiIndex };
/** 补全里的五类：原文、总结（内容总结 + 主题总结）、概念、实体、主题；摘录不进 */
export type ReferenceKind = 'book' | 'summary' | 'concept' | 'entity' | 'topic';
export type ReferenceItem = ReferenceTarget & {
  kind: ReferenceKind;
  /** 右侧浅灰小字「类型 · 挂在哪」 */
  detail: string;
  /** 排序用的最近时间：页面取修改时间，书取最近阅读 / 首次打开 / 加入书库里最晚的那个 */
  recent: number;
  /** 所在分组的标题；平铺后 UI 据此在组首出一次分组标题 */
  group: string;
};
export type ReferenceGroup = { label: string; items: ReferenceItem[] };

/** 打字后的分组顺序与标题 */
const KIND_ORDER: Array<[ReferenceKind, string]> = [
  ['book', '原文'], ['summary', '总结'], ['concept', '概念'], ['entity', '实体'], ['topic', '主题'],
];
const SCOPE_LIMIT = 6;
const RECENT_LIMIT = 4;
const GROUP_LIMIT = 5;

/** 路径索引与标题索引可能指向同一对象；截取候选前先按页面身份去重。 */
export function matchPages(pages: WikiPage[], query: string): WikiPage[] {
  const q = query.trim().toLowerCase();
  return [...new Map(pages.map(page => [page.rel, page])).values()]
    .filter(page => page.title.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q))
      || (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0))
    .slice(0, 8);
}

/**
 * 编辑器没被告知所在主题时，从当前页推：主题页自己就是本主题，主题总结取它挂的第一个主题，
 * 其余推不出来。
 */
export function inferTopicRel(index: WikiIndex, currentRel: string | undefined): string | undefined {
  const page = currentRel ? index.byRel.get(currentRel) : undefined;
  if (!page) return undefined;
  if (page.type === 'question') return page.rel;
  if (page.type === 'output') return outputTopicRels(page, index)[0];
  return undefined;
}

function bookRecent(book: Book): number {
  return Math.max(book.progress?.lastReadAt ?? 0, book.firstOpenedAt ?? 0, book.createdAt ?? 0);
}

function pageKind(page: WikiPage): ReferenceKind | null {
  switch (page.type) {
    case 'source': case 'output': return 'summary';
    case 'concept': return 'concept';
    case 'entity': return 'entity';
    case 'question': return 'topic';
    default: return null;
  }
}

/** 本主题的内容：收录的书、本主题的总结、这些书的内容总结、总结正文里引用到的概念 / 实体 */
function topicScopeKeys(index: WikiIndex, books: Book[], topic: WikiPage): Set<string> {
  const keys = new Set<string>();
  const bookIds = topicMaterialBookIds(topic, books);
  for (const id of bookIds) {
    keys.add(`book:${id}`);
    for (const rel of index.bookIdToSources.get(id) ?? []) if (index.byRel.get(rel)?.type === 'source') keys.add(rel);
  }
  for (const output of topicOutputs(index, topic.rel)) {
    keys.add(output.rel);
    for (const rel of output.outLinks) {
      const type = index.byRel.get(rel)?.type;
      if (type === 'concept' || type === 'entity') keys.add(rel);
    }
  }
  return keys;
}

function byRecent(a: ReferenceItem, b: ReferenceItem): number {
  return b.recent - a.recent;
}

/**
 * `[[` 补全的候选：给定全库索引、书库、当前页、本主题与查询，出分组后的列表。
 * 没打字时先「本主题」（≤6）再「最近」（≤4）；打字后按 原文 → 总结 → 概念 → 实体 → 主题 分组，
 * 组内标题以查询开头的在前、再按最近，每组 ≤5，空组不出。摘录与当前页不进。
 */
export function referenceGroups({ index, books, currentRel, topicRel, query }: {
  index: WikiIndex;
  books: Book[];
  currentRel?: string;
  topicRel?: string;
  query: string;
}): ReferenceGroup[] {
  const titleOf = (rel: string) => index.byRel.get(rel)?.title;
  const bookTopics = buildBookTopicIndex(index);
  const bookById = new Map(books.map(book => [book.id, book]));
  const candidates: ReferenceItem[] = [];
  for (const book of bookById.values()) {
    const topic = (bookTopics.get(book.id) ?? []).map(titleOf).find(Boolean);
    candidates.push({
      target: `book:${book.id}`, title: book.title, bookId: book.id, type: 'book', kind: 'book',
      detail: topic ? `原文 · ${topic}` : '原文', recent: bookRecent(book), group: '',
    });
  }
  for (const page of index.byRel.values()) {
    const kind = pageKind(page);
    if (!kind || page.rel === currentRel) continue;
    let detail = kind === 'concept' ? '概念' : kind === 'entity' ? '实体' : '主题';
    if (page.type === 'output') {
      const topic = outputTopicRels(page, index).map(titleOf).find(Boolean);
      detail = topic ? `总结 · ${topic}` : '总结';
    } else if (page.type === 'source') {
      const bookTitle = page.bookId ? bookById.get(page.bookId)?.title : undefined;
      detail = bookTitle ? `内容总结 · 《${bookTitle}》` : '内容总结';
    }
    candidates.push({
      target: page.rel, title: page.title, type: page.type, kind, detail, recent: page.mtimeMs ?? 0, group: '',
      ...(page.type === 'source' && page.bookId ? { bookId: page.bookId } : {}),
    });
  }

  const q = query.trim().toLowerCase();
  const groups: ReferenceGroup[] = [];
  const push = (label: string, items: ReferenceItem[]) => {
    if (items.length) groups.push({ label, items: items.map(item => ({ ...item, group: label })) });
  };
  if (!q) {
    const topic = topicRel ? index.byRel.get(topicRel) : undefined;
    const scope = topic?.type === 'question' ? topicScopeKeys(index, books, topic) : new Set<string>();
    if (topic?.type === 'question') {
      push(`本主题 · ${topic.title}`, candidates.filter(item => scope.has(item.target)).sort(byRecent).slice(0, SCOPE_LIMIT));
    }
    push('最近', candidates.filter(item => !scope.has(item.target)).sort(byRecent).slice(0, RECENT_LIMIT));
    return groups;
  }
  const matched = candidates.filter(item => item.title.toLowerCase().includes(q));
  for (const [kind, label] of KIND_ORDER) {
    push(label, matched.filter(item => item.kind === kind)
      .sort((a, b) => Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q)) || byRecent(a, b))
      .slice(0, GROUP_LIMIT));
  }
  return groups;
}

export function referenceAttrs(reference: ReferenceTarget) {
  return {
    raw: `[[${reference.target}|${reference.title}]]`, target: reference.target,
    alias: reference.title, bookId: reference.bookId ?? null, blockId: null,
  };
}

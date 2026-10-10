import type { Book } from '@/types/book';
import i18n from '@/i18n';
import { outputTopicRels, topicMaterialBookIds, topicOutputs } from '@/services/topics/topicStats';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';

export type ReferenceTarget = { target: string; title: string; bookId?: string; type: WikiPage['type'] | 'book' };
export type ReferenceLibrary = { books: Book[]; index: WikiIndex };
/** 补全里的五类：原文、总结（主题总结）、概念、实体、主题；摘录不进 */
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

/** 打字后的分组顺序；标题取 editor 文案 wikiLink.kind.<kind> */
const KIND_ORDER: ReferenceKind[] = ['book', 'summary', 'concept', 'entity', 'topic'];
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

/** 书的最近时间：最近阅读 / 首次打开 / 加入书库里最晚的那个 */
export function bookRecent(book: Book): number {
  return Math.max(book.progress?.lastReadAt ?? 0, book.firstOpenedAt ?? 0, book.createdAt ?? 0);
}

/** 生成「类型 · 挂在哪」要查的表：书库按 id、书 → 收下它的主题 */
export type ReferenceDetailContext = {
  index: WikiIndex;
  bookById: Map<string, { title: string }>;
  bookTopics: Map<string, string[]>;
};

export function referenceDetailContext(index: WikiIndex, books: Array<{ id: string; title: string }>): ReferenceDetailContext {
  return { index, bookById: new Map(books.map(book => [book.id, book])), bookTopics: buildBookTopicIndex(index) };
}

/** 原文的「类型 · 挂在哪」：挂在收下它的第一个主题 */
export function bookReferenceDetail(bookId: string, { index, bookTopics }: ReferenceDetailContext): string {
  const topic = (bookTopics.get(bookId) ?? []).map(rel => index.byRel.get(rel)?.title).find(Boolean);
  return topic ? i18n.t('editor:wikiLink.detailIn', { kind: i18n.t('editor:wikiLink.kind.book'), where: topic }) : i18n.t('editor:wikiLink.kind.book');
}

/** 页面的「类型 · 挂在哪」：主题总结挂主题，摘录挂原文书名，其余只有类型 */
export function pageReferenceDetail(page: WikiPage, { index, bookById }: ReferenceDetailContext): string {
  switch (page.type) {
    case 'output': {
      const topic = outputTopicRels(page, index).map(rel => index.byRel.get(rel)?.title).find(Boolean);
      return topic ? i18n.t('editor:wikiLink.detailIn', { kind: i18n.t('editor:wikiLink.kind.summary'), where: topic }) : i18n.t('editor:wikiLink.kind.summary');
    }
    case 'excerpt': {
      const bookTitle = page.bookId ? bookById.get(page.bookId)?.title : undefined;
      return bookTitle ? i18n.t('editor:wikiLink.excerptOf', { title: bookTitle }) : i18n.t('editor:wikiLink.kind.excerpt');
    }
    case 'concept': return i18n.t('editor:wikiLink.kind.concept');
    case 'entity': return i18n.t('editor:wikiLink.kind.entity');
    case 'question': return i18n.t('editor:wikiLink.kind.topic');
    default: return '';
  }
}

function pageKind(page: WikiPage): ReferenceKind | null {
  switch (page.type) {
    case 'output': return 'summary';
    case 'concept': return 'concept';
    case 'entity': return 'entity';
    case 'question': return 'topic';
    default: return null;
  }
}

/** 本主题的内容：收录的书、本主题的总结、总结正文里引用到的概念 / 实体 */
function topicScopeKeys(index: WikiIndex, books: Book[], topic: WikiPage): Set<string> {
  const keys = new Set<string>();
  const bookIds = topicMaterialBookIds(topic, books);
  for (const id of bookIds) keys.add(`book:${id}`);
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
  const detailContext = referenceDetailContext(index, books);
  const candidates: ReferenceItem[] = [];
  for (const book of new Map(books.map(book => [book.id, book])).values()) {
    candidates.push({
      target: `book:${book.id}`, title: book.title, bookId: book.id, type: 'book', kind: 'book',
      detail: bookReferenceDetail(book.id, detailContext), recent: bookRecent(book), group: '',
    });
  }
  for (const page of index.byRel.values()) {
    const kind = pageKind(page);
    if (!kind || page.rel === currentRel) continue;
    candidates.push({
      target: page.rel, title: page.title, type: page.type, kind, detail: pageReferenceDetail(page, detailContext),
      recent: page.mtimeMs ?? 0, group: '',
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
      push(i18n.t('editor:wikiLink.thisTopicNamed', { title: topic.title }), candidates.filter(item => scope.has(item.target)).sort(byRecent).slice(0, SCOPE_LIMIT));
    }
    push(i18n.t('editor:wikiLink.recent'), candidates.filter(item => !scope.has(item.target)).sort(byRecent).slice(0, RECENT_LIMIT));
    return groups;
  }
  const matched = candidates.filter(item => item.title.toLowerCase().includes(q));
  for (const kind of KIND_ORDER) {
    push(i18n.t(`editor:wikiLink.kind.${kind}`), matched.filter(item => item.kind === kind)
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

/** 斜杠「引用」能选的来源：原文（标签里读得了的格式）、总结、概念、实体；摘录、主题不进 */
export type CiteSourceKind = 'book' | 'summary' | 'concept' | 'entity';
export type CiteSourceItem = {
  /** 在工作区里开哪个标签：wiki 页 rel 或 `book:<id>` */
  rel: string;
  title: string;
  kind: CiteSourceKind;
  /** 右侧浅灰小字：原文 · EPUB / 总结 / 概念 / 实体 */
  detail: string;
  recent: number;
};
export type CiteSourceGroup = { label: string; items: CiteSourceItem[] };

const CITE_GROUP_LIMIT = 8;
const CITE_PAGE_KIND: Partial<Record<WikiPage['type'], CiteSourceKind>> = { output: 'summary', concept: 'concept', entity: 'entity' };
const CITE_BOOK_FORMATS = new Set(['article', 'pdf', 'epub']);
const CITE_FORMAT_LABEL: Record<string, 'article' | 'pdf' | 'epub'> = { article: 'article', pdf: 'pdf', epub: 'epub' };

/**
 * 斜杠「引用」弹窗的候选：全库都能引，分「本主题」与「全库」两组（本主题在前，范围同 `[[` 补全的本主题）；
 * 打字后两组都按标题筛，标题以查询开头的在前、再按最近，每组 ≤8。正在写的那一页自己不进。
 */
export function citeSourceGroups({ index, books, currentRel, topicRel, query }: {
  index: WikiIndex;
  books: Book[];
  currentRel?: string;
  topicRel?: string;
  query: string;
}): CiteSourceGroup[] {
  const items: CiteSourceItem[] = [];
  for (const book of new Map(books.map(item => [item.id, item])).values()) {
    if (!CITE_BOOK_FORMATS.has(book.format)) continue;
    items.push({ rel: `book:${book.id}`, title: book.title, kind: 'book', detail: i18n.t('editor:wikiLink.detailIn', { kind: i18n.t('editor:wikiLink.kind.book'), where: i18n.t(`editor:wikiLink.format.${CITE_FORMAT_LABEL[book.format]}`) }), recent: bookRecent(book) });
  }
  for (const page of index.byRel.values()) {
    const kind = CITE_PAGE_KIND[page.type];
    if (!kind || page.rel === currentRel) continue;
    items.push({ rel: page.rel, title: page.title, kind, detail: i18n.t(`editor:wikiLink.kind.${kind}`), recent: page.mtimeMs ?? 0 });
  }
  const unique = [...new Map(items.map(item => [item.rel, item])).values()];
  const q = query.trim().toLowerCase();
  const matched = q ? unique.filter(item => item.title.toLowerCase().includes(q)) : unique;
  const order = (a: CiteSourceItem, b: CiteSourceItem) =>
    (q ? Number(!a.title.toLowerCase().startsWith(q)) - Number(!b.title.toLowerCase().startsWith(q)) : 0) || b.recent - a.recent;

  const topic = topicRel ? index.byRel.get(topicRel) : undefined;
  const scope = topic?.type === 'question' ? topicScopeKeys(index, books, topic) : new Set<string>();
  const groups: CiteSourceGroup[] = [];
  const inTopic = matched.filter(item => scope.has(item.rel)).sort(order).slice(0, CITE_GROUP_LIMIT);
  const rest = matched.filter(item => !scope.has(item.rel)).sort(order).slice(0, CITE_GROUP_LIMIT);
  if (inTopic.length) groups.push({ label: i18n.t('editor:wikiLink.thisTopic'), items: inTopic });
  if (rest.length) groups.push({ label: i18n.t('editor:wikiLink.wholeLibrary'), items: rest });
  return groups;
}

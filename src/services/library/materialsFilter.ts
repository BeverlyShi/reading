/**
 * materialsFilter — 资料列表的筛选、搜索与排序纯函数。
 *
 * 从原书架页挪过来：格式与主题两组筛选之间是「且」、组内是「或」，主题那组的归属口径与主题页
 * 资料栏一致（见 buildBookTopicIndex）。「未归类」是主题那组里的一项（UNCLASSIFIED），和真主题一样参与「或」。
 */

import type { Book } from '@/types/book';
import i18n from '@/i18n';

export type MaterialsSort = 'newest' | 'oldest';

/** 资料格式的展示名（transcript 归音视频），照原型 core.js 的 fmtName。取值时才翻译（getter），跟随界面语言 */
export const FORMAT_NAME: Record<Book['format'], string> = {
  get article() { return i18n.t('materials:format.article'); },
  epub: 'EPUB',
  get transcript() { return i18n.t('materials:format.transcript'); },
  pdf: 'PDF',
  get photos() { return i18n.t('materials:format.photos'); },
};

/** 格式筛选的全集与它们的类型色（与设计规范 v1.1 的内容类型色同一份） */
export const FORMAT_OPTIONS: Array<{ value: Book['format']; label: string; color: string }> = [
  { value: 'epub', get label() { return i18n.t('materials:formatOption.epub'); }, color: 'var(--type-epub)' },
  { value: 'pdf', label: 'PDF', color: 'var(--type-pdf)' },
  { value: 'article', get label() { return i18n.t('materials:formatOption.article'); }, color: 'var(--type-article)' },
  { value: 'transcript', get label() { return i18n.t('materials:formatOption.transcript'); }, color: 'var(--type-video)' },
  { value: 'photos', get label() { return i18n.t('materials:formatOption.photos'); }, color: 'var(--type-epub)' },
];

/** 来源域名：去掉 www. 前缀，取不到（没有 sourceUrl / 不是合法 URL）就是 null */
export function sourceHost(url?: string): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function sortBooksByCreatedAt<T extends Pick<Book, 'createdAt'>>(books: T[], order: MaterialsSort): T[] {
  return [...books].sort((a, b) => {
    const delta = a.createdAt - b.createdAt;
    return order === 'newest' ? -delta : delta;
  });
}

/** 搜索：标题或来源域名包含关键词（不分大小写）；空关键词不筛 */
export function matchesMaterialQuery(book: Pick<Book, 'title' | 'sourceUrl'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return book.title.toLowerCase().includes(q) || (sourceHost(book.sourceUrl) ?? '').toLowerCase().includes(q);
}

/** 主题筛选里的「未归类」：不属于任何主题的资料 */
export const UNCLASSIFIED = '__unclassified';

/** 两组筛选之间是「且」，组内是「或」；空的那组等于不筛 */
export function filterBooks<T extends Pick<Book, 'id' | 'format'>>(
  books: T[],
  filters: { formats: string[]; topics: string[] },
  bookTopics: Map<string, string[]>,
): T[] {
  return books.filter(book => {
    if (filters.formats.length > 0 && !filters.formats.includes(book.format)) return false;
    if (filters.topics.length === 0) return true;
    const rels = bookTopics.get(book.id) ?? [];
    if (rels.length === 0) return filters.topics.includes(UNCLASSIFIED);
    return rels.some(rel => filters.topics.includes(rel));
  });
}

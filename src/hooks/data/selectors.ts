/**
 * 窄订阅 hook 的纯选择函数（hook 本体见 ./index.ts）。单独成文件：测试替身（./testing.ts）按同一套口径从静态数据里取值。
 */
import type { ReadingProgress } from '@reading/core/api';
import { EMPTY_BACKLINKS, type CachedBook, type CachedPage, type EntitySnapshot } from '@/stores/entityCache';
import type { WikiPageType } from '@/services/wiki/wikiIndex';
import { topicDirOf } from '@/services/wiki/wikiLayout';
import { normalizeLinkTarget } from '@/services/wiki/links';

export interface PageFilter {
  type?: WikiPageType;
  /** 页头 topic，或所在主题文件夹（rel 形如 `主题名/…`） */
  topic?: string;
  /** 只要这个目录下（含子目录）的 */
  dir?: string;
  /** 挂着这份资料的（bookId / bookIds / referenceBooks 任一命中） */
  bookId?: string;
}

export const EMPTY_PAGES: readonly CachedPage[] = Object.freeze([]);

function matches(page: CachedPage, f: PageFilter): boolean {
  if (f.type && page.type !== f.type) return false;
  if (f.topic && page.topic !== f.topic && topicDirOf(page.rel) !== f.topic) return false;
  if (f.dir && !page.rel.startsWith(`${f.dir.replace(/\/$/, '')}/`)) return false;
  if (f.bookId && page.bookId !== f.bookId && !(page.bookIds ?? []).includes(f.bookId) && !(f.bookId in (page.referenceBooks ?? {}))) return false;
  return true;
}

export const selectPage = (s: EntitySnapshot, rel: string | null | undefined): CachedPage | null =>
  (rel ? s.pages.get(rel) ?? null : null);

export function selectPages(s: EntitySnapshot, rels: readonly string[]): CachedPage[] {
  const list: CachedPage[] = [];
  for (const rel of rels) { const p = s.pages.get(rel); if (p) list.push(p); }
  return list;
}

export function selectPageList(s: EntitySnapshot, filter: PageFilter): CachedPage[] {
  const list: CachedPage[] = [];
  for (const page of s.pages.values()) if (matches(page, filter)) list.push(page);
  return list;
}

export function selectTopicPages(s: EntitySnapshot, topic: string | null | undefined, type?: WikiPageType): readonly CachedPage[] {
  if (!topic) return EMPTY_PAGES;
  return selectPageList(s, { topic, type });
}

export const selectBacklinks = (s: EntitySnapshot, rel: string | null | undefined): readonly string[] =>
  (rel ? s.backlinks.get(rel) ?? EMPTY_BACKLINKS : EMPTY_BACKLINKS);

export function selectPageNames(s: EntitySnapshot): Map<string, string[]> {
  const names = new Map<string, string[]>();
  for (const page of s.pages.values()) {
    const key = normalizeLinkTarget(page.title);
    const bucket = names.get(key);
    if (bucket) bucket.push(page.rel);
    else names.set(key, [page.rel]);
  }
  return names;
}

/** 口径同 services/wiki/topicBookIndex：主题页头 book_ids */
export function selectTopicsOfBooks(s: EntitySnapshot): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const page of s.pages.values()) {
    if (page.type !== 'question') continue;
    for (const bookId of new Set(page.bookIds ?? [])) {
      const rels = result.get(bookId);
      if (!rels) result.set(bookId, [page.rel]);
      else if (!rels.includes(page.rel)) rels.push(page.rel);
    }
  }
  return result;
}

export function selectTopicsOfBook(s: EntitySnapshot, bookId: string | null | undefined): readonly string[] {
  if (!bookId) return EMPTY_BACKLINKS;
  const rels: string[] = [];
  for (const page of s.pages.values()) {
    if (page.type === 'question' && (page.bookIds ?? []).includes(bookId) && !rels.includes(page.rel)) rels.push(page.rel);
  }
  return rels.length ? rels : EMPTY_BACKLINKS;
}

export const selectBook = (s: EntitySnapshot, id: string | null | undefined): CachedBook | undefined =>
  (id ? s.books.get(id) : undefined);

export const selectProgress = (s: EntitySnapshot, bookId: string | null | undefined): ReadingProgress | null =>
  (bookId ? s.progress.get(bookId) ?? null : null);

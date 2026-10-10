import type { TocItem } from '@/types/book';
import { normalizeHref } from '@/utils/hrefUtils';

// TOC label keywords (lowercase match) that indicate non-content pages
const NON_CONTENT_LABEL_KEYWORDS = [
  'contents', 'table of contents', 'toc',
  '目录', '内容', '索引', // i18n-exception: 匹配用户内容（EPUB 目录里的中文章节名）
  'copyright', 'copyrights', '版权', '版权页', // i18n-exception: 匹配用户内容（EPUB 目录里的中文章节名）
  'cover', 'front cover', '封面', // i18n-exception: 匹配用户内容（EPUB 目录里的中文章节名）
  'title page', 'titlepage', 'colophon', 'imprint', '扉页', '出版', '版本', // i18n-exception: 匹配用户内容（EPUB 目录里的中文章节名）
] as const;

// TOC href filename keywords (lowercase match, extension stripped)
const NON_CONTENT_HREF_KEYWORDS = [
  'cover', 'toc', 'contents', 'copyright', 'colophon',
  'titlepage', 'title_page', 'title-page',
  'imprint', 'rights',
] as const;

function isNonContentTocItem(item: TocItem): boolean {
  const labelLower = item.label.trim().toLowerCase();
  const hrefStem   = normalizeHref(item.href).toLowerCase().replace(/\.[^.]+$/, '');

  return (
    NON_CONTENT_LABEL_KEYWORDS.some(kw => labelLower.includes(kw)) ||
    NON_CONTENT_HREF_KEYWORDS.some(kw => hrefStem.includes(kw))
  );
}

/**
 * Returns the href of the first "real content" chapter in the TOC,
 * skipping cover/copyright/toc pages at the top level.
 * Returns null if toc is empty or every top-level entry is filtered out
 * (caller should treat null as "no boundary — don't skip anything").
 */
export function findFirstContentHref(toc: TocItem[]): string | null {
  if (!toc || toc.length === 0) return null;
  for (const item of toc) {
    if (!isNonContentTocItem(item)) return item.href;
  }
  return null; // all top-level entries filtered → degrade, no boundary
}

/**
 * Returns true if `href` appears in the EPUB spine before the first
 * real content chapter, meaning AI generation should be skipped for it.
 *
 * Falls back to false (don't skip) in every uncertain/degenerate case:
 * - no TOC, no boundary found, spine item not located.
 */
export function isBeforeFirstContent(
  href: string,
  book: { toc?: TocItem[] },
  epubBook: unknown,
): boolean {
  const toc = book.toc;
  if (!toc || toc.length === 0) return false;

  const firstContentHref = findFirstContentHref(toc);
  if (!firstContentHref) return false;

  const spineItems: unknown[] =
    ((epubBook as { spine?: { items?: unknown[] } })?.spine?.items) ?? [];
  if (spineItems.length === 0) return false;

  const normFirst = normalizeHref(firstContentHref);

  const firstContentIndex = spineItems.findIndex(
    (item) => {
      const i = item as { href?: string; canonical?: string };
      return (
        normalizeHref(i.href ?? '') === normFirst ||
        normalizeHref(i.canonical ?? '') === normFirst
      );
    },
  );
  if (firstContentIndex === -1) return false;

  const normCurrent = normalizeHref(href);
  const currentIndex = spineItems.findIndex(
    (item) => {
      const i = item as { href?: string; canonical?: string };
      return (
        normalizeHref(i.href ?? '') === normCurrent ||
        normalizeHref(i.canonical ?? '') === normCurrent
      );
    },
  );
  if (currentIndex === -1) return false;

  return currentIndex < firstContentIndex;
}

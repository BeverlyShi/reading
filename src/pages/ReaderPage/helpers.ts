import { matchesLocation } from '@/components/TocPanel';
import type { TocItem } from '@/types/book';

// ── TOC helpers ────────────────────────────────────────────────────────────

export function findActiveHref(toc: TocItem[], locationHref: string): string | null {
  for (const item of toc) {
    if (matchesLocation(item.href, locationHref)) return item.href;
    const found = findActiveHref(item.subitems, locationHref);
    if (found) return found;
  }
  return null;
}

export function findChapterLabel(toc: TocItem[], locationHref: string): string {
  for (const item of toc) {
    if (matchesLocation(item.href, locationHref)) return item.label;
    const found = findChapterLabel(item.subitems, locationHref);
    if (found) return found;
  }
  return '';
}

// ── Reader area dimension helpers ───────────────────────────────────────────

/** Fallback dimensions used when the reader/content area ref is not yet attached to the DOM. */
const READER_AREA_FALLBACK_WIDTH = 800;
const READER_AREA_FALLBACK_HEIGHT = 600;

export function getReaderWidth(el: HTMLDivElement | null): number {
  return el?.offsetWidth ?? READER_AREA_FALLBACK_WIDTH;
}

export function getReaderHeight(el: HTMLDivElement | null): number {
  return el?.offsetHeight ?? READER_AREA_FALLBACK_HEIGHT;
}

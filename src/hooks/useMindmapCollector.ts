import { useCallback, useEffect, useRef } from 'react';
import type { EpubLocation } from './useEpub';
import type { Book, TocItem } from '@/types/book';
import { useMindmapStore } from '@/stores/mindmapStore';
import { createPendingBatch } from '@/services/mindmapService';

const MIN_TEXT_LEN = 100;

// ── Utilities ──────────────────────────────────────────────────────────────

export function normalizeHref(href: string): string {
  if (!href) return '';
  // Strip fragment and query, keep only the filename portion
  const parts = href.split('#')[0].split('?')[0].split('/');
  return parts[parts.length - 1] ?? '';
}

// Extract full chapter text via epubjs spine API.
// Exported so ReaderPage can pass it as startFirstGeneration's extractText callback.
export async function extractChapterText(book: any, href: string): Promise<string> {
  if (!book || !href) return '';
  try {
    const item = book.spine.get(href);
    if (!item) return '';
    await item.load(book.load.bind(book));
    const text = item.document?.body?.innerText ?? '';
    item.unload();
    return text;
  } catch {
    return '';
  }
}

function findChapterTitle(items: TocItem[], href: string): string {
  for (const item of items) {
    if (normalizeHref(item.href) === normalizeHref(href)) return item.label;
    const sub = findChapterTitle(item.subitems, href);
    if (sub) return sub;
  }
  return '';
}

// ── Hook ───────────────────────────────────────────────────────────────────

interface UseMindmapCollectorResult {
  manualSync: () => void;
}

export function useMindmapCollector(
  location: EpubLocation | null,
  getBook: () => any,
  book: Book | null,
): UseMindmapCollectorResult {
  const store = useMindmapStore();

  // Stable refs so callbacks always see current values without re-creating
  const bookRef    = useRef(book);
  bookRef.current  = book;
  const getBookRef    = useRef(getBook);
  getBookRef.current  = getBook;
  const storeRef    = useRef(store);
  storeRef.current  = store;

  // href of the chapter the user is currently reading
  const prevHrefRef = useRef<string | null>(null);

  // Chapters already sent to AI (in this session or previous sessions)
  const triggeredChapters = useRef(new Set<string>());

  // Sync from store meta when it loads so we skip already-generated chapters
  useEffect(() => {
    if (!store.meta) return;
    store.meta.generatedChapters.forEach(href => {
      triggeredChapters.current.add(normalizeHref(href));
    });
  }, [store.meta]);

  // Core dispatcher: extract text for href and call triggerIncrementalUpdate.
  // Stable identity (empty deps) — reads mutable state via refs.
  const flush = useCallback(async (href: string) => {
    const currentBook = bookRef.current;
    const epubBook    = getBookRef.current();
    if (!currentBook || !epubBook) return;

    const norm = normalizeHref(href);
    if (!norm || triggeredChapters.current.has(norm)) return;

    const text = await extractChapterText(epubBook, href);
    if (text.length < MIN_TEXT_LEN) return;

    // Mark before the async AI call to prevent duplicate sends
    triggeredChapters.current.add(norm);

    const chapterTitle = findChapterTitle(currentBook.toc ?? [], href) || href;

    await storeRef.current.triggerIncrementalUpdate(currentBook, {
      text,
      chapterHref: href,
      chapterTitle,
      cfiStart: '',
      cfiEnd: '',
    });
  }, []);

  // Chapter switch detection: flush the chapter we just left, then update ref
  useEffect(() => {
    if (!location?.href) return;
    const currentHref = location.href;
    const prevHref    = prevHrefRef.current;

    if (prevHref !== null && normalizeHref(prevHref) !== normalizeHref(currentHref)) {
      // Order is critical: flush old chapter BEFORE updating prevHrefRef
      flush(prevHref).catch(() => {});
    }

    prevHrefRef.current = currentHref;
  }, [location?.href, flush]);

  // Unmount cleanup: write a pending batch for the current chapter if it
  // hasn't been sent yet, so processPendingBatches can pick it up on restart.
  // Cannot await async calls in cleanup — fire-and-forget into the DB only.
  useEffect(() => {
    return () => {
      const href = prevHrefRef.current;
      if (!href) return;
      if (triggeredChapters.current.has(normalizeHref(href))) return;

      const currentBook = bookRef.current;
      const epubBook    = getBookRef.current();
      if (!currentBook || !epubBook) return;

      extractChapterText(epubBook, href).then(text => {
        if (text.length >= MIN_TEXT_LEN && bookRef.current) {
          createPendingBatch({
            id: crypto.randomUUID(),
            bookId: bookRef.current.id,
            chapterHref: href,
            textContent: text,
            cfiStart: null,
            cfiEnd: null,
          }).catch(() => {});
        }
      }).catch(() => {});
    };
  }, []); // intentionally empty: runs only on unmount, reads via refs

  const manualSync = useCallback(() => {
    const href = prevHrefRef.current ?? location?.href;
    if (href) flush(href).catch(() => {});
  }, [flush, location?.href]);

  return { manualSync };
}

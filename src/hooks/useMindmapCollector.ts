import { useCallback, useEffect, useRef } from 'react';
import type { EpubLocation } from './useEpub';
import type { Book, TocItem } from '@/types/book';
import { useMindmapStore } from '@/stores/mindmapStore';
import { createPendingBatch } from '@/services/mindmapService';
import { normalizeHref } from '@/utils/hrefUtils';

export { normalizeHref } from '@/utils/hrefUtils';

const MIN_TEXT_LEN = 100;

// ── Utilities ──────────────────────────────────────────────────────────────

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
  const bookRef   = useRef(book);
  bookRef.current = book;
  const getBookRef   = useRef(getBook);
  getBookRef.current = getBook;
  const storeRef   = useRef(store);
  storeRef.current = store;

  // #3: track full previous location so we have CFI data at the moment of chapter switch
  const prevLocationRef = useRef<EpubLocation | null>(null);
  // CFI recorded when we FIRST entered the current chapter (start boundary for the batch)
  const chapterStartCfiRef = useRef<string | null>(null);

  // Chapters already sent to AI (this session or previous sessions)
  const triggeredChapters = useRef(new Set<string>());

  // Sync from store meta so we skip already-generated chapters on app restart
  useEffect(() => {
    if (!store.meta) return;
    store.meta.generatedChapters.forEach(href => {
      triggeredChapters.current.add(normalizeHref(href));
    });
  }, [store.meta]);

  // Core dispatcher: extract text and call triggerIncrementalUpdate.
  // #2: only mark chapter triggered if the batch was confirmed written to DB (returns true).
  // Stable identity (empty deps) — reads mutable state via refs.
  const flush = useCallback(async (
    href: string,
    cfiStart: string | null,
    cfiEnd: string | null,
  ) => {
    const currentBook = bookRef.current;
    const epubBook    = getBookRef.current();
    if (!currentBook || !epubBook) return;

    const norm = normalizeHref(href);
    if (!norm || triggeredChapters.current.has(norm)) return;

    const text = await extractChapterText(epubBook, href);
    if (text.length < MIN_TEXT_LEN) return;

    const chapterTitle = findChapterTitle(currentBook.toc ?? [], href) || href;

    // #2: mark only after confirmed DB write (batchQueued = true)
    const queued = await storeRef.current.triggerIncrementalUpdate(currentBook, {
      text,
      chapterHref: href,
      chapterTitle,
      cfiStart,
      cfiEnd,
    });

    if (queued) triggeredChapters.current.add(norm);
  }, []);

  // Chapter switch + CFI tracking.
  // Depends on full `location` object so prevLocationRef captures the last CFI
  // of the departing chapter at the moment the next chapter loads.
  useEffect(() => {
    if (!location) return;

    const prev = prevLocationRef.current;

    if (prev === null) {
      // First location: record chapter entry CFI
      chapterStartCfiRef.current = location.cfi;
    } else if (normalizeHref(prev.href) !== normalizeHref(location.href)) {
      // Chapter switched: flush the chapter we just left using its start/end CFIs.
      // #3: prev.cfi is the last page of the old chapter; chapterStartCfiRef is its entry.
      flush(prev.href, chapterStartCfiRef.current, prev.cfi).catch(() => {});
      // Record entry CFI of the new chapter
      chapterStartCfiRef.current = location.cfi;
    }
    // Always update to keep prevLocationRef holding the latest location
    prevLocationRef.current = location;
  }, [location, flush]);

  // Unmount cleanup: write pending batch (no AI call) for the current chapter
  // if it hasn't been sent yet, so processPendingBatches picks it up on restart.
  // Cannot await in cleanup — fire-and-forget into the DB only.
  useEffect(() => {
    return () => {
      const prev = prevLocationRef.current;
      if (!prev?.href) return;
      if (triggeredChapters.current.has(normalizeHref(prev.href))) return;

      const currentBook = bookRef.current;
      const epubBook    = getBookRef.current();
      if (!currentBook || !epubBook) return;

      // #3: include real CFI boundaries in the pending batch
      const startCfi = chapterStartCfiRef.current;
      const endCfi   = prev.cfi;

      extractChapterText(epubBook, prev.href).then(text => {
        if (text.length >= MIN_TEXT_LEN && bookRef.current) {
          createPendingBatch({
            id: crypto.randomUUID(),
            bookId: bookRef.current.id,
            chapterHref: prev.href,
            textContent: text,
            cfiStart: startCfi,
            cfiEnd: endCfi,
          }).catch(() => {});
        }
      }).catch(() => {});
    };
  }, []); // intentionally empty: runs only on unmount, reads via refs

  const manualSync = useCallback(() => {
    const prev = prevLocationRef.current;
    if (!prev?.href) return;
    // For manual sync: flush the current chapter (start = entry CFI, end = current CFI)
    flush(prev.href, chapterStartCfiRef.current, prev.cfi).catch(() => {});
  }, [flush]);

  return { manualSync };
}

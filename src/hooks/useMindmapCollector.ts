import { useCallback, useEffect, useRef } from 'react';
import type { EpubLocation } from './useEpub';
import type { Book, TocItem } from '@/types/book';
import { useMindmapStore } from '@/stores/mindmapStore';
import { createPendingBatch } from '@/services/mindmapService';
import { normalizeHref } from '@/utils/hrefUtils';
import {
  createMindmapTrace,
  mindmapDebug,
  mindmapError,
  mindmapWarn,
  summarizeText,
} from '@/utils/mindmapDebug';
import { isBeforeFirstContent } from '@/utils/epubContentUtils';

export { normalizeHref } from '@/utils/hrefUtils';

const MIN_TEXT_LEN = 100;

// ── Utilities ──────────────────────────────────────────────────────────────

// Extract full chapter text via epubjs spine API.
// Exported so ReaderPage can pass it as startFirstGeneration's extractText callback.
//
// Reliability notes:
// - `book.spine.get(href)` matches by item.href / item.idref / item.canonical;
//   we add a filename-based fallback for cross-format tolerance.
// - epubjs v0.3.93 stores the loaded document on `item.document` in some paths
//   and `item.contents` in others, and `item.load()` resolves with the
//   Document/Element directly — we try all three.
// - XHTML parsed as `application/xhtml+xml` produces an XMLDocument, on which
//   `document.body` always returns null (Document.body is HTMLDocument-only).
//   We fall back through `getElementsByTagName('body')[0]` and then
//   `documentElement` so any of those paths yields the chapter text.
export async function extractChapterText(book: any, href: string): Promise<string> {
  const traceId = createMindmapTrace('extract');
  mindmapDebug(traceId, 'extractChapterText:start', { href, hasBook: !!book });
  if (!book || !href) return '';
  try {
    let item = book.spine.get(href);
    if (!item) {
      const norm = normalizeHref(href);
      item = (book.spine.items as any[] | undefined)?.find(
        (i: any) => normalizeHref(i.href ?? '') === norm || normalizeHref(i.canonical ?? '') === norm,
      ) ?? null;
    }
    if (!item) {
      mindmapWarn(traceId, 'extractChapterText:spineItemNotFound', { href });
      return '';
    }

    const loaded = await item.load(book.load.bind(book));

    // Resolve to a Document; loaded may be Document | HTMLElement (<html>) | undefined.
    const doc: any =
      (loaded && (loaded as any).body !== undefined && (loaded as any).documentElement !== undefined ? loaded : null)
      ?? (loaded as any)?.ownerDocument
      ?? item.document
      ?? item.contents
      ?? (loaded ?? null);

    // Resolve to the best text-bearing root. body is preferred (skips <head>),
    // but on XMLDocument `doc.body` is null — fall back to lookup by tag name,
    // then to the root element, then to the resolved object itself.
    const root: any =
      doc?.body
      ?? doc?.getElementsByTagName?.('body')?.[0]
      ?? doc?.documentElement
      ?? doc;

    const text: string = root?.textContent ?? '';
    item.unload();

    if (!text) {
      mindmapWarn(traceId, 'extractChapterText:emptyText', { href });
    }
    mindmapDebug(traceId, 'extractChapterText:success', {
      href,
      text: summarizeText(text),
    });
    return text;
  } catch (err) {
    mindmapError(traceId, 'extractChapterText:error', err, { href });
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
  // Page flips counted since entering the current chapter (resets on chapter switch).
  // Used by the in-chapter page-threshold trigger so the mind map can grow while the
  // user is still inside their first chapter (PRD §3.2 "逐页采集、N 页批量触发").
  const pagesInChapterRef = useRef(0);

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
  //
  // `force` bypasses the triggeredChapters dedup so the user can re-process the
  // current chapter via the "立即生成本章" button even after the threshold
  // trigger already ran for it. The cooldown inside triggerIncrementalUpdate
  // (15s) still protects against spam.
  const flush = useCallback(async (
    href: string,
    cfiStart: string | null,
    cfiEnd: string | null,
    opts?: { force?: boolean },
  ) => {
    const traceId = createMindmapTrace('flush');
    const force = opts?.force ?? false;
    const currentBook = bookRef.current;
    const epubBook    = getBookRef.current();
    mindmapDebug(traceId, 'flush:start', {
      href,
      cfiStart,
      cfiEnd,
      force,
      hasCurrentBook: !!currentBook,
      hasEpubBook: !!epubBook,
    });
    if (!currentBook || !epubBook) {
      mindmapWarn(traceId, 'flush:missingBookContext');
      return;
    }

    const norm = normalizeHref(href);
    if (!norm) {
      mindmapWarn(traceId, 'flush:emptyNormalizedHref', { href });
      return;
    }
    if (!force && triggeredChapters.current.has(norm)) {
      mindmapWarn(traceId, 'flush:chapterAlreadyTriggered', { norm });
      return;
    }

    if (!force && isBeforeFirstContent(href, currentBook, epubBook)) {
      mindmapDebug(traceId, 'flush:beforeFirstContent:skipped', { norm });
      return;
    }

    const text = await extractChapterText(epubBook, href);
    if (text.length < MIN_TEXT_LEN) {
      mindmapWarn(traceId, 'flush:textBelowMinimum', {
        norm,
        length: text.length,
        minLength: MIN_TEXT_LEN,
      });
      return;
    }

    const chapterTitle = findChapterTitle(currentBook.toc ?? [], href) || href;

    // #2: mark only after confirmed DB write (batchQueued = true)
    const queued = await storeRef.current.triggerIncrementalUpdate(currentBook, {
      text,
      chapterHref: href,
      chapterTitle,
      cfiStart,
      cfiEnd,
    });

    mindmapDebug(traceId, 'flush:triggerResult', {
      queued,
      norm,
      chapterTitle,
      textLength: text.length,
    });
    if (queued) triggeredChapters.current.add(norm);
  }, []);

  // Chapter switch + in-chapter page-threshold tracking.
  //
  // Two trigger paths drive AI generation:
  //   1. Chapter switch — flush the chapter the user just LEFT (full content).
  //   2. In-chapter threshold — after every meta.updateIntervalPages page-flips
  //      inside the same chapter, flush the CURRENT chapter so the user sees
  //      mind-map growth without having to finish the chapter first
  //      (PRD §3.2 "逐页采集、N 页批量触发").
  //
  // The triggeredChapters dedup naturally collapses repeated threshold hits
  // within the same chapter to one AI call; the cooldown in
  // triggerIncrementalUpdate (15s) further dampens concurrent attempts.
  useEffect(() => {
    if (!location) return;

    const prev = prevLocationRef.current;

    if (prev === null) {
      // First location: record chapter entry CFI; page count starts at 1.
      chapterStartCfiRef.current = location.cfi;
      pagesInChapterRef.current = 1;
    } else if (normalizeHref(prev.href) !== normalizeHref(location.href)) {
      // Chapter switched: flush the chapter we just left, then reset counters.
      flush(prev.href, chapterStartCfiRef.current, prev.cfi).catch(() => {});
      chapterStartCfiRef.current = location.cfi;
      pagesInChapterRef.current = 1;
    } else if (prev.cfi !== location.cfi) {
      // Page-flip inside the same chapter.
      pagesInChapterRef.current += 1;
      const threshold =
        useMindmapStore.getState().meta?.updateIntervalPages ?? 5;
      const norm = normalizeHref(location.href);
      if (pagesInChapterRef.current >= threshold && !triggeredChapters.current.has(norm)) {
        flush(location.href, chapterStartCfiRef.current, location.cfi).catch(() => {});
      }
    }
    // Always update to keep prevLocationRef holding the latest location
    prevLocationRef.current = location;
  }, [location, flush]);

  // Unmount cleanup: write pending batch (no AI call) for the current chapter
  // if it hasn't been sent yet, so processPendingBatches picks it up on restart.
  // Cannot await in cleanup — fire-and-forget into the DB only.
  useEffect(() => {
    return () => {
      // Capture all ref values synchronously at cleanup time — by the time the
      // async extractChapterText resolves, refs may point to a different book.
      const bookAtUnmount    = bookRef.current;
      const epubBookAtUnmount = getBookRef.current();
      const prev             = prevLocationRef.current;
      const startCfi         = chapterStartCfiRef.current;

      if (!prev?.href || !bookAtUnmount || !epubBookAtUnmount) return;
      if (triggeredChapters.current.has(normalizeHref(prev.href))) return;

      extractChapterText(epubBookAtUnmount, prev.href).then(text => {
        if (text.length >= MIN_TEXT_LEN) {
          createPendingBatch({
            id: crypto.randomUUID(),
            bookId: bookAtUnmount.id,
            chapterHref: prev.href,
            textContent: text,
            cfiStart: startCfi,
            cfiEnd: prev.cfi,
          }).catch(() => {});
        }
      }).catch(() => {});
    };
  }, []); // intentionally empty: runs only on unmount, reads via refs

  const manualSync = useCallback(() => {
    const traceId = createMindmapTrace('manual-sync');
    const prev = prevLocationRef.current;
    mindmapDebug(traceId, 'manualSync:start', {
      href: prev?.href,
      cfi: prev?.cfi,
      chapterStartCfi: chapterStartCfiRef.current,
    });
    if (!prev?.href) {
      mindmapWarn(traceId, 'manualSync:noCurrentLocation');
      return;
    }
    // "立即生成本章" — force=true bypasses the triggeredChapters dedup so a
    // user-initiated sync still fires even if the chapter has already been
    // processed. The 15s cooldown in triggerIncrementalUpdate guards against
    // repeated taps causing duplicate AI calls.
    flush(prev.href, chapterStartCfiRef.current, prev.cfi, { force: true }).catch(() => {});
  }, [flush]);

  return { manualSync };
}

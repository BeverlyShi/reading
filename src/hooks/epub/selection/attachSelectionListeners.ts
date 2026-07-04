/**
 * Attach selection event listeners to iframe document.
 * Bridges three parallel mechanisms and coordinates through the arbiter:
 *   1. mouseup   — reliable in Chrome/browser preview
 *   2. selectionchange — reliable in WKWebView (mouseup may not fire there)
 *   3. polling (250ms) — WKWebView sandboxed iframe fallback
 *
 * Both share fireTimer; whichever fires first wins. The other is ignored.
 *
 * Snapshot strategy: capture selection data synchronously at event time
 * (not inside setTimeout), because WKWebView clears getSelection()
 * asynchronously after the event. The setTimeout only handles coord
 * conversion, which needs the iframe to be laid out (stable at +150ms).
 */

import type { SelectionSnap } from './selectionSnapshot';
import { snapshotSelection as performSnapshot, convertToContainerCoords } from './selectionSnapshot';
import { createSelectionArbiter } from './selectionArbiter';

export interface SelectionListenerHandle {
  /** Exposed for the click handler's blank-click guard (replaces the old selectionPending flag). */
  arbiter: ReturnType<typeof createSelectionArbiter<SelectionSnap>>;
  cleanup: () => void;
}

export function attachSelectionListeners(opts: {
  doc: Document;
  el: HTMLElement;
  renditionRef: React.RefObject<any>;
  onSelectedRef: React.MutableRefObject<((params: any) => void) | undefined>;
  onSelectionClearedRef: React.MutableRefObject<(() => void) | undefined>;
  /** Effect-teardown flag from the caller; poll ticks after cancellation are ignored. */
  isCancelled?: () => boolean;
}): SelectionListenerHandle {
  const { doc, el, renditionRef, onSelectedRef, onSelectionClearedRef, isCancelled } = opts;

  // Create the arbiter with fire callback
  const arbiter = createSelectionArbiter<SelectionSnap>({
    fire: (snap) => {
      // This runs after 150ms delay
      if (!onSelectedRef.current || !snap) return;

      const coords = convertToContainerCoords(snap, el);
      if (!coords) return;

      const { x, y, yBottom } = coords;
      const { selectedText, contextSentence, cfiRange } = snap;

      if (import.meta.env.DEV) {
        console.log('[epub.listeners] fire callback:', { text: selectedText.slice(0, 40), x, y, yBottom });
      }

      onSelectedRef.current({ cfiRange, selectedText, contextSentence, x, y, yBottom });
    },
    onCleared: () => {
      onSelectionClearedRef.current?.();
    },
  });

  // Track polling state
  let lastPolledText = '';
  let pollInterval: ReturnType<typeof setInterval> | null = null;

  // Mechanism 1: mouseup (Chrome, browser preview)
  // rAF: WKWebView's native UITextInteraction may not have synced
  // getBoundingClientRect geometry to JS by the time mouseup fires.
  const mouseupHandler = () => {
    if (import.meta.env.DEV) console.log('[epub.listeners] mouseup (iframe doc)');
    requestAnimationFrame(() => {
      const snap = performSnapshot(doc, renditionRef);
      arbiter.onSignal('mouseup', snap);
    });
  };
  doc.addEventListener('mouseup', mouseupHandler);

  // Mechanism 2: selectionchange on the iframe document.
  // This is the spec-compliant location (selection belongs to the iframe doc)
  // and matches what epubjs itself does in contents.js (addSelectionListeners).
  // Iframe destruction at next render auto-cleans this listener.
  const selectionchangeHandler = () => {
    if (arbiter.isPending()) return;

    const text = doc.getSelection()?.toString()?.trim() ?? '';
    if (import.meta.env.DEV) {
      console.log('[epub.listeners] selectionchange (iframe doc), text=', text.slice(0, 40));
    }

    if (!text) {
      // Selection cleared → only close the translation bubble.
      // Do NOT call onBlankClick here: selectionchange fires during
      // page renders and annotation writes, which would prematurely
      // close the source-quote bubble.
      arbiter.onCleared('selectionchange');
      return;
    }

    // Pass a lazy snapshot producer—debounce will call it at expiry
    arbiter.onSignal('selectionchange', () => performSnapshot(doc, renditionRef));
  };
  doc.addEventListener('selectionchange', selectionchangeHandler);

  // Mechanism 3: polling fallback. WKWebView's sandboxed iframes
  // (allowScriptedContent:false → sandbox without allow-scripts) do not
  // dispatch parent-registered listeners reliably on the iframe doc.
  // Poll the selection state every 250ms; cheap, definitive.
  pollInterval = setInterval(() => {
    if (isCancelled?.()) return;
    try {
      const text = doc.getSelection()?.toString()?.trim() ?? '';
      if (text && text !== lastPolledText) {
        lastPolledText = text;
        if (import.meta.env.DEV) {
          console.log('[epub.listeners] poll detected selection:', text.slice(0, 40));
        }
        const snap = performSnapshot(doc, renditionRef);
        arbiter.onSignal('poll', snap);
      } else if (!text && lastPolledText) {
        lastPolledText = '';
        // Selection cleared (poll) → only close translation bubble
        arbiter.onCleared('poll');
      }
    } catch { /* iframe gone or cross-origin */ }
  }, 250);

  return {
    arbiter,
    cleanup: () => {
      doc.removeEventListener('mouseup', mouseupHandler);
      doc.removeEventListener('selectionchange', selectionchangeHandler);
      if (pollInterval) clearInterval(pollInterval);
      arbiter.dispose();
    },
  };
}

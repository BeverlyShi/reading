/**
 * DOM tools for selection snapshot capture and coordinate conversion.
 * Pure functions with no module state.
 */

export interface SelectionSnap {
  selectedText: string;
  contextSentence: string;
  cfiRange: string;
  rect: { left: number; top: number; bottom: number; width: number };
  doc: Document; // for coordinate conversion lookup
}

/**
 * Capture selection data from iframe document.
 * Returns null if selection is empty, has zero width, or callback not registered.
 *
 * Note: onSelectedRef.current check removed here—that's a caller concern.
 * This function only validates DOM state.
 */
export function snapshotSelection(
  doc: Document,
  renditionRef: React.RefObject<any>
): SelectionSnap | null {
  const sel = doc.getSelection();
  const selectedText = sel?.toString()?.trim() ?? '';

  if (!selectedText) {
    if (import.meta.env.DEV) {
      console.log('[epub.snapshot] snapshotSelection: skip (no text)');
    }
    return null;
  }

  const range = sel!.rangeCount > 0 ? sel!.getRangeAt(0) : null;
  const selRect = range?.getBoundingClientRect();

  if (import.meta.env.DEV) {
    console.log('[epub.snapshot] snapshotSelection: text=', selectedText.slice(0, 40),
      'rect=', selRect && { l: selRect.left, t: selRect.top, w: selRect.width, h: selRect.height });
  }

  if (!selRect || selRect.width === 0) {
    if (import.meta.env.DEV) {
      console.log('[epub.snapshot] snapshotSelection: skip (zero width or no rect)');
    }
    return null;
  }

  // Extract context sentence from commonAncestorContainer
  const node = range?.commonAncestorContainer;
  const parentEl = node?.nodeType === Node.TEXT_NODE
    ? (node as Text).parentElement
    : (node as HTMLElement);

  // Try to get CFI range
  let cfiRange = '';
  try {
    cfiRange = renditionRef.current?.currentLocation?.()?.start?.cfi ?? '';
    const epubContents = renditionRef.current?.manager
      ?.views()
      ?.find((v: any) => v.document === doc);
    if (epubContents?.cfiFromRange) {
      cfiRange = epubContents.cfiFromRange(range!) ?? cfiRange;
    }
  } catch { /* fall back to page-start CFI */ }

  return {
    selectedText,
    contextSentence: parentEl?.textContent?.trim() ?? '',
    cfiRange,
    rect: { left: selRect.left, top: selRect.top, bottom: selRect.bottom, width: selRect.width },
    doc,
  };
}

/**
 * Convert iframe-relative coordinates to container-relative coordinates.
 * @returns {x, y, yBottom} in container's coordinate system, or null if conversion failed
 */
export function convertToContainerCoords(
  snap: SelectionSnap,
  containerEl: HTMLElement
): { x: number; y: number; yBottom: number } | null {
  // Find iframe whose contentDocument matches the snapshot's doc.
  // No iframes[0] fallback: a wrong iframe yields wildly wrong coords in
  // multi-column layouts — better to skip this positioning attempt entirely.
  const iframe = (Array.from(containerEl.querySelectorAll('iframe')) as HTMLIFrameElement[])
    .find(f => f.contentDocument === snap.doc) ?? null;

  if (!iframe) {
    if (import.meta.env.DEV) {
      console.log('[epub.snapshot] convertToContainerCoords: no iframe found');
    }
    return null;
  }

  const iframeRect = iframe.getBoundingClientRect();
  const containerRect = containerEl.getBoundingClientRect();

  if (!iframeRect || !containerRect) {
    if (import.meta.env.DEV) {
      console.log('[epub.snapshot] convertToContainerCoords: missing rect');
    }
    return null;
  }

  const { rect } = snap;
  const x = (iframeRect.left - containerRect.left) + rect.left + rect.width / 2;
  const y = (iframeRect.top - containerRect.top) + rect.top;
  const yBottom = (iframeRect.top - containerRect.top) + rect.bottom;

  if (import.meta.env.DEV) {
    console.log('[epub.snapshot] convertToContainerCoords: x=', x, 'y=', y, 'yBottom=', yBottom);
  }

  return { x, y, yBottom };
}

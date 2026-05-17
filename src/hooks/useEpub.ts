import { useCallback, useEffect, useRef, useState } from 'react';
import ePub from 'epubjs';
import type { ParseSource } from '@/services/parsers/base';
import { READER_SETTINGS_DEFAULTS } from '@/types/book';
import type { ReaderTheme } from '@/types/book';
import type { SelectionParams } from '@/types/translation';

export type { ReaderTheme } from '@/types/book';

export interface EpubLocation {
  cfi: string;
  percentage: number; // 0–100
  href: string;
  atStart: boolean;
  atEnd: boolean;
}

export interface UseEpubResult {
  containerRef: React.RefObject<HTMLDivElement | null>;
  ready: boolean;
  error: string | null;
  location: EpubLocation | null;
  fontFamily: string;
  fontSize: number;
  theme: ReaderTheme;
  prev: () => void;
  next: () => void;
  display: (target: string) => void;
  setFontFamily: (family: string) => void;
  setFontSize: (size: number) => void;
  setTheme: (theme: ReaderTheme) => void;
  addHighlight: (cfiRange: string, id: string) => void;
  removeHighlight: (cfiRange: string) => void;
  getBook: () => any;
}

const WHEEL_THRESHOLD = 80;  // accumulated px before flipping
const WHEEL_COOLDOWN  = 400; // ms lockout after each flip

const THEME_COLORS: Record<ReaderTheme, { bg: string; fg: string }> = {
  light: { bg: '#ffffff', fg: '#1a1a1a' },
  warm:  { bg: '#f8f4e8', fg: '#2c2416' },
  dark:  { bg: '#1c1c1e', fg: '#d4d4d4' },
};

function applyStyles(rendition: any, theme: ReaderTheme, fontSize: number, fontFamily: string) {
  const { bg, fg } = THEME_COLORS[theme];
  rendition.themes.override('background', bg);
  rendition.themes.override('color', fg);
  rendition.themes.override('font-family', fontFamily);
  rendition.themes.override('box-sizing', 'border-box');
  rendition.themes.override('line-height', '1.8');
  rendition.themes.override('font-size', `${fontSize}px`);
  rendition.themes.override('padding', '0 3em');
}

export function useEpub(
  source: ParseSource | null,
  initialCfi?: string,
  onIframeMouseMove?: (relY: number) => void,
  initialFontFamily?: string,
  onSelected?: (params: SelectionParams) => void,
  onCenterClick?: () => void,
  onBlankClick?: () => void,
): UseEpubResult {
  const containerRef   = useRef<HTMLDivElement>(null);
  const renditionRef   = useRef<any>(null);
  const bookRef        = useRef<any>(null);
  const initialCfiRef  = useRef(initialCfi);
  const onMouseMoveRef = useRef(onIframeMouseMove);
  onMouseMoveRef.current = onIframeMouseMove;
  const onSelectedRef = useRef(onSelected);
  onSelectedRef.current = onSelected;
  const onCenterClickRef = useRef(onCenterClick);
  onCenterClickRef.current = onCenterClick;
  const onBlankClickRef = useRef(onBlankClick);
  onBlankClickRef.current = onBlankClick;

  // Keep refs in sync so callbacks always see current values without re-creating
  const fontFamilyRef = useRef(initialFontFamily ?? READER_SETTINGS_DEFAULTS.fontFamily);
  const fontSizeRef   = useRef(READER_SETTINGS_DEFAULTS.fontSize);
  const themeRef      = useRef<ReaderTheme>(READER_SETTINGS_DEFAULTS.theme);

  const [ready,    setReady]    = useState(false);
  const [error,    setError]    = useState<string | null>(null);
  const [location, setLocation] = useState<EpubLocation | null>(null);
  const [fontFamily, setFontFamilyState] = useState(initialFontFamily ?? READER_SETTINGS_DEFAULTS.fontFamily);
  const [fontSize,   setFontSizeState]   = useState(READER_SETTINGS_DEFAULTS.fontSize);
  const [theme,      setThemeState]      = useState<ReaderTheme>(READER_SETTINGS_DEFAULTS.theme);

  useEffect(() => {
    if (!source) return;
    const src = source;
    let cancelled = false;

    async function init() {
      await new Promise(r => setTimeout(r, 0)); // let the ref attach
      if (cancelled || !containerRef.current) return;

      try {
        let buffer: ArrayBuffer;
        if (src.type === 'file') {
          buffer = await src.file.arrayBuffer();
        } else {
          const { readFile } = await import('@tauri-apps/plugin-fs');
          const bytes = await readFile(src.path);
          buffer = bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength
          ) as ArrayBuffer;
        }
        // Wait for the browser to actually paint the cover loading screen
        // before ePub(buffer) blocks the main thread synchronously.
        await new Promise(r => requestAnimationFrame(r));
        if (cancelled || !containerRef.current) return;

        const el   = containerRef.current;
        const book = ePub(buffer);
        bookRef.current = book;

        const rendition = book.renderTo(el, {
          width: el.offsetWidth,
          height: el.offsetHeight,
          flow: 'paginated',
          allowScriptedContent: false,
        });
        renditionRef.current = rendition;

        applyStyles(rendition, themeRef.current, fontSizeRef.current, fontFamilyRef.current);

        // ── Text selection → translation bubble ─────────────────────────
        rendition.on('selected', (cfiRange: string, contents: any) => {
          try {
            const sel = contents.window?.getSelection?.();
            const selectedText = sel?.toString()?.trim() ?? '';
            if (!selectedText || !onSelectedRef.current) return;

            const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
            const selRect = range?.getBoundingClientRect();

            // Context: parent element text
            const node = range?.commonAncestorContainer;
            const parentEl = node?.nodeType === 3
              ? (node as Text).parentElement
              : node as HTMLElement;
            const contextSentence = parentEl?.textContent?.trim() ?? '';

            // Convert iframe-relative coords → container-relative coords
            const iframe = el.querySelector('iframe') as HTMLIFrameElement | null;
            const iframeRect = iframe?.getBoundingClientRect();
            const containerRect = el.getBoundingClientRect();

            if (!selRect || !iframeRect || !containerRect) return;

            const x       = (iframeRect.left - containerRect.left) + selRect.left + selRect.width / 2;
            const y       = (iframeRect.top  - containerRect.top)  + selRect.top;
            const yBottom = (iframeRect.top  - containerRect.top)  + selRect.bottom;

            onSelectedRef.current({ cfiRange, selectedText, contextSentence, x, y, yBottom });
          } catch { /* cross-origin or missing selection */ }
        });

        // ── Left/right click zones: 30% prev / 30% next / center toggle ──
        rendition.on('click', (e: MouseEvent) => {
          // If the click is the tail of a drag-to-select, don't navigate
          const sel = (e.target as Element)?.ownerDocument?.getSelection?.();
          if (sel && sel.toString().trim().length > 0) return;

          // Any blank-area click: notify caller first (e.g. to close translation bubble).
          // epubjs never emits a "selection cleared" event, so this is the only reliable
          // signal that the user tapped somewhere without text selected.
          onBlankClickRef.current?.();

          const iframe = el.querySelector('iframe') as HTMLIFrameElement | null;
          const w = iframe?.contentDocument?.documentElement?.clientWidth
            ?? iframe?.clientWidth
            ?? el.clientWidth;
          const relX = e.clientX / w;
          if (relX < 0.3)                        renditionRef.current?.prev();
          else if (relX > 0.7)                   renditionRef.current?.next();
          else                                   onCenterClickRef.current?.();
        });

        // ── Relay mousemove + inject wheel handler from iframe ───────────
        rendition.on('rendered', (_: unknown, view: any) => {
          try {
            const doc: Document = view?.window?.document;
            if (!doc) return;

            // ── Fix: structural wrapper links cause "any click → TOC navigation" ──
            //
            // Root cause chain:
            //   replaceLinks() (called during hooks.content, before this event) sets
            //   link.onclick = () => { emit('linkClicked', href); return false; }
            //   on EVERY <a href> in the chapter DOM.
            //   Some epub files wrap the entire chapter content in a single
            //   <a href="toc.xhtml">, so any click (text or blank space) triggers
            //   navigation. The fix: nullify onclick on links that contain block-level
            //   descendants — those are structural wrappers, not inline content links.
            //   Invisible links (no text at all) are also silenced.
            //
            // Note: e.preventDefault() in a capture listener does NOT help because
            //   epubjs navigation is pure JS (not browser default behavior).
            const allLinks = doc.querySelectorAll('a[href]');
            allLinks.forEach((el) => {
              const link = el as HTMLAnchorElement;
              const isStructuralWrapper = !!link.querySelector(
                'p, h1, h2, h3, h4, h5, h6, div, section, article, blockquote, figure, ul, ol'
              );
              const isInvisibleLink = !link.textContent?.trim();

              if (isStructuralWrapper || isInvisibleLink) {
                if (import.meta.env.DEV) {
                  console.warn('[epub] disabled structural/invisible link →', link.getAttribute('href'),
                    '| text:', link.textContent?.trim().slice(0, 60) || '(empty)',
                    '| wrapper:', isStructuralWrapper);
                }
                link.onclick = null;
              }
            });

            // Floating nav trigger
            doc.addEventListener('mousemove', (e: MouseEvent) => {
              const h = doc.documentElement?.clientHeight ?? 1;
              onMouseMoveRef.current?.(e.clientY / h);
            }, { passive: true });

            // Wheel-to-page: accumulate delta, flip when threshold exceeded.
            // Prefer horizontal axis when it dominates (trackpad two-finger swipe).
            // Horizontal direction: scroll-right = prev, scroll-left = next
            // (matches Apple Books / natural swipe convention).
            let accumulated = 0;
            let onCooldown  = false;

            doc.addEventListener('wheel', (e: WheelEvent) => {
              if (onCooldown || !renditionRef.current) return;

              const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY)
                ? -e.deltaX   // negate: swipe-left(negative deltaX) = forward
                : e.deltaY;   // scroll-down(positive deltaY) = forward

              accumulated += delta;

              if (Math.abs(accumulated) >= WHEEL_THRESHOLD) {
                if (accumulated > 0) renditionRef.current.next();
                else                 renditionRef.current.prev();
                accumulated = 0;
                onCooldown  = true;
                setTimeout(() => { onCooldown = false; }, WHEEL_COOLDOWN);
              }
            }, { passive: true });

          } catch { /* cross-origin iframe, ignore */ }
        });

        rendition.on('relocated', (loc: any) => {
          const cfi = loc.start?.cfi ?? '';
          let pct = Math.round((loc.start?.percentage ?? 0) * 100);
          try {
            if ((bookRef.current?.locations?.total ?? 0) > 0) {
              pct = Math.round(bookRef.current.locations.percentageFromCfi(cfi) * 100);
            }
          } catch { /* locations not yet ready */ }
          setLocation({
            cfi,
            percentage: pct,
            href:    loc.start?.href ?? '',
            atStart: loc.atStart ?? false,
            atEnd:   loc.atEnd   ?? false,
          });
        });

        await rendition.display(initialCfiRef.current ?? undefined);
        if (!cancelled) setReady(true);

        // Background location generation for accurate percentage
        book.locations.generate(1024).then(() => {
          if (cancelled) return;
          const cfi = renditionRef.current?.location?.start?.cfi;
          if (!cfi) return;
          try {
            const pct = Math.round(book.locations.percentageFromCfi(cfi) * 100);
            if (!isNaN(pct)) setLocation(prev => prev ? { ...prev, percentage: pct } : prev);
          } catch { /* ignore */ }
        }).catch(() => {});
      } catch (err) {
        if (!cancelled) setError(String(err));
      }
    }

    init();

    return () => {
      cancelled = true;
      renditionRef.current?.destroy();
      bookRef.current?.destroy();
      renditionRef.current = null;
      bookRef.current      = null;
      setReady(false);
      setError(null);
      setLocation(null);
    };
  }, [source]);

  const prev    = useCallback(() => renditionRef.current?.prev(),           []);
  const next    = useCallback(() => renditionRef.current?.next(),           []);
  const display = useCallback((t: string) => renditionRef.current?.display(t), []);
  const getBook = useCallback(() => bookRef.current, []);

  const reflowAfterStyle = useCallback(() => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    const cfi = rendition.location?.start?.cfi;
    rendition.display(cfi || undefined);
  }, []);

  const setFontFamily = useCallback((family: string) => {
    fontFamilyRef.current = family;
    setFontFamilyState(family);
    const rendition = renditionRef.current;
    if (!rendition) return;
    applyStyles(rendition, themeRef.current, fontSizeRef.current, family);
    reflowAfterStyle();
  }, [reflowAfterStyle]);

  const setFontSize = useCallback((size: number) => {
    fontSizeRef.current = size;
    setFontSizeState(size);
    const rendition = renditionRef.current;
    if (!rendition) return;
    applyStyles(rendition, themeRef.current, size, fontFamilyRef.current);
    reflowAfterStyle();
  }, [reflowAfterStyle]);

  const setTheme = useCallback((t: ReaderTheme) => {
    themeRef.current = t;
    setThemeState(t);
    const rendition = renditionRef.current;
    if (!rendition) return;
    applyStyles(rendition, t, fontSizeRef.current, fontFamilyRef.current);
    reflowAfterStyle();
  }, [reflowAfterStyle]);

  const addHighlight = useCallback((cfiRange: string, id: string) => {
    try {
      renditionRef.current?.annotations.highlight(
        cfiRange, { id }, undefined, 'hl',
        { fill: '#fef08a', 'fill-opacity': '0.5' },
      );
    } catch { /* invalid CFI */ }
  }, []);

  const removeHighlight = useCallback((cfiRange: string) => {
    try {
      renditionRef.current?.annotations.remove(cfiRange, 'highlight');
    } catch { /* invalid CFI */ }
  }, []);

  return {
    containerRef, ready, error, location,
    fontFamily, fontSize, theme,
    prev, next, display,
    setFontFamily, setFontSize, setTheme,
    addHighlight, removeHighlight,
    getBook,
  };
}

export { THEME_COLORS };

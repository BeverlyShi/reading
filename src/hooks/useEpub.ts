import { useCallback, useEffect, useRef, useState } from 'react';
import ePub from 'epubjs';
import type { ParseSource } from '@/services/parsers/base';
import { READER_SETTINGS_DEFAULTS } from '@/types/book';
import type { ReaderTheme } from '@/types/book';
import type { SelectionParams } from '@/types/translation';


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
  prev: () => Promise<void>;
  next: () => Promise<void>;
  display: (target: string) => Promise<void>;
  /**
   * TOC 跳转专用：display(href) 后检测锚点是否真的在当前页，
   * 若 epubjs 因 Math.floor 四舍五入偏差导致差一页，自动补一次 next() / prev()。
   */
  displayToAnchor: (href: string) => Promise<void>;
  /**
   * Range CFI 跳转专用（脑图原文跳转）：内部将 Range CFI 转为 start-point CFI，
   * 跳转后检测目标文本是否在当前页，自动补 next() / prev()。
   */
  displayToCfi: (cfiRange: string) => Promise<void>;
  setFontFamily: (family: string) => void;
  setFontSize: (size: number) => void;
  setTheme: (theme: ReaderTheme) => void;
  addHighlight: (cfiRange: string, id: string) => void;
  removeHighlight: (cfiRange: string) => void;
  getBook: () => any;
  /** Pause/resume the ResizeObserver — call before a layout animation, then resume on transitionend */
  setResizePaused: (paused: boolean) => void;
  /**
   * Force a clean resize+display at the current CFI — call after a layout animation ends.
   * onComplete is called after the post-resize display() settles (one rAF after rendered),
   * allowing the caller to refresh any position-dependent UI (e.g. source-quote bubble).
   */
  reflowNow: (onComplete?: () => void) => void;
  /**
   * 获取 CFI Range 对应高亮文字的坐标（容器坐标系）。
   * 在 rendition rendered 事件后调用可获得最准确的结果。
   * 若 CFI 无效或 iframe 未就绪则返回 null。
   */
  getHighlightRect: (cfiRange: string) => { x: number; y: number; yBottom: number } | null;
  /**
   * 注册一次性 rendered 事件回调：渲染完成后执行 cb，然后自动移除监听。
   * 用于跨页跳转后等待 iframe 稳定再读取坐标。
   */
  waitForRendered: (cb: () => void) => void;
}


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
  // Left/right padding reduced from 3em → 1em → 0.5em as the sensing strips
  // (now 40px each side) handle all hover detection for page-turn buttons,
  // leaving only a minimal breathing margin inside the epub body.
  rendition.themes.override('padding', '0 0.5em');
  // WKWebView treats sandboxed-iframe text as user-select:none by default.
  // Explicitly enable selection so the translation bubble can trigger.
  rendition.themes.override('user-select', 'text');
  rendition.themes.override('-webkit-user-select', 'text');
}

export function useEpub(
  source: ParseSource | null,
  initialCfi?: string,
  onIframeMouseMove?: (relY: number, relX: number) => void,
  initialFontFamily?: string,
  onSelected?: (params: SelectionParams) => void,
  onCenterClick?: () => void,
  onBlankClick?: () => void,
  /** Called when the selection is cleared (selectionchange / poll).
   *  Intentionally separate from onBlankClick: selectionchange can fire
   *  during page renders and annotation writes, so it should only close
   *  the translation bubble — not the source-quote bubble. */
  onSelectionCleared?: () => void,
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
  const onSelectionClearedRef = useRef(onSelectionCleared);
  onSelectionClearedRef.current = onSelectionCleared;

  const resizeObserverRef  = useRef<ResizeObserver | null>(null);
  const resizeDebounceRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resizePausedRef    = useRef(false);
  const frozenResizeRef    = useRef<((...args: any[]) => any) | null>(null);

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

  // ── 独立的 ResizeObserver useEffect ──────────────────────────────
  // 完全脱离 async init() 流程，只依赖 ready 状态。
  // 容器 div 尺寸变化 → 直接触发 resize() + display()。
  useEffect(() => {
    const container = containerRef.current;
    const r = renditionRef.current;
    if (!ready || !container || !r) return;

    const ro = new ResizeObserver(() => {
      if (resizeDebounceRef.current) clearTimeout(resizeDebounceRef.current);
      resizeDebounceRef.current = setTimeout(() => {
        resizeDebounceRef.current = null;
        const container = containerRef.current;
        const r = renditionRef.current;
        if (!container || !r) return;
        const finalW = container.offsetWidth;
        const finalH = container.offsetHeight;
        const mgr = (r as any).manager;
        if (mgr) mgr._stageSize = undefined;
        r.resize(finalW, finalH);
        setTimeout(() => {
          const rr = renditionRef.current;
          if (rr) rr.display(rr.location?.start?.cfi || undefined).catch(() => {});
        }, 80);
      }, 150);
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
    };
  }, [ready]);

  useEffect(() => {
    if (!source) return;
    const src = source;
    let cancelled = false;
    let pollInterval: ReturnType<typeof setInterval> | null = null;
    let handleWindowResize: (() => void) | null = null;
    let unlistenTauriResize: (() => void) | null = null;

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
          spread: 'none',  // force single-column; prevents epubjs from activating
                           // dual-page spread on wide containers (BEV-23)
        });
        renditionRef.current = rendition;

        applyStyles(rendition, themeRef.current, fontSizeRef.current, fontFamilyRef.current);

        // Tracks whether a mouseup just snapshotted a selection (timer pending).
        // Shared across the 'click' handler and the 'rendered' mouseup handler
        // to prevent the click from misidentifying a selection-drag as a blank
        // click in WKWebView (where getSelection() may be empty by click time).
        let selectionPending = false;

        // ── Left/right click zones: 30% prev / 30% next / center toggle ──
        rendition.on('click', (e: MouseEvent) => {
          // Guard 1: visible selection in the iframe at click time (Chrome/Firefox).
          const iframeDoc = (e.target as Element)?.ownerDocument;
          const sel = iframeDoc?.getSelection?.();
          if (sel && sel.toString().trim().length > 0) return;

          // Guard 2: mouseup already snapshotted a selection (WKWebView path).
          // WKWebView clears getSelection() before 'click' fires, so guard 1
          // would miss it — this flag catches that case.
          if (selectionPending) return;

          // Genuine blank-area click: notify caller (e.g. to close bubble).
          onBlankClickRef.current?.();

          const iframe = el.querySelector('iframe') as HTMLIFrameElement | null;
          const w = iframe?.contentDocument?.documentElement?.clientWidth
            ?? iframe?.clientWidth
            ?? el.clientWidth;
          const relX = e.clientX / w;
          if (relX < 0.3)      renditionRef.current?.prev();
          else if (relX > 0.7) renditionRef.current?.next();
          else                  onCenterClickRef.current?.();
        });

        // ── Relay mousemove + selection handlers from iframe ──
        rendition.on('rendered', (_: unknown, view: any) => {
          try {
            // WKWebView: view.window may be undefined; view.document is more reliable.
            // Fall back to querying the iframe element directly as last resort.
            const doc: Document =
              view?.document ??
              view?.window?.document ??
              (el.querySelector('iframe') as HTMLIFrameElement | null)?.contentDocument ??
              null;
            if (!doc) return;

            // Disable wheel-driven pagination. epubjs paginated content can still
            // move through native iframe scrolling even when the app has no wheel
            // page-turn handler.
            doc.addEventListener('wheel', (e: WheelEvent) => {
              e.preventDefault();
              e.stopPropagation();
            }, { passive: false, capture: true });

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

            // Floating nav + edge button trigger
            doc.addEventListener('mousemove', (e: MouseEvent) => {
              const h = doc.documentElement?.clientHeight ?? 1;
              const w = doc.documentElement?.clientWidth  ?? 1;
              onMouseMoveRef.current?.(e.clientY / h, e.clientX / w);
            }, { passive: true });

            // ── Selection detection: mouseup + selectionchange (WKWebView fallback) ──
            //
            // Two parallel mechanisms so at least one fires in any environment:
            //   1. mouseup   — reliable in Chrome/browser preview
            //   2. selectionchange — reliable in WKWebView (mouseup may not fire there)
            //
            // Both share `selectionTimer` and `selectionPending`; whichever fires
            // first wins. The other is ignored because selectionTimer is already set.
            //
            // Snapshot strategy: capture selection data synchronously at event time
            // (not inside setTimeout), because WKWebView clears getSelection()
            // asynchronously after the event. The setTimeout only handles coord
            // conversion, which needs the iframe to be laid out (stable at +150ms).
            let selectionTimer: ReturnType<typeof setTimeout> | null = null;
            let snap: {
              selectedText: string;
              contextSentence: string;
              cfiRange: string;
              rect: { left: number; top: number; bottom: number; width: number };
            } | null = null;

            function snapshotSelection(): boolean {
              const sel = doc.getSelection();
              const selectedText = sel?.toString()?.trim() ?? '';
              if (!selectedText || !onSelectedRef.current) {
                if (import.meta.env.DEV) {
                  console.log('[useEpub] snapshotSelection: skip (text=', selectedText, ', hasCallback=', !!onSelectedRef.current, ')');
                }
                return false;
              }

              const range   = sel!.rangeCount > 0 ? sel!.getRangeAt(0) : null;
              const selRect = range?.getBoundingClientRect();
              if (import.meta.env.DEV) {
                console.log('[useEpub] snapshotSelection: text=', selectedText.slice(0, 40),
                  'rect=', selRect && { l: selRect.left, t: selRect.top, w: selRect.width, h: selRect.height });
              }
              if (!selRect || selRect.width === 0) return false;

              const node     = range?.commonAncestorContainer;
              const parentEl = node?.nodeType === Node.TEXT_NODE
                ? (node as Text).parentElement
                : node as HTMLElement;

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

              snap = {
                selectedText,
                contextSentence: parentEl?.textContent?.trim() ?? '',
                cfiRange,
                rect: { left: selRect.left, top: selRect.top, bottom: selRect.bottom, width: selRect.width },
              };
              return true;
            }

            function scheduleSelectionCallback() {
              if (selectionTimer) clearTimeout(selectionTimer);
              selectionPending = true;
              selectionTimer = setTimeout(() => {
                selectionTimer = null;
                selectionPending = false;
                if (!onSelectedRef.current || !snap) return;

                const iframes = Array.from(el.querySelectorAll('iframe')) as HTMLIFrameElement[];
                const iframe  = iframes.find(f => f.contentDocument === doc)
                                ?? iframes[0]
                                ?? null;
                const iframeRect    = iframe?.getBoundingClientRect();
                const containerRect = el.getBoundingClientRect();
                if (!iframeRect || !containerRect) return;

                const { rect, selectedText, contextSentence, cfiRange } = snap;
                const x       = (iframeRect.left - containerRect.left) + rect.left + rect.width / 2;
                const y       = (iframeRect.top  - containerRect.top)  + rect.top;
                const yBottom = (iframeRect.top  - containerRect.top)  + rect.bottom;

                if (import.meta.env.DEV) {
                  console.log('[useEpub] onSelected callback fired:', { text: selectedText.slice(0, 40), x, y, yBottom });
                }
                onSelectedRef.current({ cfiRange, selectedText, contextSentence, x, y, yBottom });
              }, 150);
            }

            // Mechanism 1: mouseup (Chrome, browser preview)
            // rAF: WKWebView's native UITextInteraction may not have synced
            // getBoundingClientRect geometry to JS by the time mouseup fires.
            doc.addEventListener('mouseup', () => {
              if (import.meta.env.DEV) console.log('[useEpub] mouseup (iframe doc)');
              requestAnimationFrame(() => {
                if (snapshotSelection()) scheduleSelectionCallback();
              });
            });

            // Mechanism 2: selectionchange on the iframe document.
            // This is the spec-compliant location (selection belongs to the iframe doc)
            // and matches what epubjs itself does in contents.js (addSelectionListeners).
            // Iframe destruction at next render auto-cleans this listener.
            let scDebounce: ReturnType<typeof setTimeout> | null = null;
            doc.addEventListener('selectionchange', () => {
              if (selectionTimer !== null) return;

              const text = doc.getSelection()?.toString()?.trim() ?? '';
              if (import.meta.env.DEV) {
                console.log('[useEpub] selectionchange (iframe doc), text=', text.slice(0, 40));
              }
              if (!text) {
                if (scDebounce) { clearTimeout(scDebounce); scDebounce = null; }
                // Selection cleared → only close the translation bubble.
                // Do NOT call onBlankClick here: selectionchange fires during
                // page renders and annotation writes, which would prematurely
                // close the source-quote bubble.
                onSelectionClearedRef.current?.();
                return;
              }

              if (scDebounce) clearTimeout(scDebounce);
              scDebounce = setTimeout(() => {
                scDebounce = null;
                if (selectionTimer !== null) return;
                if (snapshotSelection()) scheduleSelectionCallback();
              }, 200);
            });

            // Mechanism 3: polling fallback. WKWebView's sandboxed iframes
            // (allowScriptedContent:false → sandbox without allow-scripts) do not
            // dispatch parent-registered listeners reliably on the iframe doc.
            // Poll the selection state every 250ms; cheap, definitive.
            if (pollInterval) clearInterval(pollInterval);
            let lastPolledText = '';
            pollInterval = setInterval(() => {
              if (cancelled) return;
              try {
                const text = doc.getSelection()?.toString()?.trim() ?? '';
                if (text && text !== lastPolledText) {
                  lastPolledText = text;
                  if (selectionTimer !== null) return;
                  if (import.meta.env.DEV) {
                    console.log('[useEpub] poll detected selection:', text.slice(0, 40));
                  }
                  if (snapshotSelection()) scheduleSelectionCallback();
                } else if (!text && lastPolledText) {
                  lastPolledText = '';
                  // Selection cleared (poll) → only close translation bubble
                  onSelectionClearedRef.current?.();
                }
              } catch { /* iframe gone or cross-origin */ }
            }, 250);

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

        // ── Window resize handler (BEV-23 root-cause fix) ────────────────
        //
        // Previous approach used ResizeObserver + freeze/scaleX on the iframe.
        // That was solving the WRONG problem:
        //
        // 1. stage.js:onResize() only attaches a window resize listener when
        //    width/height are NOT fixed numbers.  Because we pass pixel values
        //    to renderTo(), epubjs NEVER registers its own resize listener —
        //    the freeze/unfreeze mechanism was defending against a ghost.
        //
        // 2. manager.resize() short-circuits when _stageSize hasn't changed
        //    (same pixel width seen before).  When it short-circuits it does
        //    NOT update viewSettings.width, so any subsequent display() call
        //    re-renders at the OLD column width — text never reflows.
        //
        // Fix: use window.addEventListener('resize') directly, and force-clear
        // manager._stageSize before each resize() call so the short-circuit
        // is always bypassed and viewSettings.width is always updated.
        handleWindowResize = () => {
          if (resizeDebounceRef.current) clearTimeout(resizeDebounceRef.current);
          resizeDebounceRef.current = setTimeout(() => {
            resizeDebounceRef.current = null;
            if (cancelled) return;
            const container = containerRef.current;
            const r = renditionRef.current;
            if (!container || !r) return;

            const finalW = container.offsetWidth;
            const finalH = container.offsetHeight;

            // Force-clear _stageSize so manager.resize() always proceeds and
            // updates viewSettings.width — even when the window returns to a
            // previously seen size (which normally triggers the short-circuit).
            const mgr = (r as any).manager;
            if (mgr) mgr._stageSize = undefined;

            r.resize(finalW, finalH);
            // rendition.onResized() fires after a successful resize() and
            // auto-calls display(cfi).  Belt-and-suspenders: also call
            // display() explicitly in case onResized misses (e.g. location
            // not yet set).
            setTimeout(() => {
              const rr = renditionRef.current;
              if (rr) rr.display(rr.location?.start?.cfi || undefined).catch(() => {});
            }, 80);
          }, 150);
        };
        window.addEventListener('resize', handleWindowResize, { passive: true });

        // Tauri WKWebView 不会触发 window.resize 事件。
        // 用 Tauri 原生 API —— getCurrentWindow().onResized() 作为替代。
        unlistenTauriResize = null;
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          unlistenTauriResize = await getCurrentWindow().onResized(() => {
            handleWindowResize?.();
          });
        } catch (err) {
          // 非 Tauri 环境（浏览器）import 会失败，静默忽略
        }

        // ── ResizeObserver（兜底方案）───────────────────────────
        // 直接监听容器 div 的尺寸变化。无论 window.resize 还是 Tauri
        // onResized 是否触发，容器尺寸变化 ResizeObserver 一定捕获。
        if (containerRef.current) {
          const ro = new ResizeObserver(() => {
            handleWindowResize?.();
          });
          ro.observe(containerRef.current);
          resizeObserverRef.current = ro;
        }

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
      if (resizeDebounceRef.current) clearTimeout(resizeDebounceRef.current);
      if (handleWindowResize) {
        window.removeEventListener('resize', handleWindowResize);
        handleWindowResize = null;
      }
      if (unlistenTauriResize) {
        unlistenTauriResize();
        unlistenTauriResize = null;
      }
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      if (pollInterval) clearInterval(pollInterval);
      renditionRef.current?.destroy();
      bookRef.current?.destroy();
      renditionRef.current = null;
      bookRef.current      = null;
      setReady(false);
      setError(null);
      setLocation(null);
    };
  }, [source]);

  const prev    = useCallback((): Promise<void> => renditionRef.current?.prev() ?? Promise.resolve(), []);
  const next    = useCallback((): Promise<void> => renditionRef.current?.next() ?? Promise.resolve(), []);
  const display = useCallback((t: string): Promise<void> => {
    return renditionRef.current?.display(t) ?? Promise.resolve();
  }, []);

  /**
   * TOC 跳转专用。
   *
   * 根因：epubjs 在分页模式下通过 getBoundingClientRect().left 定位锚点，
   * 再用 Math.floor(left / columnWidth) 换算页码。WKWebView 的子像素渲染
   * 会让处于列边界的元素返回 1023.9 而非 1024，导致 Math.floor 差一页。
   *
   * 修法：await display(href) resolve 后（此时 rendered 已触发，DOM 稳定），
   * 用 rAF 读取目标元素的 getBoundingClientRect，若元素在视口右侧则补一次 next()，
   * 若在左侧（理论上不出现）则补一次 prev()。
   *
   * 注意：viewW 必须取 container.offsetWidth（宿主容器单页宽度），不能取
   * doc.documentElement.clientWidth（epubjs multi-column 模式下该值为所有列的总宽）。
   */
  const displayToAnchor = useCallback(async (href: string): Promise<void> => {
    await (renditionRef.current?.display(href) ?? Promise.resolve());

    const fragment = href.split('#')[1];
    if (!fragment) return;

    await new Promise<void>(resolve => {
      requestAnimationFrame(() => {
        try {
          const container = containerRef.current;
          if (!container) { requestAnimationFrame(() => resolve()); return; }
          const pageW = container.offsetWidth;
          if (!pageW) { requestAnimationFrame(() => resolve()); return; }

          const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
          const doc = iframe?.contentDocument;
          const target = doc?.getElementById(fragment);
          if (!target) { requestAnimationFrame(() => resolve()); return; }

          // 坐标变换：与 getHighlightRect 完全一致。
          // target.getBoundingClientRect() 是 iframe 内绝对坐标（iframe 不自身滚动）；
          // iframeRect.left 受宿主容器 scrollLeft 影响，二者相减可消除列偏移。
          const rect        = target.getBoundingClientRect();
          const iframeRect  = iframe!.getBoundingClientRect();
          const cntRect     = container.getBoundingClientRect();
          const adjustedLeft = (iframeRect.left - cntRect.left) + rect.left;

          if (adjustedLeft >= pageW - 1) {
            // 元素在当前视口右侧：epubjs 差一页，补 next()
            (renditionRef.current?.next() ?? Promise.resolve())
              .then(() => requestAnimationFrame(() => resolve()))
              .catch(() => resolve());
          } else if (adjustedLeft < -1) {
            // 元素在当前视口左侧（防御性处理）
            (renditionRef.current?.prev() ?? Promise.resolve())
              .then(() => requestAnimationFrame(() => resolve()))
              .catch(() => resolve());
          } else {
            requestAnimationFrame(() => resolve());
          }
        } catch {
          resolve();
        }
      });
    });
  }, []);

  /**
   * Range CFI 跳转专用（脑图原文跳转 jumpToSource / handleQuoteNavigate）。
   *
   * 同 displayToAnchor 的根因：epubjs Math.floor 差一页。
   * 修法：将 Range CFI 拆出 start-point CFI 后跳转，再用 rAF 检测目标文字位置，
   * 超出视口则补 next() / prev()，并再等一个 rAF 确保 SVG 注解层稳定后再 resolve。
   *
   * 关键修正（P0 bug）：
   *   - viewW 必须用 container.offsetWidth，而非 doc.documentElement.clientWidth
   *     （后者在 epubjs multi-column 模式下是所有列总宽，校正条件永远不成立）
   *   - 位置判断必须用 range.getBoundingClientRect()，而非 parentElement.getBoundingClientRect()
   *     （父元素 <p> 可能跨列，left ≈ 0 但目标文字实际在下一列）
   */
  const displayToCfi = useCallback(async (cfiRange: string): Promise<void> => {
    // Range CFI → start-point CFI
    const commaIdx = cfiRange.indexOf(',');
    const startCfi = commaIdx === -1 ? cfiRange : cfiRange.slice(0, commaIdx) + ')';

    // 轮询若干帧，直到能读到目标 range 在容器坐标系里的水平偏移（消除列偏移）；
    // 读不到（几何未就绪 / 目标不在已渲染列内）则返回 null。
    const waitStableLeft = (): Promise<number | null> => new Promise(resolve => {
      let frames = 0;
      const MAX_FRAMES = 10;
      const tick = () => {
        try {
          const container = containerRef.current;
          const iframe = container?.querySelector('iframe') as HTMLIFrameElement | null;
          const range = renditionRef.current?.getRange?.(cfiRange);
          if (container && container.offsetWidth && iframe && range) {
            // 用 range 本身的 rect（而非 parentElement），跨列段落也能定位到目标文字所在列
            const rect = range.getBoundingClientRect();
            if (!(rect.width === 0 && rect.height === 0)) {
              const iframeRect = iframe.getBoundingClientRect();
              const cntRect    = container.getBoundingClientRect();
              resolve((iframeRect.left - cntRect.left) + rect.left);
              return;
            }
          }
        } catch { resolve(null); return; }
        if (frames++ < MAX_FRAMES) { requestAnimationFrame(tick); return; }
        resolve(null);
      };
      requestAnimationFrame(tick);
    });

    const pageW = containerRef.current?.offsetWidth ?? 0;
    const MAX_ATTEMPTS = 3;     // 几何始终读不到 → 目标 section 可能没渲染出来，重发 display 再试
    const MAX_CORRECTIONS = 6;  // 单次尝试内最多纠正几页（差多页 / 来回抖动的护栏）

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      // 容忍 display() 的加载竞态（重复跳转 / section 切换时偶发 reject）
      try {
        await (renditionRef.current?.display(startCfi) ?? Promise.resolve());
      } catch { /* 继续靠补正收敛 */ }
      if (!pageW) break;

      // 收敛循环：每纠正一页后重新测量，直到目标真正落在当前页 [0, pageW)
      let unreadable = false;
      for (let i = 0; i < MAX_CORRECTIONS; i++) {
        const left = await waitStableLeft();
        if (left === null) { unreadable = true; break; } // 几何读不到 → 跳出去重发 display
        try {
          if (left >= pageW - 1) {
            await (renditionRef.current?.next() ?? Promise.resolve());  // 目标在右侧（后一页）
          } else if (left < -1) {
            await (renditionRef.current?.prev() ?? Promise.resolve());  // 目标在左侧（前一页）
          } else {
            unreadable = false;
            break;                                       // 已在目标页
          }
        } catch { unreadable = false; break; }
      }
      if (!unreadable) break;  // 已收敛 / 已尽力（非「读不到几何」）→ 结束
    }

    // 等一帧让 SVG 注解层完成初始化
    await new Promise<void>(res => requestAnimationFrame(() => res()));
  }, []);

  const getBook = useCallback(() => bookRef.current, []);

  const reflowAfterStyle = useCallback(() => {
    const rendition = renditionRef.current;
    if (!rendition) return;
    const cfi = rendition.location?.start?.cfi;
    rendition.display(cfi || undefined);
  }, []);

  const setResizePaused = useCallback((paused: boolean) => {
    resizePausedRef.current = paused;
    if (paused) {
      if (resizeDebounceRef.current) {
        clearTimeout(resizeDebounceRef.current);
        resizeDebounceRef.current = null;
      }
      const container = containerRef.current;
      if (container) {
        const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
        if (iframe) iframe.style.transform = '';
      }
    }
  }, []);

  const reflowNow = useCallback((onComplete?: () => void) => {
    const r = renditionRef.current;
    const container = containerRef.current;
    if (!r || !container) return;

    const iframe = container.querySelector('iframe') as HTMLIFrameElement | null;
    if (iframe) iframe.style.transform = '';

    if (frozenResizeRef.current) {
      (r as any).resize = frozenResizeRef.current;
      frozenResizeRef.current = null;
    }

    const cfi = r.location?.start?.cfi;
    const finalW = container.offsetWidth;
    const finalH = container.offsetHeight;
    // epubjs 会缓存舞台尺寸，「以为没变」时 resize() 直接短路、不重排。从全景（宽度 0）收回时
    // 必须先清缓存，强制按当前真实宽度重新测量——否则分页仍停留在错的宽度（文字溢出 / 无翻页箭头）。
    const mgr = (r as any).manager;
    if (mgr) mgr._stageSize = undefined;
    r.resize(finalW, finalH);
    if (cfi) {
      const onceRendered = () => {
        r.off('rendered', onceRendered);
        r.display(cfi).catch(() => {}).then(() => {
          // 等一个 rAF 确保 epubjs 重新排版完全稳定后再通知调用方
          requestAnimationFrame(() => onComplete?.());
        });
      };
      r.on('rendered', onceRendered);
    } else {
      // 没有 CFI（尚未初始化完成）时直接回调
      requestAnimationFrame(() => onComplete?.());
    }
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

  /**
   * 将 CFI Range 解析为 DOM range，读取其在容器坐标系中的位置。
   * 复用与 mouseup 选区坐标转换完全一致的逻辑（参见 scheduleSelectionCallback）。
   */
  const getHighlightRect = useCallback((cfiRange: string): { x: number; y: number; yBottom: number } | null => {
    const rendition = renditionRef.current;
    const container = containerRef.current;
    if (!rendition || !container) return null;

    try {
      // epubjs 内置方法：将 CFI range 解析为 iframe 内部的 DOM range
      const range = rendition.getRange(cfiRange);
      if (!range) return null;

      // 找到包含该 range 的 iframe（多列布局可能有多个）
      const iframes = Array.from(container.querySelectorAll('iframe')) as HTMLIFrameElement[];
      const iframe = iframes.find(f => {
        try { return f.contentDocument?.contains(range.startContainer); }
        catch { return false; }
      }) ?? iframes[0] ?? null;
      if (!iframe) return null;

      // 坐标转换：iframe 内坐标 → 容器坐标系（与 scheduleSelectionCallback 完全一致）
      const selRect       = range.getBoundingClientRect();
      const iframeRect    = iframe.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();

      return {
        x:       (iframeRect.left - containerRect.left) + selRect.left + selRect.width / 2,
        y:       (iframeRect.top  - containerRect.top)  + selRect.top,
        yBottom: (iframeRect.top  - containerRect.top)  + selRect.bottom,
      };
    } catch {
      return null;
    }
  }, []);

  /**
   * 注册一次性 rendered 监听：下次渲染完成后执行 cb，然后自动移除。
   * 用于跨页跳转时等待 iframe 稳定后再读取高亮坐标。
   */
  const waitForRendered = useCallback((cb: () => void) => {
    const r = renditionRef.current;
    if (!r) return;
    const handler = () => {
      r.off('rendered', handler);
      cb();
    };
    r.on('rendered', handler);
  }, []);

  return {
    containerRef, ready, error, location,
    fontFamily, fontSize, theme,
    prev, next, display, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize, setTheme,
    addHighlight, removeHighlight,
    getBook,
    setResizePaused, reflowNow,
    getHighlightRect, waitForRendered,
  };
}

export { THEME_COLORS };

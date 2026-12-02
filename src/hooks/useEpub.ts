import { useCallback, useEffect, useRef, useState } from 'react';
import ePub from 'epubjs';
import type { ParseSource } from '@/services/parsers/base';
import { READER_SETTINGS_DEFAULTS } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import { attachSelectionListeners } from './epub/selection/attachSelectionListeners';
import { tidyEpubDocument } from './epub/tidyEpubContent';
import { styleMagazineDocument } from './epub/magazineContent';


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
  /** 画一处高亮。fill 不给 = 默认黄；underline 再加一道下划线（写过笔记的）；onClick 点到这处高亮时调 */
  addHighlight: (cfiRange: string, id: string, opts?: EpubHighlightStyle) => void;
  /** 拿掉这处的高亮与下划线 */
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


export interface EpubHighlightStyle {
  /** 底色（已解析好的颜色值，SVG 属性里用不了 var()） */
  fill?: string;
  /** 下划线颜色：写过笔记的高亮多画一道虚线 */
  underline?: string;
  onClick?: () => void;
}

/** 算好的整本位置表（locations.save() 的 JSON），按文件记最近几本 */
const LOCATIONS_CACHE_MAX = 8;
const locationsCache = new Map<string, string>();
function rememberLocations(key: string, json: string) {
  locationsCache.delete(key);
  locationsCache.set(key, json);
  while (locationsCache.size > LOCATIONS_CACHE_MAX) locationsCache.delete(locationsCache.keys().next().value as string);
}

/** 阅读区底色/字色：只有一套浅色值（App 不做深色模式）。 */
const READER_BG = '#ffffff';
const READER_FG = '#1a1a1a';

function applyStyles(rendition: any, fontSize: number, fontFamily: string, magazine = false) {
  rendition.themes.override('background', READER_BG);
  rendition.themes.override('color', READER_FG);
  rendition.themes.override('font-family', fontFamily);
  rendition.themes.override('box-sizing', 'border-box');
  rendition.themes.override('line-height', '1.8');
  rendition.themes.override('font-size', `${fontSize}px`);
  // Left/right padding reduced from 3em → 1em → 0.5em as the sensing strips
  // (now 40px each side) handle all hover detection for page-turn buttons,
  // leaving only a minimal breathing margin inside the epub body.
  // 杂志模式不覆盖：epub.js 分栏时自己往 body 上写左右边距（!important），这一条和它谁后写谁生效，
  // 一章亮出来之后两边来回改，边距一变整章重排（闪）；杂志模式就只用分栏的边距，始终一个样
  if (!magazine) rendition.themes.override('padding', '0 0.5em');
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
  /** 这本书的 id：复制原文时剪贴板要带的出处（见 lib/readerCopy） */
  bookId?: string,
  /** 杂志模式（订阅里外刊的一期）：换成统一的杂志版式、图片按当页剩余空间缩，见 epub/magazineContent */
  magazine = false,
): UseEpubResult {
  const containerRef   = useRef<HTMLDivElement>(null);
  const renditionRef   = useRef<any>(null);
  const bookRef        = useRef<any>(null);
  const initialCfiRef  = useRef(initialCfi);
  // 初始位置在这本书首次 display 之前跟随传入的最新值，调 display 那一刻起冻结：
  // 新实例（整屏 / 移栏重挂）的首次渲染可能早于旧实例卸载时补存进度，定死在首次渲染会从旧位置开始。
  // 换 source 算另一本书，重新跟随。
  const displayStartedRef = useRef(false);
  const displaySourceRef  = useRef(source);
  if (displaySourceRef.current !== source) {
    displaySourceRef.current = source;
    displayStartedRef.current = false;
  }
  if (!displayStartedRef.current) initialCfiRef.current = initialCfi;
  const onMouseMoveRef = useRef(onIframeMouseMove);
  onMouseMoveRef.current = onIframeMouseMove;
  const onSelectedRef = useRef(onSelected);
  onSelectedRef.current = onSelected;
  const bookIdRef = useRef(bookId);
  bookIdRef.current = bookId;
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

  const [ready,    setReady]    = useState(false);
  const [error,    setError]    = useState<string | null>(null);
  const [location, setLocation] = useState<EpubLocation | null>(null);
  const [fontFamily, setFontFamilyState] = useState(initialFontFamily ?? READER_SETTINGS_DEFAULTS.fontFamily);
  const [fontSize,   setFontSizeState]   = useState(READER_SETTINGS_DEFAULTS.fontSize);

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
        // 容器被 display:none 藏起时量到 0：按 0 排版没有意义，还会把位置排跑偏
        if (finalW <= 0 || finalH <= 0) return;
        const mgr = (r as any).manager;
        if (mgr) mgr._stageSize = undefined;
        r.resize(finalW, finalH);
        setTimeout(() => {
          const rr = renditionRef.current;
          if (rr) rr.display(rr.location?.start?.cfi || initialCfiRef.current || undefined).catch(() => {});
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
    let handleWindowResize: (() => void) | null = null;
    let unlistenTauriResize: (() => void) | null = null;
    let selectionListenerCleanup: (() => void) | null = null;
    // AbortController for managing wheel/mousemove listeners in rendered callback.
    // Prevents duplicate listeners when rendered fires multiple times (resize, etc).
    let renderedAbort: AbortController | null = null;

    async function init() {
      await new Promise(r => setTimeout(r, 0)); // let the ref attach
      if (cancelled || !containerRef.current) return;

      try {
        let buffer: ArrayBuffer;
        if (src.type === 'file') {
          buffer = await src.file.arrayBuffer();
        } else {
          const { readFile } = await import('@/platform');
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

        // 杂志模式换成自己的章节视图：版式、缩图都在一章亮出来、定位之前做完，见 epub/magazineView
        let magazineView: unknown;
        if (magazine) {
          const { createMagazineView } = await import('./epub/magazineView');
          magazineView = await createMagazineView(() => (renditionRef.current as any)?.themes);
          if (cancelled || !containerRef.current) return;
        }

        const rendition = book.renderTo(el, {
          ...(magazineView ? { view: magazineView as any } : {}),
          width: el.offsetWidth,
          height: el.offsetHeight,
          flow: 'paginated',
          allowScriptedContent: false,
          spread: 'none',  // force single-column; prevents epubjs from activating
                           // dual-page spread on wide containers (BEV-23)
        });
        renditionRef.current = rendition;

        applyStyles(rendition, fontSizeRef.current, fontFamilyRef.current, magazine);

        // 每一章装进来先收拾浏览器默认样式（亮蓝链接、7px 小字、拉变形的封面），见 tidyEpubContent；
        // 杂志模式的版式在章节视图里就换好了（magazineView），这里只是兜底，已换过的不会再动
        rendition.hooks?.content?.register((contents: { document?: Document }) => {
          if (!contents.document) return;
          if (magazine) styleMagazineDocument(contents.document);
          else tidyEpubDocument(contents.document);
        });

        // Selection arbiter instance (assigned when the rendered event attaches
        // listeners). Used by the click handler to guard against misidentifying
        // a selection-drag as a blank click (replaces the old selectionPending flag).
        let selectionArbiter: { isPending(): boolean } | null = null;

        // ── Blank-area click: never turns pages ──
        // Page turns only come from the edge buttons and ArrowLeft/ArrowRight
        // (see useKeyboardShortcuts). A click on the page just closes the
        // bubble / toggles chrome.
        rendition.on('click', (e: MouseEvent) => {
          // Guard 1: visible selection in the iframe at click time (Chrome/Firefox).
          const iframeDoc = (e.target as Element)?.ownerDocument;
          const sel = iframeDoc?.getSelection?.();
          if (sel && sel.toString().trim().length > 0) return;

          // Guard 2: mouseup already snapshotted a selection (WKWebView path).
          // WKWebView clears getSelection() before 'click' fires, so guard 1
          // would miss it — this flag catches that case.
          if (selectionArbiter?.isPending()) return;

          // Genuine blank-area click: notify caller (e.g. to close bubble).
          onBlankClickRef.current?.();
          onCenterClickRef.current?.();
        });

        // ── Relay mousemove + selection handlers from iframe ──
        rendition.on('rendered', (_: unknown, view: any) => {
          // Abort previous rendered cycle's listeners (wheel/mousemove) to prevent duplicates
          renderedAbort?.abort();
          renderedAbort = new AbortController();
          const { signal } = renderedAbort;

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
            }, { passive: false, capture: true, signal });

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
            }, { passive: true, signal });

            // ── Selection detection: three parallel mechanisms ──
            // Three signal sources (mouseup, selectionchange, polling) coordinated
            // through selectionArbiter state machine. See src/hooks/epub/selection/
            // for implementation details.
            // rendered fires on every page/section render: detach the previous
            // iframe's listeners + poll interval before wiring up the new doc,
            // otherwise they leak and fire duplicate selection callbacks.
            selectionListenerCleanup?.();
            const handle = attachSelectionListeners({
              doc,
              el,
              renditionRef,
              onSelectedRef,
              onSelectionClearedRef,
              isCancelled: () => cancelled,
              bookIdRef,
            });
            selectionArbiter = handle.arbiter;
            selectionListenerCleanup = handle.cleanup;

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

        // Try to display at saved CFI; if it's corrupted/invalid, degrade to book start
        displayStartedRef.current = true;
        try {
          await rendition.display(initialCfiRef.current ?? undefined);
        } catch (err) {
          console.warn('[epub] display() with initial CFI failed, degrading to book start:', err);
          try {
            await rendition.display();
          } catch (degradeErr) {
            // Even fallback to book start failed; let outer try-catch handle it
            throw degradeErr;
          }
        }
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
            // 同上：量到 0 直接跳过，不清 _stageSize、不 resize、不 display
            if (finalW <= 0 || finalH <= 0) return;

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
              if (rr) rr.display(rr.location?.start?.cfi || initialCfiRef.current || undefined).catch(() => {});
            }, 80);
          }, 150);
        };
        window.addEventListener('resize', handleWindowResize, { passive: true });

        // Tauri WKWebView 不会触发 window.resize 事件。
        // 用 Tauri 原生 API —— getCurrentWindow().onResized() 作为替代。
        unlistenTauriResize = null;
        try {
          const { onWindowResized } = await import('@/platform');
          unlistenTauriResize = await onWindowResized(() => {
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
        // 整本切位置要把每一章解析一遍（外刊一期 4～10 秒、全在主线程），算过的按文件记下来，
        // 同一本再打开（外刊从本期目录换一篇就是重新打开）直接用，不再边读边卡
        const locationsKey = src.type === 'file' ? `${src.file.name}:${src.file.size}:${src.file.lastModified}` : `${src.type}:${src.path}`;
        const cachedLocations = locationsCache.get(locationsKey);
        const locationsReady = cachedLocations
          ? Promise.resolve().then(() => { book.locations.load(cachedLocations); })
          : book.locations.generate(1024).then(() => {
              if (!cancelled) rememberLocations(locationsKey, book.locations.save());
            });
        locationsReady.then(() => {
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
      // Abort rendered cycle's wheel/mousemove listeners
      renderedAbort?.abort();
      if (selectionListenerCleanup) {
        selectionListenerCleanup();
        selectionListenerCleanup = null;
      }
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

    let pageW = containerRef.current?.offsetWidth ?? 0;
    // If container has zero width (not yet laid out), wait one frame and retry
    if (pageW === 0) {
      await new Promise(r => requestAnimationFrame(r));
      pageW = containerRef.current?.offsetWidth ?? 0;
      if (pageW === 0) {
        console.warn('[epub.displayToCfi] container width still 0 after rAF, giving up position correction');
        return;
      }
    }

    const MAX_ATTEMPTS = 3;     // 几何始终读不到 → 目标 section 可能没渲染出来，重发 display 再试
    const MAX_CORRECTIONS = 6;  // 单次尝试内最多纠正几页（差多页 / 来回抖动的护栏）

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      // 容忍 display() 的加载竞态（重复跳转 / section 切换时偶发 reject）
      try {
        await (renditionRef.current?.display(startCfi) ?? Promise.resolve());
      } catch { /* 继续靠补正收敛 */ }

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
    // 还没定位到任何位置（首次 display 还在路上，比如刚打开时阅读设置同步过来）就不重排：
    // 主题样式已经写进 rendition，首次渲染自会用上；这时 display(undefined) 会把书拉回开头，
    // 冲掉要去的位置（本期目录里点进某篇、上次读到的地方）
    if (!cfi) return;
    rendition.display(cfi);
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
    applyStyles(rendition, fontSizeRef.current, family, magazine);
    reflowAfterStyle();
  }, [reflowAfterStyle, magazine]);

  const setFontSize = useCallback((size: number) => {
    fontSizeRef.current = size;
    setFontSizeState(size);
    const rendition = renditionRef.current;
    if (!rendition) return;
    applyStyles(rendition, size, fontFamilyRef.current, magazine);
    reflowAfterStyle();
  }, [reflowAfterStyle, magazine]);

  const addHighlight = useCallback((cfiRange: string, id: string, opts?: EpubHighlightStyle) => {
    const annotations = renditionRef.current?.annotations;
    if (!annotations) return;
    const onClick = opts?.onClick ? () => opts.onClick?.() : undefined;
    try {
      annotations.highlight(
        cfiRange, { id }, onClick, 'hl',
        // design-token-exception: EPUB 批注画在 epubjs 的 SVG 层上，属性里读不到 CSS 变量；不给颜色时的老默认黄
        opts?.fill ? { fill: opts.fill, 'fill-opacity': '1' } : { fill: '#fef08a', 'fill-opacity': '0.5' },
      );
      if (opts?.underline) {
        annotations.underline(cfiRange, { id }, onClick, 'hl-note', { stroke: opts.underline, 'stroke-opacity': '0.8', 'stroke-dasharray': '2 3' });
      }
    } catch { /* invalid CFI */ }
  }, []);

  const removeHighlight = useCallback((cfiRange: string) => {
    try {
      renditionRef.current?.annotations.remove(cfiRange, 'highlight');
      renditionRef.current?.annotations.remove(cfiRange, 'underline');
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
      }) ?? null;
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
    fontFamily, fontSize,
    prev, next, display, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize,
    addHighlight, removeHighlight,
    getBook,
    setResizePaused, reflowNow,
    getHighlightRect, waitForRendered,
  };
}

export { READER_BG, READER_FG };

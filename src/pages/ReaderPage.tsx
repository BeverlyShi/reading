import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, List, X, Settings2, Network } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Sheet, SheetTrigger, SheetClose, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { getPlaceholderColor } from '@/lib/cover';
import { useEpub, THEME_COLORS } from '@/hooks/useEpub';
import type { ReaderTheme } from '@/hooks/useEpub';
import { useBookStore, getBookSource } from '@/stores/bookStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useMindmapStore } from '@/stores/mindmapStore';
import { useMindmapCollector } from '@/hooks/useMindmapCollector';
import { MindmapPanel } from '@/components/MindmapPanel';
import { translate } from '@/services/translationService';
import { TranslationBubble } from '@/components/TranslationBubble';
import { READER_FONTS, READER_FONT_SIZES } from '@/types/book';
import type { TocItem } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import type { MindmapNode } from '@/types/mindmap';

// ── TOC helpers ────────────────────────────────────────────────────────────

function matchesLocation(itemHref: string, locationHref: string): boolean {
  const clean = (h: string) => h.split('#')[0].split('/').pop() ?? '';
  const a = clean(itemHref);
  const b = clean(locationHref);
  return a !== '' && b !== '' && (a === b || a.includes(b) || b.includes(a));
}

function findActiveHref(toc: TocItem[], locationHref: string): string | null {
  for (const item of toc) {
    if (matchesLocation(item.href, locationHref)) return item.href;
    const found = findActiveHref(item.subitems, locationHref);
    if (found) return found;
  }
  return null;
}

function findChapterLabel(toc: TocItem[], locationHref: string): string {
  for (const item of toc) {
    if (matchesLocation(item.href, locationHref)) return item.label;
    const found = findChapterLabel(item.subitems, locationHref);
    if (found) return found;
  }
  return '';
}

// ── TOC panel ─────────────────────────────────────────────────────────────

interface TocPanelProps {
  toc: TocItem[];
  activeHref: string | null;
  onSelect: (href: string) => void;
  onClose: () => void;
}

function TocPanel({ toc, activeHref, onSelect, onClose }: TocPanelProps) {
  useEffect(() => {
    if (!activeHref) return;
    const t = setTimeout(() => {
      document
        .querySelector(`[data-toc-href="${CSS.escape(activeHref)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => clearTimeout(t);
  }, [activeHref]);

  return (
    <div className="absolute inset-0 z-20 flex">
      <div className="w-72 flex flex-col bg-background/75 backdrop-blur-2xl border-r border-white/10 shadow-2xl">
        <div className="h-11 flex items-center justify-between px-4 shrink-0 border-b border-white/10">
          <span className="text-sm font-medium">目录</span>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <ScrollArea className="flex-1 min-h-0">
          <div className="py-2">
            {toc.length > 0
              ? <TocItems items={toc} depth={0} activeHref={activeHref} onSelect={onSelect} onClose={onClose} />
              : <p className="px-4 py-3 text-xs text-muted-foreground">暂无目录</p>
            }
          </div>
        </ScrollArea>
      </div>
      <div className="flex-1 bg-black/20 backdrop-blur-[1px]" onClick={onClose} />
    </div>
  );
}

interface TocItemsProps {
  items: TocItem[];
  depth: number;
  activeHref: string | null;
  onSelect: (href: string) => void;
  onClose: () => void;
}

function TocItems({ items, depth, activeHref, onSelect, onClose }: TocItemsProps) {
  return (
    <>
      {items.map(item => {
        const isActive = activeHref ? matchesLocation(item.href, activeHref) : false;
        return (
          <div key={item.id}>
            <button
              data-toc-href={item.href}
              style={{ paddingLeft: `${16 + depth * 16}px` }}
              className={cn(
                'w-full text-left py-2 pr-4 text-sm rounded-sm transition-colors',
                'hover:bg-muted/50 active:bg-muted',
                isActive ? 'text-primary font-medium bg-primary/8' : 'text-foreground/80'
              )}
              onClick={() => { onSelect(item.href); onClose(); }}
            >
              {item.label}
            </button>
            {item.subitems.length > 0 && (
              <TocItems items={item.subitems} depth={depth + 1} activeHref={activeHref} onSelect={onSelect} onClose={onClose} />
            )}
          </div>
        );
      })}
    </>
  );
}

// ── Cover loading screen ───────────────────────────────────────────────────

interface CoverLoadingProps {
  title: string;
  author: string;
  coverData?: string;
  /** 'show' = fully visible, 'fade' = fading out, 'done' = unmounted */
  phase: 'show' | 'fade';
}

function CoverLoading({ title, author, coverData, phase }: CoverLoadingProps) {
  const placeholderColor = getPlaceholderColor(title);

  return (
    <div
      className={cn(
        'absolute inset-0 z-10 flex flex-col items-center justify-center',
        'transition-opacity duration-700 ease-in-out',
        phase === 'fade' ? 'opacity-0 pointer-events-none' : 'opacity-100'
      )}
      style={{ willChange: 'opacity' }}
    >
      {/* Blurred cover background */}
      {coverData ? (
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `url(${coverData})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: 'blur(28px)',
            transform: 'scale(1.15)',
          }}
        />
      ) : (
        <div className="absolute inset-0" style={{ backgroundColor: placeholderColor }} />
      )}

      {/* Dim overlay */}
      <div className="absolute inset-0 bg-black/55" />

      {/* Content card */}
      <div className="relative flex flex-col items-center gap-5">
        {/* Cover thumbnail */}
        <div className="h-40 w-auto rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/10">
          {coverData ? (
            <img src={coverData} alt={title} className="h-full w-auto object-cover" />
          ) : (
            <div
              className="h-full w-28 flex items-end p-3"
              style={{ backgroundColor: placeholderColor }}
            >
              <span className="text-white/80 text-xs font-medium leading-snug line-clamp-3">{title}</span>
            </div>
          )}
        </div>

        {/* Title + author */}
        <div className="text-center px-8">
          <p className="text-white font-semibold text-[15px] leading-snug">{title}</p>
          {author && (
            <p className="text-white/55 text-sm mt-1">{author}</p>
          )}
        </div>

        {/* Indeterminate progress bar — uses transform only (compositor thread) */}
        <div className="relative w-44 h-[2px] rounded-full overflow-hidden bg-white/20">
          <div
            className="absolute left-0 h-full w-[45%] rounded-full bg-white/75"
            style={{ animation: 'indeterminate 1.6s ease-in-out infinite', willChange: 'transform' }}
          />
        </div>
      </div>
    </div>
  );
}

// ── Main component ─────────────────────────────────────────────────────────

export function ReaderPage({ bookId, onClose }: { bookId: string; onClose: () => void }) {
  const book         = useBookStore(s => s.books.find(b => b.id === bookId));
  const saveProgress = useBookStore(s => s.saveProgress);

  const { reader: readerSettings, loaded: settingsLoaded, load: loadSettings, update: updateSettings } =
    useSettingsStore();

  const source = useMemo(
    () => (book ? getBookSource(book) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book?.id]
  );

  // ── Immersive mode ───────────────────────────────────────────────────────
  const [immersive, setImmersive] = useState(false);
  const toggleImmersive = useCallback(() => setImmersive(v => !v), []);

  // ── Floating nav ─────────────────────────────────────────────────────────
  const [navVisible, setNavVisible] = useState(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showNav = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    setNavVisible(true);
  }, []);

  const scheduleHide = useCallback(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => setNavVisible(false), 1200);
  }, []);

  const handleIframeMouseMove = useCallback((relY: number) => {
    if (relY > 0.72) showNav(); else scheduleHide();
  }, [showNav, scheduleHide]);

  // ── Translation ───────────────────────────────────────────────────────────
  const {
    bubble, setBubble, closeBubble,
    save: saveTranslation, loadBookTranslations, bookTranslations,
    apiKey, loadApiKey, setApiKey,
  } = useTranslationStore();

  const [apiKeyDraft, setApiKeyDraft] = useState('');
  useEffect(() => { loadApiKey(); }, [loadApiKey]);
  useEffect(() => { setApiKeyDraft(apiKey); }, [apiKey]);

  const handleSelected = useCallback(async (params: SelectionParams) => {
    const { cfiRange, selectedText, contextSentence, x, y, yBottom } = params;

    if (!apiKey) {
      setBubble({ visible: true, x, y, yBottom, selectedText, cfiRange, contextSentence, result: null, loading: false, error: '请先在右上角设置中填写 DeepSeek API Key', savedId: null });
      return;
    }

    setBubble({ visible: true, x, y, yBottom, selectedText, cfiRange, contextSentence, result: null, loading: true, error: null, savedId: null });

    try {
      const result = await translate(selectedText, contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [apiKey, setBubble]);

  const handleSaveTranslation = useCallback(async () => {
    if (!bubble.result || !book) return;
    const isWord = bubble.selectedText.trim().split(/\s+/).length <= 4;
    const t = await saveTranslation({
      bookId: book.id,
      sourceText: bubble.selectedText,
      targetText: bubble.result.translation,
      contextSentence: bubble.contextSentence,
      cfiPosition: bubble.cfiRange,
      highlightType: isWord ? 'word' : 'sentence',
      isFlashcard: isWord,
    });
    setBubble({ savedId: t.id });
    addHighlight(bubble.cfiRange, t.id);
  }, [bubble, book, saveTranslation, setBubble]);

  const handleRetryTranslation = useCallback(() => {
    if (!bubble.selectedText) return;
    handleSelected({
      cfiRange: bubble.cfiRange,
      selectedText: bubble.selectedText,
      contextSentence: bubble.contextSentence,
      x: bubble.x,
      y: bubble.y,
      yBottom: bubble.yBottom,
    });
  }, [bubble, handleSelected]);

  // ── epubjs ────────────────────────────────────────────────────────────────
  const {
    containerRef, ready, error, location,
    fontFamily, fontSize, theme,
    prev, next, display,
    setFontFamily, setFontSize, setTheme,
    addHighlight, removeHighlight, getBook,
    setResizePaused, reflowNow,
  } = useEpub(source, book?.progress?.cfiPosition, handleIframeMouseMove, readerSettings.fontFamily, handleSelected, toggleImmersive, closeBubble);

  // ── Mind map ──────────────────────────────────────────────────────────────
  // Use individual selectors so ReaderPage only re-renders when these specific
  // values change, not on every node/meta mutation from AI processing.
  const panelOpen             = useMindmapStore(s => s.panelOpen);
  const loadMindmap           = useMindmapStore(s => s.loadMindmap);
  const togglePanel           = useMindmapStore(s => s.togglePanel);
  const processPendingBatches = useMindmapStore(s => s.processPendingBatches);
  const syncStatus            = useMindmapStore(s => s.syncStatus);
  const mindmapMeta           = useMindmapStore(s => s.meta);
  const setUpdateIntervalPages = useMindmapStore(s => s.setUpdateIntervalPages);

  const { manualSync } = useMindmapCollector(location, getBook, book ?? null);

  // Load mind map data when the book is ready
  useEffect(() => {
    if (!ready || !book) return;
    loadMindmap(book.id);
  }, [ready, book?.id, loadMindmap]);

  // Auto-retry pending batches once per book when syncStatus settles to 'error'.
  // retryAttemptedRef guards against re-triggering on the same book.
  const retryAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !book || syncStatus !== 'error') return;
    if (retryAttemptedRef.current === book.id) return;
    retryAttemptedRef.current = book.id;
    processPendingBatches(book);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, book?.id, syncStatus, processPendingBatches]);

  // ── Jump to source ────────────────────────────────────────────────────────
  const jumpToSource = useCallback((node: MindmapNode) => {
    if (node.cfiHint) {
      display(node.cfiHint);
      // After render: briefly highlight the CFI position
      const cleanup = () => {
        addHighlight(node.cfiHint!, 'jump-tmp');
        setTimeout(() => removeHighlight(node.cfiHint!), 2000);
      };
      // Small delay to let display() initiate the render
      setTimeout(cleanup, 300);
      return;
    }

    if (node.chapterRef) {
      display(node.chapterRef);

      if (!node.sourceQuote) {
        toast('已跳转到章节开头（无原文标注）');
        return;
      }

      const quote = node.sourceQuote;

      // Wait for epubjs to render the new page, then search for the quote
      const timeout = setTimeout(() => {
        toast('无法精确定位，已跳转到章节开头');
      }, 3000);

      const tryHighlight = () => {
        clearTimeout(timeout);
        try {
          const iframes = document.querySelectorAll('iframe');
          let found = false;
          for (const frame of iframes) {
            const doc = frame.contentDocument;
            if (!doc) continue;
            const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
            const matches: Range[] = [];
            let textNode: Node | null;
            while ((textNode = walker.nextNode())) {
              const idx = (textNode.textContent ?? '').indexOf(quote.slice(0, 30));
              if (idx !== -1) {
                const r = doc.createRange();
                r.setStart(textNode, idx);
                r.setEnd(textNode, Math.min(idx + quote.length, (textNode.textContent ?? '').length));
                matches.push(r);
              }
            }
            if (matches.length > 0) {
              found = true;
              const target = matches[matches.length - 1];
              target.startContainer.parentElement?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              if (matches.length > 1) {
                toast(`找到 ${matches.length} 处，已定位到最近一处`);
              }
              break;
            }
          }
          if (!found) toast('无法精确定位，已跳转到章节开头');
        } catch {
          toast('无法精确定位，已跳转到章节开头');
        }
      };

      // epubjs emits 'rendered' after the new section is shown; we poll as fallback
      setTimeout(tryHighlight, 600);
      return;
    }

    toast('该节点无原文信息');
  }, [display, addHighlight, removeHighlight]);

  // Close translation bubble on every page navigation.
  // Root cause: epubjs never emits a "selection cleared" event, and none of the
  // navigation paths (arrows, wheel, click zones) call closeBubble themselves.
  // location.cfi changes on every relocated event, making it the single reliable
  // signal that the reader has moved to a different position.
  useEffect(() => {
    closeBubble();
  }, [location?.cfi, closeBubble]);

  // Load saved highlights when book is ready
  useEffect(() => {
    if (!ready || !book) return;
    loadBookTranslations(book.id);
  }, [ready, book?.id, loadBookTranslations]);

  useEffect(() => {
    bookTranslations.forEach(t => {
      if (t.cfiPosition) addHighlight(t.cfiPosition, t.id);
    });
  }, [bookTranslations, addHighlight]);

  // Load settings once; apply to rendition when both settings and book are ready
  useEffect(() => { loadSettings(); }, [loadSettings]);
  useEffect(() => {
    if (!settingsLoaded || !ready) return;
    setFontFamily(readerSettings.fontFamily);
    setFontSize(readerSettings.fontSize);
    setTheme(readerSettings.theme);
  // Only run when settings finish loading for the first time
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsLoaded, ready]);

  // ── Settings handlers (update rendition + persist) ────────────────────────
  const handleFontFamily = useCallback((value: string) => {
    setFontFamily(value);
    updateSettings({ fontFamily: value });
  }, [setFontFamily, updateSettings]);

  const handleFontSize = useCallback((size: number) => {
    setFontSize(size);
    updateSettings({ fontSize: size });
  }, [setFontSize, updateSettings]);

  const handleTheme = useCallback((t: ReaderTheme) => {
    setTheme(t);
    updateSettings({ theme: t });
  }, [setTheme, updateSettings]);

  // ── Cover loading phase ───────────────────────────────────────────────────
  const [coverPhase, setCoverPhase] = useState<'show' | 'fade' | 'done'>('show');
  const loadStartRef = useRef(Date.now());
  const MIN_COVER_MS = 1200; // always show for at least this long

  useEffect(() => {
    if (!ready && !error) return;
    const elapsed = Date.now() - loadStartRef.current;
    // On error dismiss immediately; on ready respect minimum display time
    const delay = error ? 0 : Math.max(0, MIN_COVER_MS - elapsed);
    const t = setTimeout(() => setCoverPhase('fade'), delay);
    return () => clearTimeout(t);
  }, [ready, error]);

  useEffect(() => {
    if (coverPhase !== 'fade') return;
    const t = setTimeout(() => setCoverPhase('done'), 700); // match transition-duration
    return () => clearTimeout(t);
  }, [coverPhase]);

  // ── Other UI state ────────────────────────────────────────────────────────
  const readerAreaRef  = useRef<HTMLDivElement>(null);
  const contentAreaRef = useRef<HTMLDivElement>(null);
  const [tocOpen, setTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Pause ResizeObserver while MindmapPanel animates to prevent iframe flicker.
  // Skip on initial mount (panelOpenPrevRef starts null).
  const panelOpenPrevRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (panelOpenPrevRef.current !== null) {
      setResizePaused(true);
    }
    panelOpenPrevRef.current = panelOpen;
  }, [panelOpen, setResizePaused]);

  const activeHref   = location && book ? findActiveHref(book.toc ?? [], location.href) : null;
  const chapterLabel = location && book ? findChapterLabel(book.toc ?? [], location.href) : '';
  const themeBg      = THEME_COLORS[theme].bg;

  // ── Save progress (debounced) ─────────────────────────────────────────────
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!location) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveProgress(bookId, {
        progressPercent: location.percentage,
        cfiPosition:     location.cfi,
        lastReadAt:      Date.now(),
        currentChapter:  chapterLabel || undefined,
      });
    }, 2000);
    return () => { if (saveTimerRef.current) clearTimeout(saveTimerRef.current); };
  }, [location, bookId, saveProgress, chapterLabel]);

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  const handleKey = useCallback((e: KeyboardEvent) => {
    // Escape: exit immersive → close TOC → exit reader
    if (e.key === 'Escape') {
      if (immersive) { setImmersive(false); return; }
      if (tocOpen) { setTocOpen(false); return; }
      onClose();
      return;
    }

    // No page-turning while TOC is open
    if (tocOpen) return;

    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      next();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      prev();
    } else if (e.key === ' ') {
      // Only capture Space when no interactive element is focused
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'A') return;
      if (e.shiftKey) prev(); else next();
    }
  }, [prev, next, onClose, tocOpen, immersive]);

  useEffect(() => {
    window.addEventListener('keyup', handleKey);
    return () => window.removeEventListener('keyup', handleKey);
  }, [handleKey]);

  // Trackpad swipe-to-page at the window level.
  // In Tauri/WKWebView, wheel events over an iframe may be routed to the outer
  // document instead of the iframe's document. This handler ensures swipe works
  // in both scenarios (the iframe-level handler in useEpub.ts covers the other path).
  useEffect(() => {
    if (!ready) return;
    let accumulated = 0;
    let onCooldown = false;
    const handleWheel = (e: WheelEvent) => {
      if (onCooldown || tocOpen || settingsOpen) return;
      const readerEl = readerAreaRef.current;
      if (readerEl) {
        const rect = readerEl.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientX > rect.right ||
            e.clientY < rect.top  || e.clientY > rect.bottom) return;
      }
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      accumulated += delta;
      if (Math.abs(accumulated) >= 80) {
        if (accumulated > 0) next(); else prev();
        accumulated = 0;
        onCooldown = true;
        setTimeout(() => { onCooldown = false; }, 900);
      }
    };
    window.addEventListener('wheel', handleWheel, { passive: true });
    return () => window.removeEventListener('wheel', handleWheel);
  }, [ready, next, prev, tocOpen, settingsOpen]);

  // ── Edge cases ────────────────────────────────────────────────────────────
  if (!book) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <span className="text-muted-foreground text-sm">书籍不存在</span>
      </div>
    );
  }

  if (!source) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="text-center space-y-2">
          <p className="text-sm text-muted-foreground">无法打开此书</p>
          <p className="text-xs text-muted-foreground/60">浏览器预览模式下，请在导入后立即打开</p>
          <Button variant="ghost" size="sm" className="mt-2" onClick={onClose}>返回书架</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-background">

      {/* ── Title bar ──────────────────────────────────────────────────── */}
      <div
        data-tauri-drag-region
        className={cn(
          'h-11 flex items-center relative shrink-0 border-b border-border/40 px-3 gap-2 select-none',
          'transition-all duration-300 ease-in-out overflow-hidden',
          immersive && 'h-0 opacity-0 pointer-events-none'
        )}
      >
        <div className="flex gap-1.5 items-center shrink-0">
          <div className="w-3 h-3 rounded-full bg-[#ff5f57]" />
          <div className="w-3 h-3 rounded-full bg-[#febc2e]" />
          <div className="w-3 h-3 rounded-full bg-[#28c840]" />
        </div>

        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={onClose}>
          <ChevronLeft className="h-4 w-4" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          onClick={() => { setTocOpen(o => !o); setSettingsOpen(false); }}
        >
          <List className="h-[15px] w-[15px]" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className={cn('h-7 w-7 shrink-0', panelOpen && 'text-primary')}
          onClick={togglePanel}
          title="脑图"
        >
          <Network className="h-[15px] w-[15px]" />
        </Button>

        <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
          <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">
            {book.title}
          </span>
        </div>

        <div className="absolute right-3 flex items-center">
          <Sheet
            open={settingsOpen}
            onOpenChange={(open) => {
              setSettingsOpen(open);
              if (open) setTocOpen(false);
            }}
          >
            <SheetTrigger render={
              <Button variant="ghost" size="icon" className="h-7 w-7">
                <Settings2 className="h-[15px] w-[15px]" />
              </Button>
            } />
            <SheetContent>
              {/* Header */}
              <div className="flex items-center justify-between px-4 py-3 border-b border-border/40 shrink-0">
                <span className="text-sm font-medium">设置</span>
                <SheetClose render={
                  <Button variant="ghost" size="icon" className="h-7 w-7" />
                }>
                  <X className="h-4 w-4" />
                </SheetClose>
              </div>

              <div className="p-4 space-y-4">

                {/* Font family */}
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">字体</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {READER_FONTS.map(f => (
                      <button
                        key={f.value}
                        style={{ fontFamily: f.value }}
                        onClick={() => handleFontFamily(f.value)}
                        className={cn(
                          'h-9 px-3 rounded-lg text-sm border transition-all text-left truncate',
                          fontFamily === f.value
                            ? 'border-primary/50 bg-primary/8 text-primary'
                            : 'border-border/40 bg-muted/30 hover:bg-muted/60 text-foreground/80'
                        )}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-px bg-border/40" />

                {/* Font size */}
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">字号</p>
                  <div className="flex gap-1">
                    {READER_FONT_SIZES.map(size => (
                      <button
                        key={size}
                        onClick={() => handleFontSize(size)}
                        className={cn(
                          'flex-1 h-7 rounded-md text-xs transition-all',
                          fontSize === size
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted/30 hover:bg-muted/60 text-foreground/70'
                        )}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-px bg-border/40" />

                {/* Theme */}
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">主题</p>
                  <div className="flex gap-1.5">
                    {(['light', 'warm', 'dark'] as ReaderTheme[]).map(t => (
                      <button
                        key={t}
                        onClick={() => handleTheme(t)}
                        className={cn(
                          'flex-1 flex items-center justify-center gap-1.5 h-8 rounded-lg border text-xs transition-all',
                          theme === t
                            ? 'border-primary/50 bg-primary/8 text-primary'
                            : 'border-border/40 bg-muted/30 hover:bg-muted/60 text-foreground/80'
                        )}
                      >
                        <span
                          className="w-3 h-3 rounded-full border shrink-0"
                          style={{ backgroundColor: THEME_COLORS[t].bg, borderColor: THEME_COLORS[t].fg + '40' }}
                        />
                        {t === 'light' ? '浅色' : t === 'warm' ? '暖色' : '深色'}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="h-px bg-border/40" />

                {/* DeepSeek API Key */}
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">翻译 · DeepSeek Key</p>
                  <div className="flex gap-1.5">
                    <Input
                      type="password"
                      placeholder="sk-..."
                      value={apiKeyDraft}
                      onChange={e => setApiKeyDraft(e.target.value)}
                      className="h-7 text-xs flex-1"
                    />
                    <button
                      onClick={() => {
                        setApiKey(apiKeyDraft);
                        toast.success('API Key 已保存');
                        setTimeout(() => setSettingsOpen(false), 1000);
                      }}
                      className="h-7 px-2 rounded-md bg-primary text-primary-foreground text-xs shrink-0"
                    >
                      保存
                    </button>
                  </div>
                </div>

                {mindmapMeta && (
                  <>
                    <div className="h-px bg-border/40" />

                    {/* Mind map update interval */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">脑图更新频率</p>
                        <span className="text-[10px] text-muted-foreground">每 {mindmapMeta.updateIntervalPages} 页</span>
                      </div>
                      <input
                        type="range"
                        min={1}
                        max={20}
                        step={1}
                        value={mindmapMeta.updateIntervalPages}
                        onChange={e => setUpdateIntervalPages(Number(e.target.value))}
                        className="w-full h-1.5 accent-primary cursor-pointer"
                      />
                      <div className="flex justify-between mt-1">
                        <span className="text-[9px] text-muted-foreground/60">1</span>
                        <span className="text-[9px] text-muted-foreground/60">20</span>
                      </div>
                    </div>
                  </>
                )}

              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>

      {/* ── Content area (reader + mindmap panel side by side) ─────────── */}
      <div ref={contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">

      {/* ── Reader area ────────────────────────────────────────────────── */}
      <div
        className="flex-1 relative overflow-hidden transition-colors duration-300 min-w-0"
        style={{ backgroundColor: themeBg }}
        onMouseMove={e => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relY = (e.clientY - rect.top) / rect.height;
          if (relY > 0.72) showNav(); else scheduleHide();
        }}
        onMouseLeave={scheduleHide}
        ref={readerAreaRef}
      >
        {/* Top progress bar */}
        {location && !immersive && (
          <div
            className="absolute top-0 left-0 h-[2px] bg-primary/50 z-10 transition-all duration-500"
            style={{ width: `${location.percentage}%` }}
          />
        )}

        {/* Error */}
        {error && coverPhase === 'done' && (
          <div className="absolute inset-0 flex items-center justify-center z-10">
            <span className="text-sm text-destructive">加载失败：{error}</span>
          </div>
        )}

        {/* epubjs container */}
        <div
          ref={containerRef}
          className="absolute inset-0"
          style={{ visibility: ready ? 'visible' : 'hidden' }}
        />

        {/* Bottom sensing strip: reliably triggers nav bar even when iframe captures mouse events */}
        <div
          className="absolute bottom-0 left-0 right-0 z-[5]"
          style={{ height: '72px' }}
          onMouseEnter={showNav}
          onMouseLeave={scheduleHide}
        />

        {/* Cover loading screen */}
        {coverPhase !== 'done' && (
          <CoverLoading
            title={book.title}
            author={book.author}
            coverData={book.coverData}
            phase={coverPhase}
          />
        )}

        {/* TOC overlay */}
        {tocOpen && (
          <TocPanel
            toc={book.toc ?? []}
            activeHref={activeHref}
            onSelect={display}
            onClose={() => setTocOpen(false)}
          />
        )}

        {/* Translation bubble */}
        <TranslationBubble
          bubble={bubble}
          containerWidth={readerAreaRef.current?.offsetWidth ?? 800}
          containerHeight={readerAreaRef.current?.offsetHeight ?? 600}
          onSave={handleSaveTranslation}
          onClose={closeBubble}
          onRetry={handleRetryTranslation}
        />

        {/* Floating nav bar */}
        <div
          className={cn(
            'absolute bottom-5 left-1/2 -translate-x-1/2 z-10',
            'transition-all duration-200 ease-out',
            navVisible
              ? 'opacity-100 translate-y-0 pointer-events-auto'
              : 'opacity-0 translate-y-2 pointer-events-none'
          )}
          onMouseEnter={showNav}
          onMouseLeave={scheduleHide}
        >
          <div className="flex items-center gap-1 bg-background/80 backdrop-blur-lg border border-border/40 rounded-full px-3 py-1.5 shadow-lg">
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full"
              onClick={prev} disabled={!ready || !!location?.atStart}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <div className="px-2 min-w-[5rem] text-center">
              {chapterLabel && (
                <p className="text-[11px] text-muted-foreground truncate max-w-[12rem] leading-none">
                  {chapterLabel}
                </p>
              )}
              <p className="text-xs text-muted-foreground/70 tabular-nums leading-none mt-0.5">
                {location ? `${location.percentage}%` : '--'}
              </p>
            </div>
            <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full"
              onClick={next} disabled={!ready || !!location?.atEnd}>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>

      {/* ── Mind map panel — always mounted so CSS transition plays on both open and close */}
      {book && (
        <MindmapPanel
          book={book}
          manualSync={manualSync}
          onJumpToSource={jumpToSource}
          containerWidth={contentAreaRef.current?.offsetWidth ?? 800}
          onTransitionEnd={() => { setResizePaused(false); reflowNow(); }}
          activeHref={activeHref}
        />
      )}

      </div>
    </div>
  );
}

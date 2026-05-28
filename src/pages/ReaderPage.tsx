import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, List, X, Settings2, Network, Sparkles } from 'lucide-react';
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
import { useBookImportPipeline } from '@/hooks/useBookImportPipeline';
import { useChapterReadTimer } from '@/hooks/useChapterReadTimer';
import { getSentencesForNode } from '@/services/mindmapServiceV2';
import { MindmapPanel } from '@/components/MindmapPanel';
import { SourceQuoteBubble } from '@/components/MindmapPanel/SourceQuoteBubble';
import { translate } from '@/services/translationService';
import { TranslationBubble } from '@/components/TranslationBubble';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { READER_FONTS, READER_FONT_SIZES } from '@/types/book';
import type { TocItem } from '@/types/book';
import type { SelectionParams } from '@/types/translation';
import type { NewMindmapNode, Sentence } from '@/types/mindmap';

// ── Keyboard helper ────────────────────────────────────────────────────────

/**
 * Returns true when the keyboard event originates from an editable element.
 * Used to suppress reader shortcuts (arrow keys, space, page keys) so they
 * don't interfere with typing or button activation.
 */
function isEditableTarget(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    tag === 'BUTTON' ||
    tag === 'A' ||
    el.isContentEditable
  );
}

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

type RightPanel = 'mindmap' | 'chat';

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

  // ── Left / Right edge page buttons ───────────────────────────────────────
  const [leftBtnVisible,  setLeftBtnVisible]  = useState(false);
  const [rightBtnVisible, setRightBtnVisible] = useState(false);
  const leftHideRef  = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rightHideRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showLeftBtn = useCallback(() => {
    if (leftHideRef.current) clearTimeout(leftHideRef.current);
    setLeftBtnVisible(true);
  }, []);
  const hideLeftBtn = useCallback(() => {
    if (leftHideRef.current) clearTimeout(leftHideRef.current);
    leftHideRef.current = setTimeout(() => setLeftBtnVisible(false), 800);
  }, []);

  const showRightBtn = useCallback(() => {
    if (rightHideRef.current) clearTimeout(rightHideRef.current);
    setRightBtnVisible(true);
  }, []);
  const hideRightBtn = useCallback(() => {
    if (rightHideRef.current) clearTimeout(rightHideRef.current);
    rightHideRef.current = setTimeout(() => setRightBtnVisible(false), 800);
  }, []);

  const handleIframeMouseMove = useCallback((relY: number, _relX: number) => {
    // 底部信息条：iframe relay 覆盖 sensing strip 上方至 72% 高度区间
    if (relY > 0.72) showNav(); else scheduleHide();
    // 左右翻页按钮不再依赖 iframe relay——
    // ReaderPage 在容器左右各保留 60px 纯 host DOM sensing strip，
    // onMouseEnter/onMouseLeave 直接驱动按钮显隐，100% 可靠。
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

  // 第一步：选区稳定后显示操作条，不发翻译请求
  const handleSelected = useCallback((params: SelectionParams) => {
    const { cfiRange, selectedText, contextSentence, x, y, yBottom } = params;
    setBubble({
      showActionBar: true,
      visible: false,
      x, y, yBottom, selectedText, cfiRange, contextSentence,
      result: null, loading: false, error: null, savedId: null,
    });
  }, [setBubble]);

  // 第二步（翻译）：用户点击操作条「翻译」按钮后触发
  const handleActionBarTranslate = useCallback(async () => {
    if (!apiKey) {
      setBubble({ showActionBar: false, visible: true, loading: false,
        error: '请先在右上角设置中填写 DeepSeek API Key' });
      return;
    }
    setBubble({ showActionBar: false, visible: true, loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [apiKey, bubble.selectedText, bubble.contextSentence, setBubble]);

  // 第二步（收藏）：用户点击操作条「收藏」按钮后直接保存，无需翻译
  const handleActionBarSave = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    const isWord = bubble.selectedText.trim().split(/\s+/).length <= 4;
    try {
      const t = await saveTranslation({
        bookId: book.id,
        sourceText: bubble.selectedText,
        targetText: '',
        contextSentence: bubble.contextSentence,
        cfiPosition: bubble.cfiRange,
        highlightType: isWord ? 'word' : 'sentence',
        isFlashcard: true,
      });
      addHighlight(bubble.cfiRange, t.id);
    } catch {
      // 收藏失败静默处理，不打断用户
    }
    closeBubble();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bubble, book, saveTranslation, closeBubble]);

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

  const handleRetryTranslation = useCallback(async () => {
    if (!bubble.selectedText || !apiKey) return;
    setBubble({ loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [bubble.selectedText, bubble.contextSentence, apiKey, setBubble]);

  // ── epubjs ────────────────────────────────────────────────────────────────
  // Ref forwarding pattern: handleBlankClick must be passed to useEpub, but
  // clearSourceHighlights depends on removeHighlight (returned by useEpub).
  // We break the cycle by storing clearSourceHighlights in a ref and updating
  // it after useEpub is called.
  const _clearSourceHighlightsRef = useRef<() => void>(() => {});
  const handleBlankClick = useCallback(() => {
    closeBubble();
    _clearSourceHighlightsRef.current();
  }, [closeBubble]);

  const {
    containerRef, ready, error, location,
    fontFamily, fontSize, theme,
    prev, next, display, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize, setTheme,
    addHighlight, removeHighlight, getBook,
    setResizePaused, reflowNow,
    getHighlightRect,
  } = useEpub(source, book?.progress?.cfiPosition, handleIframeMouseMove, readerSettings.fontFamily, handleSelected, toggleImmersive, handleBlankClick, closeBubble);

  // ── Unified page-turn state machine ──────────────────────────────────────
  // Page-turn inputs (click buttons, keyboard) funnel through
  // goNext / goPrev.  While a navigation is in flight, further calls are
  // silently dropped — this is the "discard, not queue" behaviour required
  // by BEV-17.  The lock is released when epubjs resolves its Promise
  // (i.e. after the page animation completes, typically ~200-300 ms).
  const isAnimatingRef = useRef(false);

  const goNext = useCallback(() => {
    if (isAnimatingRef.current) return;
    isAnimatingRef.current = true;
    next().finally(() => { isAnimatingRef.current = false; });
  }, [next]);

  const goPrev = useCallback(() => {
    if (isAnimatingRef.current) return;
    isAnimatingRef.current = true;
    prev().finally(() => { isAnimatingRef.current = false; });
  }, [prev]);

  // ── Mind map ──────────────────────────────────────────────────────────────
  const panelOpen   = useMindmapStore(s => s.panelOpen);
  const loadMindmap = useMindmapStore(s => s.loadMindmap);
  const setPanelOpen = useMindmapStore(s => s.setPanelOpen);
  const markChapterRead = useMindmapStore(s => s.markChapterRead);
  const [activeRightPanel, setActiveRightPanel] = useState<RightPanel>('mindmap');
  const [previousRightPanel, setPreviousRightPanel] = useState<RightPanel | null>(null);

  const showRightPanel = useCallback((panel: RightPanel) => {
    if (panelOpen && activeRightPanel !== panel) {
      setPreviousRightPanel(activeRightPanel);
    } else if (!panelOpen) {
      setPreviousRightPanel(null);
    }
    setActiveRightPanel(panel);
    setPanelOpen(true);
  }, [activeRightPanel, panelOpen, setPanelOpen]);

  const closeRightPanel = useCallback(() => {
    if (previousRightPanel) {
      setActiveRightPanel(previousRightPanel);
      setPreviousRightPanel(null);
      return;
    }
    setPanelOpen(false);
  }, [previousRightPanel, setPanelOpen]);

  const handleReaderMindmapClick = useCallback(() => {
    if (panelOpen && activeRightPanel === 'mindmap') {
      setPanelOpen(false);
      setPreviousRightPanel(null);
      return;
    }
    showRightPanel('mindmap');
  }, [activeRightPanel, panelOpen, setPanelOpen, showRightPanel]);

  const handleActionBarInspire = useCallback(() => {
    setBubble({ showActionBar: false });
    showRightPanel('chat');
  }, [setBubble, showRightPanel]);

  // 两阶段流水线（替换 useMindmapCollector）
  // 必须在 epub ready 之后才触发，否则 getBook() 返回 null
  useBookImportPipeline(book ?? null, getBook, ready);

  // 加载脑图数据；每次打开书籍时重置面板为关闭状态
  useEffect(() => {
    if (!ready || !book) return;
    loadMindmap(book.id);
    setPanelOpen(false);
  }, [ready, book?.id, loadMindmap, setPanelOpen]);

  // ── 原文跳转 V2 ──────────────────────────────────────────────────────────
  const [sourceQuote, setSourceQuote] = useState<{
    sentences: Sentence[];
    currentIndex: number;
    position: { x: number; y: number; yBottom: number } | null;
  } | null>(null);
  // 存 cfiRange 而非 id，removeHighlight 期望 CFI 字符串
  const prevHighlightCfis = useRef<string[]>([]);

  const jumpToSource = useCallback(async (node: NewMindmapNode) => {
    // 清除上一次跳转高亮（传 CFI，不是 UUID）
    prevHighlightCfis.current.forEach(cfi => removeHighlight(cfi));
    prevHighlightCfis.current = [];
    setSourceQuote(null);

    let sentences: Sentence[] = [];
    try {
      sentences = await getSentencesForNode(node.id);
    } catch {
      // 查询失败时降级
    }

    if (sentences.length === 0) {
      // 降级：跳转到章节开头
      if (node.chapterRef) {
        display(node.chapterRef);
        toast.info('已跳转到所在章节，暂无精确原文标注');
      } else {
        toast.info('此节点暂无原文标注');
      }
      return;
    }

    // 按 ordinal 排序，确保"第一条"始终是文档顺序中最靠前的引用
    const sorted = [...sentences].sort((a, b) => a.ordinal - b.ordinal);

    // ① 先跳转：displayToCfi 内建 Math.floor 差一页的修正
    await displayToCfi(sorted[0].cfiRange);

    // ② rAF 确保 epubjs SVG 注解层完成初始化，再注册高亮
    //    不使用 waitForRendered：rendered 在 display() resolve 前已触发，
    //    再监听会等到"下一次"导航才执行，导致高亮永远不出现
    requestAnimationFrame(() => {
      addHighlight(sorted[0].cfiRange, sorted[0].id);
      prevHighlightCfis.current = [sorted[0].cfiRange];

      if (sorted.length === 1) return;

      const pos = getHighlightRect(sorted[0].cfiRange);
      setSourceQuote({ sentences: sorted, currentIndex: 0, position: pos });
    });
  }, [display, displayToCfi, addHighlight, removeHighlight, getHighlightRect]);

  const handleQuoteNavigate = useCallback(async (index: number) => {
    if (!sourceQuote) return;
    const prevSentence = sourceQuote.sentences[sourceQuote.currentIndex];
    const sentence = sourceQuote.sentences[index];
    if (!sentence) return;

    // ① 先移除上一条高亮，再跳转
    if (prevSentence) removeHighlight(prevSentence.cfiRange);
    await displayToCfi(sentence.cfiRange);

    // ② rAF 确保注解层就绪后注册新高亮 + 更新气泡位置
    requestAnimationFrame(() => {
      addHighlight(sentence.cfiRange, sentence.id);
      prevHighlightCfis.current = [sentence.cfiRange];
      const pos = getHighlightRect(sentence.cfiRange);
      setSourceQuote(s => s ? { ...s, currentIndex: index, position: pos } : null);
    });
  }, [sourceQuote, displayToCfi, addHighlight, removeHighlight, getHighlightRect]);

  const clearSourceHighlights = useCallback(() => {
    prevHighlightCfis.current.forEach(cfi => removeHighlight(cfi));
    prevHighlightCfis.current = [];
    setSourceQuote(null);
  }, [removeHighlight]);

  // Keep the ref current so handleBlankClick always calls the latest version.
  _clearSourceHighlightsRef.current = clearSourceHighlights;

  // Close translation bubble on every page navigation.
  // Root cause: epubjs never emits a "selection cleared" event, and none of the
  // navigation paths (arrows, click zones) call closeBubble themselves.
  // location.cfi changes on every relocated event, making it the single reliable
  // signal that the reader has moved to a different position.
  // Note: clearSourceHighlights is intentionally NOT called here — jumpToSource
  // also calls display() which would trigger this effect and race against the
  // rAF that sets sourceQuote, causing the bubble to flash and disappear.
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

  // ── Glass token（三主题共享，方案 C：主题色融合玻璃）────────────────────────
  const glass = ({
    light: { bg: 'rgba(255,255,255,0.34)', stroke: 'rgba(255,255,255,0.62)', shadow: 'rgba(31,24,12,0.18)',  text: 'rgba(42,39,35,0.85)'   },
    warm:  { bg: 'rgba(255,248,232,0.42)', stroke: 'rgba(255,255,255,0.52)', shadow: 'rgba(82,54,18,0.19)',  text: 'rgba(58,46,32,0.85)'   },
    dark:  { bg: 'rgba(255,255,255,0.08)', stroke: 'rgba(255,255,255,0.28)', shadow: 'rgba(0,0,0,0.55)',     text: 'rgba(233,230,223,0.85)' },
  } as const)[theme];

  // 深色模式用更强的模糊 + 更亮的顶边高光，让玻璃"退隐"而非"存在"
  const isDark = theme === 'dark';

  const glassIconStyle: React.CSSProperties = {
    border: `1px solid ${glass.stroke}`,
    background: glass.bg,
    backdropFilter: isDark ? 'blur(28px) saturate(1.8)' : 'blur(20px) saturate(1.6)',
    WebkitBackdropFilter: isDark ? 'blur(28px) saturate(1.8)' : 'blur(20px) saturate(1.6)',
    boxShadow: `0 6px 18px ${glass.shadow}, inset 0 1px 0 rgba(255,255,255,${isDark ? '0.35' : '0.20'})`,
    color: glass.text,
  };

  const glassBarStyle: React.CSSProperties = {
    border: `1px solid ${glass.stroke}`,
    background: glass.bg,
    backdropFilter: isDark ? 'blur(32px) saturate(1.8)' : 'blur(26px) saturate(1.7)',
    WebkitBackdropFilter: isDark ? 'blur(32px) saturate(1.8)' : 'blur(26px) saturate(1.7)',
    boxShadow: `0 12px 36px ${glass.shadow}, inset 0 1px 0 rgba(255,255,255,${isDark ? '0.35' : '0.25'})`,
  };

  // ── Resize overlay 主题样式 ───────────────────────────────────────────────
  const resizeOverlay = ({
    light: { backdrop: 'blur(18px) saturate(1.08)', bg: 'rgba(220,222,228,0.38)', pillColor: 'rgba(30,30,40,0.68)',   pillBg: 'rgba(255,255,255,0.52)', pillBorder: 'rgba(200,200,210,0.45)' },
    warm:  { backdrop: 'blur(18px) saturate(1.12)', bg: 'rgba(255,247,235,0.34)', pillColor: 'rgba(69,47,31,0.72)',   pillBg: 'rgba(255,255,255,0.45)', pillBorder: 'rgba(255,255,255,0.42)' },
    dark:  { backdrop: 'blur(18px) brightness(0.82) saturate(0.90)', bg: 'rgba(20,20,24,0.48)', pillColor: 'rgba(210,210,220,0.78)', pillBg: 'rgba(55,55,65,0.60)',   pillBorder: 'rgba(255,255,255,0.12)' },
  } as const)[theme];

  // 已读章节计时（必须在 activeHref 声明之后）
  const { onLocationChange } = useChapterReadTimer(
    activeHref,
    book?.id ?? null,
    (chapterHref) => {
      if (book) markChapterRead(chapterHref);
    },
  );

  // 翻页时重置空闲计时
  useEffect(() => {
    onLocationChange();
  }, [location?.cfi, onLocationChange]);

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
  //
  // Uses keydown (not keyup) for snappier feedback and correct preventDefault
  // behaviour on Space / PageDown / PageUp (which must suppress browser scroll).
  //
  // Supported keys (BEV-17):
  //   → / ↓ / PageDown / Space       → next page
  //   ← / ↑ / PageUp  / Shift+Space  → previous page
  //
  // Guards:
  //   • isEditableTarget — suppressed when focus is on any interactive/editable element
  //   • tocOpen          — suppressed while TOC overlay is visible
  const handleKey = useCallback((e: KeyboardEvent) => {
    // Escape: close action bar / translation bubble → exit immersive → close TOC → exit reader
    if (e.key === 'Escape') {
      if (bubble.showActionBar || bubble.visible) { closeBubble(); return; }
      if (immersive) { setImmersive(false); return; }
      if (tocOpen) { setTocOpen(false); return; }
      onClose();
      return;
    }

    // No page-turning while TOC is open or focus is on an editable element
    if (tocOpen) return;
    if (isEditableTarget(e)) return;

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
      case 'PageDown':
        e.preventDefault();
        goNext();
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'PageUp':
        e.preventDefault();
        goPrev();
        break;
      case ' ':
        e.preventDefault();
        if (e.shiftKey) goPrev(); else goNext();
        break;
    }
  }, [goPrev, goNext, onClose, tocOpen, immersive, bubble.showActionBar, bubble.visible, closeBubble]);

  useEffect(() => {
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [handleKey]);

  // Disable native wheel scrolling over the reader. In paginated epubjs,
  // horizontal native scroll can otherwise move pages without calling goNext/goPrev.
  useEffect(() => {
    if (!ready) return;

    const suppressWheel = (e: WheelEvent) => {
      const readerEl = readerAreaRef.current;
      if (!readerEl) return;

      const rect = readerEl.getBoundingClientRect();
      if (
        e.clientX < rect.left || e.clientX > rect.right ||
        e.clientY < rect.top  || e.clientY > rect.bottom
      ) return;

      e.preventDefault();
      e.stopPropagation();
    };

    window.addEventListener('wheel', suppressWheel, { passive: false, capture: true });
    return () => window.removeEventListener('wheel', suppressWheel, { capture: true });
  }, [ready]);

  // ── Resize blur overlay (BEV-19) ──────────────────────────────────────────
  const [isResizing, setIsResizing] = useState(false);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const handleResize = () => {
      setIsResizing(true);
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = setTimeout(() => setIsResizing(false), 400);
    };
    window.addEventListener('resize', handleResize, { passive: true });
    return () => {
      window.removeEventListener('resize', handleResize);
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
    };
  }, []);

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
    <div
      className={cn('flex flex-col h-screen', theme === 'dark' && 'dark')}
      style={{
        '--background': themeBg,
        '--foreground': THEME_COLORS[theme].fg,
        color: THEME_COLORS[theme].fg,
      } as React.CSSProperties}
      onMouseDown={() => { if (bubble.visible || bubble.showActionBar) closeBubble(); }}
    >

      {/* ── Title bar ──────────────────────────────────────────────────── */}
      <div
        data-tauri-drag-region
        className={cn(
          'h-11 flex items-center relative shrink-0 border-b border-border/40 px-3 gap-2 select-none',
          'transition-all duration-300 ease-in-out overflow-hidden',
          theme === 'dark' && 'dark',
          immersive && 'h-0 opacity-0 pointer-events-none'
        )}
        style={{ backgroundColor: themeBg }}
      >
        <div className="flex gap-1.5 items-center shrink-0">
          <div className="w-3 h-3 rounded-full bg-[#ff5f57]" />
          <div className="w-3 h-3 rounded-full bg-[#febc2e]" />
          <div className="w-3 h-3 rounded-full bg-[#28c840]" />
        </div>

        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" style={glassIconStyle} onClick={onClose}>
          <ChevronLeft className="h-4 w-4" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          style={glassIconStyle}
          onClick={() => { setTocOpen(o => !o); setSettingsOpen(false); }}
        >
          <List className="h-[15px] w-[15px]" />
        </Button>

        <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
          <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">
            {book.title}
          </span>
        </div>

        <div className="absolute right-3 flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className={cn('h-7 w-7 shrink-0', panelOpen && activeRightPanel === 'chat' && 'text-primary')}
            style={glassIconStyle}
            onClick={() => showRightPanel('chat')}
            title="灵感"
          >
            <Sparkles className="h-[15px] w-[15px]" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={cn('h-7 w-7 shrink-0', panelOpen && activeRightPanel === 'mindmap' && 'text-primary')}
            style={glassIconStyle}
            onClick={handleReaderMindmapClick}
            title="脑图"
          >
            <Network className="h-[15px] w-[15px]" />
          </Button>
          <Sheet
            open={settingsOpen}
            onOpenChange={(open) => {
              setSettingsOpen(open);
              if (open) setTocOpen(false);
            }}
          >
            <SheetTrigger render={
              <Button variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle}>
                <Settings2 className="h-[15px] w-[15px]" />
              </Button>
            } />
            <SheetContent
              className={cn('backdrop-blur-2xl', theme === 'dark' && 'dark')}
              style={{ backgroundColor: `${themeBg}dd`, color: THEME_COLORS[theme].fg }}
            >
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
                      className="h-7 text-xs flex-1 dark:text-foreground"
                    />
                    <button
                      onClick={() => {
                        setApiKey(apiKeyDraft);
                        toast.success('API Key 已保存');
                        setTimeout(() => setSettingsOpen(false), 1000);
                      }}
                      className="h-7 px-2 rounded-md text-xs shrink-0 bg-primary text-primary-foreground dark:bg-white/10 dark:text-foreground dark:border dark:border-white/20"
                    >
                      保存
                    </button>
                  </div>
                </div>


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
          // 此事件仅在 host DOM 区域（sensing strips、进度条等）触发。
          // 左右按钮由左右 sensing strip 的 onMouseEnter/onMouseLeave 驱动，无需在此重复。
          const rect = e.currentTarget.getBoundingClientRect();
          const relY = (e.clientY - rect.top) / rect.height;
          if (relY > 0.72) showNav(); else scheduleHide();
        }}
        onMouseLeave={() => {
          scheduleHide();
          // 鼠标离开整个阅读区域时立即隐藏左右按钮
          hideLeftBtn();
          hideRightBtn();
        }}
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

        {/* epubjs container — inset 60px on each side so the iframe never covers the
            left/right sensing strips.  bottom-[60px] reserves space for the floating
            info bar.  epubjs reads offsetWidth/offsetHeight from this element at
            renderTo() time, so layout and pagination are always within the visible area. */}
        <div
          ref={containerRef}
          className="absolute top-0 left-[60px] right-[60px] bottom-[60px]"
          style={{ visibility: ready ? 'visible' : 'hidden' }}
        />

        {/* Bottom sensing strip: reliably triggers nav bar even when iframe captures mouse events.
            This works because the iframe stops at bottom-[60px] and never covers this strip. */}
        <div
          className="absolute bottom-0 left-0 right-0 z-[5]"
          style={{ height: '60px' }}
          onMouseEnter={showNav}
          onMouseLeave={scheduleHide}
        />

        {/* Left sensing strip: 60px wide pure host DOM column.
            The iframe starts at left-[60px], so this strip is never covered by the iframe.
            onMouseEnter/onMouseLeave are 100% reliable — same mechanism as the bottom strip. */}
        {!immersive && (
          <div
            className="absolute top-0 left-0 w-[60px] bottom-[60px] z-[5]"
            onMouseEnter={showLeftBtn}
            onMouseLeave={hideLeftBtn}
          />
        )}

        {/* Right sensing strip: mirror of the left strip. */}
        {!immersive && (
          <div
            className="absolute top-0 right-0 w-[60px] bottom-[60px] z-[5]"
            onMouseEnter={showRightBtn}
            onMouseLeave={hideRightBtn}
          />
        )}

        {/* Left edge page button — shown on hover, hidden in immersive mode.
            z-[15] > sensing strip z-[5], so the button is always clickable. */}
        {!immersive && (
          <button
            className={cn(
              'absolute left-3 top-1/2 -translate-y-1/2 z-[15]',
              'flex items-center justify-center w-7 h-16 rounded-full',
              'transition-all duration-200 ease-out',
              (leftBtnVisible)
                ? 'translate-x-0 pointer-events-auto'
                : '-translate-x-1.5 pointer-events-none',
              // opacity: hidden=0, visible+disabled=30%, visible+enabled=100%
              !leftBtnVisible
                ? 'opacity-0'
                : (!ready || !!location?.atStart) ? 'opacity-30' : 'opacity-100',
            )}
            style={{ ...glassIconStyle, color: glass.text }}
            onClick={goPrev}
            disabled={!ready || !!location?.atStart}
            onMouseEnter={showLeftBtn}
            onMouseLeave={hideLeftBtn}
            aria-label="上一页"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}

        {/* Right edge page button — shown on hover, hidden in immersive mode.
            z-[15] > sensing strip z-[5], so the button is always clickable. */}
        {!immersive && (
          <button
            className={cn(
              'absolute right-3 top-1/2 -translate-y-1/2 z-[15]',
              'flex items-center justify-center w-7 h-16 rounded-full',
              'transition-all duration-200 ease-out',
              (rightBtnVisible)
                ? 'translate-x-0 pointer-events-auto'
                : 'translate-x-1.5 pointer-events-none',
              !rightBtnVisible
                ? 'opacity-0'
                : (!ready || !!location?.atEnd) ? 'opacity-30' : 'opacity-100',
            )}
            style={{ ...glassIconStyle, color: glass.text }}
            onClick={goNext}
            disabled={!ready || !!location?.atEnd}
            onMouseEnter={showRightBtn}
            onMouseLeave={hideRightBtn}
            aria-label="下一页"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        )}

        {/* Resize blur overlay — Apple Books style (BEV-19) */}
        {ready && (
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none"
            style={{
              zIndex: 18,
              backdropFilter: resizeOverlay.backdrop,
              background: resizeOverlay.bg,
              opacity: isResizing ? 1 : 0,
              visibility: isResizing ? 'visible' : 'hidden',
              transition: isResizing
                ? 'opacity 180ms ease'
                : 'opacity 220ms ease, visibility 0s linear 220ms',
            }}
          >
            <span
              className="absolute left-1/2 -translate-x-1/2"
              style={{
                bottom: '42px',
                padding: '8px 14px',
                borderRadius: '999px',
                color: resizeOverlay.pillColor,
                background: resizeOverlay.pillBg,
                border: `1px solid ${resizeOverlay.pillBorder}`,
                fontSize: '14px',
                boxShadow: '0 8px 28px rgba(0,0,0,0.12)',
                whiteSpace: 'nowrap',
              }}
            >
              正在重新排版…
            </span>
          </div>
        )}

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
            onSelect={displayToAnchor}
            onClose={() => setTocOpen(false)}
          />
        )}

        {/* Selection Action Bar：选区稳定后弹出，用户主动点击才触发翻译/收藏 */}
        {bubble.showActionBar && (
          <SelectionActionBar
            x={bubble.x}
            y={bubble.y}
            yBottom={bubble.yBottom}
            containerWidth={readerAreaRef.current?.offsetWidth ?? 800}
            containerHeight={readerAreaRef.current?.offsetHeight ?? 600}
            theme={theme}
            onTranslate={handleActionBarTranslate}
            onInspire={handleActionBarInspire}
            onSave={handleActionBarSave}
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

        {/* 原文引用内联气泡（多条引用时显示，锚定在高亮文字上方/下方）*/}
        {sourceQuote && (
          <>
            {/*
              透明蒙层：点击阅读区空白处关闭气泡。
              根因——epub 内容在 allowScriptedContent:false 的沙箱 iframe 内，
              rendition.on('click') 在 WKWebView 不可靠，无法侦测 iframe 内空白点击。
              蒙层是 host DOM 元素（React 事件可靠），盖在 iframe 之上(z-20)、气泡之下(z-30)。
              气泡在蒙层之上，点击气泡命中气泡本身，不会触发蒙层关闭。
            */}
            <div
              className="absolute inset-0 z-20"
              onMouseDown={clearSourceHighlights}
            />
            <SourceQuoteBubble
              sentences={sourceQuote.sentences}
              currentIndex={sourceQuote.currentIndex}
              position={sourceQuote.position}
              containerWidth={readerAreaRef.current?.offsetWidth ?? 800}
              containerHeight={readerAreaRef.current?.offsetHeight ?? 600}
              onNavigate={handleQuoteNavigate}
              onClose={clearSourceHighlights}
            />
          </>
        )}

        {/* Floating info bar — chapter name + progress only, no page buttons */}
        <div
          className={cn(
            'absolute bottom-4 left-1/2 -translate-x-1/2 z-10',
            'transition-all duration-200 ease-out',
            navVisible
              ? 'opacity-100 translate-y-0 pointer-events-auto'
              : 'opacity-0 translate-y-2 pointer-events-none'
          )}
          onMouseEnter={showNav}
          onMouseLeave={scheduleHide}
        >
          <div className="rounded-full px-4 py-1.5 text-center" style={{ ...glassBarStyle, color: glass.text }}>
            {chapterLabel && (
              <p className="text-[11px] truncate max-w-[16rem] leading-none">
                {chapterLabel}
              </p>
            )}
            <p className="text-xs tabular-nums leading-none mt-0.5 opacity-70">
              {location ? `${location.percentage}%` : '--'}
            </p>
          </div>
        </div>
      </div>

      {/* ── Mind map panel — always mounted so CSS transition plays on both open and close */}
      {book && (
        <MindmapPanel
          book={book}
          activePanel={activeRightPanel}
          onJumpToSource={jumpToSource}
          onClosePanel={closeRightPanel}
          containerWidth={contentAreaRef.current?.offsetWidth ?? 800}
          onTransitionEnd={() => {
            setResizePaused(false);
            reflowNow(() => {
              // resize 排版稳定后，刷新原文气泡锚定坐标（resize 会改变列宽，旧坐标已失效）
              setSourceQuote(s => {
                if (!s) return null;
                const sentence = s.sentences[s.currentIndex];
                if (!sentence) return s;
                const pos = getHighlightRect(sentence.cfiRange);
                return { ...s, position: pos };
              });
            });
          }}
          activeHref={activeHref}
        />
      )}


      </div>
    </div>
  );
}

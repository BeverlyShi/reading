import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, List, Settings2, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { useEpub, THEME_COLORS } from '@/hooks/useEpub';
import type { ReaderTheme } from '@/types/book';
import { useBookStore, getBookSource } from '@/stores/bookStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useChapterReadTimer } from '@/hooks/useChapterReadTimer';
import { translate } from '@/services/translationService';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useBookImportPipeline } from '@/hooks/useBookImportPipeline';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/embeddingService';
import { ChatPanel } from '@/components/ChatPanel/ChatPanel';
import type { CanvasScope } from '@/services/canvasService';
import type { Citation } from '@/services/aiChatService';
import { ResizeHandle } from '@/components/ResizeHandle';
import { usePanelWidthStore, PANEL_DEFAULT } from '@/stores/panelWidthStore';
import { TranslationBubble } from '@/components/TranslationBubble';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { CoverLoading } from '@/components/CoverLoading';
import { TocPanel, matchesLocation } from '@/components/TocPanel';
import { SettingsContent } from '@/components/SettingsContent';
import { ResizeOverlay } from '@/components/ResizeOverlay';
import { PlainTextReader } from '@/components/PlainTextReader';
import { PdfReader } from '@/components/PdfReader';
import { ArticleReader } from '@/components/ArticleReader';
import { useNonEpubProgress } from '@/hooks/useNonEpubProgress';
import { parsePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { TocItem } from '@/types/book';
import type { SelectionParams } from '@/types/translation';


// ── TOC helpers ────────────────────────────────────────────────────────────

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



// ── Reader area dimension helpers ───────────────────────────────────────────

/** Fallback dimensions used when the reader/content area ref is not yet attached to the DOM. */
const READER_AREA_FALLBACK_WIDTH = 800;
const READER_AREA_FALLBACK_HEIGHT = 600;

function getReaderWidth(el: HTMLDivElement | null): number {
  return el?.offsetWidth ?? READER_AREA_FALLBACK_WIDTH;
}

function getReaderHeight(el: HTMLDivElement | null): number {
  return el?.offsetHeight ?? READER_AREA_FALLBACK_HEIGHT;
}
// ── Main component ─────────────────────────────────────────────────────────

export function ReaderPage({ bookId, embedded, canvasScope: chatCanvasScope, onClose, onCloseSidebar }: {
  bookId: string;
  /**
   * 嵌入模式（BEV-190 / 阶段一）：作为画布主壳 CanvasWorkspacePage 的右侧阅读面板渲染。
   * 隐藏与画布主壳职责重叠的 UI；容器尺寸从 h-screen 改 h-full 适配父容器。
   * onClose 在嵌入模式下 = 返回目录树（回左栏侧边栏）。
   */
  embedded?: boolean;
  /** 嵌入模式下左栏对话的画布范围（BEV-190）：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  onClose: () => void;
  /** BEV-270：嵌入态右上「✕ 关闭」= 收起整条侧边栏 → 画布全宽（与 onClose 返回目录区分） */
  onCloseSidebar?: () => void;
}) {
  const book         = useBookStore(s => s.books.find(b => b.id === bookId));
  const saveProgress = useBookStore(s => s.saveProgress);

  const { reader: readerSettings, loaded: settingsLoaded, load: loadSettings, update: updateSettings } =
    useSettingsStore();

  const source = useMemo(
    () => (book && book.format === 'epub' ? getBookSource(book) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book?.id]
  );

  // ── Non-EPUB reader (PDF / Article) ─────────────────────────────────────
  const nonEpubReaderRef = useRef<ReaderHandle>(null);
  const [nonEpubProgress, setNonEpubProgress] = useState(0);
  const [nonEpubCurPage,  setNonEpubCurPage]  = useState(1);

  const { handleProgress: saveNonEpubProgress } = useNonEpubProgress(book);

  const handleNonEpubProgress = useCallback((position: string, pct: number) => {
    setNonEpubProgress(pct);
    const parsed = parsePosition(position);
    if (parsed.type === 'page') setNonEpubCurPage(parsed.page);
    saveNonEpubProgress(position, pct);
  }, [saveNonEpubProgress]);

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

  const [proxyTokenDraft, setProxyTokenDraft] = useState('');
  useEffect(() => {
    getSiliconflowKey().then(v => { if (v) setProxyTokenDraft(v); }).catch(() => {});
  }, []);
  const handleSaveProxyToken = useCallback(async () => {
    await saveSiliconflowKey(proxyTokenDraft);
  }, [proxyTokenDraft]);

  // Step 1: selection stable, show action bar (no translate request yet)
  const handleSelected = useCallback((params: SelectionParams) => {
    const { cfiRange, selectedText, contextSentence, x, y, yBottom } = params;
    setBubble({
      showActionBar: true,
      visible: false,
      x, y, yBottom, selectedText, cfiRange, contextSentence,
      result: null, loading: false, error: null, savedId: null,
    });
  }, [setBubble]);

  // Step 2 (translate): user clicks translate on action bar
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

  // Step 2 (bookmark): save directly, no translation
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
      // Silent fail for bookmark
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
  const handleBlankClick = useCallback(() => {
    closeBubble();
  }, [closeBubble]);

  const {
    containerRef, ready, error, location,
    fontFamily, fontSize, theme,
    prev, next, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize, setTheme,
    addHighlight, removeHighlight, getBook,
    reflowNow,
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


  // Close translation bubble on every page navigation.
  // Root cause: epubjs never emits a "selection cleared" event, and none of the
  // navigation paths (arrows, click zones) call closeBubble themselves.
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


  // ── 导入流水线（Phase1 分块 + 向量化，RAG 检索依赖）──────────────────────
  useBookImportPipeline(book ?? null, getBook, book?.format === 'epub' ? ready : !!book);

  // 嵌入模式默认收起左栏对话（320px 起步的面板里先把书页给足；按钮仍在，随时可开）
  const [leftPanelOpen, setLeftPanelOpen] = useState(!embedded);

  // ── 「启发」：选中文字 → 送入左栏 AI 对话作为上下文 ────────────────────────
  const [inspiredText, setInspiredText] = useState<string | null>(null);

  // 可调面板宽度（左栏对话）
  const leftWidth = usePanelWidthStore(s => s.leftWidth);
  const setLeftWidth = usePanelWidthStore(s => s.setLeftWidth);
  const persistPanelWidths = usePanelWidthStore(s => s.persist);
  const loadPanelWidths = usePanelWidthStore(s => s.load);
  const [resizing, setResizing] = useState(false);

  useEffect(() => { loadPanelWidths(); }, [loadPanelWidths]);

  const resetLeftWidth = useCallback(() => { setLeftWidth(PANEL_DEFAULT); persistPanelWidths(); }, [setLeftWidth, persistPanelWidths]);

  const handleInspire = useCallback((text?: string) => {
    setBubble({ showActionBar: false });
    if (text && text.trim()) setInspiredText(text.trim());
    setLeftPanelOpen(true);
  }, [setBubble]);

  // ── BEV-155：回答原文引用跳转（方案 2：高亮匹配到的句子，可跨多句）──────────
  // 当前引用高亮的句子 CFI 列表（含 3s 自动淡出计时器）。再次跳转/超时会先清掉上一处。
  const citationHlRef = useRef<{ cfis: string[]; timer: ReturnType<typeof setTimeout> } | null>(null);
  // 跳转进行中守卫：避免重复点击时 display() 互相打断（epubjs「正在显示」会 reject）
  const citationJumpingRef = useRef(false);
  const clearCitationHighlight = useCallback(() => {
    const prev = citationHlRef.current;
    if (prev) { clearTimeout(prev.timer); prev.cfis.forEach(removeHighlight); citationHlRef.current = null; }
  }, [removeHighlight]);
  const handleCitationJump = useCallback(async (citation: Citation) => {
    const { jumpCfi, highlightCfis } = citation;
    if (!jumpCfi || citationJumpingRef.current) return;
    citationJumpingRef.current = true;
    setLeftPanelOpen(true); // 保持对话面板可见 ——「返回对话」无需额外操作
    try {
      if (book?.format === 'epub') {
        clearCitationHighlight();
        await displayToCfi(jumpCfi);
        requestAnimationFrame(() => {
          highlightCfis.forEach((cfi, i) => addHighlight(cfi, `citation-jump-${i}`));
          const timer = setTimeout(() => {
            highlightCfis.forEach(removeHighlight);
            if (citationHlRef.current?.timer === timer) citationHlRef.current = null;
          }, 3000);
          citationHlRef.current = { cfis: highlightCfis, timer };
        });
      } else {
        // 文章 / 纯文本：jumpTo 内部已含临时高亮
        nonEpubReaderRef.current?.removeHighlight();
        await nonEpubReaderRef.current?.jumpTo(jumpCfi);
      }
    } finally {
      citationJumpingRef.current = false;
    }
  }, [book?.format, displayToCfi, addHighlight, removeHighlight, clearCitationHighlight]);

  // BEV-244：消费工作台/画布发来的「进原书这一处」引用跳转信号。
  // ReaderPage 重挂后再消费 → 切书/召回阅读面板的时序天然对齐（epub 等 rendition ready）；消费即清空，避免重复触发。
  const pendingCitationJump = useCanvasStore(s => s.pendingCitationJump);
  const consumeCitationJump = useCanvasStore(s => s.consumeCitationJump);
  useEffect(() => {
    if (!pendingCitationJump) return;
    if (book?.format === 'epub' && !ready) return; // epub 需等渲染就绪再跳
    void handleCitationJump(pendingCitationJump);
    consumeCitationJump();
  }, [ready, pendingCitationJump, book?.format, handleCitationJump, consumeCitationJump]);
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
  const handleSaveApiKey = useCallback(() => {
    setApiKey(apiKeyDraft);
    setTimeout(() => setSettingsOpen(false), 1000);
  }, [apiKeyDraft, setApiKey]);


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

  // 已读章节计时（必须在 activeHref 声明之后；落库供阅读统计使用）
  const { onLocationChange } = useChapterReadTimer(activeHref, book?.id ?? null);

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
  useKeyboardShortcuts({
    goNext, goPrev, onClose,
    tocOpen, setTocOpen,
    immersive, setImmersive,
    bubble, closeBubble,
  });

  // Disable native wheel scrolling over the reader. In paginated epubjs,
  // horizontal native scroll can otherwise move pages without calling goNext/goPrev.
  useEffect(() => {
    if (!ready) return;

    const suppressWheel = (e: WheelEvent) => {
      const readerEl = readerAreaRef.current;
      if (!readerEl) return;

      // 放行 React Flow 画布（含全屏 overlay 里的画布/知识图谱）：
      // 其滚轮用于缩放，触控板双指用于平移，不能被翻页拦截吞掉。
      if ((e.target as HTMLElement | null)?.closest?.('.react-flow')) return;

      // 放行目录等悬浮浮层：其内部需要原生滚动，不能被翻页拦截吞掉。
      if ((e.target as HTMLElement | null)?.closest?.('[data-wheel-passthrough]')) return;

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

  // 进入阅读后「列宽 = 容器宽」核对自愈（BEV-160 根因修复）。
  //
  // 根因：epubjs 的单页列宽是它排版那一刻按容器宽算死的。容器在布局过渡的中间宽度时
  // epubjs 可能把列宽算错，且自带的 ResizeObserver 不一定自愈（嵌入模式面板拖宽时同理）。
  //
  // 修法：阅读区就绪后，轮询比对「正文实际列宽」与「容器宽」，不一致就 reflowNow 按当前真实宽度
  // 强排，直到对齐或超时。幂等——已经对齐时是空操作，故任何入口、任何 race 都能兜住。
  const readColWidth = useCallback((): number => {
    const c = containerRef.current;
    const iframe = c?.querySelector('iframe') as HTMLIFrameElement | null;
    try {
      const doc = iframe?.contentDocument;
      if (doc?.body) return parseFloat(doc.defaultView!.getComputedStyle(doc.body).columnWidth) || 0;
    } catch { /* not ready */ }
    return 0;
  }, [containerRef]);

  const reconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconcileReaderWidth = useCallback(() => {
    if (reconcileTimerRef.current) { clearTimeout(reconcileTimerRef.current); reconcileTimerRef.current = null; }
    const tick = (tries: number) => {
      const c = containerRef.current;
      if (!c) return;
      const cw = c.offsetWidth;
      const col = readColWidth();
      // 已对齐（容差 2px）→ 收工
      if (cw > 0 && col > 0 && Math.abs(col - cw) <= 2) return;
      if (tries >= 15) return; // 超时保护（~2.5s）
      if (cw > 0 && col > 0) {
        // 量到了、但列宽 ≠ 容器宽 → 强排，留足时间让重排落定再复核
        reflowNow();
        reconcileTimerRef.current = setTimeout(() => tick(tries + 1), 280);
      } else {
        // 容器或 iframe 还没就绪 → 继续等
        reconcileTimerRef.current = setTimeout(() => tick(tries + 1), 100);
      }
    };
    reconcileTimerRef.current = setTimeout(() => tick(0), 60);
  }, [containerRef, readColWidth, reflowNow]);

  useEffect(() => {
    if (book?.format === 'epub') reconcileReaderWidth();
    return () => { if (reconcileTimerRef.current) { clearTimeout(reconcileTimerRef.current); reconcileTimerRef.current = null; } };
  }, [book?.format, reconcileReaderWidth]);

  // ── Edge cases ────────────────────────────────────────────────────────────
  if (!book) {
    return (
      <div className={cn('flex items-center justify-center bg-background', embedded ? 'h-full' : 'h-screen')}>
        <span className="text-muted-foreground text-sm">书籍不存在</span>
      </div>
    );
  }

  // 顶栏中央：书名。
  const titleCenterNode = (
    <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">{book.title}</span>
  );

  if (book.format !== 'epub') {
    return (
      <div className={cn('flex flex-col bg-background text-foreground', embedded ? 'h-full' : 'h-screen')}>
        {/* ── Top bar ────────────────────────────────────────────────────── */}
        <div
          {...(embedded ? {} : { 'data-tauri-drag-region': true })}
          className="h-11 flex items-center relative shrink-0 px-3 gap-2 select-none"
        >
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            onClick={onClose}
            title={embedded ? '返回目录' : '返回书架'}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          {!embedded && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              onClick={() => setLeftPanelOpen(o => !o)}
              title="AI 对话"
            >
              {leftPanelOpen
                ? <PanelLeftClose className="h-[15px] w-[15px]" />
                : <PanelLeftOpen className="h-[15px] w-[15px]" />
              }
            </Button>
          )}
          <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
            {titleCenterNode}
          </div>
          <div className="absolute right-3 flex items-center gap-1">
            {/* BEV-270：嵌入态右上「✕ 关闭」= 收起整条侧边栏（画布全宽）。设置入口在嵌入态移除（文章）。 */}
            {embedded && onCloseSidebar ? (
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onCloseSidebar} title="关闭（收起侧边栏）">
                <X className="h-4 w-4" />
              </Button>
            ) : book.format === 'article' && (
              <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
                <SheetTrigger render={
                  <Button variant="ghost" size="icon" className="h-7 w-7">
                    <Settings2 className="h-[15px] w-[15px]" />
                  </Button>
                } />
                <SheetContent>
                  <SettingsContent
                    fontFamily={readerSettings.fontFamily}
                    fontSize={readerSettings.fontSize}
                    theme={readerSettings.theme}
                    apiKeyDraft={apiKeyDraft}
                    proxyTokenDraft={proxyTokenDraft}
                    onFontFamily={f => updateSettings({ fontFamily: f })}
                    onFontSize={s => updateSettings({ fontSize: s })}
                    onTheme={t => updateSettings({ theme: t })}
                    onApiKeyDraft={setApiKeyDraft}
                    onSaveApiKey={handleSaveApiKey}
                    onProxyTokenDraft={setProxyTokenDraft}
                    onSaveProxyToken={handleSaveProxyToken}
                  />
                </SheetContent>
              </Sheet>
            )}
          </div>
        </div>

        {/* ── Content area ───────────────────────────────────────────────── */}
        <div ref={contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">

          {/* ── Left AI Chat panel（嵌入模式不渲染：对话职责归画布主壳的研究助手，BEV-190）── */}
          {!embedded && (
            <>
              <div
                className={cn(
                  'shrink-0 border-r border-border/40 bg-background overflow-hidden flex flex-col',
                  !resizing && 'transition-[width] duration-200 ease-in-out',
                )}
                style={{ width: leftPanelOpen ? leftWidth : 0 }}
              >
                <div style={{ width: leftWidth }} className="h-full flex flex-col">
                  <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                    <ChatPanel initialContext={inspiredText} book={book} currentChapter={chapterLabel} canvasScope={chatCanvasScope} onJumpToCitation={handleCitationJump} />
                  </div>
                </div>
              </div>
              {leftPanelOpen && (
                <ResizeHandle
                  panel="left"
                  width={leftWidth}
                  onResize={setLeftWidth}
                  onCommit={persistPanelWidths}
                  onReset={resetLeftWidth}
                  onActiveChange={setResizing}
                />
              )}
            </>
          )}

          <div className="min-w-0 overflow-hidden relative flex-1">
            {book.format === 'pdf' && (
              <PdfReader
                ref={nonEpubReaderRef}
                book={book}
                onProgress={handleNonEpubProgress}
                onSelect={handleSelected}
              />
            )}
            {book.format === 'article' && (
              <ArticleReader
                ref={nonEpubReaderRef}
                book={book}
                settings={readerSettings}
                onProgress={handleNonEpubProgress}
                onSelect={handleSelected}
              />
            )}
            {book.format !== 'pdf' && book.format !== 'article' && (
              <PlainTextReader book={book} />
            )}

            {/* Progress pill */}
            <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
              <div className="rounded-full px-4 py-1.5 text-center bg-background/80 backdrop-blur-sm border border-border/40 shadow-sm">
                {book.format === 'pdf' && nonEpubCurPage > 0 && (
                  <p className="text-[11px] truncate max-w-[16rem] leading-none text-foreground/70">
                    第 {nonEpubCurPage} 页
                  </p>
                )}
                <p className="text-xs tabular-nums leading-none mt-0.5 text-foreground/60">
                  {nonEpubProgress > 0 ? `${nonEpubProgress}%` : '--'}
                </p>
              </div>
            </div>

            {/* Selection action bar */}
            {bubble.showActionBar && (
              <SelectionActionBar
                x={bubble.x}
                y={bubble.y}
                yBottom={bubble.yBottom}
                containerWidth={getReaderWidth(contentAreaRef.current)}
                containerHeight={getReaderHeight(contentAreaRef.current)}
                theme={theme}
                onTranslate={handleActionBarTranslate}
                onInspire={embedded ? undefined : () => handleInspire(bubble.selectedText)}
                onSave={handleActionBarSave}
              />
            )}

            {/* Translation bubble */}
            <TranslationBubble
              bubble={bubble}
              containerWidth={getReaderWidth(contentAreaRef.current)}
              containerHeight={getReaderHeight(contentAreaRef.current)}
              onSave={handleSaveTranslation}
              onClose={closeBubble}
              onRetry={handleRetryTranslation}
            />

          </div>
        </div>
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
      className={cn('flex flex-col', embedded ? 'h-full' : 'h-screen', theme === 'dark' && 'dark')}
      style={{
        '--background': themeBg,
        '--foreground': THEME_COLORS[theme].fg,
        color: THEME_COLORS[theme].fg,
      } as React.CSSProperties}
      onMouseDown={() => { if (bubble.visible || bubble.showActionBar) closeBubble(); }}
    >

      {/* ── Title bar ──────────────────────────────────────────────────── */}
      <div
        {...(embedded ? {} : { 'data-tauri-drag-region': true })}
        className={cn(
          'h-11 flex items-center relative shrink-0 border-b border-border/40 px-3 gap-2 select-none',
          'transition-all duration-300 ease-in-out overflow-hidden',
          theme === 'dark' && 'dark',
          immersive && 'h-0 opacity-0 pointer-events-none'
        )}
        style={{ backgroundColor: themeBg }}
      >
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          style={glassIconStyle}
          onClick={onClose}
          title={embedded ? '返回目录' : '返回书架'}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          style={glassIconStyle}
          data-toc-trigger
          onClick={() => { setTocOpen(o => !o); setSettingsOpen(false); }}
        >
          <List className="h-[15px] w-[15px]" />
        </Button>

        {!embedded && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            style={glassIconStyle}
            onClick={() => setLeftPanelOpen(o => !o)}
            title="AI 对话"
          >
            {leftPanelOpen
              ? <PanelLeftClose className="h-[15px] w-[15px]" />
              : <PanelLeftOpen className="h-[15px] w-[15px]" />
            }
          </Button>
        )}

        <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
          {titleCenterNode}
        </div>

        <div className="absolute right-3 flex items-center gap-1">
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
              <SettingsContent
                fontFamily={fontFamily}
                fontSize={fontSize}
                theme={theme}
                apiKeyDraft={apiKeyDraft}
                proxyTokenDraft={proxyTokenDraft}
                onFontFamily={handleFontFamily}
                onFontSize={handleFontSize}
                onTheme={handleTheme}
                onApiKeyDraft={setApiKeyDraft}
                onSaveApiKey={handleSaveApiKey}
                onProxyTokenDraft={setProxyTokenDraft}
                onSaveProxyToken={handleSaveProxyToken}
              />
            </SheetContent>
          </Sheet>
          {/* BEV-270：嵌入态「✕ 关闭」= 收起整条侧边栏（画布全宽）。EPUB 设置保留（字体/主题刚需）。 */}
          {embedded && onCloseSidebar && (
            <Button variant="ghost" size="icon" className="h-7 w-7" style={glassIconStyle} onClick={onCloseSidebar} title="关闭（收起侧边栏）">
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {/* TOC 悬浮面板：贴顶 popover，锚定左上角 ≡ 触发按钮下方 */}
      {tocOpen && (
        <TocPanel
          toc={book.toc ?? []}
          activeHref={activeHref}
          onSelect={displayToAnchor}
          onClose={() => setTocOpen(false)}
        />
      )}

      {/* ── Content area (chat panel + reader) ─────────────────────────── */}
      <div ref={contentAreaRef} className="relative flex flex-1 min-h-0 overflow-hidden">

      {/* ── Left AI Chat panel（嵌入模式不渲染：对话职责归画布主壳的研究助手，BEV-190）── */}
      {!embedded && (
        <>
          <div
            className={cn(
              'shrink-0 border-r border-border/40 bg-background overflow-hidden flex flex-col',
              !resizing && 'transition-[width] duration-200 ease-in-out',
            )}
            style={{ width: leftPanelOpen ? leftWidth : 0 }}
          >
            <div style={{ width: leftWidth }} className="h-full flex flex-col">
              <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                <ChatPanel initialContext={inspiredText} book={book} currentChapter={chapterLabel} canvasScope={chatCanvasScope} onJumpToCitation={handleCitationJump} />
              </div>
            </div>
          </div>
          {leftPanelOpen && (
            <ResizeHandle
              panel="left"
              width={leftWidth}
              onResize={setLeftWidth}
              onCommit={persistPanelWidths}
              onReset={resetLeftWidth}
              onActiveChange={setResizing}
            />
          )}
        </>
      )}

      {/* ── Reader area ── */}
      <div
        // 拖拽对话面板时给阅读区（含 epub iframe）禁用指针事件，让鼠标穿透回 window
        className={cn('relative overflow-hidden min-w-0 flex-1', resizing && 'pointer-events-none')}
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
          className="absolute top-0 left-[40px] right-[40px] bottom-[60px]"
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
            className="absolute top-0 left-0 w-[40px] bottom-[60px] z-[5]"
            onMouseEnter={showLeftBtn}
            onMouseLeave={hideLeftBtn}
          />
        )}

        {/* Right sensing strip: mirror of the left strip. */}
        {!immersive && (
          <div
            className="absolute top-0 right-0 w-[40px] bottom-[60px] z-[5]"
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
        {/* Resize blur overlay (Apple Books style, BEV-19) */}
        {ready && <ResizeOverlay isResizing={isResizing} style={resizeOverlay} />}
        {/* Cover loading screen */}
        {coverPhase !== 'done' && (
          <CoverLoading
            title={book.title}
            author={book.author}
            coverData={book.coverData}
            phase={coverPhase}
          />
        )}

        {/* Selection Action Bar：选区稳定后弹出，用户主动点击才触发翻译/收藏 */}
        {bubble.showActionBar && (
          <SelectionActionBar
            x={bubble.x}
            y={bubble.y}
            yBottom={bubble.yBottom}
            containerWidth={getReaderWidth(readerAreaRef.current)}
            containerHeight={getReaderHeight(readerAreaRef.current)}
            theme={theme}
            onTranslate={handleActionBarTranslate}
            onInspire={embedded ? undefined : () => handleInspire(bubble.selectedText)}
            onSave={handleActionBarSave}
          />
        )}

        {/* Translation bubble */}
        <TranslationBubble
          bubble={bubble}
          containerWidth={getReaderWidth(readerAreaRef.current)}
          containerHeight={getReaderHeight(readerAreaRef.current)}
          onSave={handleSaveTranslation}
          onClose={closeBubble}
          onRetry={handleRetryTranslation}
        />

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

      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useEpub, READER_BG, READER_FG } from '@/hooks/useEpub';
import { useBookStore, getBookSource } from '@/stores/bookStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useChapterReadTimer } from '@/hooks/useChapterReadTimer';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useBookImportPipeline } from '@/hooks/useBookImportPipeline';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/embeddingService';
import { useNonEpubProgress } from '@/hooks/useNonEpubProgress';
import { parsePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { CanvasScope } from '@/services/canvasService';
import type { SelectionParams } from '@/types/translation';

import { findActiveHref, findChapterLabel } from './helpers';
import { buildGlass } from './glass';
import type { ReaderViewModel } from './viewTypes';
import type { ReaderEmbedded, ReaderShell } from '@/types/reader';
import { useReaderChrome } from './hooks/useReaderChrome';
import { useBubbleActions } from './hooks/useBubbleActions';
import { useReaderReconcile } from './hooks/useReaderReconcile';
import { useCoverPhase } from './hooks/useCoverPhase';
import { useSaveProgress } from './hooks/useSaveProgress';
import { useEnterReadingOnce } from './hooks/useEnterReadingOnce';
import { useReaderLocate } from './hooks/useReaderLocate';

export interface UseReaderPageParams {
  bookId: string;
  canvasScope?: CanvasScope;
  /** 阅读器外壳能力（离开这一屏）：上下文在承载页那边 */
  shell: ReaderShell;
  /** 正文是不是屏幕上当前这一页；false 时 Esc 让给标签页（默认 true） */
  active?: boolean;
  /** 嵌入模式（见 ReaderEmbedded）；不传 = 整屏阅读 */
  embedded?: ReaderEmbedded;
  /** 一次性指令：挂上（或已经挂着）就跳到这个位置（`para:N` / `page:N` / `epubcfi(…)`） */
  locate?: string;
  /** 跳完（或确定跳不了）回调，调用方据此把待跳转位置清掉 */
  onLocated?: () => void;
}

/**
 * ReaderPage 编排容器 hook：集中挂全部 store / 副作用 / 子 hook，返回视图所需的一切（ReaderViewModel）。
 *
 * 硬纪律：子 hook 的调用顺序严格照抄原单文件自上而下的顺序，且围绕 useEpub 的「进出参数环」——
 * useReaderChrome（产出 handleIframeMouseMove/toggleImmersive）→ 定义 handleSelected/handleBlankClick
 * → useEpub → useBubbleActions/useReaderReconcile（把 epub 句柄当入参传入）。
 * 打乱顺序会静默改变 effect 执行时序或触发 TDZ。
 */
export function useReaderPage({ bookId, canvasScope: chatCanvasScope, shell, active = true, embedded, locate, onLocated }: UseReaderPageParams): ReaderViewModel {
  const { onClose } = shell;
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

  const { handleProgress: saveNonEpubProgress, flush: flushNonEpubProgress } = useNonEpubProgress(book);

  const handleNonEpubProgress = useCallback((position: string, pct: number) => {
    setNonEpubProgress(pct);
    const parsed = parsePosition(position);
    if (parsed.type === 'page') setNonEpubCurPage(parsed.page);
    saveNonEpubProgress(position, pct);
  }, [saveNonEpubProgress]);

  // ── Reader chrome：沉浸 / 悬浮导航 / 边缘翻页按钮（须在 useEpub 之前）──────
  // 嵌入模式不沉浸：EPUB 点正文中间、Esc 链都经这里，关掉即全部失效
  const {
    immersive, setImmersive, toggleImmersive,
    navVisible, showNav, scheduleHide,
    leftBtnVisible, rightBtnVisible,
    showLeftBtn, hideLeftBtn, showRightBtn, hideRightBtn,
    handleIframeMouseMove,
  } = useReaderChrome({ immersiveEnabled: !embedded });

  // ── Translation store ───────────────────────────────────────────────────
  const {
    bubble, setBubble, closeBubble,
    allTranslations, loadBookTranslations,
    apiKey, loadApiKey, setApiKey,
  } = useTranslationStore();

  // 从 allTranslations 派生出该书的翻译（细粒度订阅避免全量对象变化时重渲染）
  const bookTranslations = useMemo(
    () => allTranslations.filter(t => t.bookId === bookId),
    [allTranslations, bookId]
  );

  const [apiKeyDraft, setApiKeyDraft] = useState('');
  useEffect(() => { loadApiKey(); }, [loadApiKey]);
  useEffect(() => { setApiKeyDraft(apiKey); }, [apiKey]);

  const [proxyTokenDraft, setProxyTokenDraft] = useState('');
  useEffect(() => {
    getSiliconflowKey().then(v => { if (v) setProxyTokenDraft(v); }).catch(() => {});
  }, []);
  const handleSaveProxyToken = useCallback(async () => {
    // BEV-298 P0 后 Keychain 写失败会抛错（不再静默落库兜底），就地提示避免未捕获 rejection
    try {
      await saveSiliconflowKey(proxyTokenDraft);
    } catch (e) {
      console.error('[reader] 保存硅基流动 API Key 失败:', e);
      toast.error('保存失败：无法写入 Keychain');
    }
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

  // ── epubjs ────────────────────────────────────────────────────────────────
  const handleBlankClick = useCallback(() => {
    closeBubble();
  }, [closeBubble]);

  const {
    containerRef, ready, error, location,
    fontFamily, fontSize,
    prev, next, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize,
    addHighlight, getBook,
    reflowNow,
  } = useEpub(source, book?.progress?.cfiPosition, handleIframeMouseMove, readerSettings.fontFamily, handleSelected, toggleImmersive, handleBlankClick, closeBubble, bookId);

  // ── Selection bubble actions（依赖 useEpub 产出的 addHighlight，须在其后）──
  const { handleActionBarTranslate, handleActionBarSave, handleActionBarCopy, handleSaveTranslation, handleRetryTranslation } =
    useBubbleActions({ book, bubble, apiKey, addHighlight });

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

  // Load saved highlights when book is ready（按书查询，不做全表 IO）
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
  // Only run when settings finish loading for the first time
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsLoaded, ready]);

  // ── 导入流水线（Phase1 分块 + 向量化，RAG 检索依赖）──────────────────────
  useBookImportPipeline(book ?? null, getBook, book?.format === 'epub' ? ready : !!book);

  const [resizing, setResizing] = useState(false);

  // ── Settings sheet / TOC 开合（先声明，供下方 handleSaveApiKey 引用）────────
  const [tocOpen, setTocOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  // ── Settings handlers (update rendition + persist) ────────────────────────
  const handleFontFamily = useCallback((value: string) => {
    setFontFamily(value);
    updateSettings({ fontFamily: value });
  }, [setFontFamily, updateSettings]);

  const handleFontSize = useCallback((size: number) => {
    setFontSize(size);
    updateSettings({ fontSize: size });
  }, [setFontSize, updateSettings]);

  const handleSaveApiKey = useCallback(() => {
    setApiKey(apiKeyDraft);
    setTimeout(() => setSettingsOpen(false), 1000);
  }, [apiKeyDraft, setApiKey]);

  // ── Cover loading phase ───────────────────────────────────────────────────
  const coverPhase = useCoverPhase(ready, error);

  // ── Other UI state / derived ──────────────────────────────────────────────
  const readerAreaRef  = useRef<HTMLDivElement>(null);
  const contentAreaRef = useRef<HTMLDivElement>(null);

  const activeHref   = location && book ? findActiveHref(book.toc ?? [], location.href) : null;
  const chapterLabel = location && book ? findChapterLabel(book.toc ?? [], location.href) : '';
  const themeBg      = READER_BG;
  const themeFg      = READER_FG;

  // ── Glass token（方案 C：主题色融合玻璃）──────────────────────────────────
  const { glass, glassIconStyle, glassBarStyle, resizeOverlay } = buildGlass();

  // 已读章节计时（必须在 activeHref 声明之后；落库供阅读统计使用）
  const { onLocationChange } = useChapterReadTimer(activeHref, book?.id ?? null);

  // 翻页时重置空闲计时
  useEffect(() => {
    onLocationChange();
  }, [location?.cfi, onLocationChange]);

  // ── Save progress (debounced) ─────────────────────────────────────────────
  const { flush: flushEpubProgress } = useSaveProgress({ location, bookId, chapterLabel, saveProgress });

  // 嵌入模式「整屏阅读」：先写掉待写进度（saveProgress 同步先改内存），整屏阅读器首次渲染就读到最新位置
  const openFullScreen = useCallback(() => {
    flushEpubProgress();
    flushNonEpubProgress();
    embedded?.onOpenFullScreen();
  }, [flushEpubProgress, flushNonEpubProgress, embedded]);

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useKeyboardShortcuts({
    goNext, goPrev, onClose,
    tocOpen, setTocOpen,
    immersive, setImmersive,
    bubble, closeBubble,
    active,
    embedded: !!embedded,
  });

  // ── 进入阅读的副作用：整屏在 App 导航前做过，嵌入的在这里补一次 ─────────────
  useEnterReadingOnce(bookId, !!embedded, !!book);

  // ── 待跳转位置（摘录页的「原文位置」）：就绪后跳一次，跳完回调清待办 ──────────
  useReaderLocate({
    locate, onLocated, isEpub: book?.format === 'epub', ready, nonEpubReaderRef, displayToCfi, active,
  });

  // ── Reader 自愈层：滚轮拦截 + resize 遮罩 + 列宽自愈（依赖 useEpub 产出）────
  const { isResizing } = useReaderReconcile({
    ready, format: book?.format, containerRef, readerAreaRef, reflowNow,
  });

  return {
    book: book!, bookMissing: !book, bookId, shell, embedded, openFullScreen, chatCanvasScope, source,
    readerSettings, updateSettings,
    fontFamily, fontSize, handleFontFamily, handleFontSize,
    settingsOpen, setSettingsOpen, apiKeyDraft, setApiKeyDraft, proxyTokenDraft, setProxyTokenDraft,
    handleSaveApiKey, handleSaveProxyToken,
    tocOpen, setTocOpen, activeHref, displayToAnchor,
    chapterLabel,
    resizing, setResizing,
    containerRef, ready, error, location, goNext, goPrev, themeBg, themeFg, coverPhase, isResizing, immersive,
    navVisible, showNav, scheduleHide,
    leftBtnVisible, rightBtnVisible, showLeftBtn, hideLeftBtn, showRightBtn, hideRightBtn,
    glass, glassIconStyle, glassBarStyle, resizeOverlay,
    readerAreaRef, contentAreaRef,
    bubble, handleSelected, handleActionBarTranslate, handleActionBarSave, handleActionBarCopy, handleSaveTranslation, handleRetryTranslation, closeBubble,
    nonEpubReaderRef, nonEpubProgress, nonEpubCurPage, handleNonEpubProgress,
  };
}

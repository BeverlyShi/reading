import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useEpub, THEME_COLORS } from '@/hooks/useEpub';
import type { ReaderTheme } from '@/types/book';
import { useBookStore, getBookSource } from '@/stores/bookStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useChapterReadTimer } from '@/hooks/useChapterReadTimer';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useBookImportPipeline } from '@/hooks/useBookImportPipeline';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/embeddingService';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useNonEpubProgress } from '@/hooks/useNonEpubProgress';
import { parsePosition } from '@/types/reader';
import type { ReaderHandle } from '@/types/reader';
import type { CanvasScope } from '@/services/canvasService';
import type { SelectionParams } from '@/types/translation';

import { findActiveHref, findChapterLabel } from './helpers';
import { buildGlass } from './glass';
import type { ReaderViewModel } from './viewTypes';
import { useReaderChrome } from './hooks/useReaderChrome';
import { useBubbleActions } from './hooks/useBubbleActions';
import { useCitationJump } from './hooks/useCitationJump';
import { useReaderReconcile } from './hooks/useReaderReconcile';
import { useCoverPhase } from './hooks/useCoverPhase';
import { useSaveProgress } from './hooks/useSaveProgress';

export interface UseReaderPageParams {
  bookId: string;
  embedded?: boolean;
  canvasScope?: CanvasScope;
  onClose: () => void;
  onCloseSidebar?: () => void;
  trafficLightInset?: boolean;
}

/**
 * ReaderPage 编排容器 hook：集中挂全部 store / 副作用 / 子 hook，返回视图所需的一切（ReaderViewModel）。
 *
 * 硬纪律：子 hook 的调用顺序严格照抄原单文件自上而下的顺序，且围绕 useEpub 的「进出参数环」——
 * useReaderChrome（产出 handleIframeMouseMove/toggleImmersive）→ 定义 handleSelected/handleBlankClick
 * → useEpub → useBubbleActions/useCitationJump/useReaderReconcile（把 epub 句柄当入参传入）。
 * 打乱顺序会静默改变 effect 执行时序或触发 TDZ。
 */
export function useReaderPage({ bookId, embedded, canvasScope: chatCanvasScope, onClose, onCloseSidebar, trafficLightInset }: UseReaderPageParams): ReaderViewModel {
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

  // ── Reader chrome：沉浸 / 悬浮导航 / 边缘翻页按钮（须在 useEpub 之前）──────
  const {
    immersive, setImmersive, toggleImmersive,
    navVisible, showNav, scheduleHide,
    leftBtnVisible, rightBtnVisible,
    showLeftBtn, hideLeftBtn, showRightBtn, hideRightBtn,
    handleIframeMouseMove,
  } = useReaderChrome();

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
      console.error('[reader] 保存代理 token 失败:', e);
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
    fontFamily, fontSize, theme,
    prev, next, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize, setTheme,
    addHighlight, removeHighlight, getBook,
    reflowNow,
  } = useEpub(source, book?.progress?.cfiPosition, handleIframeMouseMove, readerSettings.fontFamily, handleSelected, toggleImmersive, handleBlankClick, closeBubble);

  // ── Selection bubble actions（依赖 useEpub 产出的 addHighlight，须在其后）──
  const { handleActionBarTranslate, handleActionBarSave, handleSaveTranslation, handleRetryTranslation } =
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
    setTheme(readerSettings.theme);
  // Only run when settings finish loading for the first time
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsLoaded, ready]);

  // ── 导入流水线（Phase1 分块 + 向量化，RAG 检索依赖）──────────────────────
  useBookImportPipeline(book ?? null, getBook, book?.format === 'epub' ? ready : !!book);

  const [resizing, setResizing] = useState(false);

  // ── 「启发」：选中文字 → 送进全局助手浮层的输入框作为上下文 ────────────────
  const handleInspire = useCallback((text?: string) => {
    setBubble({ showActionBar: false });
    const trimmed = text?.trim();
    if (trimmed) useAgentShellStore.getState().setPendingContext(trimmed);
    useAgentShellStore.getState().openPanel();
  }, [setBubble]);

  // ── BEV-155 / BEV-244：引用跳转（依赖 useEpub 产出，须在其后）──────────────
  const { handleCitationJump } = useCitationJump({
    book, ready, displayToCfi, addHighlight, removeHighlight, nonEpubReaderRef,
  });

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

  const handleTheme = useCallback((t: ReaderTheme) => {
    setTheme(t);
    updateSettings({ theme: t });
  }, [setTheme, updateSettings]);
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
  const themeBg      = THEME_COLORS[theme].bg;
  const themeFg      = THEME_COLORS[theme].fg;

  // ── Glass token（三主题共享，方案 C：主题色融合玻璃）────────────────────────
  const { glass, glassIconStyle, glassBarStyle, resizeOverlay } = buildGlass(theme);

  // 已读章节计时（必须在 activeHref 声明之后；落库供阅读统计使用）
  const { onLocationChange } = useChapterReadTimer(activeHref, book?.id ?? null);

  // 翻页时重置空闲计时
  useEffect(() => {
    onLocationChange();
  }, [location?.cfi, onLocationChange]);

  // ── Save progress (debounced) ─────────────────────────────────────────────
  useSaveProgress({ location, bookId, chapterLabel, saveProgress });

  // ── 全局助手环境（独立全屏阅读才发布；嵌入态由画布主壳统一发布）──────────────
  const publishEnv = useAgentShellStore(s => s.publishEnv);
  const clearEnv = useAgentShellStore(s => s.clearEnv);
  const registerCitationJump = useAgentShellStore(s => s.registerCitationJump);
  useEffect(() => {
    if (embedded || !book) return;
    publishEnv({ kind: 'reader', book, currentChapter: chapterLabel, canvasScope: chatCanvasScope });
  }, [embedded, book, chapterLabel, chatCanvasScope, publishEnv]);
  useEffect(() => {
    if (embedded) return;
    return () => clearEnv();
  }, [embedded, clearEnv]);
  // 引用跳转交回本页：跳到原文那一处并临时高亮
  useEffect(() => {
    if (embedded) return;
    return registerCitationJump(handleCitationJump);
  }, [embedded, registerCitationJump, handleCitationJump]);

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useKeyboardShortcuts({
    goNext, goPrev, onClose,
    tocOpen, setTocOpen,
    immersive, setImmersive,
    bubble, closeBubble,
  });

  // ── Reader 自愈层：滚轮拦截 + resize 遮罩 + 列宽自愈（依赖 useEpub 产出）────
  const { isResizing } = useReaderReconcile({
    ready, format: book?.format, containerRef, readerAreaRef, reflowNow,
  });

  return {
    book: book!, bookMissing: !book, bookId, embedded, trafficLightInset, onClose, onCloseSidebar, chatCanvasScope, source,
    readerSettings, updateSettings,
    fontFamily, fontSize, theme, handleFontFamily, handleFontSize, handleTheme,
    settingsOpen, setSettingsOpen, apiKeyDraft, setApiKeyDraft, proxyTokenDraft, setProxyTokenDraft,
    handleSaveApiKey, handleSaveProxyToken,
    tocOpen, setTocOpen, activeHref, displayToAnchor,
    chapterLabel,
    resizing, setResizing, handleInspire, handleCitationJump,
    containerRef, ready, error, location, goNext, goPrev, themeBg, themeFg, coverPhase, isResizing, immersive,
    navVisible, showNav, scheduleHide,
    leftBtnVisible, rightBtnVisible, showLeftBtn, hideLeftBtn, showRightBtn, hideRightBtn,
    glass, glassIconStyle, glassBarStyle, resizeOverlay,
    readerAreaRef, contentAreaRef,
    bubble, handleSelected, handleActionBarTranslate, handleActionBarSave, handleSaveTranslation, handleRetryTranslation, closeBubble,
    nonEpubReaderRef, nonEpubProgress, nonEpubCurPage, handleNonEpubProgress,
  };
}

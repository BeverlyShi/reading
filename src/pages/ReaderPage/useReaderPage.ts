import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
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
import type { SelectionParams } from '@/types/translation';
import type { Book } from '@/types/book';
import type { ParseSource } from '@/services/parsers/base';

import { findActiveHref, findChapterLabel } from './helpers';
import { buildGlass } from './glass';
import type { ReaderViewModel } from './viewTypes';
import type { ReaderEmbedded } from '@/types/reader';
import { useReaderChrome } from './hooks/useReaderChrome';
import { useBubbleActions } from './hooks/useBubbleActions';
import { useReaderReconcile } from './hooks/useReaderReconcile';
import { useCoverPhase } from './hooks/useCoverPhase';
import { useSaveProgress } from './hooks/useSaveProgress';
import { useEnterReadingOnce } from './hooks/useEnterReadingOnce';
import { useReaderLocate } from './hooks/useReaderLocate';
import { useReaderHighlights } from './hooks/useReaderHighlights';
import { isMagazineIssueBook } from '@/services/feed/magazineFeeds';
import { getProgress, useBook } from '@/hooks/data';
import { useLatest } from '@/hooks/useLatest';

export interface UseReaderPageParams {
  bookId: string;
  /** 正文是不是屏幕上当前这一页；false 时 Esc 让给标签页（默认 true） */
  active?: boolean;
  /** 装在哪个屏里（主题工作区的原文标签 / 专注态 / 未归类的阅读壳），见 ReaderEmbedded */
  embedded: ReaderEmbedded;
  /** 一次性指令：挂上（或已经挂着）就跳到这个位置（`para:N` / `page:N` / `epubcfi(…)`） */
  locate?: string;
  /** 跳完（或确定跳不了）回调，调用方据此把待跳转位置清掉 */
  onLocated?: () => void;
  /**
   * 不在库里的一本书（订阅里外刊的一期：下到本地缓存、还没收录）：书和文件来源由调用方直接给，不查书库。
   * 只看不留痕——不存进度、不记阅读时长、不算「打开过」、不读不写划线翻译，选中文字也不弹操作条。
   */
  transient?: TransientBook;
  /** 从这里开始读（epub 内的 href 或 CFI），盖过存下的进度：订阅里已收录的外刊一期从本期目录点进某篇时给 */
  startAt?: string;
  /** 读到哪了（每次翻页的起点 CFI）：订阅里外刊一期收录那一刻，换成库里那本时接着这个位置读 */
  onPositionChange?: (cfi: string) => void;
}

export interface TransientBook {
  book: Book;
  source: ParseSource;
  /** 杂志模式：统一的杂志版式、图片按当页剩余空间缩（订阅里外刊的一期） */
  magazine?: boolean;
  /** 从哪一章开始（epub 内的 href，本期目录首页点进某篇时给） */
  startHref?: string;
}

/** 阅读器不再有「离开这一屏」：Esc 链的最后一步是退出专注（见 useKeyboardShortcuts 的 onExitFocus） */
const NOOP = () => {};
const NOOP_SAVE_PROGRESS = () => {};

/**
 * ReaderPage 编排容器 hook：集中挂全部 store / 副作用 / 子 hook，返回视图所需的一切（ReaderViewModel）。
 *
 * 硬纪律：子 hook 的调用顺序严格照抄原单文件自上而下的顺序，且围绕 useEpub 的「进出参数环」——
 * useReaderChrome（产出 handleIframeMouseMove/toggleImmersive）→ 定义 handleSelected/handleBlankClick
 * → useEpub → useBubbleActions/useReaderReconcile（把 epub 句柄当入参传入）。
 * 打乱顺序会静默改变 effect 执行时序或触发 TDZ。
 */
export function useReaderPage({ bookId, active = true, embedded, locate, onLocated, transient, startAt, onPositionChange }: UseReaderPageParams): ReaderViewModel {
  const storeBook    = useBook(transient ? undefined : bookId);
  const book         = transient?.book ?? storeBook;
  const isTransient  = !!transient;
  // 杂志模式：订阅里点开的外刊一期，或收录进库的外刊一期（主题里打开也一样排）
  const magazine     = transient ? !!transient.magazine : !!book && isMagazineIssueBook(book);
  const storeSaveProgress = useBookStore(s => s.saveProgress);
  // 上次读到的位置：书出现时现取一次（不订阅进度，存进度不让阅读页重渲）
  const hasBook = !!storeBook;
  const initialCfi = useMemo(
    () => (hasBook ? getProgress(bookId)?.position ?? undefined : undefined),
    [bookId, hasBook],
  );
  const saveProgress = isTransient ? NOOP_SAVE_PROGRESS : storeSaveProgress;

  const { reader: readerSettings, loaded: settingsLoaded, load: loadSettings, update: updateSettings } =
    useSettingsStore();

  const source = useMemo(
    () => (book && book.format === 'epub' ? (transient?.source ?? getBookSource(book)) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [book?.id]
  );

  // ── Non-EPUB reader (PDF / Article) ─────────────────────────────────────
  const nonEpubReaderRef = useRef<ReaderHandle>(null);
  const [nonEpubProgress, setNonEpubProgress] = useState(0);
  const [nonEpubCurPage,  setNonEpubCurPage]  = useState(1);

  const { handleProgress: saveNonEpubProgress } = useNonEpubProgress(isTransient ? undefined : book);

  const handleNonEpubProgress = useCallback((position: string, pct: number) => {
    setNonEpubProgress(pct);
    const parsed = parsePosition(position);
    if (parsed.type === 'page') setNonEpubCurPage(parsed.page);
    saveNonEpubProgress(position, pct);
  }, [saveNonEpubProgress]);

  // ── Reader chrome：沉浸 / 悬浮导航 / 边缘翻页按钮（须在 useEpub 之前）──────
  // 阅读器一律是嵌入的，不沉浸：EPUB 点正文中间、Esc 链都经这里，关掉即全部失效
  const {
    immersive, setImmersive, toggleImmersive,
    navVisible, showNav, scheduleHide,
    leftBtnVisible, rightBtnVisible,
    showLeftBtn, hideLeftBtn, showRightBtn, hideRightBtn,
    handleIframeMouseMove,
  } = useReaderChrome({ immersiveEnabled: false });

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
      console.error('[reader] failed to save SiliconFlow API key:', e);
      toast.error(i18n.t('reader:settings.saveKeyFailed'));
    }
  }, [proxyTokenDraft]);

  // Step 1: selection stable, show action bar (no translate request yet)
  const handleSelected = useCallback((params: SelectionParams) => {
    // 不在库里的书没有地方落摘录 / 翻译：选中文字不弹操作条
    if (isTransient) return;
    const { cfiRange, selectedText, contextSentence, x, y, yBottom } = params;
    setBubble({
      showActionBar: true,
      visible: false,
      x, y, yBottom, selectedText, cfiRange, contextSentence,
      result: null, loading: false, error: null, savedId: null,
    });
  }, [setBubble, isTransient]);

  // ── epubjs ────────────────────────────────────────────────────────────────
  /** 点正文空白处顺带收起高亮浮条；高亮在 useEpub 之后才挂上，先经 ref 转一道 */
  const pageClickRef = useRef<() => void>(() => {});
  const handleBlankClick = useCallback(() => {
    closeBubble();
    pageClickRef.current();
  }, [closeBubble]);

  const {
    containerRef, ready, error, location,
    fontFamily, fontSize,
    prev, next, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize,
    addHighlight, removeHighlight, getHighlightRect, getBook,
    reflowNow,
  } = useEpub(source, transient?.startHref ?? startAt ?? initialCfi, handleIframeMouseMove, readerSettings.fontFamily, handleSelected, toggleImmersive, handleBlankClick, closeBubble, bookId, magazine);

  // ── Selection bubble actions ──────────────────────────────────────────────
  const { handleActionBarTranslate, handleActionBarSave, handleActionBarCopy, handleSaveTranslation, handleRetryTranslation } =
    useBubbleActions({ book, bubble, apiKey });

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
  // navigation paths (edge buttons, arrow keys) call closeBubble themselves.
  // location.cfi changes on every relocated event, making it the single reliable
  // signal that the reader has moved to a different position.
  useEffect(() => {
    closeBubble();
  }, [location?.cfi, closeBubble]);

  const onPositionChangeRef = useLatest(onPositionChange);
  useEffect(() => {
    if (location?.cfi) onPositionChangeRef.current?.(location.cfi);
  }, [location?.cfi]);

  // Load saved highlights when book is ready（按书查询，不做全表 IO）
  useEffect(() => {
    if (!ready || !book || isTransient) return;
    loadBookTranslations(book.id);
  }, [ready, book?.id, loadBookTranslations, isTransient]);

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
  useBookImportPipeline(isTransient ? null : book ?? null, getBook, book?.format === 'epub' ? ready : !!book);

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

  // ── 高亮与笔记（数据在摘录页；文章与 EPUB 才有）───────────────────────────
  const highlights = useReaderHighlights({
    book, isTransient, bubble, closeBubble, nonEpubReaderRef, contentAreaRef,
    epub: { ready, addHighlight, removeHighlight, getHighlightRect, displayToCfi },
  });
  pageClickRef.current = highlights.dismissMenuFromPageClick;
  const { dismissMenu } = highlights;
  useEffect(() => { dismissMenu(); }, [location?.cfi, dismissMenu]);

  const activeHref   = location && book ? findActiveHref(book.toc ?? [], location.href) : null;
  const chapterLabel = location && book ? findChapterLabel(book.toc ?? [], location.href) : '';
  const themeBg      = READER_BG;
  const themeFg      = READER_FG;

  // ── Glass token（方案 C：主题色融合玻璃）──────────────────────────────────
  const { glass, glassIconStyle, glassBarStyle, resizeOverlay } = buildGlass();

  // 已读章节计时（必须在 activeHref 声明之后；落库供阅读统计使用）
  const { onLocationChange } = useChapterReadTimer(activeHref, isTransient ? null : book?.id ?? null);

  // 翻页时重置空闲计时
  useEffect(() => {
    onLocationChange();
  }, [location?.cfi, onLocationChange]);

  // ── Save progress (debounced) ─────────────────────────────────────────────
  useSaveProgress({ location, bookId, chapterLabel, saveProgress });

  // 文档头的 ⤢：进 / 出专注态。阅读器不重挂（同一个标签换了外壳），进度照常由防抖与卸载落盘
  const { focused, onToggleFocus } = embedded;

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useKeyboardShortcuts({
    goNext, goPrev, onClose: NOOP,
    tocOpen, setTocOpen,
    immersive, setImmersive,
    bubble, closeBubble,
    active,
    embedded: true,
    onExitFocus: focused ? onToggleFocus : undefined,
  });

  // ── 进入阅读的副作用：从资料列表等处打开时 App 导航前做过，标签里直接读的在这里补一次 ─────────────
  useEnterReadingOnce(bookId, !isTransient, !!book);

  // ── 待跳转位置（摘录页的「原文位置」）：就绪后跳一次，跳完回调清待办 ──────────
  useReaderLocate({
    locate, onLocated, isEpub: book?.format === 'epub', ready, nonEpubReaderRef, displayToCfi, active,
  });

  // ── Reader 自愈层：滚轮拦截 + resize 遮罩 + 列宽自愈（依赖 useEpub 产出）────
  const { isResizing } = useReaderReconcile({
    ready, format: book?.format, containerRef, readerAreaRef, reflowNow,
  });

  return {
    book: book!, bookMissing: !book, bookId, embedded, source,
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
    highlights,
    nonEpubReaderRef, nonEpubProgress, nonEpubCurPage, handleNonEpubProgress,
  };
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, List, Settings2, Layers, Maximize2, PanelLeftClose, PanelLeftOpen, ChevronRight as ChevronRightIcon, ChevronDown, Check, Telescope, BookOpen, FolderPlus, BookPlus, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { DissolveProjectDialog } from '@/components/Workspace/DissolveProjectDialog';
import { getProject, promoteTopicToProject, createProjectFromBook, dissolveProject, restoreProject, addSourceBook, includeAllOfBook, listImportedBookIds, type ProjectSummary, type DissolveImpact } from '@/services/projectService';
import { ImportBooksDialog } from '@/components/Workspace/ImportBooksDialog';
import { Button } from '@/components/ui/button';
import { Sheet, SheetTrigger, SheetContent } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { useEpub, THEME_COLORS } from '@/hooks/useEpub';
import type { ReaderTheme } from '@/types/book';
import { useBookStore, getBookSource } from '@/stores/bookStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useChapterReadTimer } from '@/hooks/useChapterReadTimer';
import { translate } from '@/services/translationService';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useMindmapPanel } from '@/hooks/useMindmapPanel';
import { useMindmapStore } from '@/stores/mindmapStore';
import { getSiliconflowKey, saveSiliconflowKey } from '@/services/embeddingService';
import { ConversationCanvas } from '@/components/ConversationCanvas';
import { FullscreenOverlay } from '@/components/FullscreenOverlay';
import { useCanvasStore } from '@/stores/canvasStore';
import { useLensStore } from '@/stores/lensStore';
import { ChatPanel } from '@/components/ChatPanel/ChatPanel';
import type { CanvasScope } from '@/services/canvasService';
import type { Citation } from '@/services/aiChatService';
import { ResizeHandle } from '@/components/ResizeHandle';
import { usePanelWidthStore, PANEL_DEFAULT } from '@/stores/panelWidthStore';
import { SourceQuoteBubble } from '@/components/MindmapPanel/SourceQuoteBubble';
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
import type { Sentence } from '@/types/mindmap';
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

export function ReaderPage({ bookId, projectId, openPanorama, embedded, canvasScope: canvasScopeProp2, onClose, onSwitchBook, onPromoted }: {
  bookId: string;
  /** 项目上下文（BEV-176 / B-2）：从项目进入时携带，驱动面包屑项目态 + 看全景 + 切换器项目来源 */
  projectId?: string;
  /** 进入即落全景（BEV-160）：从内容库/项目列表「进入项目 / 展开研究」进来时为 true，落项目全景而非某本书阅读页 */
  openPanorama?: boolean;
  /**
   * 嵌入模式（BEV-190 / 阶段一）：作为画布主壳 CanvasWorkspacePage 的右侧阅读面板渲染。
   * 隐藏与画布主壳职责重叠的 UI（画布按钮/面板、加入项目、看全景、项目面包屑、解散项目、脑图入口），
   * 容器尺寸从 h-screen 改 h-full 适配父容器；左栏 AI 对话保留但默认收起。
   * onClose 在嵌入模式下 = 关闭阅读面板（回纯画布）。
   */
  embedded?: boolean;
  /** 嵌入模式下左栏对话的画布范围（BEV-190）：主壳传 project 镜头，提炼落项目画布、不劫持全局范围 */
  canvasScope?: CanvasScope;
  onClose: () => void;
  /** 项目内切换到另一本成员书（书籍切换器） */
  onSwitchBook?: (bookId: string) => void;
  /** 「加入项目」升级落库成功后回调：携带新项目 id，由上层重渲染为项目态 */
  onPromoted?: (projectId: string) => void;
}) {
  const allBooks     = useBookStore(s => s.books);
  const book         = useBookStore(s => s.books.find(b => b.id === bookId));
  const saveProgress = useBookStore(s => s.saveProgress);

  // ── 项目上下文（BEV-176 / B-2）──────────────────────────────────────────────
  const [project, setProject] = useState<ProjectSummary | null>(null);
  // 镜头单一真相（BEV-160 / AC5）：'reading'=读这本（book 镜头）｜'panorama'=看全景（project 镜头）。
  // 本地不再各存镜头——画布范围 / 中栏书页显隐 / 对话范围都从 lensStore 派生。
  const lensMode = useLensStore(s => s.mode);
  const enterLens = useLensStore(s => s.enter);
  const switchToPanorama = useLensStore(s => s.switchToPanorama);
  const switchToReading = useLensStore(s => s.switchToReading);
  const lensNotice = useLensStore(s => s.notice);
  const setLensNotice = useLensStore(s => s.setNotice);
  // 右栏面板开关（进阅读时收起画布，回到"对话+书页"的干净阅读视图）。
  const setRightPanelOpen = useMindmapStore(s => s.setPanelOpen);
  // 右栏画布全屏态（Esc 收进 FullscreenOverlay）。声明上移，供 handleReadSource 在进阅读时收起全屏。
  const [canvasFullscreen, setCanvasFullscreen] = useState(false);
  // 派生镜头：看全景且项目在场 → project 镜头；否则 book 镜头。
  const canvasScope: 'book' | 'project' = lensMode === 'panorama' && projectId ? 'project' : 'book';
  // 同步路由身份进 lens（换书自动回 reading；仅升级项目则保留当前镜头，见 lensStore.enter）。
  // openPanorama（进入项目/展开研究入口）：记下「落全景」意图，由下方 effect 在项目就位后切 panorama。
  useEffect(() => {
    enterLens(bookId, projectId ?? null);
    if (openPanorama) pendingPanoramaRef.current = true;
    if (!projectId) { setProject(null); return; }
    let alive = true;
    getProject(projectId).then(p => { if (alive) setProject(p); }).catch(() => {});
    return () => { alive = false; };
  }, [projectId, bookId, openPanorama, enterLens]);
  const memberBooks = useMemo(
    () => (project ? project.sourceBookIds
      .map(id => allBooks.find(b => b.id === id))
      .filter((b): b is NonNullable<typeof b> => !!b) : []),
    [project, allBooks],
  );
  // 「展开研究」升级落库后，待项目 id 到位即切到看全景（见下方 effect 消费）。
  const pendingPanoramaRef = useRef(false);
  const handleJoinProject = useCallback(async () => {
    if (!book) return;
    try {
      // 有主题 → 升级整主题（一主题一项目）；无主题 → 用本书建项目
      const r = book.topicId
        ? await promoteTopicToProject(book.topicId)
        : await createProjectFromBook(book.id, book.title);
      // 自底向上「展开研究」：把当前这本的节点整本带进全景（其他同主题书仍需手动导入）。
      await includeAllOfBook(r.id, book.id);
      toast.success(r.created ? `已升级为研究项目「${r.name}」· 进全景` : `已进入研究项目「${r.name}」`);
      // AC1：展开研究 = 用当前书建项目「进全景」。projectId 经 onPromoted 回传后重渲染才到位，
      // 故先记意图，由 effect 在项目就位后切 panorama + 开画布。
      pendingPanoramaRef.current = true;
      onPromoted?.(r.id);
    } catch (e) {
      toast.error(`加入项目失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [book, onPromoted]);

  // 解散项目（AC4 入口之一：项目工作区顶栏「⋯」）→ 影响预览 → 真删 + 3 秒撤销 → 返回项目列表
  const [dissolveOpen, setDissolveOpen] = useState(false);
  const handleConfirmDissolve = useCallback(async (impact: DissolveImpact) => {
    setDissolveOpen(false);
    await dissolveProject(impact.projectId);
    toast(`已解散「${impact.name}」`, {
      duration: 3000,
      action: { label: '撤销', onClick: () => { void restoreProject(impact.projectId); } },
    });
    onClose(); // 返回来源（项目列表）
  }, [onClose]);

  // ── 导入书籍节点（BEV-160 · 2026-06-10 评审定稿：空画布起步 + 整本导入）──────────────
  const reloadCanvasScope = useCanvasStore(s => s.loadScope);
  const [importOpen, setImportOpen] = useState(false);
  const [importedIds, setImportedIds] = useState<string[]>([]);
  // 同主题的书（含当前书；含已导入的，用于弹窗里显示 ✓）。当前书无主题则无候选（入口置灰）。
  const sameTopicBooks = useMemo(
    () => (book?.topicId ? allBooks.filter(b => b.topicId === book.topicId) : []),
    [book?.topicId, allBooks],
  );
  // 还能导入的书 = 同主题且未导入；为空则「导入书籍节点」按钮置灰。
  const importableBooks = useMemo(
    () => sameTopicBooks.filter(b => !importedIds.includes(b.id)),
    [sameTopicBooks, importedIds],
  );
  const refreshProject = useCallback(async () => {
    if (!projectId) return;
    try {
      const [p, ids] = await Promise.all([getProject(projectId), listImportedBookIds(projectId)]);
      setProject(p);
      setImportedIds(ids);
    } catch { /* ignore */ }
  }, [projectId]);
  // 项目就位时载入「已导入书」列表（驱动置灰 + 弹窗 ✓）。
  useEffect(() => {
    if (!projectId) { setImportedIds([]); return; }
    let alive = true;
    listImportedBookIds(projectId).then(ids => { if (alive) setImportedIds(ids); }).catch(() => {});
    return () => { alive = false; };
  }, [projectId]);

  // 选一本书 → 整本导入（成员关系 + 整张纳入）→ 重载全景画布；保持弹窗开着刷新（全导入后自然只剩已导入）。
  const handleImportBook = useCallback(async (importBookId: string) => {
    if (!projectId) return;
    try {
      await addSourceBook(projectId, importBookId);
      await includeAllOfBook(projectId, importBookId);
      await refreshProject();
      await reloadCanvasScope({ kind: 'project', id: projectId });
      const t = allBooks.find(b => b.id === importBookId)?.title ?? '该书';
      toast.success(`已整本导入《${t}》的节点`);
    } catch (e) {
      toast.error(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [projectId, refreshProject, reloadCanvasScope, allBooks]);

  // 就近直达（AC2 ①）：从全景某领地「阅读这本」→ 切到来源书阅读 + 左栏「范围已收窄」提示。
  const handleReadSource = useCallback((srcBookId: string) => {
    const title = allBooks.find(b => b.id === srcBookId)?.title ?? '这本书';
    setLensNotice(`范围已收窄到《${title}》`);
    setCanvasFullscreen(false);                     // 若从全屏全景点进，收起全屏回三栏
    setRightPanelOpen(false);                       // 进阅读收起画布 → 干净的"对话+书页"，书页满宽不被吞
    if (srcBookId === bookId) switchToReading();   // 同一本：仅切镜头（中栏书页展开）
    else onSwitchBook?.(srcBookId);                 // 切来源书：路由换书 → enter 重置为 reading
  }, [allBooks, bookId, onSwitchBook, switchToReading, setLensNotice, setRightPanelOpen]);

  // 「范围已收窄」提示数秒后自动消失。
  useEffect(() => {
    if (!lensNotice) return;
    const t = setTimeout(() => setLensNotice(null), 4000);
    return () => clearTimeout(t);
  }, [lensNotice, setLensNotice]);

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
    prev, next, displayToAnchor, displayToCfi,
    setFontFamily, setFontSize, setTheme,
    addHighlight, removeHighlight, getBook,
    getHighlightRect, reflowNow,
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


  // ── 原文跳转 V2 ──────────────────────────────────────────────────────────
  const [sourceQuote, setSourceQuote] = useState<{
    sentences: Sentence[];
    currentIndex: number;
    position: { x: number; y: number; yBottom: number } | null;
  } | null>(null);
  // 存 cfiRange 而非 id，removeHighlight 期望 CFI 字符串
  const prevHighlightCfis = useRef<string[]>([]);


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

  const handleQuoteNavigateNonEpub = useCallback(async (index: number) => {
    if (!sourceQuote) return;
    const sentence = sourceQuote.sentences[index];
    if (!sentence) return;
    nonEpubReaderRef.current?.removeHighlight();
    await nonEpubReaderRef.current?.jumpTo(sentence.cfiRange);
    setSourceQuote(s => s ? { ...s, currentIndex: index } : null);
  }, [sourceQuote]);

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


  // ── Mind map ──────────────────────────────────────────────────────────────
  const {
    panelOpen,
    activeRightPanel,
    markChapterRead,
    closeRightPanel,
    handleCanvasClick,
    showRightPanel,
    handleActionBarInspire,
    inspiredText,
  } = useMindmapPanel({ book, getBook, ready: book?.format === 'epub' ? ready : !!book });

  // S3b：从对话「添加到画布」成功后，canvasStore 写入 pendingFocusClusterId →
  // 自动打开右栏画布（聚焦/高亮由 ConversationCanvas 消费该信号完成）。
  const pendingFocusClusterId = useCanvasStore(s => s.pendingFocusClusterId);
  useEffect(() => {
    if (pendingFocusClusterId) showRightPanel('canvas');
  }, [pendingFocusClusterId, showRightPanel]);

  // AC1：进入项目 / 展开研究 → 落全景并开画布（消费 openPanorama / handleJoinProject 记下的意图）。
  // 关键：useMindmapPanel 在「书就绪」时会把右栏 panelOpen 复位为 false，会把刚开的全景画布关掉，
  // 退回成阅读界面。故本 effect 依赖 panelReady 在「书就绪」后再次（在 useMindmapPanel effect 之后）
  // 开面板并稳定后，才消费意图——确保全景不被复位清掉。
  const panelReady = book?.format === 'epub' ? ready : !!book;
  useEffect(() => {
    if (!pendingPanoramaRef.current || !projectId) return;
    switchToPanorama();
    showRightPanel('canvas');
    if (panelReady) pendingPanoramaRef.current = false;
  }, [projectId, panelReady, book?.id, switchToPanorama, showRightPanel]);

  // 嵌入模式默认收起左栏对话（320px 起步的面板里先把书页给足；按钮仍在，随时可开）
  const [leftPanelOpen, setLeftPanelOpen] = useState(!embedded);

  // S3（BEV-130）：画布富节点「来自对话」请求滚动定位 → 确保左栏对话可见
  // （ChatPanel 始终挂载但关闭时宽度为 0，不开则用户看不到定位结果）。滚动/高亮由 ChatPanel 消费信号完成。
  const pendingScrollMessageId = useCanvasStore(s => s.pendingScrollMessageId);
  useEffect(() => {
    if (pendingScrollMessageId) setLeftPanelOpen(true);
  }, [pendingScrollMessageId]);

  // 可调面板宽度（左栏对话 / 右侧画布·知识图谱）
  const leftWidth = usePanelWidthStore(s => s.leftWidth);
  const rightWidth = usePanelWidthStore(s => s.rightWidth);
  const setLeftWidth = usePanelWidthStore(s => s.setLeftWidth);
  const setRightWidth = usePanelWidthStore(s => s.setRightWidth);
  const persistPanelWidths = usePanelWidthStore(s => s.persist);
  const loadPanelWidths = usePanelWidthStore(s => s.load);
  const [resizing, setResizing] = useState(false);

  useEffect(() => { loadPanelWidths(); }, [loadPanelWidths]);

  const resetLeftWidth = useCallback(() => { setLeftWidth(PANEL_DEFAULT); persistPanelWidths(); }, [setLeftWidth, persistPanelWidths]);
  const resetRightWidth = useCallback(() => { setRightWidth(PANEL_DEFAULT); persistPanelWidths(); }, [setRightWidth, persistPanelWidths]);

  const handleInspire = useCallback((text?: string) => {
    handleActionBarInspire(text);
    setLeftPanelOpen(true);
  }, [handleActionBarInspire]);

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

  // 画布镜头 prop：看全景 → project 镜头；否则 book 镜头（传 undefined 由 ConversationCanvas 回退 bookId）
  const canvasScopeProp = canvasScope === 'project' && projectId
    ? ({ kind: 'project', id: projectId } as const)
    : undefined;
  const inProject = !!projectId && !!project;
  // 看全景生效态（原型 bev-133-shell-demo：看全景 = 中栏阅读折叠 + 画布铺满）。
  // 仅当画布面板真的展开时才收中栏，避免画布没开却把书页藏了。
  const panoActive = canvasScope === 'project' && panelOpen && activeRightPanel === 'canvas';

  // 进入阅读后「列宽 = 容器宽」核对自愈（BEV-160 根因修复）。
  //
  // 根因（有调试数据支撑）：epubjs 的单页列宽是它排版那一刻按容器宽算死的。项目里「读这本」
  // 是从全景（中栏 0 宽 / 画布铺满）切回来的，切换过程中容器经过一个中间宽度，epubjs 偏在那个
  // 瞬时宽度把列宽算错（实测 colWidth=1280、容器实际只有 827 → 每行溢出 453px）；等布局稳定回
  // 真实宽度后，自带的 ResizeObserver 没能自愈（容器收窄那一下很可能发生在 epubjs ready 之前被错过）。
  //
  // 修法：阅读区变可见后，轮询比对「正文实际列宽」与「容器宽」，不一致就 reflowNow 按当前真实宽度
  // 强排，直到对齐或超时。幂等——已经对齐时是空操作，故任何入口（面板/全屏）、任何 race 都能兜住。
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

  // 阅读区可见（非全景、非画布全屏）时触发核对；覆盖「直接落全景后读这本」「全屏全景里读这本」等所有入口。
  const readerVisible = !panoActive && !canvasFullscreen;
  useEffect(() => {
    if (readerVisible && book?.format === 'epub') reconcileReaderWidth();
    return () => { if (reconcileTimerRef.current) { clearTimeout(reconcileTimerRef.current); reconcileTimerRef.current = null; } };
  }, [readerVisible, book?.format, reconcileReaderWidth]);

  // ── Edge cases ────────────────────────────────────────────────────────────
  if (!book) {
    return (
      <div className={cn('flex items-center justify-center bg-background', embedded ? 'h-full' : 'h-screen')}>
        <span className="text-muted-foreground text-sm">书籍不存在</span>
      </div>
    );
  }

  // ── 全景共用节点（BEV-160 方案 A）─────────────────────────────────────────────
  // 「项目全景」是项目级能力，不该绑在 EPUB 阅读器分支上。把顶栏面包屑、画布面板、画布全屏、
  // 项目弹窗抽成 const 节点定义一次，EPUB 与非 EPUB（article/pdf/txt）分支共用同一份 —— 杜绝
  // 「改了一边漏了另一边」的漂移（本次中间阅读页 bug 正是源于此）。book 已非空，所需 handler/状态均已就位。

  // 顶栏中央：项目内 = 面包屑（全景：项目名·全景；阅读：项目名›《书》▾ 来源切换器）；独立书 = 书名。
  const titleCenterNode = inProject ? (
    <div className="flex items-center gap-1.5 text-sm min-w-0 max-w-[55%] pointer-events-auto">
      <span className="font-semibold text-foreground/70 shrink-0 truncate max-w-[60%]">{project?.name}</span>
      {canvasScope === 'project' ? (
        <span className="text-[11px] text-muted-foreground shrink-0">· 全景</span>
      ) : (
        <>
          <ChevronRightIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          {memberBooks.length > 1 ? (
            <Popover>
              <PopoverTrigger className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold text-foreground hover:bg-muted transition-colors min-w-0">
                <span className="truncate">《{book.title}》</span>
                <ChevronDown className="h-3 w-3 text-muted-foreground shrink-0" />
              </PopoverTrigger>
              <PopoverContent align="center" className="w-64 p-1.5">
                <div className="px-2 py-1.5 text-[10.5px] font-medium text-muted-foreground border-b border-border mb-1">
                  本项目来源 · {memberBooks.length} 本
                </div>
                {memberBooks.map(b => (
                  <button
                    key={b.id}
                    onClick={() => { if (b.id !== book.id) handleReadSource(b.id); }}
                    className="w-full flex items-center gap-2.5 px-2 py-1.5 rounded-md hover:bg-muted text-left"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold truncate">{b.title}</div>
                      <div className="text-[10px] text-muted-foreground truncate">{b.author}</div>
                    </div>
                    {b.id === book.id && <Check className="h-3.5 w-3.5 text-emerald-600 shrink-0" />}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
          ) : (
            <span className="font-semibold text-foreground truncate">《{book.title}》</span>
          )}
        </>
      )}
    </div>
  ) : (
    <span className="text-sm font-medium text-foreground/80 truncate max-w-[45%]">{book.title}</span>
  );

  // 画布拖拽手柄（看全景铺满时不可拖；嵌入模式下画布归外层主壳，整组隐藏）
  const canvasResizeHandleNode = !embedded && panelOpen && activeRightPanel === 'canvas' && !panoActive ? (
    <ResizeHandle
      panel="right"
      width={rightWidth}
      onResize={setRightWidth}
      onCommit={persistPanelWidths}
      onReset={resetRightWidth}
      onActiveChange={setResizing}
    />
  ) : null;

  // 画布面板（看全景 flex-1 铺满；否则定宽可拖；嵌入模式恒隐藏）
  const canvasPanelNode = !embedded && panelOpen && activeRightPanel === 'canvas' ? (
    <div
      style={panoActive ? undefined : { width: rightWidth }}
      className={cn(
        'border-l border-border/40 bg-background overflow-hidden flex flex-col transition-[flex-grow,width] duration-300 ease-out',
        panoActive ? 'flex-1 min-w-0' : 'shrink-0',
      )}
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-border/40 shrink-0">
        <span className="text-[12.5px] font-medium text-foreground/70">{canvasScope === 'project' ? '项目全景' : '画布'}</span>
        <div className="flex items-center gap-2">
          {/* 独立书：加入项目（AC2 升级落库）。项目内：看全景 ⇄ 读这本（book ⇄ project 镜头）。 */}
          {!projectId && (
            <button
              className="inline-flex items-center gap-1 text-[11px] font-semibold rounded-md px-2 py-1 bg-primary text-primary-foreground hover:bg-primary/90 transition-colors"
              onClick={handleJoinProject}
              title={book.topicId ? '把本书所属主题升级为研究项目' : '用本书新建研究项目'}
            >
              <FolderPlus size={12} /> 加入项目
            </button>
          )}
          {inProject && (
            <button
              className="inline-flex items-center gap-1 text-[11px] font-semibold rounded-md px-2 py-1 bg-violet-600 text-white hover:bg-violet-600/90 transition-colors"
              onClick={() => (canvasScope === 'project' ? handleReadSource(book.id) : switchToPanorama())}
              title={canvasScope === 'project' ? '回到只读这本书（收起画布）' : '拉远看整个项目的全景'}
            >
              {canvasScope === 'project' ? <><BookOpen size={12} /> 读这本</> : <><Telescope size={12} /> 看全景</>}
            </button>
          )}
          {/* 导入书籍节点（看全景态）：当前书无主题、或同主题书已全部导入 → 置灰 */}
          {inProject && canvasScope === 'project' && (
            <button
              className="inline-flex items-center gap-1 text-[11px] font-semibold rounded-md px-2 py-1 border border-border bg-background hover:bg-muted transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              onClick={() => setImportOpen(true)}
              disabled={importableBooks.length === 0}
              title={!book.topicId
                ? '先把这本书归入一个主题，才能导入同主题的书'
                : importableBooks.length === 0 ? '同主题的书已全部导入' : '导入同主题书籍的节点'}
            >
              <BookPlus size={12} /> 导入书籍节点
            </button>
          )}
          <button
            className="text-muted-foreground/50 hover:text-foreground transition-colors"
            onClick={() => setCanvasFullscreen(true)}
            title="全屏查看"
          >
            <Maximize2 size={13} />
          </button>
          <button
            className="text-muted-foreground/50 hover:text-foreground transition-colors"
            onClick={closeRightPanel}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0">
        <ConversationCanvas bookId={book.id} scope={canvasScopeProp} onReadSource={handleReadSource} />
      </div>
    </div>
  ) : null;

  // 画布全屏 overlay（嵌入模式无画布入口，不渲染）
  const canvasFullscreenNode = embedded ? null : (
    <FullscreenOverlay open={canvasFullscreen} title="画布" cover="window" onClose={() => setCanvasFullscreen(false)}>
      <ConversationCanvas bookId={book.id} scope={canvasScopeProp} onReadSource={handleReadSource} />
    </FullscreenOverlay>
  );

  // 项目弹窗（导入书籍节点 + 解散项目影响预览）
  const projectDialogsNode = (
    <>
      <ImportBooksDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        books={sameTopicBooks}
        importedIds={importedIds}
        onImport={(id) => void handleImportBook(id)}
      />
      <DissolveProjectDialog
        projectId={projectId ?? null}
        open={dissolveOpen}
        onOpenChange={setDissolveOpen}
        onConfirm={handleConfirmDissolve}
      />
    </>
  );

  if (book.format !== 'epub') {
    return (
      <div className={cn('flex flex-col bg-background text-foreground', embedded ? 'h-full' : 'h-screen')}>
        {/* ── Top bar ────────────────────────────────────────────────────── */}
        <div
          {...(embedded ? {} : { 'data-tauri-drag-region': true })}
          className="h-11 flex items-center relative shrink-0 border-b border-border/40 px-3 gap-2 select-none"
        >
          <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" onClick={onClose}>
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
            {!embedded && (
              <Button
                variant="ghost"
                size="icon"
                className={cn('h-7 w-7 shrink-0', panelOpen && activeRightPanel === 'canvas' && 'text-primary')}
                onClick={handleCanvasClick}
                title="画布"
              >
                <Layers className="h-[15px] w-[15px]" />
              </Button>
            )}
            {/* Settings only for article format */}
            {book.format === 'article' && (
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
                    <ChatPanel initialContext={inspiredText} book={book} currentChapter={chapterLabel} canvasScope={canvasScopeProp2} onJumpToCitation={handleCitationJump} />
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

          <div
            className={cn(
              'min-w-0 overflow-hidden relative transition-[flex-grow,width] duration-300 ease-out',
              // 看全景：收起内容区，画布铺满（与 EPUB 分支一致）
              panoActive ? 'flex-none w-0' : 'flex-1',
            )}
          >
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

            {/* 原文引用气泡（文章/PDF 格式，position=null 时固定在右下角）*/}
            {sourceQuote && (
              <SourceQuoteBubble
                sentences={sourceQuote.sentences}
                currentIndex={sourceQuote.currentIndex}
                position={sourceQuote.position}
                containerWidth={getReaderWidth(contentAreaRef.current)}
                containerHeight={getReaderHeight(contentAreaRef.current)}
                onNavigate={handleQuoteNavigateNonEpub}
                onClose={() => { nonEpubReaderRef.current?.removeHighlight(); setSourceQuote(null); }}
              />
            )}
          </div>

          {/* ── 画布手柄 + 面板 + 全屏（与 EPUB 分支共用全景节点）── */}
          {canvasResizeHandleNode}
          {canvasPanelNode}
          {canvasFullscreenNode}
        </div>

        {/* 项目弹窗（导入书籍节点 + 解散项目）*/}
        {projectDialogsNode}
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
        <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" style={glassIconStyle} onClick={onClose}>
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
          {inProject && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 shrink-0"
              style={glassIconStyle}
              onClick={() => setDissolveOpen(true)}
              title="项目更多 · 解散"
            >
              <MoreHorizontal className="h-[15px] w-[15px]" />
            </Button>
          )}
          {!embedded && (
            <Button
              variant="ghost"
              size="icon"
              className={cn('h-7 w-7 shrink-0', panelOpen && activeRightPanel === 'canvas' && 'text-primary')}
              style={glassIconStyle}
              onClick={handleCanvasClick}
              title="画布"
            >
              <Layers className="h-[15px] w-[15px]" />
            </Button>
          )}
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

      {/* ── Content area (reader + mindmap panel side by side) ─────────── */}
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
              {/* AC4：进阅读时左栏系统消息明示范围收窄（数秒自动消失；全景下不显示） */}
              {lensNotice && canvasScope !== 'project' && (
                <div className="shrink-0 px-3 py-2 border-b border-border/40 bg-primary/[0.05] text-[11.5px] text-foreground/70 flex items-center gap-1.5">
                  <BookOpen className="h-3 w-3 text-primary shrink-0" /> {lensNotice}
                </div>
              )}
              <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
                <ChatPanel initialContext={inspiredText} book={book} currentChapter={chapterLabel} canvasScope={canvasScopeProp2} onJumpToCitation={handleCitationJump} />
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

      {/* ── Reader area（看全景时收起：原型 bev-133，中栏 flex:0 + 画布铺满）── */}
      <div
        className={cn(
          'relative overflow-hidden transition-[flex-grow,width] duration-300 ease-out min-w-0',
          panoActive ? 'flex-none w-0 border-r-0' : 'flex-1',
        )}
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
              containerWidth={getReaderWidth(readerAreaRef.current)}
              containerHeight={getReaderHeight(readerAreaRef.current)}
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


      {/* ── 画布手柄 + 面板 + 全屏（与非 EPUB 分支共用全景节点）── */}
      {canvasResizeHandleNode}
      {canvasPanelNode}
      {canvasFullscreenNode}

      {/* 项目弹窗（导入书籍节点 + 解散项目）*/}
      {projectDialogsNode}

      </div>
    </div>
  );
}

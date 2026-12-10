import { Fragment, Suspense, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import './App.css';
import { WorkbenchHomePage } from './pages/WorkbenchHomePage';
import {
  AgentWidget, ApiKeySettingsDialog, ImportModal, InboxPage, ModuleLibraryDialog, OutputDocPage, QuestionsPage,
  ReaderFocusPage, TriagePage, UpdateDialog, WikiPage, preloadScreens,
} from './app/lazyScreens';
import { useModuleLibraryStore } from '@/stores/moduleLibraryStore';
import { useNavigationStack } from './hooks/useNavigationStack';
import { useOpenedOnce } from './hooks/useOpenedOnce';
import { useUpdateCheck } from './hooks/useUpdateCheck';
import { useTodoAutoComplete } from './hooks/useTodoAutoComplete';
import { WikiLayoutMigrationPrompt } from './hooks/useWikiLayoutMigration';
import { useWikiWatcher } from './hooks/useWikiWatcher';
import { useTopicIntroUpgrade } from './hooks/useTopicIntroUpgrade';
import { useBookStore } from './stores/bookStore';
import { useInboxStore, type FeedView } from './stores/inboxStore';
import { useTopicsHomeRequestStore } from './stores/topicsHomeRequestStore';
import { digestDateOfRel, openDigestDateTab, showFeedList, useFeedTabRequestStore } from './stores/feedTabRequestStore';
import { feedsInScope, type FeedScope } from './services/feed/feedTable';
import { dateStart } from './services/digest/digestFile';
import { useWikiStore } from './stores/wikiStore';
import { useWikiIndexStore } from './stores/wikiIndexStore';
import { buildBookTopicIndex } from './services/wiki/topicBookIndex';
import { WIDE_QUERY } from '@/components/wiki/usePageTabs';
import type { OpenBookRequest } from '@/components/wiki/WikiPageShell';
import { Toaster } from '@/components/ui/sonner';
import { FindInPage } from '@/components/FindInPage';
import { agentAvailable } from '@/services/agentService';
import { OnboardingKeyDialog } from '@/components/OnboardingKeyDialog';
import { importDestDir } from '@/services/sources/bookFolders';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { AppSidebar, readSidebarWidth, SIDEBAR_WIDTH_ICON, writeSidebarWidth, type TabKey } from '@/components/AppSidebar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { EASE_OUT, MOTION, motionMs, prefersReducedMotion, SPRING, springEasing } from '@/lib/motion';
import { useUpdateStore } from '@/stores/updateStore';
import { AppTopBar } from '@/components/AppTopBar';
import { BootSplash } from '@/components/BootSplash';
import { BranchSwitcher } from '@/components/dev/BranchSwitcher';
import { publishAppView } from '@/services/appContextService';
import { resetStreamListMemory } from '@/pages/InboxPage/streamListMemory';
import { setDiagView } from '@/services/diagSink';
import { isOutputRel } from '@/services/output/outputService';
import { outputTopicRels } from '@/services/topics/topicStats';
import { useTopicTabRequestStore } from '@/stores/topicTabRequestStore';
import { useOpenBookRequestStore } from '@/stores/openBookRequestStore';
import { recordRecent } from '@/services/recent/recentStore';
import { enterReading } from '@/services/library/enterReading';
import { confirmDialog } from '@/lib/nativeDialog';
import { topicOf, type ReaderFrom } from '@/types/navigation';
import { syncUiLanguageFromDb } from '@/i18n';

// 左侧主导航（概览 / 订阅 / 主题），wiki 页面可从主题和原文阅读器打开。
// 三个 tab 视图：概览（home）、主题首页（questions）、订阅（feeds）。没有跨主题的资料表：资料都该在主题里，
// 还没放进主题的在「待整理」列表（侧栏「待整理」与概览的提醒进），一条条放进主题处理掉。
// 订阅的两个下级屏仍是独立的 view（见下）。
// 详情页（原文阅读壳 / wiki 页 / 输出文档）同样走导航栈，返回回来时那一屏。
type AppView =
  // tab 主视图
  | { page: 'tab'; tab: TabKey }
  // 原文阅读壳：主题工作区接不住的原文（未归类 / 转写稿 / 窄屏）在这儿读，长相同主题页（见 ReaderFocusPage）。
  // 归了主题的原文不进这一屏，落到主题页里开它的标签（wiki 那一项的 openBook）。
  // from = 从哪个资料列表、或哪个主题页进来（面包屑第二段与返回都用它），缺省按这本书归没归主题兜底。
  // locate = 一次性的待跳转位置（wiki 正文里点书角标带过来的 `?pos=`），阅读器跳完就把它从这一屏抹掉。
  | { page: 'reader'; bookId: string; from?: ReaderFrom; locate?: string }
  // 待整理：还没放进主题的资料列表（见 TriagePage）
  | { page: 'triage' }
  // 订阅条目：临时 Book 喂 ArticleReader，条目本身不在库里（见 FeedItemReaderPane）。
  | { page: 'feedItem'; itemId: string }
  // wiki 区域 · 批1：自选磁盘目录里的一页 markdown（rel = 相对 wiki 根的路径）。
  // 同样走导航栈：从哪进来返回哪去。
  // openBook = 一次性的「在这个主题里开这本书的标签」，主题页处理完就把它从这一屏抹掉。
  | { page: 'wiki'; rel: string; openBook?: OpenBookRequest }
  // 旧输出文档的兼容编辑入口，保留已有链接与内容（wiki 根 `输出/` 下）。
  | { page: 'outputDoc'; rel: string };

// 侧栏展开与否是单机偏好：settings 表没有通用 kv，落 localStorage，丢了退回展开即可。
const SIDEBAR_OPEN_KEY = 'wenji.sidebar.open';

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

/**
 * 后台任务的模块按需加载（解析器、PDF、导入链路都很重，不进首包）：加载完再起，返回的清理函数
 * 在加载前卸载也认得（那就不起了）。
 */
function startLazily<M>(load: () => Promise<M>, start: (m: M) => () => void): () => void {
  let stop: (() => void) | null = null;
  let cancelled = false;
  void load().then(m => { if (!cancelled) stop = start(m); });
  return () => { cancelled = true; stop?.(); };
}

/** 「打开这本书」请求的序号：同一本书连开两次也认得出是新的一次 */
let openBookSeq = 0;

/** 宽屏才有主题工作区的标签页（与 usePageTabs 同一条线），窄屏的原文只能进阅读壳 */
function isWide(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches;
}

/** 进入 wiki 页 / 原文 / 输出文档时记进「最近」（工作台首页右栏），其余屏不记 */
function rememberRecent(view: AppView) {
  const entry = view.page === 'wiki' ? { kind: 'wiki', key: view.rel } as const
    : view.page === 'reader' ? { kind: 'reader', key: view.bookId } as const
      : view.page === 'outputDoc' ? { kind: 'outputDoc', key: view.rel } as const
        : null;
  if (entry) recordRecent(useWikiStore.getState().root, entry);
}

/** 主题即文件夹布局下认总结要看索引里的类型（散在主题文件夹里）；老布局只认 `输出/`，不给索引 */
function outputIndex() {
  return isWikiLayoutV2(useWikiStore.getState().root) ? useWikiIndexStore.getState().index : undefined;
}

/**
 * 主区换了「哪一种页」：概览 / 主题首页 / 待整理 / 订阅（列表与条目正文算一种）/ 阅读壳 / wiki 页 / 输出文档。
 * 同一种页里换参数（换主题、换条目、换书）不算。
 */
function pageKindOf(view: AppView): string {
  if (view.page === 'feedItem' || (view.page === 'tab' && view.tab === 'feeds')) return 'feeds';
  return view.page === 'tab' ? `tab:${view.tab}` : view.page;
}

/** 侧栏一级项自上而下的顺序：换页时新页从这个方向浮上来（往下点从下方来，往上点从上方来） */
const SIDEBAR_ORDER = ['tab:home', 'feeds', 'tab:questions'];
/** 进场位移（px），design-spec §7.2 motion-enter */
const PAGE_ENTER_SHIFT = 6;

/**
 * 页面切换的进场（design-spec §7.2 motion-enter）：换了一种页时，主区整块从 0.4 透明度、偏 6px 的位置用弹簧浮到位
 * （SPRING.settle，临界阻尼不过冲，九成路程约 160ms），照 motion.dev Smooth Tabs 的内容切换、只留进场。
 * 侧栏一级项之间按上下方向来；进出详情页（主题页、阅读壳等）只从下方浮上。
 * 不从全透明起：新页画出的第一帧是一片空白，看着像「顿一下再闪出来」。
 * 没有退场、不交叉淡化：那要新旧两页同时挂着，重页面（订阅、主题）会更卡。启动第一屏不播，同一种页里换参数不播。
 * 页面树照旧按条件渲染，不为动画加 key 重挂。用 WAAPI 打在主区容器上、不留 fill（播完 transform 回到 none，
 * 不长期给主区造一个 fixed 定位的包含块），连点时取消上一段重来。减少动态效果：只淡、不位移、≤100ms。
 */
function usePageEnterFade<T extends HTMLElement>(kind: string) {
  const ref = useRef<T | null>(null);
  const last = useRef(kind);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const prev = last.current;
    if (prev === kind) return;
    last.current = kind;
    running.current?.cancel();
    const el = ref.current;
    if (!el || typeof el.animate !== 'function') return;
    if (prefersReducedMotion()) {
      running.current = el.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: motionMs(MOTION.micro), easing: EASE_OUT });
      return;
    }
    const from = SIDEBAR_ORDER.indexOf(prev);
    const to = SIDEBAR_ORDER.indexOf(kind);
    const shift = from >= 0 && to >= 0 && to < from ? -PAGE_ENTER_SHIFT : PAGE_ENTER_SHIFT;
    const { easing, duration } = springEasing(SPRING.settle);
    running.current = el.animate(
      [{ opacity: 0.4, transform: `translateY(${shift}px)` }, { opacity: 1, transform: 'none' }],
      { duration, easing },
    );
  }, [kind]);
  return ref;
}

function App() {
  // 轻量导航栈（BEV-190 / P0-3）：push=进入新屏、replace=原屏换参、back=回来时那一屏。
  // 栈底恒为某个 tab（启动时是工作台首页）；tab 之间横跳走 replace（不压栈），阅读屏/wiki 页 push 进来，
  // 返回都回「来时那一屏」（评审决策 B）。
  // push / replace 顺手记「最近」：只记进入，返回（back）不记。
  const stack = useNavigationStack<AppView>({ page: 'tab', tab: 'home' });
  const nav = {
    ...stack,
    push: (next: AppView) => { rememberRecent(next); stack.push(next); },
    replace: (next: AppView) => { rememberRecent(next); stack.replace(next); },
  };
  const view = nav.current;
  const wikiRoot = useWikiStore(s => s.root);
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);
  // 侧栏开合只听用户的（折叠钮 / ⌘B），任何页面都不自动折起；偏好落 localStorage
  const [sidebarOpen, setSidebarOpen] = useState(readSidebarOpen);
  // 侧栏宽度：分界线可拖（200–236），偏好同样落 localStorage
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  // 导入面板：页面操作与空白态「导入内容」共用同一个实例
  const [importOpen, setImportOpen] = useState(false);
  /** 带着网址打开导入面板（订阅面板「导入为资料」） */
  const [importUrl, setImportUrl] = useState<string | undefined>(undefined);
  /** 当前导入是否由某个主题发起；关联只回写这一页 */
  const [importTopic, setImportTopic] = useState<{ root: string; rel: string; folderId: string | null } | null>(null);
  const [topicImports, setTopicImports] = useState<Array<{ id: number; root: string; rel: string; folderId: string | null; ids: string[] }>>([]);
  const topicImportSeq = useRef(0);
  // 浏览器插件导入：全局只挂一次监听（模块级防重，见 extensionImportService），
  // 收到正文即走既有文章导入链路入库，与当前在哪一屏无关。
  useEffect(() => { void import('@/services/extensionImportService').then(m => m.initExtensionImportListener()); }, []);

  // MCP 的 get_app_context 要知道用户停在哪一屏：栈顶一变就发布出去（见 appContextService）
  // 诊断日志与长任务探针也要知道当前在哪类页面（只记页面类型，不记文件名）
  useEffect(() => { publishAppView(view); setDiagView(view); }, [view]);

  // 订阅：应用级起一次拉取调度（store 里有单例守卫，StrictMode 重跑不会多起一个定时器）。
  // 红点要在任何 tab 上都能亮，所以不能等用户切到订阅再拉。
  useEffect(() => { void useInboxStore.getState().init(); }, []);

  // 书库：应用级加载一次。侧栏的未归类计数、工作台首页的「最近」都靠这份数据，
  // 不能等用户进资料页才读。失败只落 store 的 error（loadBooks 自己兜住），不打扰用户。
  useEffect(() => { void useBookStore.getState().loadBooks(); }, []);

  // 存量 PDF 补抽逐页文字：wiki 根读完后缓几秒开始，一次一本，关窗时停在两本之间（见 pdfPagesBackfill）
  useEffect(() => startLazily(() => import('@/services/pdfPagesBackfill'), m => m.startPdfPagesBackfill()), []);
  // 存量 PDF / EPUB / 转写稿补文字版（给助手读，.reading/texts/）：每个 wiki 根只全量补一次（见 bookTextService）
  useEffect(() => startLazily(() => import('@/services/bookTextService'), m => m.startBookTextBackfill()), []);
  // 存量 YouTube「文章」改成音视频资料：wiki 根读完后跑一次，改到了就重读书库（见 youtubeArticleRepair）
  useEffect(() => startLazily(() => import('@/services/youtubeArticleRepair'), m => m.startYouTubeArticleRepair(() => useBookStore.getState().loadBooks())), []);

  // 界面语言：启动语言已按本机缓存 / 系统语言同步定好（见 src/i18n），这里再对一次 settings 表里的显式选择。
  // 语言一变，下面整棵界面按 key 重挂（类似刷新）：memo 过的文案、非 hook 的时间格式化都换成新语言。
  // App 自己不重挂——导航栈、侧栏开合、上面这些只该跑一次的全局监听与初始化都留着。
  useEffect(() => { void syncUiLanguageFromDb(); }, []);
  const { t, i18n } = useTranslation('app');

  // 待办：跟着 wiki 根加载，主题阶段完成时把关联的待办自动打勾（见 useTodoAutoComplete）
  useTodoAutoComplete();

  // 四个内容迁移（页头去掉页面关系、概念页退役、内容总结迁成总结、学习计划装进计划文件夹）都在知识库服务里，
  // 按内容版本号在服务启动时跑，之后外部又按老结构写的也由服务盯着再迁（见 packages/core/src/service/migrations/）。
  // 「主题介绍.md」每行补上研究状态、缺行的主题补一行，每个 wiki 根一次（见 useTopicIntroUpgrade）
  useTopicIntroUpgrade();
  // 文件监听（只在新布局下开）：访达里挪 / 删 / 放进来的文件，app 跟着认挪动、导入、刷新（见 useWikiWatcher）
  useWikiWatcher();
  const lastRelMoves = useWikiStore(s => s.lastRelMoves);
  const rewriteStack = stack.rewrite;
  useEffect(() => {
    if (!lastRelMoves || lastRelMoves.root !== useWikiStore.getState().root) return;
    const moved = new Map(lastRelMoves.moves.map(({ from, to }) => [from, to]));
    rewriteStack(screen => {
      if (screen.page !== 'wiki' && screen.page !== 'outputDoc') return screen;
      const to = moved.get(screen.rel);
      if (!to) return screen;
      return isOutputRel(to, outputIndex()) ? { page: 'outputDoc', rel: to } : { ...screen, rel: to };
    });
  }, [lastRelMoves, rewriteStack]);

  // 自动更新：挂载 8 秒后静默查一次，有新版先出 toast（见 useUpdateCheck）。
  // 弹窗全 app 只此一份，设置里的手动检查也开它，状态走 useUpdateStore。
  useUpdateCheck();
  const update = useUpdateStore(s => s.update);
  const updateDialogOpen = useUpdateStore(s => s.dialogOpen);
  // 弹窗按需加载：第一次打开才挂（之后一直挂着，关闭动画和里面的状态照旧）
  const importMounted = useOpenedOnce(importOpen);
  const apiSettingsMounted = useOpenedOnce(apiSettingsOpen);
  const updateDialogMounted = useOpenedOnce(updateDialogOpen);
  const moduleLibraryMounted = useOpenedOnce(useModuleLibraryStore(s => s.editor !== null));
  // 首屏画完、空闲时把其余屏预取进来，第一次进主题页等不用等加载
  useEffect(() => { preloadScreens(); }, []);
  const setUpdateDialogOpen = useUpdateStore(s => s.setDialogOpen);
  const postponeUpdate = useUpdateStore(s => s.postpone);

  // 导航栏高亮：订阅的两个下级屏归订阅；停在阅读/wiki 详情时取栈里最近的那个 tab（从哪个 tab 进来的就亮哪个）
  const activeTab = useMemo<TabKey>(() => {
    const top = nav.stack[nav.stack.length - 1];
    if (top.page === 'feedItem') return 'feeds';
    for (let i = nav.stack.length - 1; i >= 0; i--) {
      const v = nav.stack[i];
      if (v.page === 'tab') return v.tab;
    }
    return 'home';
  }, [nav.stack]);

  // 离开当前屏前的守门：wiki / 输出页有未保存修改要确认一次。返回 false = 用户取消，调用方什么都别做。
  const confirmLeave = useCallback(async (): Promise<boolean> => {
    if ((view.page === 'wiki' || view.page === 'outputDoc')
      && useWikiStore.getState().dirty
      && !await confirmDialog(t('unsavedLeaveConfirm'))) return false;
    return true;
  }, [view.page, t]);

  // 所有「打开一份资料」的入口：归了主题的落到那个主题页的专注态（整屏阅读），开 / 切到它的原文标签；
  // 主题工作区接不住的（未归类、窄屏没有标签页）进原文阅读壳；音视频也落进主题标签（标签里就是播放器 + 文字稿）。
  // 落哪个主题：从某个主题页进来的就是那一个，否则取这本书所在的第一个主题。
  // 音视频未转写也照样能开：能播放，文字稿区和文档头给「提取文字」。
  // 已经停在那个主题页 / 阅读壳里 = 原地换参（replace，不入栈），返回仍回来时那一屏。
  // position = wiki 正文里点书角标带过来的原文位置，交给阅读器跳一次。
  const openBookFromSidebar = useCallback(async (bookId: string, from?: ReaderFrom, position?: string) => {
    const book = useBookStore.getState().books.find(b => b.id === bookId);
    if (!book) return;
    // 点了就算读过（未读红点消失）
    enterReading(bookId);
    const topic = !isWide() ? null
      : topicOf(from) ?? buildBookTopicIndex(useWikiIndexStore.getState().index).get(bookId)?.[0] ?? null;
    if (topic) {
      const same = view.page === 'wiki' && view.rel === topic;
      if (!same && !await confirmLeave()) return;
      const next = { page: 'wiki', rel: topic, openBook: { bookId, position, seq: ++openBookSeq } } as const;
      if (same || view.page === 'reader') nav.replace(next); else nav.push(next);
      // 「最近」里记这本书（主题页那一条 push / replace 已经记过）
      recordRecent(useWikiStore.getState().root, { kind: 'reader', key: bookId });
      return;
    }
    if (view.page !== 'reader' && !await confirmLeave()) return;
    const next = { page: 'reader', bookId, from, locate: position } as const;
    if (view.page === 'reader') nav.replace(next); else nav.push(next);
  }, [nav, view, confirmLeave]);

  // 不在页面树里的发起方（全局 toast 的「打开」）递来的打开请求：走同一个入口，处理完清掉
  const openBookRequest = useOpenBookRequestStore(s => s.request);
  useEffect(() => {
    if (!openBookRequest) return;
    useOpenBookRequestStore.getState().clear();
    void openBookFromSidebar(openBookRequest.bookId);
  }, [openBookRequest, openBookFromSidebar]);

  // 主题页处理完「打开这本书」就把它从这一屏抹掉（直接换栈顶，不再记一次「最近」）：
  // 否则返回再进来、或主题页重挂，同一本书又会被打开一次。
  const clearOpenBook = useCallback(() => {
    if (view.page !== 'wiki' || !view.openBook) return;
    stack.replace({ page: 'wiki', rel: view.rel });
  }, [stack, view]);

  // 阅读器跳完（或确定跳不了）就把 locate 从这一屏抹掉（replace，不入栈）：
  // 否则之后在阅读器里翻了页、或返回再进来，同一个位置还会再跳一次。
  // bookId 不变，阅读壳那棵子树不会重挂（key 跟随 bookId），只是 locate prop 变回空。
  const clearReaderLocate = useCallback(() => {
    if (view.page !== 'reader' || !view.locate) return;
    nav.replace({ page: 'reader', bookId: view.bookId, from: view.from });
  }, [nav, view]);

  // 订阅条目 → 阅读页（push，返回回条目列表）。停在条目上换条目算横跳。
  const openFeedItem = useCallback((itemId: string) => {
    const next = { page: 'feedItem', itemId } as const;
    if (view.page === 'feedItem') nav.replace(next); else nav.push(next);
  }, [nav, view.page]);

  // 条目阅读页的面包屑：跳到订阅那一层（reset 到订阅 tab）。点来源名顺带把订阅源筛选换成只看那个源
  // （范围装不下它就换到它所在的主题，见 inboxStore.focusFeed）；null = 回「全部」。
  const openInboxRoot = useCallback((feedId?: string | null) => {
    if (feedId === null) useInboxStore.getState().setScope({ kind: 'all' });
    else if (feedId !== undefined) useInboxStore.getState().focusFeed(feedId);
    nav.reset({ page: 'tab', tab: 'feeds' });
  }, [nav]);

  // 订阅面板里网址没找到订阅源：改当文章导入资料，导入面板停在「网址」页、填好地址
  const importUrlAsMaterial = useCallback((url: string) => {
    setImportTopic(null);
    setImportUrl(url);
    setImportOpen(true);
  }, []);

  // 一划即收：条目收录（落到未归类）后原地换成资料阅读器（replace，不留「刚才那条 feed 条目」这一层）。
  const openSavedFeedBook = useCallback((bookId: string) => {
    nav.replace({ page: 'reader', bookId });
  }, [nav]);

  // 旧输出编辑页改名后更新文件路径（replace，不入栈）——
  // 改名换的是同一篇的路径，不该在返回栈里多出一层「改名前的那一篇」。
  // 自动保存最多让改动在盘外待 800ms，离开不必确认（存失败才拦，见 selectTab 的 dirty）。
  const openOutputDoc = useCallback((rel: string) => {
    const next = { page: 'outputDoc', rel } as const;
    if (view.page === 'outputDoc') nav.replace(next); else nav.push(next);
  }, [nav, view.page]);

  // tab 页点 wiki 文件 → wiki 页；wiki 页之间换文件（关系图跳转）也压栈，
  // 这样返回回到跳转前那一页，而不是一路弹回问题主页。点向当前页的节点则原地不动。
  // 输出页也是索引里的一页（第五类），链接/关系图点到它要落到输出编辑页，所以在这儿按
  // rel 分发一次——调用方只管给 rel，不必知道那一页归哪一屏。
  // 正编辑着没保存就换文件：确认一次再丢（页面自己的返回按钮同款确认，见 WikiPage）。
  // 确认框走 confirmDialog（WKWebView 的 window.confirm 永远返回假，会把用户卡在页面里）。
  const openWikiPage = useCallback(async (rel: string) => {
    // 速递文件不当普通文档开：去订阅 › 每日速递开那一天
    const digestDate = digestDateOfRel(rel);
    if (digestDate) {
      openDigestDateTab(digestDate);
      return;
    }
    // 挂在主题下的页面（总结、摘录）：落到那个主题的工作区里开成标签（同速递的「说法不同」），
    // 不进旧版的单页（顶上一行路径、正文包在卡片里的那种）
    const index = useWikiIndexStore.getState().index;
    const doc = index.byRel.get(rel);
    const topicRel = doc && doc.type !== 'question' ? outputTopicRels(doc, index)[0] : undefined;
    if (topicRel) {
      useTopicTabRequestStore.getState().open(topicRel, rel);
      if (view.page === 'wiki' && view.rel === topicRel) return; // 已经在这个主题里：工作区自己接请求开标签
      if (!await confirmLeave()) return;
      nav.push({ page: 'wiki', rel: topicRel });
      return;
    }
    if (view.page === 'wiki' || view.page === 'outputDoc') {
      if (view.rel === rel) return;
      if (useWikiStore.getState().dirty && !await confirmDialog(t('unsavedLeaveConfirm'))) return;
    }
    // 输出页之间换文件与 wiki 页同款：压栈，返回能回到上一篇（改名才是 replace，见 openOutputDoc）
    nav.push(isOutputRel(rel, outputIndex()) ? { page: 'outputDoc', rel } : { page: 'wiki', rel });
  }, [nav, view, confirmLeave]);

  // 输出页的「浏览知识库」= 横跳（replace，不压栈）：只换当前这一屏。
  const selectTab = useCallback(async (tab: TabKey) => {
    if (await confirmLeave()) nav.replace({ page: 'tab', tab });
  }, [nav, confirmLeave]);

  // 侧栏一级项（工作台 / 订阅）与「主题」= 切根（reset）：清栈只留那个 tab。
  const resetToTab = useCallback(async (tab: TabKey) => {
    if (await confirmLeave()) nav.reset({ page: 'tab', tab });
  }, [nav, confirmLeave]);

  // 点侧栏一级项：侧栏先亮（pendingTab，点击事件里的更新，下一帧就画出来），换页放进 transition 在后台渲染。
  // 换页要同步建整页（订阅首批几十行、主题卡片墙），和高亮挤在一次提交里时，建页那段时间侧栏也不动，看着像点了没反应。
  // transition 可打断：连点几下只建最后那一页。取消离开（有未保存修改）就把高亮退回去。
  const [pendingTab, setPendingTab] = useState<TabKey | null>(null);
  const switchFromSidebar = useCallback(async (tab: TabKey, go: () => void, prepare?: () => void) => {
    setPendingTab(tab);
    if (!await confirmLeave()) {
      setPendingTab(null);
      return;
    }
    prepare?.();
    startTransition(() => {
      go();
      setPendingTab(null);
    });
  }, [confirmLeave]);

  // 侧栏子项与面包屑的「跳到那一层」：先回某个首页再压目标页，返回回到那个首页。
  // 资料列表的上一级是工作台首页（home），主题页的上一级是主题首页（questions）。
  // 目标就是当前这一页（点了正停着的固定主题）时不算离开，不必确认。
  const jumpFromHome = useCallback(async (base: 'home' | 'questions', target: AppView) => {
    const same = target.page === 'wiki' && view.page === 'wiki' && view.rel === target.rel;
    if (!same && !await confirmLeave()) return;
    nav.reset({ page: 'tab', tab: base });
    nav.push(target);
  }, [nav, view, confirmLeave]);


  // 侧栏「待整理」、概览的待整理提醒：进待整理列表（挂在概览下面）
  const openTriage = useCallback(async () => {
    await jumpFromHome('home', { page: 'triage' });
  }, [jumpFromHome]);

  // 侧栏「置顶主题」旁的「+」：回主题首页并请它开新建主题弹窗
  const newTopicFromSidebar = useCallback(async () => {
    if (!await confirmLeave()) return;
    nav.reset({ page: 'tab', tab: 'questions' });
    useTopicsHomeRequestStore.getState().requestNewTopic();
  }, [nav, confirmLeave]);

  // 点侧栏「订阅」= 回到订阅列表那一层：先把范围 / 视图摆好（分类 = 全部条目 + 筛到这个分类的源）。
  // 在 switchFromSidebar 里排在 transition 之前做：store 更新放进 transition 会被 React 退回同步渲染。
  const prepareFeedsFromSidebar = useCallback((scope: FeedScope, feedView?: FeedView) => {
    // 侧栏 = 回到列表那一层：从顶上一批开始，不恢复上回滚到的深处（恢复要同步建出那么多行，见 streamListMemory）
    resetStreamListMemory();
    const inbox = useInboxStore.getState();
    // 点分类 = 全部条目 + 订阅源筛选筛到这个分类的源（筛选里还能再勾别的）；空分类筛不出来，退回分类范围
    const folderFeedIds = scope.kind === 'folder' ? feedsInScope(inbox.feeds, inbox.folders, scope).map(feed => feed.id) : [];
    if (folderFeedIds.length > 0) {
      inbox.setScope({ kind: 'all' });
      inbox.setFeedView('stream', { feedIds: folderFeedIds });
    } else {
      inbox.setScope(scope);
      // 分类只有条目视图
      const next = scope.kind === 'folder' ? 'stream' : feedView;
      if (next && inbox.feedView !== next) inbox.setFeedView(next);
    }
    // 条目工作区开着原文标签时也切回列表（标签留着）
    showFeedList();
  }, []);

  // 出处角标 `[[feed:]]` 被点（速递正文、复制进主题总结的速递段落）：整页读这条原文，返回回来时那一屏
  const feedTabRequest = useFeedTabRequestStore(s => s.request);
  useEffect(() => {
    if (!feedTabRequest) return;
    useFeedTabRequestStore.getState().clear(feedTabRequest.seq);
    void (async () => {
      if (view.page !== 'feedItem' && !await confirmLeave()) return;
      openFeedItem(feedTabRequest.itemId);
    })();
  }, [feedTabRequest, view.page, confirmLeave, openFeedItem]);

  // 要开某一天的速递：回到概览，由概览的速递卡片换到那一天
  const digestRequest = useFeedTabRequestStore(s => s.digest);
  useEffect(() => {
    if (!digestRequest) return;
    if (view.page === 'tab' && view.tab === 'home') return;
    void (async () => {
      if (await confirmLeave()) nav.reset({ page: 'tab', tab: 'home' });
      else useFeedTabRequestStore.getState().clearDigest(digestRequest.seq);
    })();
  }, [digestRequest, view, nav, confirmLeave]);

  // 速递末尾「在条目里看这一天」：去订阅 › 全部条目，时间筛到这一天
  const showFeedDay = useCallback(async (date: string) => {
    if (!await confirmLeave()) return;
    const inbox = useInboxStore.getState();
    inbox.setScope({ kind: 'all' });
    const day = dateStart(date);
    inbox.setFeedView('stream', { time: { from: day, to: day } });
    showFeedList();
    nav.reset({ page: 'tab', tab: 'feeds' });
  }, [confirmLeave, nav]);

  // 阅读壳顶栏那枚返回钮、文档头的 ⤢、Esc 共用这一个动作。
  // 从主题页进来的（from 记着那一页）要落回那个主题：栈的上一层正是它就照常弹栈，
  // 否则（阅读壳里换过书、或这一层本来压在别处）原地换成那一页，免得返回掉回主题首页。
  const backFromReader = useCallback(() => {
    const topic = view.page === 'reader' ? topicOf(view.from) : null;
    const below = nav.stack[nav.stack.length - 2];
    if (topic && !(below?.page === 'wiki' && below.rel === topic)) nav.replace({ page: 'wiki', rel: topic });
    else nav.back();
  }, [nav, view]);
  const openImportForTopic = useCallback((rel: string, folderId: string | null) => {
    const root = useWikiStore.getState().root;
    if (!root) return;
    setImportTopic({ root, rel, folderId });
    setImportUrl(undefined);
    setImportOpen(true);
  }, []);

  const pagePanelRef = usePageEnterFade<HTMLElement>(pageKindOf(view));

  const changeSidebarOpen = useCallback((open: boolean) => {
    setSidebarOpen(open);
    try {
      localStorage.setItem(SIDEBAR_OPEN_KEY, String(open));
    } catch {
      // 写不进去（隐私模式、配额满）就只记这一程，不影响这次开合
    }
  }, []);
  const changeSidebarWidth = useCallback((width: number) => {
    setSidebarWidth(width);
    writeSidebarWidth(width);
  }, []);

  return (
    <>
      <BootSplash />
      <Fragment key={i18n.language}>
        <SidebarProvider
          open={sidebarOpen}
          onOpenChange={changeSidebarOpen}
          style={{ '--sidebar-width': `${sidebarWidth}px`, '--sidebar-width-icon': SIDEBAR_WIDTH_ICON } as CSSProperties}
          // overflow-hidden：换页进场时主区往下偏 6px（usePageEnterFade），不夹住的话整页多出 6px 高、窗口冒出竖滚动条，
          // 主区先被挤窄、动画收尾滚动条消失再弹宽，看着像整页往右一拉（2026-12-10 用户验收时发现）
          className="h-screen min-h-0 overflow-hidden bg-background"
        >
          <AppSidebar
            width={sidebarWidth}
            onWidthChange={changeSidebarWidth}
            // 点了一级项、新页还在后台建时，侧栏按要去的那一项亮（见 switchFromSidebar）
            activeTab={pendingTab ?? activeTab}
            topicsHomeActive={pendingTab ? pendingTab === 'questions' : view.page === 'tab' && view.tab === 'questions'}
            // 从待整理列表进的阅读壳也算停在待整理上
            triageActive={!pendingTab && (view.page === 'triage' || (view.page === 'reader' && view.from === 'triage'))}
            currentRel={pendingTab ? null : view.page === 'wiki' ? view.rel : view.page === 'reader' ? topicOf(view.from) : null}
            onOpenOverview={() => void switchFromSidebar('home', () => nav.reset({ page: 'tab', tab: 'home' }))}
            onOpenFeeds={() => void switchFromSidebar(
              'feeds',
              () => nav.reset({ page: 'tab', tab: 'feeds' }),
              () => prepareFeedsFromSidebar({ kind: 'all' }, 'stream'),
            )}
            onOpenTopicsHome={() => void switchFromSidebar('questions', () => nav.reset({ page: 'tab', tab: 'questions' }))}
            onOpenTopic={rel => void jumpFromHome('questions', { page: 'wiki', rel })}
            onOpenTriage={() => void openTriage()}
            onNewTopic={() => void newTopicFromSidebar()}
            onOpenSettings={() => setApiSettingsOpen(true)}
          />
          {/* 换了一种页时整块（含阅读页顶栏）淡入，见 usePageEnterFade */}
          <SidebarInset ref={pagePanelRef} className="min-w-0 min-h-0 overflow-hidden">
            {/* 阅读页的面包屑顶栏；其他页面各自管自己的头部。 */}
            {view.page === 'reader' && (
              <AppTopBar
                scene="reader"
                bookId={view.bookId}
                from={view.from}
                onBack={backFromReader}
                onOpenTopicsHome={() => void resetToTab('questions')}
                onOpenTopic={rel => void jumpFromHome('questions', { page: 'wiki', rel })}
                onOpenTriage={() => void openTriage()}
              />
            )}
            <div id="app-page-panel" className="flex-1 min-h-0 overflow-hidden">
              {/* 概览之外的屏都按需加载（见 app/lazyScreens）；空闲预取过，一般等不到这个空白 */}
              <Suspense fallback={null}>
              {view.page === 'tab' && view.tab === 'home' && (
                <WorkbenchHomePage
                  onOpenPage={rel => void openWikiPage(rel)}
                  onOpenBook={bookId => void openBookFromSidebar(bookId)}
                  onOpenTopic={rel => void jumpFromHome('home', { page: 'wiki', rel })}
                  onOpenTriage={() => void openTriage()}
                  onShowFeedDay={date => void showFeedDay(date)}
                />
              )}
              {view.page === 'tab' && view.tab === 'questions' && (
                <QuestionsPage
                  onOpenPage={rel => void openWikiPage(rel)}
                  onOpenBook={bookId => void openBookFromSidebar(bookId)}
                />
              )}
              {view.page === 'triage' && (
                <TriagePage onOpenBook={bookId => void openBookFromSidebar(bookId, 'triage')} />
              )}
              {/* 条目正文是订阅那一屏的下一级（筛选器在全局侧栏的订阅子树里）。 */}
              {((view.page === 'tab' && view.tab === 'feeds') || view.page === 'feedItem') && (
                <div className="flex h-full">
                  <InboxPage
                    view={view.page === 'feedItem' ? 'item' : 'list'}
                    itemId={view.page === 'feedItem' ? view.itemId : undefined}
                    onOpenItem={openFeedItem}
                    onImportUrl={importUrlAsMaterial}
                    onOpenInbox={openInboxRoot}
                    onOpenBook={bookId => void openBookFromSidebar(bookId)}
                    onOpenSavedBook={openSavedFeedBook}
                    onOpenPage={rel => void openWikiPage(rel)}
                  />
                </div>
              )}
              {/* 原文阅读壳（未归类 / 转写稿 / 窄屏）。key 跟随 bookId，换书整页重挂 */}
              {view.page === 'reader' && (
                <ReaderFocusPage
                  key={view.bookId}
                  bookId={view.bookId}
                  from={view.from}
                  locate={view.locate}
                  onLocated={clearReaderLocate}
                  onOpenTopic={rel => void jumpFromHome('questions', { page: 'wiki', rel })}
                  onOpenBook={bookId => void openBookFromSidebar(bookId)}
                  onDeleted={() => void resetToTab('questions')}
                  onBack={backFromReader}
                />
              )}
              {/* wiki 区域 · 批1：一页 markdown 的阅读/编辑。key 跟随 rel，换文件整页重挂 */}
              {view.page === 'wiki' && (
                <WikiPage
                  key={view.rel}
                  rel={view.rel}
                  onBack={nav.back}
                  onOpenTopicsRoot={() => nav.reset({ page: 'tab', tab: 'questions' })}
                  onOpenPage={rel => void openWikiPage(rel)}
                  onOpenBook={(id, opts) => void openBookFromSidebar(id, opts?.from, opts?.position)}
                  onRenamed={next => nav.replace({ page: 'wiki', rel: next })}
                  onImport={folderId => openImportForTopic(view.rel, folderId)}
                  importEvent={topicImports.find(item => item.root === wikiRoot && item.rel === view.rel)}
                  onImportConsumed={id => setTopicImports(items => items.filter(item => item.id !== id))}
                  openBookRequest={view.openBook}
                  onOpenBookHandled={clearOpenBook}
                />
              )}
              {/* 输出 tab · 批1：一篇输出文档的块编辑器。key 跟随 rel，换文档整页重挂 */}
              {view.page === 'outputDoc' && (
                <OutputDocPage
                  key={view.rel}
                  rel={view.rel}
                  onBack={nav.back}
                  onRenamed={openOutputDoc}
                  onOpenPage={rel => void openWikiPage(rel)}
                  onOpenBook={(id, opts) => void openBookFromSidebar(id, opts?.from, opts?.position)}
                  onBrowse={() => void selectTab('questions')}
                />
              )}
              </Suspense>
            </div>
          </SidebarInset>
        </SidebarProvider>
        <Suspense fallback={null}>
        {importMounted && <ImportModal
          open={importOpen}
          onOpenChange={setImportOpen}
          initialUrl={importUrl}
          topicRel={importTopic?.rel}
          // 主题即文件夹：从主题里导入的直接落进这个主题文件夹（老布局不落盘，导入后照旧写页头 book_ids）
          destDir={importTopic && isWikiLayoutV2(importTopic.root) ? importDestDir(importTopic.rel, importTopic.folderId) : undefined}
          onImported={ids => {
            if (importTopic) {
              const id = ++topicImportSeq.current;
              setTopicImports(items => [...items, { id, ...importTopic, ids }]);
            }
          }}
        />}
        {apiSettingsMounted && <ApiKeySettingsDialog open={apiSettingsOpen} onOpenChange={setApiSettingsOpen} />}
        {updateDialogMounted && <UpdateDialog
          open={updateDialogOpen}
          onOpenChange={setUpdateDialogOpen}
          update={update}
          onPostpone={postponeUpdate}
        />}
        </Suspense>
        {/* BYOK 首次引导：两把必填 Key 都没有时弹一次，「去设置」直接开上面那个弹窗 */}
        <OnboardingKeyDialog onOpenSettings={() => setApiSettingsOpen(true)} />
      </Fragment>
      {moduleLibraryMounted && <Suspense fallback={null}><ModuleLibraryDialog /></Suspense>}
      {/* dir 写死：不写的话 sonner 每次渲染都 getComputedStyle(documentElement)，大页面上会强制整页样式重算（实测一次 90ms） */}
      <Toaster dir="ltr" />
      {/* 老布局整理成主题即文件夹：征得同意才跑（见 useWikiLayoutMigration） */}
      <WikiLayoutMigrationPrompt />
      {/* 任何页面 ⌘F 页内查找 */}
      <FindInPage />
      {/* 内置助手：只在 Electron 版里有（主进程起助手子进程） */}
      {agentAvailable() && <Suspense fallback={null}><AgentWidget onOpenPage={openWikiPage} /></Suspense>}
      {/* Dev-only 分支角标：多 worktree 并行开发时区分当前窗口属于哪个分支；预览 app 里可点击切分支；生产构建不渲染 */}
      {import.meta.env.DEV && <BranchSwitcher />}
    </>
  );
}

export default App;

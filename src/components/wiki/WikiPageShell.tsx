/**
 * WikiPageShell — wiki 阅读态的外壳（浏览器式标签页 · 最多左右两栏）
 *
 * 宽屏是标签页工作区：一「栏」= 一张卡片，标签条是卡片顶盖、内容是卡片正文，两者共一圈圆角
 * 边框（照设计原型：rounded-xl + border + overflow-hidden）。第一个标签恒是当前这一页本身
 * （钉住、关不掉），后面是点链接、点关系图、从资料栏开出来的页面；一次只显示当前标签那一页。
 * 页面自己不再出栏头——标题在标签上，在本页打开 / 钉住 / 关闭在标签右键菜单上，同一件事只说一遍。
 * **已开的标签一律保持挂载**，非激活的用 hidden 藏起来——切标签不能丢编辑器的光标、undo 栈与
 * 滚动位置。
 *
 * 分屏最多两栏（panes.map），每栏一条自己的标签条；右栏（RailPanel）单栏是 400
 * 整块，分屏时缩成 240 文字栏。非主题页局部关系图钉在最右；主题页合并到左侧资料 / 关系面板。
 *
 * 主题页（给了 left）是主题工作区：停在首页时最上面是头部（head，只有「‹ 主题」），开着标签时头部不出、
 * 标签条（TabStrip topRow）顶上来当最上面一行：左「‹」回主题首页，右「地图」开关打开地图抽屉
 * （TopicMapDrawer，shadcn Drawer 从右侧滑出、盖在正文上，非模态）：
 * 上半是以焦点标签为中心的一层局部关系图，下半是 left 渲染的引用列表。标签区与正文都不套卡片，正文直接铺白；
 * 标签只显示名字（书名 / 页面标题），不带类型前缀与类型点；标签条没有「+」，新建入口在首页卡片右上方；
 * 主标签（主题概览）在这里不画出来（TabStrip 的 hideMain），停在首页时标签条整条不出（标签都还记着）、内容区就是主题首页：
 * 标题下面直接铺地图抽屉的内容（地图 + left 列表，见 TopicHome）。首页显示着的时候地图就在首页上，
 * 抽屉不出、「地图」按钮也不出（workspace.mapInline）——地图只有一个实例，同一时刻只挂一处；
 * 其余标签是 WikiDocCard；`book:<id>` 标签里 article / pdf / epub 直接读（嵌入阅读器，
 * 挂载上限与焦点口径见 originalTabs），转写稿与已删资料仍是原文卡片。主题没有正文（`page.noResearchNote`）
 * 主标签照旧在，目录不出（没有正文可提取）。总结标签与研究笔记右边并排可收起的目录，开合全工作区共用、记在本机。
 * 头部与抽屉拿到一份 TopicWorkspace（开关标签、地图开关、目录开关），新建总结这类动作由调用方做完再回调。
 * 进主题不自动开任何标签：没有恢复出来的标签就停在主题首页（2026-10-12 用户要求，原先会自动开最近一篇总结）。
 *
 * 主题即文件夹（给了 tree）：左边是文件树，主标签不藏——标签条最前面一个固定的「首页」（关不掉、拖不动），
 * 停在首页时标签条也照常显示，头部那行「‹ 主题」不再出（回主题列表走全局侧栏），只剩专注态用它。
 * 标签条换原型的白底圆角小块样式（TabStrip 的 pills）。
 * 文件树可以整块收起（不留窄栏）：树顶那一行右端的面板按钮、树右边那条缝（悬停出细线）、⌘\ 都能开合；
 * 收起后展开按钮停在标签条最左边，与原来同一行。开合全 app 共用一份、记在本机。样子与全局侧栏的收起一致（见 AppSidebar）。
 *
 * 专注态（整屏阅读）：原文标签文档头的 ⤢ 让这一个标签独占工作区——标签条藏起、另一栏藏起（不卸载、不关，
 * 退出后原样回来）、头部面包屑接「/ 书名 ⤢ Esc 退出」。
 * 阅读器不重挂，只是外壳换了：⤢ 再点、面包屑的 ⤢、Esc（阅读器的 Esc 链用完自己的东西之后）都退出。
 * 那个标签不再是它所在栏的当前标签（关掉了、地图里开了别的页）就自动退出。
 * 从工作区外面打开一本书（资料列表、书角标、首页最近……）由 App 落到书所在的主题，带一份 openBookRequest：
 * 开 / 切到那个原文标签（带位置就交给阅读器跳），普通态打开——专注要自己点 ⤢。
 *
 * 引用选取态（citeStore 的会话，斜杠「引用」挑好来源后开）：来源开在另一栏（单栏就在右边分一栏），
 * 那一栏内缘亮呼吸光环、栏底居中浮「引用到〈总结〉| 完成」。「完成」结束会话，右栏是这次会话分出来的
 * 就一并关掉、引用前就开着的保留；来源标签被关掉也结束会话。窄屏没有右栏，会话当场作废。
 *
 * 右栏元信息跟着「聚焦栏当前标签」走；地图始终以主页面为 home，小窗与大窗共享同一探索状态。
 *
 * 窄屏（<1024px）不启用标签页：退回今天的上下堆叠版面，节点点击照旧整页跳转。主题工作区例外，
 * 不分宽窄都开标签（usePageTabs 的 anyWidth）——窄屏点文档整页跳会落到旧版输出编辑页。
 *
 * 输出页也走这只外壳（header 给 null——标题与保存状态在它自己的顶栏里），
 * 正文位置换成输出编辑器；右栏使用同一地图，输出页额外提供引用上下文。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft, Map as MapIcon, PanelLeftOpen } from '@/components/ui/icons';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import { pageTypeOf, type WikiIndex, type WikiPage, type WikiPageType } from '@/services/wiki/wikiIndex';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useTopicTabRequestStore } from '@/stores/topicTabRequestStore';
import { useTopicMaterialsViewStore } from '@/stores/topicMaterialsViewStore';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { useCiteStore } from '@/stores/citeStore';
import { cn } from '@/lib/utils';
import { exclusiveTopicOutputs } from '@/services/topics/topicStats';
import { topicMembers } from '@/services/wiki/topicRegions';
import { TopicHome, TopicMapDrawer, type TopicHomeEmptyActions } from './TopicMapDrawer';
import { readTreeOpen, readTreeWidth, TREE_DEFAULT_WIDTH, TREE_MAX_WIDTH, TREE_MIN_WIDTH, writeTreeOpen, writeTreeWidth } from './topicTreeOpen';
import { usePanelResize } from '@/hooks/usePanelResize';
import { TopicDocumentLayout } from './TopicDocumentLayout';
import { ColumnFrame } from './ColumnFrame';
import { BookOriginalBody, bookIdOfTabRel, bookTabRel, DocCardFrame } from './DocCard';
import { BookOtherTopicsNote, ImageFileTab, PlainFileTab } from './FileMaterialTabs';
import { isMaterialsTabRel, MATERIALS_TAB_REL } from './materialsTab';
import { PeekColumn } from './PeekColumn';
import { PeekContext, type OpenBook, type OpenPeek, type PeekOpenOptions } from './peekContext';
import { RailPanel } from './RailPanel';
import { RelationGraph } from './RelationGraph';
import { domIndexToTabIndex, findByRel, findTab, focusedTab, mainPane, type PageTab, type PaneId } from './pageTabs';
import { topicTabsStorageKey } from './pageTabsStorage';
import { TabStrip, type TabLabel, type TabMark } from './TabStrip';
import type { TopicWorkspace } from './topicWorkspace';
import { usePageTabs, WIDE_QUERY } from './usePageTabs';
import { useTabDrag, type TabDropTarget } from './useTabDrag';
import { KnowledgeMap, knowledgeNeighborhood, type OutputMapContext } from './KnowledgeMap';
import { canReadInTab, EmbeddedBookReader } from './EmbeddedBookReader';
import { PhotoAlbumPage } from '@/pages/PhotoAlbumPage';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import type { Book } from '@/types/book';
import type { ReaderEmbedded } from '@/types/reader';
import { isFocusedTab, pickMountedOriginalTabs, touchRecentOriginals, visibleOriginalTabIds } from './originalTabs';
import { useRelationMap } from './useRelationMap';
import { WikiDocCard, type RenameOutput } from './WikiDocCard';

/** 主题首页上的地图比抽屉里高一些（抽屉 300） */
const HOME_MAP_HEIGHT = 340;

/** 主题工作区的目录开合：所有总结标签共用一份，记在本机，重开 app 还是上次的样子 */
const OUTLINE_OPEN_KEY = 'wiki.topicOutlineOpen';

/** 标签名前的类型小图标：主题里开着的页按类型取（问题页不会成标签，跟总结同一个方块） */
const TAB_MARK: Record<WikiPageType, TabMark> = {
  output: 'summary', question: 'summary', concept: 'concept', entity: 'entity', excerpt: 'excerpt',
};
function readOutlineOpen(): boolean {
  try { return localStorage.getItem(OUTLINE_OPEN_KEY) !== 'false'; } catch { return true; }
}
function writeOutlineOpen(open: boolean) {
  try { localStorage.setItem(OUTLINE_OPEN_KEY, String(open)); } catch { /* 存不下就只在这次会话里生效 */ }
}

function expandThemeScope(graph: ReturnType<typeof useRelationMap>['graph'], seedIds: Iterable<string>): Set<string> {
  const seeds = new Set(seedIds);
  const result = new Set(seeds);
  const allowed = new Set(['excerpt', 'concept', 'entity', 'book']);
  for (const edge of graph.edges) {
    if (seeds.has(edge.source)) {
      const node = graph.nodes.find(candidate => candidate.id === edge.target);
      if (node && allowed.has(node.type)) result.add(edge.target);
    }
    if (seeds.has(edge.target)) {
      const node = graph.nodes.find(candidate => candidate.id === edge.source);
      if (node && allowed.has(node.type)) result.add(edge.source);
    }
  }
  return result;
}

/** `book:<id>` 标签里的照片集：外壳与 EmbeddedBookReader 一致（原文标记、data-peek、焦点上报） */
function PhotoAlbumTab({ bookId, onFocusIn, focused, onToggleFocus, onOpenTopic, topicRel, onOpenBook, onOpenPage, tabElementFor }: {
  bookId: string;
  onFocusIn: () => void;
  focused: boolean;
  onToggleFocus: () => void;
  onOpenTopic: (rel: string) => void;
  topicRel?: string;
  onOpenBook: (bookId: string) => void;
  onOpenPage?: (rel: string) => void;
  tabElementFor?: (rel: string) => Element | null;
}) {
  const { t } = useTranslation('editor');
  const onToggleFocusRef = useRef(onToggleFocus);
  onToggleFocusRef.current = onToggleFocus;
  const onOpenTopicRef = useRef(onOpenTopic);
  onOpenTopicRef.current = onOpenTopic;
  const embedded = useMemo<ReaderEmbedded>(() => ({
    focused,
    onToggleFocus: () => onToggleFocusRef.current(),
    topicRel,
    onOpenTopic: (rel: string) => onOpenTopicRef.current(rel),
  }), [focused, topicRel]);
  return (
    <article
      aria-label={t('bookCitation.source')}
      data-peek={bookTabRel(bookId)}
      onMouseDownCapture={onFocusIn}
      onFocusCapture={onFocusIn}
      className="h-full min-h-0 overflow-hidden bg-background"
    >
      <PhotoAlbumPage bookId={bookId} embedded={embedded} onOpenBook={onOpenBook} onOpenPage={onOpenPage} tabElementFor={tabElementFor} />
    </article>
  );
}

/**
 * 音视频（transcript）标签：直接装音视频原文页（播放器 + 文字稿），不带文档头；「提取文字」在页面自己的文字稿一栏里。
 * 待跳位置是时间（`t:<ms>`，摘录书角标带过来的）：交给播放器跳过去，当场把 locate 抹掉；认不出的位置直接抹掉。
 */
function TranscriptTab({ book, onFocusIn, locate, onLocated }: {
  book: Book;
  onFocusIn: () => void;
  locate?: string;
  onLocated?: () => void;
}) {
  const { t } = useTranslation('editor');
  const [seekMs, setSeekMs] = useState<number | null>(null);
  useEffect(() => {
    if (!locate) return;
    const m = /^t:(\d+)/.exec(locate);
    if (m) setSeekMs(Number(m[1]));
    onLocated?.();
  }, [locate, onLocated]);
  return (
    <article
      aria-label={t('bookCitation.source')}
      data-peek={bookTabRel(book.id)}
      onMouseDownCapture={onFocusIn}
      onFocusCapture={onFocusIn}
      className="h-full min-h-0 overflow-hidden bg-background"
    >
      <TranscriptReaderPage bookId={book.id} initialSeekMs={seekMs} />
    </article>
  );
}

/**
 * `book:<id>` 标签：照片集装照片集页面；音视频装音视频原文页；article / pdf / epub 在标签里直接读（嵌入阅读器）；
 * 已不在资料库的书仍是原文卡片（资料信息条 +「整屏阅读」+ 摘要）
 */
function BookTabCard({ bookId, active, onFocusIn, onRead, onOpenOtherBook, onOpenPage, tabElementFor, focused, onToggleFocus, onOpenTopic, topicRel, locate, onLocated }: {
  bookId: string;
  /** 聚焦栏的当前标签就是它 */
  active: boolean;
  onFocusIn: () => void;
  /** 已删资料的原文卡片上的「整屏阅读」：交给 App 去阅读壳 */
  onRead: () => void;
  /** 照片集里的视频卡片：在工作区开那条音视频原文；图片左右键翻页用预览标签 */
  onOpenOtherBook: (bookId: string, opts?: { preview?: boolean }) => void;
  /** 照片集放进总结页后：在工作区开那篇总结页；tabElementFor 给飞入动效找落点标签 */
  onOpenPage?: (rel: string) => void;
  tabElementFor?: (rel: string) => Element | null;
  /** 正处于专注态 */
  focused: boolean;
  /** 文档头的 ⤢ */
  onToggleFocus: () => void;
  /** 文档头里的所在主题 chip */
  onOpenTopic: (rel: string) => void;
  /** 主题工作区的主题 rel（文档头的「放进「主题」」）；其余页面不给 */
  topicRel?: string;
  /** 待跳转位置（摘录页的「原文位置」）：读得了的格式才有阅读器接得住 */
  locate?: string;
  onLocated?: () => void;
}) {
  const { t } = useTranslation('page');
  const book = useBookStore(s => s.books.find(item => item.id === bookId));
  // 在工作区里打开过就算读过，左栏的未读点消掉：所有格式都走这一处（音视频、照片集、只剩原文卡片的都算），
  // 不靠各个阅读器自己记——音视频页就漏过。书库还没读到这本时等它到了再记
  const loaded = !!book;
  useEffect(() => { if (loaded) useBookStore.getState().markOpened(bookId); }, [bookId, loaded]);
  // 同一文件夹里的图片，左右键翻。放进回调里才算，翻的时候才用得到
  const stepImage = useCallback((delta: -1 | 1) => {
    const current = useBookStore.getState().books.find(item => item.id === bookId);
    if (!current?.relPath) return;
    const dir = current.relPath.slice(0, current.relPath.lastIndexOf('/'));
    const siblings = useBookStore.getState().books
      .filter(item => item.format === 'image' && item.relPath?.slice(0, item.relPath.lastIndexOf('/')) === dir)
      .sort((a, b) => a.title.localeCompare(b.title, 'zh', { numeric: true }));
    const next = siblings[siblings.findIndex(item => item.id === bookId) + delta];
    if (next) onOpenOtherBook(next.id, { preview: true });
  }, [bookId, onOpenOtherBook]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <BookOtherTopicsNote bookId={bookId} topicRel={topicRel} onOpenTopic={onOpenTopic} />
      <div className="min-h-0 flex-1">
        {book?.format === 'image' ? (
          <ImageFileTab book={book} active={active} onFocusIn={onFocusIn} onStep={stepImage} />
        ) : book?.format === 'file' ? (
          <PlainFileTab book={book} onFocusIn={onFocusIn} />
        ) : book?.format === 'photos' ? (
          <PhotoAlbumTab
            bookId={bookId}
            onFocusIn={onFocusIn}
            focused={focused}
            onToggleFocus={onToggleFocus}
            onOpenTopic={onOpenTopic}
            topicRel={topicRel}
            onOpenBook={onOpenOtherBook}
            onOpenPage={onOpenPage}
            tabElementFor={tabElementFor}
          />
        ) : book?.format === 'transcript' ? (
          <TranscriptTab
            book={book}
            onFocusIn={onFocusIn}
            locate={locate}
            onLocated={onLocated}
          />
        ) : book && canReadInTab(book.format) ? (
          <EmbeddedBookReader
            bookId={bookId}
            active={active}
            onFocusIn={onFocusIn}
            focused={focused}
            onToggleFocus={onToggleFocus}
            onOpenTopic={onOpenTopic}
            topicRel={topicRel}
            locate={locate}
            onLocated={onLocated}
          />
        ) : (
          <DocCardFrame label={t('shell.source')} dataPeek={bookTabRel(bookId)} onFocusIn={onFocusIn}>
            {book
              ? <BookOriginalBody book={book} onRead={onRead} />
              : <div className="text-xs text-muted-foreground">{t('shell.sourceGone')}</div>}
          </DocCardFrame>
        )}
      </div>
    </div>
  );
}

/**
 * 引用选取态的外观（照原型 Glow 做法 A + CiteFlow 的胶囊）：来源那一栏内缘一圈呼吸的品牌蓝内阴影，
 * 不挡鼠标；栏底居中浮「引用到〈总结〉| 完成」。没有顶部提示条。
 */
function CiteSelectingChrome({ title, onFinish }: { title: string; onFinish: () => void }) {
  const { t } = useTranslation('page');
  return (
    <>
      <div aria-hidden="true" data-cite-glow="" className="cite-glow pointer-events-none absolute inset-0 z-20" />
      <div
        role="status"
        className="absolute bottom-3 left-1/2 z-30 flex h-8 max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-border bg-background px-3 shadow-md"
      >
        <span className="min-w-0 truncate text-xs text-muted-foreground" title={title}>
          {t('shell.citeTo')} <span className="font-semibold text-foreground">{t('shell.citeTarget', { title: truncateTitle(title, 12) })}</span>
        </span>
        <span aria-hidden="true" className="h-3 w-px shrink-0 bg-border" />
        <button type="button" onClick={onFinish} className="shrink-0 text-xs font-semibold text-primary hover:underline">{t('shell.done')}</button>
      </div>
    </>
  );
}

/** App 递来的「打开这本书」：开 / 切到原文标签、带位置就跳，并进专注态。seq 区分同一本书的两次请求 */
export interface OpenBookRequest {
  bookId: string;
  position?: string;
  seq: number;
}

export function WikiPageShell({ page, title, header, body, aside, head, left, outputMap, index, names, onOpenPage, onOpenBook, beforeOpenMap, onRenameOutput, openBookRequest, onOpenBookHandled, materialsTab, tree, homeEmptyActions }: {
  page: WikiPage;
  /** 页面标题：进主题标签那一格（栏头撤了之后，标题只在标签上） */
  title: string;
  /** 完整页头（含 h1）：标签页与窄屏都整块渲染在正文上方 */
  header: ReactNode;
  /**
   * 正文那一列（审查条、冲突条、正文本身）。给的是渲染函数不是节点：正文里的 wiki 链接
   * 宽屏要开预览栏、窄屏要整页跳转，处理器只有外壳知道。
   */
  body: (onOpenPage: OpenPeek) => ReactNode;
  /** 右栏里地图之外的内容（主题工作区不用：抽屉里只有地图与引用列表） */
  aside?: ReactNode;
  /** 主题工作区头部：横跨整宽 */
  head?: (workspace: TopicWorkspace) => ReactNode;
  /**
   * 给了就是主题工作区：地图抽屉里关系图下方的列表（名字是左栏时代留下的）；回调沿用外壳的预览/跳转口径
   */
  left?: (onOpenPage: OpenPeek, focusedRel: string | null, workspace: TopicWorkspace) => ReactNode;
  /** 输出文档的引用状态与插入动作，其余地图交互与普通页面共用。 */
  outputMap?: OutputMapContext;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 正式跳转：只读栏的「在本页打开」与窄屏下的节点点击走它 */
  onOpenPage: (rel: string) => void;
  onOpenBook: OpenBook;
  beforeOpenMap?: () => Promise<void>;
  /** 主题工作区：文档标签的标题框提交改名（编排在调用方） */
  onRenameOutput?: RenameOutput;
  /** 主题工作区：从外面打开一本书（见 OpenBookRequest）；处理完调 onOpenBookHandled 让 App 抹掉 */
  openBookRequest?: OpenBookRequest;
  onOpenBookHandled?: () => void;
  /**
   * 主题即文件夹：主题工作区左边的文件树（TopicFileTree）。给了就换成「灰底 + 主题白纸」的外形：
   * 树在白纸里的浅灰托盘上，标签与正文在它右边；树顶上的主题名就是回首页的入口，标签条不再出「‹」。
   */
  tree?: (workspace: TopicWorkspace) => ReactNode;
  /** 主题工作区：「资料」标签（哨兵 rel MATERIALS_TAB_REL）里的本主题资料表格；不给就开不出这个标签 */
  materialsTab?: (workspace: TopicWorkspace) => ReactNode;
  /** 主题工作区：主题还空着时首页引导上的「新建总结」「导入文件」；不给就照旧写「还没有内容」 */
  homeEmptyActions?: (workspace: TopicWorkspace) => TopicHomeEmptyActions | undefined;
}) {
  const { t } = useTranslation('page');
  const { t: tMaterials } = useTranslation('materials');
  // 恢复存下来的标签时拿它筛：删掉/改名的页面不该被恢复出来；原文标签与「资料」标签的哨兵 rel 照认
  const pageExists = useCallback((rel: string) => bookIdOfTabRel(rel) !== null || isMaterialsTabRel(rel) || index.byRel.has(rel), [index]);
  const tabs = usePageTabs(page.rel, { storageKey: topicTabsStorageKey(page.rel), pageExists, anyWidth: !!left });
  const { state, dispatch } = tabs;
  // 照片飞入动效在开标签之后才找落点：读最新的标签状态
  const tabsStateRef = useRef(state);
  tabsStateRef.current = state;
  const tabElementFor = useCallback((rel: string) => {
    const found = findByRel(tabsStateRef.current, rel);
    return found ? document.querySelector(`[data-tab-id="${found.tab.id}"]`) : null;
  }, []);
  const stateRef = useRef(state);
  stateRef.current = state;
  // 应用把页面挪了路径（内容总结迁成总结）：开着的标签与标签历史里的旧 rel 换成新的，免得指着已删掉的旧页
  const lastRelMoves = useWikiStore(s => s.lastRelMoves);
  const tabsOn = tabs.enabled;
  useEffect(() => {
    if (!lastRelMoves || !tabsOn) return;
    for (const { from, to } of lastRelMoves.moves) dispatch({ type: 'renameRel', from, to });
  }, [lastRelMoves, tabsOn, dispatch]);
  // 主题工作区（给了 left）不画主标签：标签条只放用户开的文档与原文，概览卡在没开标签时自己占着内容区
  // 有文件树时也不画：首页的入口是树顶上的主题名（workspace.homeActive 时那一行高亮）
  const hideMain = !!left;
  const { enabled: tabsEnabled, restored: tabsRestored, openPeek: openTab } = tabs;
  // 别处要「进这个主题并开那一篇」（速递里的「说法不同」）：标签恢复完再开，免得被恢复盖掉
  const tabRequest = useTopicTabRequestStore(s => s.request);
  useEffect(() => {
    if (!tabRequest || tabRequest.topicRel !== page.rel || !tabsEnabled || !tabsRestored) return;
    useTopicTabRequestStore.getState().clear();
    if (index.byRel.has(tabRequest.rel)) openTab(tabRequest.rel);
  }, [tabRequest, page.rel, tabsEnabled, tabsRestored, index, openTab]);
  const books = useBookStore(s => s.books);
  const documentScrollRef = useRef<HTMLDivElement | null>(null);
  // 地图上标「已开着」的节点：主题页本身不算，它永远在
  const openRels = new Set(state.panes.flatMap(pane => pane.tabs.filter(tab => !tab.main).map(tab => tab.rel)));
  const focused = focusedTab(state);
  const focusedRel = focused && !focused.main ? focused.rel : null;
  // 聚焦栏当前那一页；标签刚被关掉或页面悬空就退回主页
  const focusedPage = (focusedRel ? index.byRel.get(focusedRel) : null) ?? page;
  // 原文标签按「最近激活」保活（口径见 originalTabs）：正在显示的提到最前，挂不挂阅读器按它挑
  const visibleOriginals = visibleOriginalTabIds(state.panes, state.focusedPane).join('\n');
  const [recentOriginals, setRecentOriginals] = useState<string[]>([]);
  useEffect(() => {
    if (!visibleOriginals) return;
    setRecentOriginals(recent => touchRecentOriginals(recent, visibleOriginals.split('\n')));
  }, [visibleOriginals]);
  // 专注态：记的是原文标签的 rel，它得是所在栏的当前标签才算数（关掉了 / 栏里换了别的页就自动退出）
  const [focusRel, setFocusRel] = useState<string | null>(null);
  const focusPane = focusRel && tabsEnabled
    ? state.panes.find(pane => pane.tabs.find(tab => tab.id === pane.activeId)?.rel === focusRel)
    : undefined;
  const focusing = !!focusPane;
  useEffect(() => {
    if (focusRel && !focusing) setFocusRel(null);
  }, [focusRel, focusing]);
  const exitFocus = useCallback(() => setFocusRel(null), []);
  /** 文档头的 ⤢：进专注时顺手让这一栏获得焦点（Esc 与键盘翻页都认聚焦栏） */
  const toggleFocus = (paneId: PaneId, rel: string) => {
    if (focusing) { setFocusRel(null); return; }
    dispatch({ type: 'focusPane', pane: paneId });
    setFocusRel(rel);
  };
  // App 递来的「打开这本书」：等标签恢复完再开，否则恢复回填会把它挤掉
  const handledRequest = useRef<number | null>(null);
  const onOpenBookHandledRef = useRef(onOpenBookHandled);
  onOpenBookHandledRef.current = onOpenBookHandled;
  useEffect(() => {
    if (!openBookRequest || !tabsEnabled || !tabsRestored || handledRequest.current === openBookRequest.seq) return;
    handledRequest.current = openBookRequest.seq;
    const rel = bookTabRel(openBookRequest.bookId);
    openTab(rel, openBookRequest.position ? { position: openBookRequest.position } : undefined);
    onOpenBookHandledRef.current?.();
  }, [openBookRequest, tabsEnabled, tabsRestored, openTab]);

  // 引用选取态：会话一开就把来源开在另一栏；结束时把这次分出来的栏收掉
  const citeSession = useCiteStore(s => s.session);
  const finishCite = useCiteStore(s => s.finish);
  const citeOpened = useRef<{ id: number; openedPane: boolean } | null>(null);
  useEffect(() => {
    if (!citeSession) {
      const opened = citeOpened.current;
      citeOpened.current = null;
      if (!opened?.openedPane) return;
      const current = stateRef.current;
      const extra = current.panes.length > 1 ? current.panes.find(pane => !pane.tabs.some(tab => tab.main)) : undefined;
      if (extra) dispatch({ type: 'closePane', pane: extra.id });
      return;
    }
    if (citeOpened.current?.id === citeSession.id) return;
    if (!tabsEnabled) {
      toast(t('shell.tooNarrowToCite'));
      finishCite();
      return;
    }
    const current = stateRef.current;
    const from = current.panes.find(pane => pane.tabs.some(tab => tab.rel === citeSession.targetRel))?.id ?? current.focusedPane;
    citeOpened.current = { id: citeSession.id, openedPane: current.panes.length === 1 };
    setFocusRel(null);
    dispatch({ type: 'openBeside', rel: citeSession.sourceRel, from });
  }, [citeSession, tabsEnabled, dispatch, finishCite]);
  // 来源标签被关掉了：会话跟着结束（光环与胶囊没了着落）。会话刚开那一拍来源还没开出来，
  // 得先见它开着过一次才算数
  const citeSourceOpen = !!citeSession && state.panes.some(pane => pane.tabs.some(tab => tab.rel === citeSession.sourceRel));
  const citeSourceSeen = useRef<number | null>(null);
  useEffect(() => {
    if (!citeSession) return;
    if (citeSourceOpen) citeSourceSeen.current = citeSession.id;
    else if (citeSourceSeen.current === citeSession.id) finishCite();
  }, [citeSession, citeSourceOpen, finishCite]);
  // 离开这一页（换主题、整页跳走）：会话作废
  useEffect(() => () => { if (useCiteStore.getState().session) useCiteStore.getState().finish(); }, []);

  // 主题标签那一栏：分屏后它可能站到右边，栏 id 不带方位，只能现问
  const mainPaneId = mainPane(state).id;
  // 主题标签恒是钉住的：正文里点链接一律开新标签，主题页永远不被换掉
  const openInNewTab = useCallback<OpenPeek>((rel, opts) => {
    if (opts?.beside && window.matchMedia(WIDE_QUERY).matches) {
      dispatch({ type: 'openBeside', rel, from: mainPaneId, position: opts.position });
      return;
    }
    const mainId = mainPane(stateRef.current).tabs.find(tab => tab.main)?.id;
    dispatch({ type: 'open', rel, readOnly: opts?.readOnly, blockId: opts?.blockId, position: opts?.position, background: opts?.background, pane: mainPaneId, after: mainId });
  }, [dispatch, mainPaneId]);
  // 松手才动状态：落在标签条上是排序/移栏，落在内容区左右缘是分屏
  const onTabDrop = useCallback((tabId: string, target: TabDropTarget) => {
    if (target.kind === 'edge') {
      dispatch({ type: 'split', tabId, side: target.side });
      return;
    }
    // 主题页把主标签藏了，DOM 里数出来的落点少一格，补回来再交给状态机
    const pane = stateRef.current.panes.find(item => item.id === target.paneId);
    const index = pane ? domIndexToTabIndex(pane, target.index, hideMain) : target.index;
    dispatch({ type: 'moveToPane', tabId, pane: target.paneId, index });
  }, [dispatch, hideMain]);
  const { drag, startDrag } = useTabDrag(onTabDrop);
  const map = useRelationMap(index);
  const mapScope = useMemo(() => {
    if (page.type !== 'question') return undefined;
    const scope = new Set<string>([`page:${page.rel}`]);
    const linkedNames = [
      ...page.outLinks,
      ...exclusiveTopicOutputs(index, page.rel).map(owned => owned.rel),
      ...(index.backlinks.get(page.rel) ?? []),
    ];
    for (const name of linkedNames) {
      const linked = index.byRel.get(name) ?? resolveName(names, name, page.type, page.rel);
      if (linked) scope.add(`page:${linked.rel}`);
    }
    for (const bookId of page.bookIds ?? []) scope.add(`book:${bookId}`);
    // Extend the explicit theme links by one graph edge to include their concepts/entities.
    return expandThemeScope(map.graph, scope);
  }, [index, map.graph.edges, names, page]);
  const [expanded, setExpanded] = useState(false);
  const [mapContainer, setMapContainer] = useState<HTMLDivElement | null>(null);
  const [homeRequest, setHomeRequest] = useState(0);
  const [revealGraph, setRevealGraph] = useState(0);
  const [mapOpen, setMapOpen] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(readOutlineOpen);
  const toggleOutline = () => {
    writeOutlineOpen(!outlineOpen);
    setOutlineOpen(!outlineOpen);
  };
  // 换到别的主题时按那个主题自己的记录重读（渲染时就对齐，不闪一帧）
  const [tree$, setTree$] = useState(() => ({ rel: page.rel, open: readTreeOpen(page.rel) }));
  if (tree$.rel !== page.rel) setTree$({ rel: page.rel, open: readTreeOpen(page.rel) });
  const treeOpen = tree$.rel === page.rel ? tree$.open : readTreeOpen(page.rel);
  const toggleTree = useCallback(() => {
    setTree$(prev => {
      writeTreeOpen(prev.rel, !prev.open);
      return { ...prev, open: !prev.open };
    });
  }, []);
  const setTreeOpen = useCallback((open: boolean) => {
    setTree$(prev => {
      if (prev.open === open) return prev;
      writeTreeOpen(prev.rel, open);
      return { ...prev, open };
    });
  }, []);
  const treeSeamPaper = useRef<HTMLDivElement | null>(null);
  // 树宽：右边那条缝能拖（220–400），过窄吸附收起；所有主题共用一个宽度
  const [treeWidth, setTreeWidth] = useState(readTreeWidth);
  const treeSeam = usePanelResize({
    open: treeOpen,
    width: treeWidth,
    min: TREE_MIN_WIDTH,
    // 白纸里给内容区至少留 380
    max: () => Math.min(TREE_MAX_WIDTH, (treeSeamPaper.current?.clientWidth ?? Infinity) - 380),
    defaultWidth: TREE_DEFAULT_WIDTH,
    collapsedWidth: 0,
    onOpenChange: setTreeOpen,
    onWidthChange: width => { setTreeWidth(width); writeTreeWidth(width); },
    target: handle => treeSeamPaper.current?.querySelector<HTMLElement>('[data-topic-tree]') ?? handle.parentElement,
    apply: (el, px) => el.style.setProperty('--tree-w', `${px}px`),
  });
  // ⌘\ / Ctrl+\ 开合文件树（全局侧栏是 ⌘B）
  useEffect(() => {
    if (!tree) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key === '\\') {
        event.preventDefault();
        toggleTree();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tree, toggleTree]);
  // 研究笔记（主标签）有正文才出目录；没正文的主题主标签是概览卡
  const mainOutline = page.noResearchNote ? null : { open: outlineOpen, onToggle: toggleOutline };
  const mapRequest = useRef(0);
  const pendingCite = useRef<(() => void) | null>(null);
  useEffect(() => {
    setExpanded(false);
    setRevealGraph(0);
    setMapOpen(false);
    pendingCite.current = null;
    return () => { mapRequest.current++; pendingCite.current = null; };
  }, [map.root, page.rel]);
  useEffect(() => {
    if (expanded || !pendingCite.current) return;
    const cite = pendingCite.current;
    pendingCite.current = null;
    cite();
  }, [expanded]);
  const citeFromMap = (target: WikiPage) => {
    if (!outputMap) return;
    if (expanded) {
      pendingCite.current = () => outputMap.onCite(target);
      setExpanded(false);
    } else outputMap.onCite(target);
  };
  const openMap = async () => {
    const request = ++mapRequest.current;
    try {
      await beforeOpenMap?.();
      if (request === mapRequest.current) setExpanded(true);
    } catch {
      toast.error(t('shell.saveFailedBeforeMap'));
    }
  };
  const openMapPage = (rel: string) => {
    setExpanded(false);
    if (!left) setRevealGraph(value => value + 1);
    // 开的正是主页面时 openPeek 会切回主题标签，不会重复开一个
    if (tabs.enabled) tabs.openPeek(rel);
    else onOpenPage(rel);
  };
  /** 地图里点原文：宽屏在工作区开 / 切到原文标签（放大的全库图收回、抽屉留着），窄屏照旧整屏阅读 */
  const openMapBook = (bookId: string) => {
    setExpanded(false);
    if (tabs.enabled) tabs.openPeek(bookTabRel(bookId));
    else onOpenBook(bookId);
  };
  /**
   * 正文里点书链接：带位置的（摘录页的「原文位置」、正文里的书角标）在工作区里开 / 切到原文标签
   * 并把位置交给阅读器，不带位置的照旧整屏阅读。窄屏没有标签页，连位置一起交给整屏阅读器去跳。
   */
  const openBook: OpenBook = (bookId, opts) => {
    // 主题工作区、窗口放得下两栏：引用的资料开在右栏，正在写的页面不动，一边写一边对照
    if (tabs.enabled && tree && window.matchMedia(WIDE_QUERY).matches) {
      dispatch({ type: 'openBeside', rel: bookTabRel(bookId), from: stateRef.current.focusedPane, position: opts?.position });
    } else if (opts?.position && tabs.enabled) tabs.openPeek(bookTabRel(bookId), { position: opts.position });
    else onOpenBook(bookId, opts);
  };

  /** 整页跳转：原文标签的哨兵 rel 不是 wiki 页，改开阅读器；「资料」标签只活在工作区里，没有整页可跳 */
  const navigate = (rel: string) => {
    if (isMaterialsTabRel(rel)) return;
    const bookId = bookIdOfTabRel(rel);
    if (bookId) onOpenBook(bookId);
    else onOpenPage(rel);
  };
  /**
   * 地图中心：主题工作区跟着焦点标签走（总结等 wiki 页 / 原文标签的书 / 停在概览就是主题自己），
   * 图里还没有这个节点（比如刚建、索引没跟上）就退回主题；「资料」标签也落回主题；其余页面恒是本页
   */
  // 主题首页正显示着（窄屏没有标签，恒是首页；宽屏是主栏停在主标签上）。存量主题还有研究笔记正文的，首页仍是正文、地图照旧走抽屉
  const homeInline = !!left && !!page.noResearchNote;
  const homePane = mainPane(state);
  const homeVisible = homeInline && (!tabs.enabled || !!homePane.tabs.find(tab => tab.id === homePane.activeId)?.main);
  // 图片不上地图，但主题里只有图片时也不算空主题
  const homeHasMembers = useMemo(() => !!topicMembers(map.graph).get(`page:${page.rel}`)?.size || !!page.bookIds?.length, [map.graph, page.rel, page.bookIds]);
  const homeEmpty = homeVisible && !!map.root && !homeHasMembers;
  const focusCenter = !left || !focusedRel || isMaterialsTabRel(focusedRel) ? null : bookIdOfTabRel(focusedRel) ? `book:${bookIdOfTabRel(focusedRel)}` : `page:${focusedRel}`;
  const centerId = focusCenter && map.graph.nodes.some(node => node.id === focusCenter) ? focusCenter : `page:${page.rel}`;
  // 抽屉里画整张图，中心与它的一层邻居之外淡成背景；放大成全屏就是整库、不再强调
  const drawerScope = useMemo(() => (left ? knowledgeNeighborhood(map.graph, centerId) : undefined), [left, map.graph, centerId]);
  const shownScope = left ? undefined : mapScope;
  const shownEmphasis = left && !expanded ? drawerScope : undefined;
  // 主题工作区的地图只在首页铺着、抽屉开着（或全屏中）时挂载；首页显示着时抽屉让位
  const drawerShown = !!left && mapOpen && !homeVisible;
  const mapMounted = !left || drawerShown || expanded || (homeVisible && !homeEmpty);
  const mapLayer = map.root && mapMounted ? (
    <KnowledgeMap
      key={`${map.root}:${page.rel}:${left ? centerId : ''}`}
      {...map}
      root={map.root}
      centerId={centerId}
      bare={!!left}
      height={homeVisible ? HOME_MAP_HEIGHT : undefined}
      openRels={openRels}
      embedded={!expanded}
      container={mapContainer}
      homeRequest={homeRequest}
      output={outputMap ? { ...outputMap, onCite: citeFromMap } : undefined}
      scope={shownScope}
      emphasis={shownEmphasis}
      onExpand={() => void openMap()}
      onClose={() => setExpanded(false)}
      onOpenPage={openMapPage}
      onOpenBook={openMapBook}
    />
  ) : null;

  // 资料栏开页面：宽屏在聚焦栏开标签，窄屏整页跳转（原文走阅读器）
  const openFromRail: OpenPeek = (rel, opts) => {
    if (tabs.enabled) tabs.openPeek(rel, opts);
    else navigate(rel);
  };
  const workspace: TopicWorkspace = {
    openPeek: openFromRail,
    openBeside: rel => {
      if (window.matchMedia(WIDE_QUERY).matches) dispatch({ type: 'openBeside', rel, from: stateRef.current.focusedPane });
      else openFromRail(rel);
    },
    openNote: () => {
      const pane = mainPane(stateRef.current);
      const main = pane.tabs.find(tab => tab.main);
      if (main) dispatch({ type: 'activate', pane: pane.id, tabId: main.id });
    },
    closeTabs: match => {
      for (const pane of stateRef.current.panes) {
        for (const tab of pane.tabs) if (!tab.main && match(tab.rel)) dispatch({ type: 'close', tabId: tab.id });
      }
    },
    closeRel: rel => {
      if (tabs.enabled) dispatch({ type: 'closeRel', rel });
    },
    renameRel: (from, to) => {
      if (tabs.enabled) dispatch({ type: 'renameRel', from, to });
    },
    activeRel: focusedRel,
    homeActive: !!homePane.tabs.find(tab => tab.id === homePane.activeId)?.main,
    mapOpen,
    toggleMap: () => setMapOpen(value => !value),
    mapInline: homeVisible,
    outlineOpen,
    toggleOutline,
    treeOpen,
    toggleTree,
    mapGraph: map.graph,
    focus: focusPane && focusRel ? {
      title: books.find(item => item.id === bookIdOfTabRel(focusRel))?.title ?? t('shell.source'),
      onExit: exitFocus,
    } : null,
    // 先写筛选再开 / 切到「资料」标签：已开着就只换筛选（openPeek 对已开的 rel 只切过去）
    openMaterials: materialsTab ? category => {
      const view = useTopicMaterialsViewStore.getState();
      view.setFilter(page.rel, category);
      view.setQuery(page.rel, '');
      openFromRail(MATERIALS_TAB_REL);
    } : undefined,
  };

  // vaul 的抽屉是 portal 到 body 的浮层，放在哪一层渲染都一样；关着时不挂（里面的地图随之卸载）
  const drawer = left && drawerShown ? (
    <TopicMapDrawer
      open
      onClose={() => setMapOpen(false)}
      onExpand={() => void openMap()}
      graph={<RelationGraph onContainer={setMapContainer} />}
    >
      {left(openFromRail, focusedRel, workspace)}
    </TopicMapDrawer>
  ) : null;
  // 主题首页：标题下面就是抽屉的内容（地图 + 列表），主题里还没东西时地图换成一块空区域
  const homeBody = left && homeVisible ? (
    <TopicHome
      title={title}
      empty={homeEmpty}
      emptyActions={homeEmpty ? homeEmptyActions?.(workspace) : undefined}
      graph={<RelationGraph onContainer={setMapContainer} />}
      onExpand={() => void openMap()}
    >
      {/* 有文件树时首页只放地图：文件都在左边的树里，不再列一遍 */}
      {tree ? null : left(openFromRail, null, workspace)}
    </TopicHome>
  ) : null;

  // 窄屏：不开标签页，正文整页滚动；地图抽屉照样盖在右侧。
  if (!tabs.enabled) {
    return (
      <div className={cn('h-full', left && 'flex flex-col')}>
        {left && head?.(workspace)}
        <div className={cn(left ? 'relative min-h-0 flex-1' : 'h-full')}>
        <div ref={documentScrollRef} className={cn(left ? 'h-full overflow-y-auto bg-background' : 'h-full overflow-y-auto px-6 py-5')}>
          {mapLayer}
          <div>
            {left ? (
              <div className="flex flex-col">
                <div className={cn('min-w-0', head ? 'px-4 pb-[110px] sm:px-7' : 'px-4 pb-4 sm:px-6 sm:pb-6')}>
                  <TopicDocumentLayout header={header} scrollRef={documentScrollRef} outline={head ? mainOutline : undefined}>
                    {homeInline ? homeBody : body(onOpenPage)}
                  </TopicDocumentLayout>
                </div>
              </div>
            ) : (
              <>
                {header}
                <div className={cn('flex flex-col lg:flex-row gap-8', header && 'mt-5')}>
                  <div className="flex-1 min-w-0">{body(onOpenPage)}</div>
                  <aside className="w-full lg:w-[400px] shrink-0 space-y-4">
                    <RelationGraph onContainer={setMapContainer} />
                    {aside}
                  </aside>
                </div>
              </>
            )}
          </div>
        </div>
        {drawer}
        </div>
      </div>
    );
  }

  /**
   * 某个标签正文里点了 wiki 链接：一律在这个标签右边开新标签并切过去，原来那页留在原标签里
   * （2026-11-21 改：以前没钉住的标签是本标签内换页，原页面像是丢了）；已经开着就切过去。
   * ⌘/Ctrl 点开后台标签不切换；⇧ 点开到另一栏（单栏就在右边分出一栏）。只读标签开出来的还是只读，
   * 但摘录页例外——它是用户自己的笔记，从只读标签里点过去也直接可写。
   */
  function openFrom(tabId: string, paneId: PaneId, rel: string, opts?: PeekOpenOptions) {
    const tab = findTab(state, tabId)?.tab;
    // 新布局的摘录页只看 rel 判不出来（要读页头），以索引里的类型为准
    const readOnly = (opts?.readOnly || !!tab?.readOnly) && (index.byRel.get(rel)?.type ?? pageTypeOf(rel)) !== 'excerpt';
    if (opts?.beside) {
      dispatch({ type: 'openBeside', rel, from: paneId, position: opts.position });
      return;
    }
    dispatch({ type: 'open', rel, readOnly, blockId: opts?.blockId, position: opts?.position, background: opts?.background, pane: paneId, after: tabId });
  }

  /** 工作区标签的名字：只显示名字——主题名（主标签）/ 书名（原文标签）/ 页面标题，不带类型前缀 */
  const labelOf = (tab: PageTab): TabLabel | null => {
    // 主标签与页头大标题同源，主题改名后跟着变；标签窄会截断，悬停看全名
    if (tab.main) return { title, tooltip: title };
    if (isMaterialsTabRel(tab.rel)) {
      const materialsTitle = tMaterials('topicTable.tabTitle');
      return { title: materialsTitle, tooltip: materialsTitle, mark: 'list' };
    }
    const bookId = bookIdOfTabRel(tab.rel);
    if (bookId) {
      const book = books.find(item => item.id === bookId);
      const bookTitle = book?.title ?? bookId;
      return { title: bookTitle, tooltip: bookTitle, mark: book?.format === 'photos' ? 'photos' : 'book' };
    }
    const target = index.byRel.get(tab.rel);
    return target ? { title: target.title, tooltip: target.title, mark: TAB_MARK[target.type] } : null;
  };
  const split = state.panes.length > 1;
  const mountedOriginals = pickMountedOriginalTabs(state.panes, recentOriginals);
  /** 右键菜单那一项：单栏时在右边分出一栏，已分屏时移到另一栏 */
  function splitOrMove(tabId: string) {
    const other = state.panes.find(pane => pane.id !== findTab(state, tabId)?.pane.id);
    if (other) dispatch({ type: 'moveToPane', tabId, pane: other.id });
    else dispatch({ type: 'split', tabId, side: 'right' });
  }
  // 主题标签那张卡片：只建一次并始终挂在主栏里，切标签只是把它 hidden 掉，编辑器实例不动
  const mainCard = (
    <ColumnFrame
      onFocusIn={() => dispatch({ type: 'focusPane', pane: mainPaneId })}
      bodyClassName={left ? 'bg-background px-7 pb-[110px]' : 'px-6 pt-4 pb-6'}
      bodyRef={documentScrollRef}
    >
      {left ? (
        <TopicDocumentLayout header={header} scrollRef={documentScrollRef} outline={mainOutline}>
          {homeInline ? homeBody : body(openInNewTab)}
        </TopicDocumentLayout>
      ) : (
        // 栏头没了，页头（含 h1）就回到正文上方，与窄屏走同一块
        <>
          {header}
          <div className={cn(header && 'mt-5')}>{body(openInNewTab)}</div>
        </>
      )}
    </ColumnFrame>
  );

  const row = (
    <div className={cn('flex', left ? 'relative min-h-0 flex-1' : 'h-full')}>
      {mapLayer}
      {/* 标签区子树都能拿到开标签函数：主题正文里的常驻编辑器由 WikiPage 构造，只能靠 context 接 */}
      <PeekContext.Provider value={openInNewTab}>
        {/* 栏区留白照原型：上下 20、左右 24，两栏之间 16；主题工作区标签区贴边，不再套卡片 */}
        <div data-tab-dropzone className={cn('relative flex-1 min-w-0 flex', !left && 'gap-4 px-6 py-5')}>
          {/* 投放高亮照原型：与栏卡片同一圈留白与圆角的虚线框，靠内那侧压一条 3px 品牌色实线 */}
          {drag?.target?.kind === 'edge' && (
            <div
              aria-hidden
              data-drop-edge={drag.target.side}
              className={cn(
                'pointer-events-none absolute z-10 rounded-xl',
                'border border-dashed border-primary bg-primary/5 flex items-center justify-center',
                left ? 'inset-y-2 w-[calc(15%-8px)]' : 'inset-y-5 w-[calc(15%-8px)]',
                drag.target.side === 'left' ? (left ? 'left-2' : 'left-6') : (left ? 'right-2' : 'right-6'),
              )}
            >
              <span className="text-meta text-primary [writing-mode:vertical-rl]">{t('shell.splitOpen')}</span>
              <span
                className={cn(
                  'absolute inset-y-0 w-[3px] rounded-full bg-primary',
                  drag.target.side === 'left' ? '-right-[7px]' : '-left-[7px]',
                )}
              />
            </div>
          )}
          {state.panes.map((pane, paneIndex) => {
            // 专注态里另一栏藏起来：不能 display:none（里面的 EPUB 会按 0 宽重排、存错位置），叠在底下、看不见也点不到
            const hiddenByFocus = focusing && pane.id !== focusPane?.id;
            return (
            // 非主题页一栏 = 一张卡片：标签条与内容共一圈边框，overflow-hidden 让标签条的浅底贴着上圆角；
            // 主题工作区不套卡片，正文直接铺白；地图抽屉挂在最右那栏（portal 出去浮在右侧，React 事件仍冒泡到这栏）
            <div
              key={pane.id}
              inert={hiddenByFocus || undefined}
              aria-hidden={hiddenByFocus || undefined}
              className={cn(
                // relative：引用选取态的光环罩住整栏（标签条到栏底），胶囊贴栏底
                'relative flex-1 min-w-0 flex flex-col overflow-hidden',
                // 再叠 opacity 0：EPUB 渲染器会给自己的 iframe 写内联 visibility: visible，能反盖祖先的 invisible
                hiddenByFocus && 'invisible absolute inset-0 opacity-0 pointer-events-none',
                left
                  // 主题工作区两栏之间只有一条分隔线，不跟聚焦变色：只有右栏有这条线，左栏聚焦时无处可亮
                  ? cn('bg-background', paneIndex > 0 && !focusing && 'border-l border-border')
                  : cn('bg-card rounded-xl border', split && state.focusedPane === pane.id ? 'border-primary' : 'border-border'),
              )}
              // 抽屉里的点击不算聚焦这一栏：地图中心跟着聚焦栏走，点抽屉不该把它换掉
              onMouseDownCapture={event => {
                if ((event.target as Element).closest?.('[data-map-drawer]')) return;
                dispatch({ type: 'focusPane', pane: pane.id });
              }}
            >
              {citeSession && pane.tabs.find(tab => tab.id === pane.activeId)?.rel === citeSession.sourceRel && (
                <CiteSelectingChrome title={citeSession.targetTitle} onFinish={finishCite} />
              )}
              {/* 主题里停在首页时标签条整条不出（标签都还记着）；分屏时两栏都留着，标签还能拖回来 */}
              {/* 有文件树时标签条一直在：首页不占标签，但树收起后展开按钮挂在标签条最左 */}
              {!focusing && !(left && !tree && !split && pane.tabs.find(tab => tab.id === pane.activeId)?.main) && <TabStrip
                pane={pane}
                index={index}
                mainTitle={title}
                labelOf={left ? labelOf : undefined}
                hideMain={hideMain}
                drag={drag}
                split={split}
                onActivate={tabId => dispatch({ type: 'activate', pane: pane.id, tabId })}
                onKeep={tabId => dispatch({ type: 'keepTab', tabId })}
                onClose={tabId => dispatch({ type: 'close', tabId })}
                onCloseOthers={tabId => dispatch({ type: 'closeOthers', tabId })}
                onCloseRight={tabId => dispatch({ type: 'closeRight', tabId })}
                onTogglePin={tabId => dispatch({ type: 'togglePin', tabId })}
                onSplit={splitOrMove}
                onOpenPage={navigate}
                onDragStart={(event: React.PointerEvent, tab: PageTab, paneId: PaneId) => startDrag(event, tab.id, paneId, tab.pinned)}
                onClosePane={split ? () => dispatch({ type: 'closePane', pane: pane.id }) : undefined}
                topRow={!!left}
                pills={!!tree}
                leading={tree && !treeOpen && paneIndex === 0 ? (
                  <button
                    type="button"
                    onClick={toggleTree}
                    aria-label={t('tabs.expandTree')}
                    aria-expanded="false"
                    title={t('tabs.expandTreeShortcut')}
                    className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <PanelLeftOpen aria-hidden="true" className="size-3.5" />
                  </button>
                ) : left && !tree && paneIndex === 0 ? (
                  <button
                    type="button"
                    aria-label={t('tabs.backToTopicHome')}
                    title={t('tabs.backToTopicHome')}
                    onClick={workspace.openNote}
                    className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ChevronLeft aria-hidden="true" className="size-3.5" />
                  </button>
                ) : undefined}
                trailing={left && !homeVisible && paneIndex === state.panes.length - 1 ? (
                  <button
                    type="button"
                    aria-pressed={mapOpen}
                    onClick={workspace.toggleMap}
                    className={cn(
                      'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs text-fg-2 outline-hidden hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                      mapOpen && 'bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary',
                    )}
                  >
                    <MapIcon aria-hidden="true" className="size-3" />{t('tabs.map')}
                  </button>
                ) : undefined}
              />}
              <div className="flex-1 min-h-0 flex">
              <div className="relative flex-1 min-w-0 min-h-0">
                {pane.tabs.map(tab => {
                  const bookId = bookIdOfTabRel(tab.rel);
                  const focusIn = () => dispatch({ type: 'focusPane', pane: pane.id });
                  const anchor = state.anchor?.rel === tab.rel ? state.anchor : undefined;
                  const locate = anchor?.blockId ? { blockId: anchor.blockId, seq: anchor.seq } : undefined;
                  const clearAnchor = () => dispatch({ type: 'clearAnchor' });
                  const isActive = tab.id === pane.activeId;
                  const keptOriginal = !isActive && !!bookId && mountedOriginals.has(tab.id);
                  return (
                    // 保活中的隐藏原文标签不能 display:none：阅读器容器会量到 0，EPUB 按 0 宽重排、存错位置。
                    // 光 visibility:hidden 藏不住：epubjs 给自己的 iframe 写内联 visibility: visible，会从这里漏出来
                    // 盖在当前标签上；opacity 是整组合成，后代反盖不了
                    <div
                      key={tab.id}
                      hidden={keptOriginal ? undefined : !isActive}
                      className={keptOriginal ? 'absolute inset-0' : 'h-full'}
                      style={keptOriginal ? { visibility: 'hidden', opacity: 0, pointerEvents: 'none' } : undefined}
                      inert={keptOriginal || undefined}
                      aria-hidden={keptOriginal || undefined}
                    >
                      {tab.main ? mainCard : bookId ? (
                        // 超出保活上限的隐藏原文标签不挂阅读器（卸载即存进度），切回来重新挂上、从存下的进度续读
                        mountedOriginals.has(tab.id) && (
                          <BookTabCard
                            bookId={bookId}
                            active={isFocusedTab(state, tab.id)}
                            onFocusIn={focusIn}
                            onRead={() => onOpenBook(bookId)}
                            onOpenOtherBook={(id, opts) => (tabs.enabled ? tabs.openPeek(bookTabRel(id), opts) : onOpenBook(id))}
                            onOpenPage={rel => tabs.openPeek(rel)}
                            tabElementFor={tabElementFor}
                            focused={focusing && focusPane?.id === pane.id && isActive}
                            onToggleFocus={() => toggleFocus(pane.id, tab.rel)}
                            onOpenTopic={onOpenPage}
                            topicRel={left && page.type === 'question' ? page.rel : undefined}
                            locate={anchor?.position}
                            onLocated={clearAnchor}
                          />
                        )
                      ) : isMaterialsTabRel(tab.rel) ? (
                        materialsTab?.(workspace) ?? null
                      ) : left ? (
                        <WikiDocCard
                          rel={tab.rel}
                          topicRel={page.type === 'question' ? page.rel : undefined}
                          page={index.byRel.get(tab.rel)}
                          index={index}
                          names={names}
                          active={tab.id === pane.activeId}
                          readOnly={tab.readOnly}
                          onFocusIn={focusIn}
                          onOpenBook={openBook}
                          onOpenPeek={(target, opts) => openFrom(tab.id, pane.id, target, opts)}
                          onOpenOriginal={id => tabs.openPeek(bookTabRel(id))}
                          onOpenTopic={rel => (rel === page.rel ? workspace.openNote() : onOpenPage(rel))}
                          onOpenMaterial={id => tabs.openPeek(bookTabRel(id))}
                          locate={locate}
                          onLocated={clearAnchor}
                          startEditing={!!tab.startEditing}
                          focusTitle={!!tab.focusTitle}
                          onStartedEditing={() => dispatch({ type: 'clearStartEditing', tabId: tab.id })}
                          onRenameOutput={onRenameOutput}
                          outline={{ open: outlineOpen, onToggle: toggleOutline }}
                        />
                      ) : (
                        <PeekColumn
                          onOpenBook={openBook}
                          rel={tab.rel}
                          page={index.byRel.get(tab.rel)}
                          names={names}
                          onFocusIn={focusIn}
                          locate={locate}
                          onLocated={clearAnchor}
                          readOnly={tab.readOnly}
                          onOpenPeek={(target, opts) => openFrom(tab.id, pane.id, target, opts)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              {paneIndex === state.panes.length - 1 && drawer}
              </div>
            </div>
            );
          })}
        </div>
      </PeekContext.Provider>
      {!left && <RailPanel
        tier={split ? 'text' : 'full'}
        page={focusedPage}
        isMain={focusedPage.rel === page.rel}
        index={index}
        names={names}
        aside={aside}
        onOpenPage={tabs.openPeek}
        onGraphContainer={setMapContainer}
        onResetMap={() => setHomeRequest(value => value + 1)}
        revealGraph={revealGraph}
      />}
    </div>
  );

  if (!left) return row;
  if (tree) {
    return (
      // 灰底 + 主题白纸：全局侧栏铺在灰底上，主题是一整张圆角白纸，文件树在纸里的浅灰托盘上
      // 第一行（树顶那一行、标签）中线对齐红绿灯（y≈32，与侧栏收起按钮同一条线），照原型：白纸离窗口顶 8、
      // 托盘再往里 8，树顶 32 高的那一行落在 16–48；标签条 48 高从 8 起，中线也是 32
      <div className="h-full bg-sidebar py-2 pr-2">
        <div ref={treeSeamPaper} className="flex h-full min-h-0 overflow-hidden rounded-xl bg-background shadow-card">
          <div className="relative flex shrink-0">
            {/* 树一直挂着，开合只动外层宽度（默认 264 = 托盘 248 + 左右各 8 ↔ 0），与全局侧栏同一个 200ms 缓出；
                宽度是 --tree-w，拖那条缝时直接改它（拖动中 data-resizing 关掉过渡）；收起后 inert，焦点和读屏都进不去 */}
            <div
              data-topic-tree=""
              inert={!treeOpen || undefined}
              style={{ '--tree-w': `${treeWidth}px` } as CSSProperties}
              className={cn(
                'flex min-h-0 shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none data-resizing:transition-none',
                treeOpen ? 'w-(--tree-w)' : 'w-0',
              )}
            >
              <div className="flex min-h-0 w-(--tree-w) shrink-0 p-2">{tree(workspace)}</div>
            </div>
            {/* 树与内容之间那条缝：悬停出细线；拖动调宽、拖过头吸附收起，点一下收起 / 展开，双击回默认宽（键盘走树顶的按钮或 ⌘\）。
                放在树外面，收起后贴着白纸左边还能拖出来 */}
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              title={treeOpen ? t('tabs.resizeTreeHint') : t('tabs.expandTreeShortcut')}
              {...treeSeam}
              className="absolute inset-y-2 -right-1 z-10 w-2 cursor-col-resize touch-none after:absolute after:inset-y-0 after:left-[3px] after:w-0.5 after:rounded-full after:transition-colors hover:after:bg-border active:after:bg-fg-4"
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            {head?.(workspace)}
            {row}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full flex flex-col">
      {head?.(workspace)}
      {row}
    </div>
  );
}

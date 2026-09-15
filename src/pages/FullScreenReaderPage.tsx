/**
 * FullScreenReaderPage — 整屏阅读（阅读器三栏 · 批 3）
 *
 * 宽屏是三栏：左边「相关知识」可收起，右边是阅读区——浏览器式标签页，第一个标签恒是正文
 * （钉住、关不掉、永远在首位），左栏点开的知识页在同一个阅读区里开成新标签，与主题工作台同构。
 * 标签能拖着换位置，拖到内容区左右缘就分成两栏，接的是主题工作台那一套（useTabDrag + 投放高亮）；
 * 单栏铺满，一分栏两栏就各自成卡片、中间留出间距，与主题页的栏区一致。
 *
 * 资料页的能力都并进来了（资料页退役，批 A）：顶栏右侧动作区投「所在主题」chip + 放进主题 + 「···」
 * （阅读设置 / 放进主题 / 复制 ID / 删除资料）；左栏带自建入口（写一篇内容总结、概念 / 实体的「＋」）；
 * 知识页标签是可写的 WikiDocCard，不再是只读预览，所以离开这一屏前要把各张卡片的正文 flush 掉
 * （navigationRef 交给 App，返回 / 横跳前调；存不下就拦住不走）。
 *
 * **正文那棵子树始终挂载、且在 DOM 里永远待在原地**：EPUB / PDF 重挂会丢阅读位置、重新分页，
 * 而 `<iframe>` 只要在 DOM 树里被挪一下位置就会重新加载。所以分栏时不按 `state.panes` 的数组
 * 顺序铺 DOM——含正文的那一栏恒排第一，左右只用 CSS `order` 表达（状态机里 panes 的顺序仍是
 * 视觉顺序，那是它的语义，不为渲染让步）。同理正文那一栏不给「关闭此栏」：closePane 对 main
 * 栏的处理是把 main 并进另一栏首位，那正是一次 DOM 搬家；要收掉分栏就关另一栏。
 *
 * 沉浸模式下左栏与标签条一起隐去，并在渲染层强制显示正文——标签条一藏，屏幕上留着知识页
 * 就没有任何切回正文的入口了；退出沉浸自然回到原来激活的那个标签，状态本身不动。分栏时
 * 另一栏一并藏掉（display:none，不卸载），同样是「没有入口的东西不留在屏幕上」。
 *
 * 窄屏（<1024px）不启用标签页：退回正文 + 右侧 ReaderKnowledgePanel 的老版面。
 * 面包屑由 App 的统一顶栏按导航状态算；本页把返回动作交给 ReaderShell。
 */

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { FolderPlus } from 'lucide-react';
import { toast } from 'sonner';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage } from '@/pages/TranscriptReaderPage';
import { ReaderKnowledgePanel } from '@/components/wiki/ReaderKnowledgePanel';
import { ReaderSidePanel, loadSideCollapsed, saveSideCollapsed } from '@/components/wiki/ReaderSidePanel';
import { WikiDocCard } from '@/components/wiki/WikiDocCard';
import { useBookKnowledgeActions } from '@/components/wiki/useBookKnowledgeActions';
import { TabStrip } from '@/components/wiki/TabStrip';
import { usePageTabs } from '@/components/wiki/usePageTabs';
import { useTabDrag, type TabDropTarget } from '@/components/wiki/useTabDrag';
import { findTab, focusedTab, type Pane, type PageTab, type PaneId } from '@/components/wiki/pageTabs';
import type { OpenBook, PeekOpenOptions } from '@/components/wiki/peekContext';
import { Button } from '@/components/ui/button';
import { AssignTopicsDialog } from '@/components/topics/AssignTopicsDialog';
import { NewKnowledgeDialog } from '@/components/topics/NewKnowledgeDialog';
import { StatusDot, truncateTitle } from '@/components/topics/topicVisuals';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { BTN_SM_QUIET, MaterialMenu } from '@/components/materials/MaterialActions';
import { buildNameIndex } from '@/services/wiki/pageView';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage as WikiIndexPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { useBookStore } from '@/stores/bookStore';
import type { ReaderSettingsHandle, ReaderShell } from '@/types/reader';
import { CHIP, CHIP_LINK } from './MaterialsPage';
import type { WikiPageNavigation } from './WikiPage';

/** 顶栏那一排主题 chip 最多显示几个，多出来的折成「+N」 */
const TOPIC_CHIP_LIMIT = 2;

/** 有设置面板的格式：其余（PDF / 纯文本 / 转写稿）不出「阅读设置」 */
const HAS_SETTINGS = new Set(['epub', 'article']);

/** DOM 里的排位：含正文的那一栏恒是第一个，另一栏第二——与它们的左右位置无关 */
function paneRank(pane: Pane): number {
  return pane.tabs.some(tab => tab.main) ? 0 : 1;
}

export function FullScreenReaderPage({ bookId, onBack, onOpenPage, onOpenBook, onDeleted, navigationRef, locate, onLocated }: {
  bookId: string;
  onBack: () => void;
  onOpenPage: (rel: string) => void;
  /** 别的资料：卡片里的资料 chip、「看原文」都跳去读那一本；带位置的（正文里的书角标）由外壳写进这一屏的 locate */
  onOpenBook: OpenBook;
  /** 资料删掉之后（回资料列表） */
  onDeleted: () => void;
  navigationRef?: Ref<WikiPageNavigation>;
  /** 一次性指令：正文就绪后跳到这个位置（知识页里点书角标带过来的） */
  locate?: string;
  /** 跳完（或确定跳不了）回调，外壳据此把这一屏的 locate 抹掉 */
  onLocated?: () => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const { index, loading } = useWikiIndex();
  const indexError = useWikiIndexStore(s => s.error);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const root = useWikiStore(s => s.root);
  const immersive = useAppTopBarStore(s => s.immersive);
  const topBarSlot = useAppTopBarStore(s => s.actionsSlot);
  const names = useMemo(() => buildNameIndex(index), [index]);
  const [collapsed, setCollapsed] = useState(loadSideCollapsed);
  const [assigning, setAssigning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** 阅读设置面板的遥控器：「···」→ 阅读设置调它（面板本体在阅读器里受控渲染） */
  const settingsRef = useRef<ReaderSettingsHandle | null>(null);

  // 挂着的知识页卡片：离开这一屏前逐张 flush。键是标签 id，卡片卸载时自己摘掉
  const docRefs = useRef(new Map<string, WikiPageNavigation>());
  const docRefSetters = useRef(new Map<string, (node: WikiPageNavigation | null) => void>());
  /** 每个标签一个稳定的 ref 回调：每渲染换一个新函数会让卡片反复收到 null → node */
  const docRefFor = (tabId: string) => {
    let setter = docRefSetters.current.get(tabId);
    if (!setter) {
      setter = node => {
        if (node) docRefs.current.set(tabId, node);
        else docRefs.current.delete(tabId);
      };
      docRefSetters.current.set(tabId, setter);
    }
    return setter;
  };

  /** 离开前把各张卡片的正文存掉；任一张存不下就拦住 */
  const flush = useCallback(async () => {
    for (const doc of docRefs.current.values()) {
      if (!await doc.flush()) {
        toast.error('正文保存失败，请重试后离开');
        return false;
      }
    }
    return true;
  }, []);
  useImperativeHandle(navigationRef, () => ({ flush }), [flush]);
  /** 离开这一屏的动作都先存正文 */
  const leave = useCallback(async (go: () => void) => { if (await flush()) go(); }, [flush]);

  // 整屏阅读的外壳能力：返回钮（顶栏那枚归 App）与 Esc 共用同一个动作；设置面板的遥控器一并交出去
  const closeReader = useCallback(() => { void leave(onBack); }, [leave, onBack]);
  const shell = useMemo<ReaderShell>(() => ({ onClose: closeReader, settingsRef }), [closeReader]);

  // 正文不是 wiki 页，拿一个哨兵 rel 占 main 标签那一格
  const bookRel = `book:${bookId}`;
  // 恢复标签时拿它筛掉删掉/改名的页面；哨兵 rel 必须认，否则 usePageTabs 那道门禁会一直挡着不读盘
  const pageExists = useCallback((rel: string) => rel === bookRel || index.byRel.has(rel), [bookRel, index]);
  const tabs = usePageTabs(bookRel, { storageKey: `readerTabs:${bookId}`, pageExists });
  const { state, dispatch } = tabs;
  const openRels = new Set(state.panes.flatMap(pane => pane.tabs.filter(tab => !tab.main).map(tab => tab.rel)));

  const topics = useMemo(() => (buildBookTopicIndex(index).get(bookId) ?? [])
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiIndexPage => page !== undefined), [index, bookId]);
  const ready = !!root && indexedRoot === root && !loading && !indexError;

  /** 切到正文那个标签：同一本书的「看原文」不开新标签，回 main 就行 */
  const focusMain = useCallback(() => {
    for (const pane of state.panes) {
      const main = pane.tabs.find(tab => tab.main);
      if (!main) continue;
      dispatch({ type: 'activate', pane: pane.id, tabId: main.id });
      dispatch({ type: 'focusPane', pane: pane.id });
      return;
    }
  }, [state, dispatch]);
  // 待跳转位置只认「值变了」这一下：effect 不跟着标签状态重跑，否则翻标签就会被拽回正文
  const focusMainRef = useRef(focusMain);
  focusMainRef.current = focusMain;
  const onLocatedRef = useRef(onLocated);
  onLocatedRef.current = onLocated;

  // 自建内容总结 / 概念 / 实体：建好就开成标签并直接进编辑态，撤销时先把那个标签关掉再删文件
  const openCreated = useCallback((rel: string, opts?: { editing?: boolean }) => {
    tabs.openPeek(rel, { editing: opts?.editing });
  }, [tabs]);
  const undoCreated = useCallback((rel: string) => { dispatch({ type: 'closeRel', rel }); }, [dispatch]);
  const create = useBookKnowledgeActions({
    bookId,
    bookTitle: book?.title ?? '',
    ready,
    flush,
    onOpen: openCreated,
    onUndo: undoCreated,
  });

  // 松手才动状态：落在标签条上是排序/移栏，落在内容区左右缘是分屏
  const onTabDrop = useCallback((tabId: string, target: TabDropTarget) => {
    if (target.kind === 'edge') dispatch({ type: 'split', tabId, side: target.side });
    else dispatch({ type: 'moveToPane', tabId, pane: target.paneId, index: target.index });
  }, [dispatch]);
  const { drag, startDrag } = useTabDrag(onTabDrop);

  const changeCollapsed = (value: boolean) => {
    setCollapsed(value);
    saveSideCollapsed(value);
  };

  /** 知识页正文里点了 wiki 链接：钉住的开新标签，没钉住的在本标签内换页；只读性跟着所在标签走 */
  function openFrom(tab: PageTab, paneId: PaneId, rel: string, opts?: PeekOpenOptions) {
    if (opts?.background || tab.pinned) {
      dispatch({ type: 'open', rel, readOnly: tab.readOnly, blockId: opts?.blockId, background: opts?.background, pane: paneId });
    } else {
      dispatch({ type: 'navigate', tabId: tab.id, rel, blockId: opts?.blockId });
    }
  }

  /** 右键菜单那一项：单栏时在右边分出一栏，已分屏时移到另一栏 */
  function splitOrMove(tabId: string) {
    const other = state.panes.find(pane => pane.id !== findTab(state, tabId)?.pane.id);
    if (other) dispatch({ type: 'moveToPane', tabId, pane: other.id });
    else dispatch({ type: 'split', tabId, side: 'right' });
  }

  // 正文是不是屏幕上当前这一页：不是时 Esc 归标签页（关掉当前知识页标签），
  // 阅读器那条 Esc 链（退沉浸 / 关目录 / 退出阅读）让路，否则一次 Esc 会双触发。
  // 沉浸时渲染层强制显示正文，算它当前。
  const readerActive = !tabs.enabled || immersive || focusedTab(state)?.main === true;

  const transcript = book?.format === 'transcript';
  const reader = transcript
    ? <TranscriptReaderPage key={bookId} bookId={bookId} />
    : <ReaderPage key={bookId} bookId={bookId} shell={shell} active={readerActive} locate={locate} onLocated={onLocated} />;

  // 外壳递来一个待跳转位置：屏幕上得先看得见正文，否则跳完人还停在知识页标签上。
  // 上次开着的标签是等索引到位才回填的（usePageTabs 的恢复），回填会把当时的活动标签重新
  // 激活、把正文挤走——所以恢复完成后还要再切一次，别只在挂载那一下切。
  // 转写稿阅读器接不住位置，当场回调让外壳把它抹掉，别留在那儿反复触发。
  useEffect(() => {
    if (!locate) return;
    focusMainRef.current();
    if (transcript) onLocatedRef.current?.();
  }, [locate, transcript, tabs.restored]);

  // 顶栏右侧动作区：所在主题 chip（多出的折成「+N」）+ 放进主题 + 「···」。
  // EPUB 的目录按钮也投在这块 slot 里，order 保证这一组恒排在它后面（portal 的先后不由渲染顺序保证）。
  const shownTopics = topics.slice(0, TOPIC_CHIP_LIMIT);
  const restTopics = topics.length - shownTopics.length;
  const topBarActions = book && topBarSlot && createPortal(
    <div className="order-2 flex items-center gap-2">
      <div aria-label="所在主题" role="group" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        所在主题：
        {topics.length > 0 ? shownTopics.map(page => (
          <button key={page.rel} type="button" title={page.title} onClick={() => void leave(() => onOpenPage(page.rel))} className={CHIP_LINK}>
            <StatusDot status={page.status as QuestionStatus} />
            <span className="truncate">{truncateTitle(page.title, 12)}</span>
          </button>
        )) : <span className={CHIP}>未归类</span>}
        {restTopics > 0 && (
          <button type="button" title="查看全部所在主题" onClick={() => setAssigning(true)} className={CHIP_LINK}>+{restTopics}</button>
        )}
      </div>
      <Button variant="ghost" className={BTN_SM_QUIET} onClick={() => setAssigning(true)}>
        <FolderPlus className="size-[13px]" />放进主题
      </Button>
      <MaterialMenu
        bookId={book.id}
        title={book.title}
        onOpenSettings={HAS_SETTINGS.has(book.format) ? () => settingsRef.current?.open() : undefined}
        onAssign={() => setAssigning(true)}
        onDelete={() => setDeleting(true)}
      />
    </div>,
    topBarSlot,
  );

  const dialogs = book && (
    <>
      <AssignTopicsDialog bookIds={assigning ? [book.id] : null} onOpenChange={setAssigning} />
      <NewKnowledgeDialog
        target={create.newKind ? { kind: create.newKind, bookId: book.id, bookTitle: book.title } : null}
        index={index}
        extraTitles={create.extraTitles}
        busy={create.busy}
        onCancel={() => create.setNewKind(null)}
        onCreate={name => void create.createKnowledge(name)}
        onAttach={rel => void create.attachKnowledge(rel)}
        onOpen={rel => { create.setNewKind(null); tabs.openPeek(rel); }}
      />
      <DeleteMaterialDialog book={deleting ? book : null} onOpenChange={setDeleting} onDeleted={onDeleted} />
    </>
  );

  // 窄屏：退回正文 + 右侧相关知识栏的老版面（自建入口不给，见批 A 方案）
  if (!tabs.enabled) {
    return (
      <div className="relative flex h-full min-w-0 bg-background">
        {topBarActions}
        <div className="min-w-0 flex-1">{reader}</div>
        <ReaderKnowledgePanel key={bookId} bookId={bookId} onOpenPage={onOpenPage} />
        {dialogs}
      </div>
    );
  }

  const split = state.panes.length > 1;
  // DOM 顺序与视觉顺序分家：铺 DOM 按 paneRank（正文那栏恒第一），左右交给 CSS order。
  // 直接 state.panes.map 的话，往左缘分屏会把正文那个 div 挪到后面，iframe 当场重载。
  const domPanes = [...state.panes].sort((a, b) => paneRank(a) - paneRank(b));

  return (
    <div className="flex h-full min-w-0 bg-background">
      {topBarActions}
      {!immersive && (
        <ReaderSidePanel
          key={bookId}
          bookId={bookId}
          collapsed={collapsed}
          onCollapsedChange={changeCollapsed}
          onOpenPage={rel => tabs.openPeek(rel)}
          openRels={openRels}
          onCreateSummary={root ? () => void create.createSummary() : undefined}
          onNewKnowledge={root ? create.setNewKind : undefined}
        />
      )}
      {/* 单栏时铺满：不分栏是阅读的主场景，没必要为了跟主题页长得一样去挤正文宽度。
          一分栏就照主题页的栏区来——留白 20/24、两栏之间 16，各自成一张卡片，
          否则两栏紧挨着只有一条线，看不出是两个各自独立的阅读栏 */}
      <div data-tab-dropzone className={cn('relative flex min-h-0 min-w-0 flex-1', split && 'gap-4 px-6 py-5')}>
        {/* 投放高亮照主题页：虚线框 + 靠内那侧压一条 3px 品牌色实线。留白跟着分不分栏走，
            不然单栏拖到边缘时高亮会浮在容器外沿 */}
        {drag?.target?.kind === 'edge' && (
          <div
            aria-hidden
            data-drop-edge={drag.target.side}
            className={cn(
              'pointer-events-none absolute z-10 rounded-xl',
              split ? 'inset-y-5 w-[calc(15%-8px)]' : 'inset-y-3 w-[calc(15%-12px)]',
              'border border-dashed border-primary bg-primary/5 flex items-center justify-center',
              drag.target.side === 'left' ? (split ? 'left-6' : 'left-3') : (split ? 'right-6' : 'right-3'),
            )}
          >
            <span className="text-[12px] text-primary [writing-mode:vertical-rl]">分屏打开</span>
            <span
              className={cn(
                'absolute inset-y-0 w-[3px] rounded-full bg-primary',
                drag.target.side === 'left' ? '-right-[7px]' : '-left-[7px]',
              )}
            />
          </div>
        )}
        {domPanes.map(pane => {
          const hasMain = pane.tabs.some(tab => tab.main);
          // 视觉位置：栏在 state.panes 里的下标，只写进 CSS order，不影响 DOM 顺序
          const position = state.panes.findIndex(item => item.id === pane.id);
          // 沉浸只在渲染层强制显示正文：状态不动，退出后还回到原来激活的标签
          const activeId = immersive && hasMain ? (pane.tabs.find(tab => tab.main)?.id ?? pane.activeId) : pane.activeId;
          return (
            <div
              key={pane.id}
              // 沉浸时另一栏藏起来：标签条一并没了，留着就是一页没有任何入口的知识页
              style={{ order: position, display: immersive && !hasMain ? 'none' : undefined }}
              className={cn(
                'flex min-w-0 flex-1 flex-col',
                // 分栏后一栏 = 一张卡片，标签条与内容共一圈边框（overflow-hidden 让标签条的浅底贴着上圆角）；
                // 聚焦的那一栏描边走品牌色，和主题页同一套
                split && 'overflow-hidden rounded-xl border bg-card',
                split && (state.focusedPane === pane.id ? 'border-primary' : 'border-border'),
              )}
              onMouseDownCapture={() => dispatch({ type: 'focusPane', pane: pane.id })}
            >
              {/* 单栏时不套卡片：正文是主体，标签条直接压在内容上方，不白吃正文宽度 */}
              {!immersive && (
                <TabStrip
                  pane={pane}
                  index={index}
                  mainTitle={book?.title ?? '正文'}
                  drag={drag}
                  split={split}
                  onActivate={tabId => dispatch({ type: 'activate', pane: pane.id, tabId })}
                  onClose={tabId => dispatch({ type: 'close', tabId })}
                  onCloseOthers={tabId => dispatch({ type: 'closeOthers', tabId })}
                  onCloseRight={tabId => dispatch({ type: 'closeRight', tabId })}
                  onTogglePin={tabId => dispatch({ type: 'togglePin', tabId })}
                  onSplit={splitOrMove}
                  onOpenPage={onOpenPage}
                  onDragStart={(event: React.PointerEvent, tab: PageTab, paneId: PaneId) => startDrag(event, tab.id, paneId, tab.pinned)}
                  onBack={() => dispatch({ type: 'back', tabId: pane.activeId })}
                  onForward={() => dispatch({ type: 'forward', tabId: pane.activeId })}
                  // 正文那一栏不给关：closePane 会把 main 并进另一栏首位，那是一次 DOM 搬家，
                  // EPUB 当场重挂。要收掉分栏就关另一栏。
                  onClosePane={split && !hasMain ? () => dispatch({ type: 'closePane', pane: pane.id }) : undefined}
                />
              )}
              <div className="min-h-0 flex-1">
                {pane.tabs.map(tab => (
                  <div key={tab.id} hidden={tab.id !== activeId} className="h-full">
                    {tab.main ? reader : (
                      <WikiDocCard
                        navigationRef={docRefFor(tab.id)}
                        rel={tab.rel}
                        page={index.byRel.get(tab.rel)}
                        index={index}
                        names={names}
                        active={tab.id === pane.activeId}
                        readOnly={tab.readOnly}
                        onFocusIn={() => dispatch({ type: 'focusPane', pane: pane.id })}
                        onOpenPeek={(target, opts) => openFrom(tab, pane.id, target, opts)}
                        onOpenBook={(id, opts) => void leave(() => onOpenBook(id, opts))}
                        onOpenOriginal={id => { if (id === bookId) focusMain(); else void leave(() => onOpenBook(id)); }}
                        onOpenTopic={rel => void leave(() => onOpenPage(rel))}
                        onOpenMaterial={id => {
                          if (id !== bookId) { void leave(() => onOpenBook(id)); return; }
                          // 本资料：有内容总结就开内容总结，没有就回正文
                          const source = index.bookIdToSources.get(id)?.find(rel => index.byRel.has(rel));
                          if (source) tabs.openPeek(source); else focusMain();
                        }}
                        // 摘录页跳回的位置可能只是原文里的 CFI（没有 blockId），那种锚点不归卡片认
                        locate={state.anchor?.rel === tab.rel && state.anchor.blockId
                          ? { blockId: state.anchor.blockId, seq: state.anchor.seq }
                          : undefined}
                        onLocated={() => dispatch({ type: 'clearAnchor' })}
                        startEditing={!!tab.startEditing}
                        focusTitle={!!tab.focusTitle}
                        onStartedEditing={() => dispatch({ type: 'clearStartEditing', tabId: tab.id })}
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {dialogs}
    </div>
  );
}

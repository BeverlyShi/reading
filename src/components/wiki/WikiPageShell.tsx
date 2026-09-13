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
 * 分屏最多两栏（panes.map），每栏一条自己的标签条与前进后退；右栏（RailPanel）单栏是 400
 * 整块，分屏时缩成 240 文字栏。非主题页局部关系图钉在最右；主题页合并到左侧资料 / 关系面板。
 *
 * 右栏元信息跟着「聚焦栏当前标签」走；地图始终以主页面为 home，小窗与大窗共享同一探索状态。
 *
 * 窄屏（<1024px）不启用标签页：退回今天的上下堆叠版面，节点点击照旧整页跳转。
 *
 * 输出页也走这只外壳（header 给 null——标题与保存状态在它自己的顶栏里），
 * 正文位置换成输出编辑器；右栏使用同一地图，输出页额外提供引用上下文。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { TopicSidePanel, type TopicPanelTab } from './TopicSidePanel';
import { TopicDocumentLayout } from './TopicDocumentLayout';
import { ColumnFrame } from './ColumnFrame';
import { PeekColumn } from './PeekColumn';
import { PeekContext, type OpenPeek, type PeekOpenOptions } from './peekContext';
import { PageBrief, RailPanel } from './RailPanel';
import { RelationGraph } from './RelationGraph';
import { findTab, focusedTab, mainPane, type PageTab, type PaneId } from './pageTabs';
import { topicTabsStorageKey } from './pageTabsStorage';
import { TabStrip } from './TabStrip';
import { usePageTabs } from './usePageTabs';
import { useTabDrag, type TabDropTarget } from './useTabDrag';
import { KnowledgeMap, type OutputMapContext } from './KnowledgeMap';
import { useRelationMap } from './useRelationMap';

function expandThemeScope(graph: ReturnType<typeof useRelationMap>['graph'], seedIds: Iterable<string>): Set<string> {
  const seeds = new Set(seedIds);
  const result = new Set(seeds);
  const allowed = new Set(['source', 'concept', 'entity', 'book']);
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

export function WikiPageShell({ page, title, header, body, aside, left, breadcrumb, outputMap, index, names, onOpenPage, onOpenBook, beforeOpenMap }: {
  page: WikiPage;
  /** 页面标题：进主题标签那一格（栏头撤了之后，标题只在标签上） */
  title: string;
  /** 完整页头（含 h1）：标签页与窄屏都整块渲染在正文上方 */
  header: ReactNode;
  breadcrumb?: ReactNode;
  /**
   * 正文那一列（审查条、冲突条、正文本身）。给的是渲染函数不是节点：正文里的 wiki 链接
   * 宽屏要开预览栏、窄屏要整页跳转，处理器只有外壳知道。
   */
  body: (onOpenPage: OpenPeek) => ReactNode;
  /** 关系区域里地图之外的内容；主题在左侧，其余页面在右侧 */
  aside?: ReactNode;
  /** 主题工作台左侧资料栏；回调沿用外壳的预览/跳转口径 */
  left?: (onOpenPage: OpenPeek, focusedRel?: string | null) => ReactNode;
  /** 输出文档的引用状态与插入动作，其余地图交互与普通页面共用。 */
  outputMap?: OutputMapContext;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 正式跳转：只读栏的「在本页打开」与窄屏下的节点点击走它 */
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
  beforeOpenMap?: () => Promise<void>;
}) {
  // 恢复存下来的标签时拿它筛：删掉/改名的页面不该被恢复出来
  const pageExists = useCallback((rel: string) => index.byRel.has(rel), [index]);
  const tabs = usePageTabs(page.rel, { storageKey: topicTabsStorageKey(page.rel), pageExists });
  const { state, dispatch } = tabs;
  const documentScrollRef = useRef<HTMLDivElement | null>(null);
  // 地图上标「已开着」的节点：主题页本身不算，它永远在
  const openRels = new Set(state.panes.flatMap(pane => pane.tabs.filter(tab => !tab.main).map(tab => tab.rel)));
  const focused = focusedTab(state);
  const focusedRel = focused && !focused.main ? focused.rel : null;
  // 聚焦栏当前那一页；标签刚被关掉或页面悬空就退回主页
  const focusedPage = (focusedRel ? index.byRel.get(focusedRel) : null) ?? page;
  // 主题标签那一栏：分屏后它可能站到右边，栏 id 不带方位，只能现问
  const mainPaneId = mainPane(state).id;
  // 主题标签恒是钉住的：正文里点链接一律开新标签，主题页永远不被换掉
  const openInNewTab = useCallback<OpenPeek>((rel, opts) => {
    dispatch({ type: 'open', rel, readOnly: opts?.readOnly, blockId: opts?.blockId, background: opts?.background, pane: mainPaneId });
  }, [dispatch, mainPaneId]);
  // 松手才动状态：落在标签条上是排序/移栏，落在内容区左右缘是分屏
  const onTabDrop = useCallback((tabId: string, target: TabDropTarget) => {
    if (target.kind === 'edge') dispatch({ type: 'split', tabId, side: target.side });
    else dispatch({ type: 'moveToPane', tabId, pane: target.paneId, index: target.index });
  }, [dispatch]);
  const { drag, startDrag } = useTabDrag(onTabDrop);
  const map = useRelationMap(index);
  const mapScope = useMemo(() => {
    if (page.type !== 'question') return undefined;
    const scope = new Set<string>([`page:${page.rel}`]);
    const linkedNames = [
      ...page.outLinks, ...page.relations.parent, ...page.relations.children,
      ...page.relations.related, ...page.relations.dependsOn, ...page.relations.conflictsWith,
      ...(index.backlinks.get(page.rel) ?? []),
    ];
    for (const name of linkedNames) {
      const linked = index.byRel.get(name) ?? resolveName(names, name, page.type);
      if (linked) scope.add(`page:${linked.rel}`);
    }
    for (const bookId of page.bookIds ?? []) {
      scope.add(`book:${bookId}`);
      for (const source of index.byType.source) {
        if (source.bookId === bookId) scope.add(`page:${source.rel}`);
      }
    }
    // Extend the explicit theme links by one graph edge to include their concepts/entities.
    return expandThemeScope(map.graph, scope);
  }, [index, map.graph.edges, names, page]);
  const [expanded, setExpanded] = useState(false);
  const [mapContainer, setMapContainer] = useState<HTMLDivElement | null>(null);
  const [homeRequest, setHomeRequest] = useState(0);
  const [revealGraph, setRevealGraph] = useState(0);
  const [topicTab, setTopicTab] = useState<TopicPanelTab>('materials');
  const [topicCollapsed, setTopicCollapsed] = useState(false);
  const mapRequest = useRef(0);
  const pendingCite = useRef<(() => void) | null>(null);
  useEffect(() => {
    setExpanded(false);
    setRevealGraph(0);
    setTopicTab('materials');
    setTopicCollapsed(false);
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
      toast.error('正文保存失败，请重试后打开地图');
    }
  };
  const openMapPage = (rel: string) => {
    setExpanded(false);
    if (left) {
      setTopicCollapsed(false);
      setTopicTab('relations');
    } else setRevealGraph(value => value + 1);
    // 开的正是主页面时 openPeek 会切回主题标签，不会重复开一个
    if (tabs.enabled) tabs.openPeek(rel);
    else onOpenPage(rel);
  };
  const mapLayer = map.root ? (
    <KnowledgeMap
      key={`${map.root}:${page.rel}`}
      {...map}
      root={map.root}
      centerId={`page:${page.rel}`}
      openRels={openRels}
      embedded={!expanded}
      container={mapContainer}
      homeRequest={homeRequest}
      output={outputMap ? { ...outputMap, onCite: citeFromMap } : undefined}
      scope={mapScope}
      onExpand={() => void openMap()}
      onClose={() => setExpanded(false)}
      onOpenPage={openMapPage}
      onOpenBook={id => { setExpanded(false); onOpenBook(id); }}
    />
  ) : null;

  const topicRelations = (
    <>
      <RelationGraph onContainer={setMapContainer} />
      <div className="space-y-4 border-t border-border/50 pt-4">
        {focusedPage.rel === page.rel ? aside : (
          <PageBrief page={focusedPage} index={index} names={names} onOpenPage={tabs.enabled ? tabs.openPeek : onOpenPage} />
        )}
      </div>
    </>
  );

  // 窄屏：资料与关系放在正文上方，不开标签页。
  if (!tabs.enabled) {
    return (
      <div ref={documentScrollRef} className={cn('h-full overflow-y-auto', left ? 'bg-background' : 'px-6 py-5')}>
        {mapLayer}
        <div className={cn(!left && 'max-w-[1180px] mx-auto')}>
          {left ? (
            <div className="flex flex-col">
              <TopicSidePanel
                compact
                tab={topicTab}
                onTabChange={setTopicTab}
                collapsed={topicCollapsed}
                onCollapsedChange={setTopicCollapsed}
                materials={left(onOpenPage, null)}
                relations={topicRelations}
              />
              <div className="min-w-0 px-4 pb-4 sm:px-6 sm:pb-6">
                <TopicDocumentLayout header={header} breadcrumb={breadcrumb} scrollRef={documentScrollRef}>
                  {body(onOpenPage)}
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
    );
  }

  const leftPanel = left ? (
    <TopicSidePanel
      tab={topicTab}
      onTabChange={setTopicTab}
      collapsed={topicCollapsed}
      onCollapsedChange={setTopicCollapsed}
      materials={left((rel, opts) => tabs.openPeek(rel, { ...opts, readOnly: true }), focusedRel)}
      relations={topicRelations}
    />
  ) : null;

  /**
   * 某个标签正文里点了 wiki 链接：钉住的标签开新标签（浏览器固定标签就是这个脾气），
   * 没钉住的在本标签内换页；⌘/Ctrl 点一律开后台标签。只读标签开出来的还是只读。
   */
  function openFrom(tabId: string, paneId: PaneId, rel: string, opts?: PeekOpenOptions) {
    const tab = findTab(state, tabId)?.tab;
    const readOnly = opts?.readOnly || !!tab?.readOnly;
    if (opts?.background || tab?.pinned) {
      dispatch({ type: 'open', rel, readOnly, blockId: opts?.blockId, background: opts?.background, pane: paneId });
    } else {
      dispatch({ type: 'navigate', tabId, rel, blockId: opts?.blockId });
    }
  }

  const split = state.panes.length > 1;
  /** 右键菜单那一项：单栏时在右边分出一栏，已分屏时移到另一栏 */
  function splitOrMove(tabId: string) {
    const other = state.panes.find(pane => pane.id !== findTab(state, tabId)?.pane.id);
    if (other) dispatch({ type: 'moveToPane', tabId, pane: other.id });
    else dispatch({ type: 'split', tabId, side: 'right' });
  }
  // 主题标签那张卡片：只建一次并始终挂在左栏里，切标签只是把它 hidden 掉，编辑器实例不动
  const mainCard = (
    <ColumnFrame
      onFocusIn={() => dispatch({ type: 'focusPane', pane: mainPaneId })}
      bodyClassName={left ? 'px-3 pb-3' : 'px-6 pt-4 pb-6'}
      bodyRef={documentScrollRef}
    >
      {left ? (
        <TopicDocumentLayout header={header} breadcrumb={breadcrumb} scrollRef={documentScrollRef} compact>
          {body(openInNewTab)}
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

  return (
    <div className="h-full flex">
      {mapLayer}
      {/* 标签区子树都能拿到开标签函数：主题正文里的常驻编辑器由 WikiPage 构造，只能靠 context 接 */}
      <PeekContext.Provider value={openInNewTab}>
        {leftPanel}
        {/* 栏区留白照原型：上下 20、左右 24，两栏之间 16 */}
        <div data-tab-dropzone className="relative flex-1 min-w-0 flex gap-4 px-6 py-5">
          {/* 投放高亮照原型：与栏卡片同一圈留白与圆角的虚线框，靠内那侧压一条 3px 品牌色实线 */}
          {drag?.target?.kind === 'edge' && (
            <div
              aria-hidden
              data-drop-edge={drag.target.side}
              className={cn(
                'pointer-events-none absolute inset-y-5 z-10 w-[calc(15%-8px)] rounded-xl',
                'border border-dashed border-primary bg-primary/5 flex items-center justify-center',
                drag.target.side === 'left' ? 'left-6' : 'right-6',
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
          {state.panes.map(pane => (
            // 一栏 = 一张卡片：标签条与内容共一圈边框，overflow-hidden 让标签条的浅底贴着上圆角
            <div
              key={pane.id}
              className={cn(
                'flex-1 min-w-0 flex flex-col rounded-xl border bg-card overflow-hidden',
                split && state.focusedPane === pane.id ? 'border-primary' : 'border-border',
              )}
              onMouseDownCapture={() => dispatch({ type: 'focusPane', pane: pane.id })}
            >
              <TabStrip
                pane={pane}
                index={index}
                mainTitle={title}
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
                onClosePane={split ? () => dispatch({ type: 'closePane', pane: pane.id }) : undefined}
              />
              <div className="flex-1 min-h-0">
                {pane.tabs.map(tab => (
                  <div key={tab.id} hidden={tab.id !== pane.activeId} className="h-full">
                    {tab.main ? mainCard : (
                      <PeekColumn
                        onOpenBook={onOpenBook}
                        rel={tab.rel}
                        page={index.byRel.get(tab.rel)}
                        names={names}
                        onFocusIn={() => dispatch({ type: 'focusPane', pane: pane.id })}
                        locate={state.anchor?.rel === tab.rel
                          ? { blockId: state.anchor.blockId, seq: state.anchor.seq }
                          : undefined}
                        onLocated={() => dispatch({ type: 'clearAnchor' })}
                        readOnly={tab.readOnly}
                        onOpenPeek={(target, opts) => openFrom(tab.id, pane.id, target, opts)}
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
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
}

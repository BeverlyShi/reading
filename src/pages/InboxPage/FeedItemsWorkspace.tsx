/**
 * FeedItemsWorkspace — 订阅「全部条目」（含分类范围）的列表 + 标签工作区（2026-10-15，与主题页同一种版面）。
 *
 * 复用主题页的标签状态机（usePageTabs / TabStrip / useTabDrag），持久化键固定 `pageTabs:feedItems`，
 * 全部条目与各分类共用这一组标签（分类只是来源筛选）。标签两种，靠 rel 区分：
 *   · 宿主标签 rel = `items`：标签条里不画出来（hideMain），内容是条目列表（调用方的 list）——没开标签、
 *     或标签全关掉时就落在它上面。停在列表上时整个工作区退回列表原样（2026-10-15 用户要求）：不画页头和标签条，
 *     列表自己的工具条就是第一行（2026-10-22 起没有面包屑，整宽铺开）；开着的标签都留着，点进一条才出页头 + 标签条。读原文时列表不卸载、藏在原文后面保活（见下面 keptList），‹ 回来是原样亮出，条数与滚动位置都在。
 *   · 原文标签 rel = `feed:<条目 id>`：列表里点一条就开一个（已开就切过去），标题是条目标题，内容是嵌入式的
 *     FeedItemReaderPane（打开即已看）；可关、可拖到内容区左右缘分屏。分屏后在列表那一栏点一条，落到另一栏
 *     （另一栏当前是原文就原地换篇）。
 * 读原文时的页头（这里画，整宽）：面包屑「‹ 订阅 / 列表名」，‹ 与列表名都回列表（标签都留着；2026-11-21 补 ‹，专注态里先退专注）；单源页（列表名是源名）时
 * 「订阅」也可点，清掉来源筛选回全部更新（onRootClick）；右侧 ‹ › 在当前原文标签里
 * 原地换成列表里的上一条 / 下一条（不另开标签，顺序与筛选同列表，见 feedTable.readingRange），再接调用方给的动作。
 * 侧栏点「订阅」、速递末尾「在条目里看这一天」（showFeedList）也回列表。条目被删掉（置 ignored 或随源取消订阅没了）的标签自动关掉。
 * 窄屏（<1024）不启用标签：只有列表，点一条走整页的条目阅读。
 *
 * 专注态（整屏阅读，与主题页原文标签同一套）：原文标签文档头的 ⤢ 让这一个标签独占——标签条与另一栏藏起（不卸载）、
 * 面包屑接「/ 标题 ⤢ Esc 退出」；⤢ 再点、面包屑的 ⤢、Esc 都退出；那个标签不再是所在栏的当前标签就自动退出。
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Maximize2 } from '@/components/ui/icons';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { domIndexToTabIndex, mainPane, type PageTab, type Pane, type TabsState } from '@/components/wiki/pageTabs';
import { TabStrip } from '@/components/wiki/TabStrip';
import { usePageTabs } from '@/components/wiki/usePageTabs';
import { useTabDrag, type TabDropTarget } from '@/components/wiki/useTabDrag';
import { useFeedTabRequestStore } from '@/stores/feedTabRequestStore';
import { useInboxStore } from '@/stores/inboxStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { FeedItemReaderPane } from './FeedItemReaderPane';

export const ITEMS_TAB_REL = 'items';
export const FEED_ITEMS_TABS_KEY = 'pageTabs:feedItems';

/** 原文标签的 rel 与速递那边同一种写法（`feed:<条目 id>`），两组标签各存各的 */
const FEED_TAB_PREFIX = 'feed:';
function feedTabRel(itemId: string): string {
  return `${FEED_TAB_PREFIX}${itemId}`;
}
function itemIdOfTabRel(rel: string): string | null {
  return rel.startsWith(FEED_TAB_PREFIX) ? rel.slice(FEED_TAB_PREFIX.length) : null;
}

const tabExists = (rel: string) => rel === ITEMS_TAB_REL || rel.startsWith(FEED_TAB_PREFIX);

/** 侧栏「回列表」的请求已经处理到第几单（模块级：从别的页面切回来重新挂载时也认得出是新请求） */
let handledListSeq = 0;

/** 正在读的原文标签：聚焦那一栏的当前标签优先，否则另一栏当前显示着的原文 */
function readingTab(state: TabsState): { pane: Pane; tab: PageTab; itemId: string } | null {
  const panes = [...state.panes].sort((a, b) => Number(b.id === state.focusedPane) - Number(a.id === state.focusedPane));
  for (const pane of panes) {
    const tab = pane.tabs.find(entry => entry.id === pane.activeId);
    const itemId = tab ? itemIdOfTabRel(tab.rel) : null;
    if (tab && itemId) return { pane, tab, itemId };
  }
  return null;
}

export function FeedItemsWorkspace({
  listLabel, onRootClick, order, actions, list, onOpenItemPage, onOpenBook, onOpenSavedBook,
}: {
  /** 列表这一层叫什么：「全部条目」、分类名或源名（面包屑第二格） */
  listLabel: string;
  /** 给了面包屑第一格「订阅」就可点：先调它（单源页清掉来源筛选）再回列表 */
  onRootClick?: () => void;
  /** 列表里条目的先后（不看状态筛选）：‹ › 按它找上一条 / 下一条 */
  order: string[];
  /** 读原文时页头右侧接在 ‹ › 后面的动作（刷新） */
  actions?: ReactNode;
  /**
   * 条目列表（自带面包屑那一行）；点一条调 openItem。visible=false 是读原文时藏在后面保活的那一份：
   * 列表挂的全局快捷键（单源页的 Esc 返回）这时要撤掉。
   */
  list: (openItem: (itemId: string) => void, visible: boolean) => ReactNode;
  /** 窄屏没有标签：整页读这一条 */
  onOpenItemPage: (itemId: string) => void;
  onOpenBook: (bookId: string) => void;
  onOpenSavedBook: (bookId: string) => void;
}) {
  const { t } = useTranslation(['feeds', 'digest']);
  const tabs = usePageTabs(ITEMS_TAB_REL, { storageKey: FEED_ITEMS_TABS_KEY, pageExists: tabExists });
  const { state, dispatch, enabled } = tabs;
  const stateRef = useRef(state);
  stateRef.current = state;
  const split = state.panes.length > 1;
  const items = useInboxStore(s => s.items);
  const index = useWikiIndexStore(s => s.index);

  /** 回列表：主栏切到宿主标签（开着的原文标签都留着） */
  const showList = useCallback(() => {
    const pane = mainPane(stateRef.current);
    const main = pane.tabs.find(tab => tab.main);
    if (main) dispatch({ type: 'activate', pane: pane.id, tabId: main.id });
  }, [dispatch]);

  // 侧栏点「全部条目」或分类：回列表。要等存下的标签恢复完，不然恢复会把当前标签换回去
  const listSeq = useFeedTabRequestStore(s => s.listSeq);
  useEffect(() => {
    if (!tabs.restored || listSeq === handledListSeq) return;
    handledListSeq = listSeq;
    showList();
  }, [listSeq, tabs.restored, showList]);

  /** 开原文标签：分屏且焦点那一栏在看列表时，落到另一栏（另一栏当前是原文就原地换篇） */
  const openItem = useCallback((itemId: string) => {
    if (!enabled) { onOpenItemPage(itemId); return; }
    const rel = feedTabRel(itemId);
    const current = stateRef.current;
    const home = current.panes.find(pane => pane.id === current.focusedPane);
    const homeTab = home?.tabs.find(tab => tab.id === home.activeId);
    if (current.panes.length > 1 && home && homeTab?.main) {
      const other = current.panes.find(pane => pane.id !== home.id)!;
      const shown = other.tabs.find(tab => tab.id === other.activeId);
      const already = current.panes.some(pane => pane.tabs.some(tab => tab.rel === rel));
      if (!already && shown && itemIdOfTabRel(shown.rel) && !shown.pinned) {
        dispatch({ type: 'navigate', tabId: shown.id, rel });
        return;
      }
      dispatch({ type: 'open', rel, pane: other.id });
      return;
    }
    dispatch({ type: 'open', rel });
  }, [enabled, dispatch, onOpenItemPage]);

  // 条目没了（删除置 ignored、随源取消订阅被清掉）就关掉它的标签；条目还没加载出来时不算没了
  useEffect(() => {
    if (!enabled || !tabs.restored || items.length === 0) return;
    const alive = new Set(items.filter(item => item.status !== 'ignored').map(item => item.id));
    for (const pane of stateRef.current.panes) {
      for (const tab of pane.tabs) {
        const itemId = itemIdOfTabRel(tab.rel);
        if (itemId && !alive.has(itemId)) dispatch({ type: 'closeRel', rel: tab.rel });
      }
    }
  }, [items, enabled, tabs.restored, dispatch]);

  const onTabDrop = useCallback((tabId: string, target: TabDropTarget) => {
    if (target.kind === 'edge') {
      dispatch({ type: 'split', tabId, side: target.side });
      return;
    }
    const pane = stateRef.current.panes.find(item => item.id === target.paneId);
    const at = pane ? domIndexToTabIndex(pane, target.index, true) : target.index;
    dispatch({ type: 'moveToPane', tabId, pane: target.paneId, index: at });
  }, [dispatch]);
  const { drag, startDrag } = useTabDrag(onTabDrop);

  // 专注态：记原文标签的 rel，它得是所在栏的当前标签才算数
  const [focusRel, setFocusRel] = useState<string | null>(null);
  const focusPane = focusRel && enabled
    ? state.panes.find(pane => pane.tabs.find(tab => tab.id === pane.activeId)?.rel === focusRel)
    : undefined;
  const focusing = !!focusPane;
  useEffect(() => {
    if (focusRel && !focusing) setFocusRel(null);
  }, [focusRel, focusing]);
  const exitFocus = useCallback(() => setFocusRel(null), []);

  const titleOf = (itemId: string) => items.find(entry => entry.id === itemId)?.title ?? t('digest:workspace.source');
  const labelOf = useCallback((tab: PageTab) => {
    const itemId = itemIdOfTabRel(tab.rel);
    if (!itemId) return null;
    const title = items.find(entry => entry.id === itemId)?.title;
    return { title: title ?? t('digest:workspace.source'), tooltip: title };
  }, [items, t]);

  const reading = enabled ? readingTab(state) : null;
  const at = reading ? order.indexOf(reading.itemId) : -1;
  const prevId = at > 0 ? order[at - 1] : null;
  const nextId = at >= 0 && at < order.length - 1 ? order[at + 1] : null;
  /** ‹ › 与 j / k：在这个原文标签里原地换篇（那一条已在别的标签开着就切过去） */
  const stepTo = (tabId: string, itemId: string) => dispatch({ type: 'navigate', tabId, rel: feedTabRel(itemId) });

  /**
   * 列表保活（2026-11-21，返回列表卡）：读原文时列表不卸载，整块藏在原文后面（visibility 隐藏、inert），
   * ‹ 回列表只是把它亮出来——不用重挂上百行（每行带收录菜单，测下来重挂 100 行要一两百毫秒），滚动位置也原样在。
   * 不用 display:none：那样滚动容器的 scrollTop 会被清零；藏法是 visibility + content-visibility（App.css），后者跳过布局绘制又留住滚动位置。
   * 分屏时列表若已在某一栏里当前显示，那一栏自己挂一份，这份保活的就不挂（免得两份）。
   */
  const listInPane = !!reading && state.panes.some(pane => pane.tabs.find(tab => tab.id === pane.activeId)?.main);
  const keptList = !listInPane && (
    <div
      key="kept-list"
      inert={reading ? true : undefined}
      aria-hidden={reading ? true : undefined}
      data-kept-list={reading ? 'hidden' : 'shown'}
      className={reading ? 'invisible pointer-events-none absolute inset-0 flex flex-col' : 'contents'}
    >
      {list(openItem, !reading)}
    </div>
  );

  // 列表态（没在读原文，或窄屏）：不画页头与标签条，列表原样铺开、面包屑在列表那一栏里（同改版前）；开着的标签留着，再点那一条就回去
  if (!reading) {
    return (
      <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
        {false}
        {keptList}
        {false}
      </div>
    );
  }

  const header = (
    <>
      <div data-tauri-drag-region="deep" className="h-3.5 shrink-0" />
      <div data-tauri-drag-region="deep" className="flex min-h-9 shrink-0 items-center gap-2 px-6 pb-2">
        <Breadcrumb
          className="flex-1"
          onBack={focusing ? () => { exitFocus(); showList(); } : showList}
          backTitle={t('page.backToList')}
          items={focusing
            ? [{ label: t('nav.feeds'), onClick: exitFocus }, { label: listLabel, onClick: () => { exitFocus(); showList(); } }, { label: titleOf(reading.itemId) }]
            : [{ label: t('nav.feeds'), onClick: onRootClick && (() => { onRootClick(); showList(); }) }, { label: listLabel }]}
          onCurrentClick={focusing ? undefined : showList}
          suffix={focusing ? (
            <>
              <button
                type="button"
                aria-label={t('page.exitFocus')}
                aria-pressed="true"
                title={t('page.exitFocusTitle')}
                onClick={exitFocus}
                className="ml-1 flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-foreground transition-colors hover:bg-foreground/10"
              >
                <Maximize2 className="size-3" />
              </button>
              <span className="shrink-0 whitespace-nowrap text-xs text-fg-4">{t('page.escToExit')}</span>
            </>
          ) : undefined}
        />
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="outline" size="icon-sm" title={t('reader.prev')} aria-label={t('reader.prev')}
            disabled={!prevId} onClick={() => { if (prevId) stepTo(reading.tab.id, prevId); }}>
            <ChevronLeft className="size-3" />
          </Button>
          <Button variant="outline" size="icon-sm" title={t('reader.next')} aria-label={t('reader.next')}
            disabled={!nextId} onClick={() => { if (nextId) stepTo(reading.tab.id, nextId); }}>
            <ChevronRight className="size-3" />
          </Button>
        </div>
        {actions}
      </div>
    </>
  );


  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      {/* 三个位置与列表态一一对应（页头 / 保活列表 / 标签区），React 才认得保活列表是同一个、不重挂 */}
      {header}
      {keptList}
      <div data-tab-dropzone className="relative flex min-h-0 flex-1">
        {drag?.target?.kind === 'edge' && (
          <div
            aria-hidden
            data-drop-edge={drag.target.side}
            className={cn(
              'pointer-events-none absolute inset-y-2 z-10 flex w-[calc(15%-8px)] items-center justify-center rounded-xl',
              'border border-dashed border-primary bg-primary/5',
              drag.target.side === 'left' ? 'left-2' : 'right-2',
            )}
          >
            <span className="text-meta text-primary [writing-mode:vertical-rl]">{t('digest:workspace.splitOpen')}</span>
          </div>
        )}
        {state.panes.map((pane, paneIndex) => (
          <div
            key={pane.id}
            className={cn(
              'flex min-w-0 flex-1 flex-col overflow-hidden bg-background',
              paneIndex > 0 && !focusing && 'border-l border-border',
              focusing && pane.id !== focusPane?.id && 'hidden',
            )}
            onMouseDownCapture={() => dispatch({ type: 'focusPane', pane: pane.id })}
          >
            {!focusing && <TabStrip
              pane={pane}
              index={index}
              mainTitle={listLabel}
              hideMain
              pageActions={false}
              labelOf={labelOf}
              drag={drag}
              split={split}
              onActivate={tabId => dispatch({ type: 'activate', pane: pane.id, tabId })}
              onClose={tabId => dispatch({ type: 'close', tabId })}
              onCloseOthers={tabId => dispatch({ type: 'closeOthers', tabId })}
              onCloseRight={tabId => dispatch({ type: 'closeRight', tabId })}
              onTogglePin={tabId => dispatch({ type: 'togglePin', tabId })}
              onSplit={tabId => dispatch(split
                ? { type: 'moveToPane', tabId, pane: state.panes.find(other => other.id !== pane.id)!.id }
                : { type: 'split', tabId, side: 'right' })}
              onOpenPage={() => {}}
              onDragStart={(event, tab, paneId) => startDrag(event, tab.id, paneId, tab.pinned)}
              onClosePane={split ? () => dispatch({ type: 'closePane', pane: pane.id }) : undefined}
            />}
            <div className="relative flex min-h-0 flex-1 flex-col">
              {pane.tabs.map(tab => {
                const itemId = itemIdOfTabRel(tab.rel);
                const active = tab.id === pane.activeId;
                if (!active) return null;
                // 列表与原文都只挂当前那一个：阅读器挂载即标已看，后台标签没必要一直挂着；列表回来时自己恢复位置
                if (tab.main) return <div key={tab.id} className="relative flex min-h-0 flex-1 flex-col">{list(openItem, true)}</div>;
                if (!itemId) return null;
                const at = order.indexOf(itemId);
                return (
                  <div key={tab.id} className="flex h-full min-h-0 flex-1 flex-col">
                    <FeedItemReaderPane
                      key={itemId}
                      itemId={itemId}
                      prevId={at > 0 ? order[at - 1] : null}
                      nextId={at >= 0 && at < order.length - 1 ? order[at + 1] : null}
                      embedded
                      focus={{
                        focused: focusing && focusPane?.id === pane.id,
                        onToggle: () => {
                          if (focusing) { setFocusRel(null); return; }
                          dispatch({ type: 'focusPane', pane: pane.id });
                          setFocusRel(tab.rel);
                        },
                      }}
                      onOpenItem={id => stepTo(tab.id, id)}
                      onOpenInbox={() => dispatch({ type: 'close', tabId: tab.id })}
                      onOpenBook={onOpenBook}
                      onOpenSavedBook={onOpenSavedBook}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

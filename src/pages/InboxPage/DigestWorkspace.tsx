/**
 * DigestWorkspace — 订阅「每日速递」视图：标签栏 + 速递（信息速递 · 批 2，PRD §3.2，定案 D；2026-10-15 改按日期开标签）。
 *
 * 复用主题页的标签状态机（usePageTabs / TabStrip / useTabDrag），持久化键固定 `pageTabs:inbox`。
 * 标签三种，靠 rel 区分，状态机不用改：
 *   · 宿主标签 rel = `digest`：标签条里不画出来（hideMain，同主题页），内容是速递目录（DigestArchive）——
 *     其余标签都关掉时就落在它上面（这时连标签条都不画）；一期速递都没有时显示开启引导。
 *   · 日期标签 rel = `digest:<YYYY-MM-DD>`：那一天的速递（DigestDocument），标题「10月15日 速递」，可关；
 *     由页头日历（DigestCalendar，状态经 onCalendarChange 报给页头）或速递目录打开，同一天只开一个。
 *     今天这一期生成后每天自动开一次（停在速递目录上就切过去，否则在后台开），用户关掉不再强开。
 *   · 原文标签 rel = `feed:<条目 id>`：点出处角标 / 条目视图点一行打开（feedTabRequestStore），内容是嵌入式的
 *     FeedItemReaderPane（打开即已看）；可关、可拖到内容区左右缘分屏。分屏后在速递那一栏再点角标，
 *     在另一栏原地换篇（另一栏当前是原文就换掉它，否则在那一栏新开）。
 * 不放「+」：速递不能手动新建。窄屏（<1024）不启用标签，只显示一期速递（默认今天，日历原地换天），点角标走整页的条目阅读。
 *
 * 专注态（整屏阅读，与主题页同一套）：原文标签文档头的 ⤢ 让这一个标签独占——标签条与另一栏藏起（不卸载）、
 * 页头面包屑接「/ 标题 ⤢ Esc 退出」（onFocusChange 交给页面画）。
 * ⤢ 再点、面包屑的 ⤢、Esc 都退出；那个标签不再是所在栏的当前标签就自动退出。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { domIndexToTabIndex, findByRel, type PageTab, type PaneId } from '@/components/wiki/pageTabs';
import { TabStrip } from '@/components/wiki/TabStrip';
import { usePageTabs } from '@/components/wiki/usePageTabs';
import { useTabDrag, type TabDropTarget } from '@/components/wiki/useTabDrag';
import type { PeekOpenOptions } from '@/components/wiki/peekContext';
import { DIGEST_WRITTEN_EVENT, digestRel, listDigestDates, localDate, monthDayLabel } from '@/services/digest/digestFile';
import { outputTopicRels } from '@/services/topics/topicStats';
import { buildNameIndex } from '@/services/wiki/pageView';
import { useFeedTabRequestStore } from '@/stores/feedTabRequestStore';
import { useInboxStore } from '@/stores/inboxStore';
import { useTopicTabRequestStore } from '@/stores/topicTabRequestStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { DigestArchive } from './DigestArchive';
import type { DigestCalendarState } from './DigestCalendar';
import { DigestDocument } from './DigestDocument';
import { FeedItemReaderPane } from './FeedItemReaderPane';
import { publishDigestDate } from '@/services/appContextService';

export const DIGEST_TAB_REL = 'digest';
export const INBOX_TABS_KEY = 'pageTabs:inbox';

const FEED_TAB_PREFIX = 'feed:';
export function feedTabRel(itemId: string): string {
  return `${FEED_TAB_PREFIX}${itemId}`;
}
function itemIdOfTabRel(rel: string): string | null {
  return rel.startsWith(FEED_TAB_PREFIX) ? rel.slice(FEED_TAB_PREFIX.length) : null;
}

const DATE_TAB_PREFIX = 'digest:';
export function digestDateTabRel(date: string): string {
  return `${DATE_TAB_PREFIX}${date}`;
}
function dateOfTabRel(rel: string): string | null {
  return rel.startsWith(DATE_TAB_PREFIX) ? rel.slice(DATE_TAB_PREFIX.length) : null;
}

const tabExists = (rel: string) => rel === DIGEST_TAB_REL || rel.startsWith(DATE_TAB_PREFIX) || rel.startsWith(FEED_TAB_PREFIX);

/** 今天这一期已经自动开过（记日期）：一天只开一次，用户关掉了就不再强开 */
const AUTO_OPENED_KEY = 'inbox.digestAutoOpened';
function readAutoOpened(): string | null {
  try { return localStorage.getItem(AUTO_OPENED_KEY); } catch { return null; }
}
function writeAutoOpened(date: string) {
  try { localStorage.setItem(AUTO_OPENED_KEY, date); } catch { /* 存不下就只在这次会话里生效 */ }
}

/** 专注态交给页头画的那一份：正在整屏读的标题与退出动作 */
export interface DigestFocus {
  title: string;
  onExit: () => void;
}

export function DigestWorkspace({
  root, onOpenPage, onOpenItemPage, onOpenBook, onOpenSavedBook, onStart, onShowItems, onFocusChange, onCalendarChange,
}: {
  root: string;
  /** 正文里的 wiki 链接：App 级跳转（主题页 / 总结页） */
  onOpenPage: (rel: string) => void;
  /** 窄屏没有标签：整页读这一条 */
  onOpenItemPage: (itemId: string) => void;
  onOpenBook: (bookId: string) => void;
  onOpenSavedBook: (bookId: string) => void;
  onStart: () => void;
  onShowItems: (date: string) => void;
  /** 进 / 出专注态：页头据此接「/ 标题 ⤢ Esc 退出」 */
  onFocusChange?: (focus: DigestFocus | null) => void;
  /** 页头的日历图标要的那一份（有哪些日子、开着哪些、点了开哪天）；卸载时报 null */
  onCalendarChange?: (calendar: DigestCalendarState | null) => void;
}) {
  const { t } = useTranslation('digest');
  const tabs = usePageTabs(DIGEST_TAB_REL, { storageKey: INBOX_TABS_KEY, pageExists: tabExists });
  const { state, dispatch, enabled } = tabs;
  const stateRef = useRef(state);
  stateRef.current = state;
  const split = state.panes.length > 1;

  /** 窄屏没有标签：只显示这一天 */
  const [narrowDate, setNarrowDate] = useState(localDate);
  const [dates, setDates] = useState<string[]>([]);
  /** 日期列过一次了：之前不急着在目录里显示开启引导 */
  const [datesLoaded, setDatesLoaded] = useState(false);
  const loadDates = useCallback(() => {
    listDigestDates(root).then(setDates).catch(() => setDates([])).finally(() => setDatesLoaded(true));
  }, [root]);
  useEffect(() => {
    loadDates();
    window.addEventListener(DIGEST_WRITTEN_EVENT, loadDates);
    window.addEventListener('focus', loadDates);
    return () => {
      window.removeEventListener(DIGEST_WRITTEN_EVENT, loadDates);
      window.removeEventListener('focus', loadDates);
    };
  }, [loadDates]);

  const index = useWikiIndexStore(s => s.index);
  const names = useMemo(() => buildNameIndex(index), [index]);
  const items = useInboxStore(s => s.items);

  /** 速递正文里的链接：总结页落到它所在主题的工作区里开那篇（定案 E），其余照常跳 */
  const openWikiTarget = useCallback((rel: string, _opts?: PeekOpenOptions) => {
    const page = index.byRel.get(rel);
    const topicRel = page?.type === 'output' ? outputTopicRels(page, index)[0] : undefined;
    if (topicRel) {
      useTopicTabRequestStore.getState().open(topicRel, rel);
      onOpenPage(topicRel);
    } else {
      onOpenPage(rel);
    }
  }, [index, onOpenPage]);

  /** 开一天的速递：宽屏开成那一天的标签（已开就切过去），窄屏原地换天 */
  const openDate = useCallback((date: string) => {
    if (enabled) dispatch({ type: 'open', rel: digestDateTabRel(date) });
    else setNarrowDate(date);
  }, [enabled, dispatch]);

  // 今天这一期生成了就自动开一次（一天一次）：停在速递目录上就切过去，在看别的就在后台开
  useEffect(() => {
    if (!enabled || !tabs.restored) return;
    const today = localDate();
    if (!dates.includes(today) || readAutoOpened() === today) return;
    writeAutoOpened(today);
    const current = stateRef.current;
    if (findByRel(current, digestDateTabRel(today))) return;
    const focused = current.panes.find(pane => pane.id === current.focusedPane) ?? current.panes[0];
    const onArchive = !!focused.tabs.find(tab => tab.id === focused.activeId)?.main;
    dispatch({ type: 'open', rel: digestDateTabRel(today), background: !onArchive });
  }, [enabled, tabs.restored, dates, dispatch]);

  /** 开原文标签：分屏且焦点那一栏在看速递时，落到另一栏（另一栏当前是原文就原地换篇） */
  const openItem = useCallback((itemId: string, background: boolean) => {
    const rel = feedTabRel(itemId);
    const current = stateRef.current;
    const home = current.panes.find(pane => pane.id === current.focusedPane);
    const homeTab = home?.tabs.find(tab => tab.id === home.activeId);
    if (current.panes.length > 1 && home && homeTab && !itemIdOfTabRel(homeTab.rel)) {
      const other = current.panes.find(pane => pane.id !== home.id)!;
      const shown = other.tabs.find(tab => tab.id === other.activeId);
      const already = current.panes.some(pane => pane.tabs.some(tab => tab.rel === rel));
      if (!already && shown && !shown.main && itemIdOfTabRel(shown.rel) && !shown.pinned) {
        dispatch({ type: 'navigate', tabId: shown.id, rel });
        return;
      }
      dispatch({ type: 'open', rel, pane: other.id, background });
      return;
    }
    dispatch({ type: 'open', rel, background });
  }, [dispatch]);

  // 消费「开这条原文」的请求（出处角标、条目视图点一行）
  const request = useFeedTabRequestStore(s => s.request);
  useEffect(() => {
    // 宽屏要等存下的标签恢复完再开，不然会被恢复盖掉；窄屏没有标签，直接走整页
    if (!request || (enabled && !tabs.restored)) return;
    useFeedTabRequestStore.getState().clear(request.seq);
    if (enabled) openItem(request.itemId, request.background);
    else onOpenItemPage(request.itemId);
  }, [request, tabs.restored, enabled, openItem, onOpenItemPage]);

  // 别处要开某一天的速递（助手写完速递的页面卡片等）：开成那一天的标签
  const digestRequest = useFeedTabRequestStore(s => s.digest);
  useEffect(() => {
    if (!digestRequest || (enabled && !tabs.restored)) return;
    useFeedTabRequestStore.getState().clearDigest(digestRequest.seq);
    openDate(digestRequest.date);
  }, [digestRequest, tabs.restored, enabled, openDate]);

  const onTabDrop = useCallback((tabId: string, target: TabDropTarget) => {
    if (target.kind === 'edge') {
      dispatch({ type: 'split', tabId, side: target.side });
      return;
    }
    const pane = stateRef.current.panes.find(item => item.id === target.paneId);
    const at = pane ? domIndexToTabIndex(pane, target.index, false) : target.index;
    dispatch({ type: 'moveToPane', tabId, pane: target.paneId, index: at });
  }, [dispatch]);
  const { drag, startDrag } = useTabDrag(onTabDrop);

  // 专注态：记原文标签的 rel，它得是所在栏的当前标签才算数
  const [focusRel, setFocusRel] = useState<string | null>(null);
  const focusPane = focusRel && enabled
    ? state.panes.find(pane => pane.tabs.find(tab => tab.id === pane.activeId)?.rel === focusRel)
    : undefined;
  const focusing = !!focusPane;
  // 一个标签都没开（只有藏起来的宿主标签）就不画标签条：空着的灰条只占地方
  const hasTabs = state.panes.some(pane => pane.tabs.some(tab => !tab.main));
  useEffect(() => {
    if (focusRel && !focusing) setFocusRel(null);
  }, [focusRel, focusing]);
  const exitFocus = useCallback(() => setFocusRel(null), []);
  const focusItemId = focusing && focusRel ? itemIdOfTabRel(focusRel) : null;
  const focusTitle = focusItemId ? items.find(entry => entry.id === focusItemId)?.title ?? t('workspace.source') : null;
  const onFocusChangeRef = useRef(onFocusChange);
  onFocusChangeRef.current = onFocusChange;
  useEffect(() => {
    onFocusChangeRef.current?.(focusTitle != null ? { title: focusTitle, onExit: exitFocus } : null);
  }, [focusTitle, exitFocus]);
  useEffect(() => () => onFocusChangeRef.current?.(null), []);

  const labelOf = useCallback((tab: PageTab) => {
    const date = dateOfTabRel(tab.rel);
    // reviewRel：AI 重写了用户改过的那一天，日期标签上出待审查小点（审查态由 DigestDocument 推）
    if (date) return { title: t('tab', { date: monthDayLabel(date) }), reviewRel: digestRel(date) };
    const itemId = itemIdOfTabRel(tab.rel);
    if (!itemId) return null;
    const item = items.find(entry => entry.id === itemId);
    return { title: item?.title ?? t('workspace.source'), tooltip: item?.title };
  }, [items, t]);

  // 页头日历要的那一份：开着哪些日子、焦点那一栏在看哪天
  const openDates = state.panes.flatMap(pane => pane.tabs.map(tab => dateOfTabRel(tab.rel)))
    .filter((date): date is string => !!date);
  const openDatesKey = openDates.join(',');
  const focusedPane = state.panes.find(pane => pane.id === state.focusedPane) ?? state.panes[0];
  const focusedTab = focusedPane.tabs.find(tab => tab.id === focusedPane.activeId);
  const activeDate = enabled ? (focusedTab ? dateOfTabRel(focusedTab.rel) : null) : narrowDate;
  const onCalendarChangeRef = useRef(onCalendarChange);
  onCalendarChangeRef.current = onCalendarChange;
  useEffect(() => {
    onCalendarChangeRef.current?.({ dates, openDates: openDatesKey ? openDatesKey.split(',') : [], activeDate, onPick: openDate });
  }, [dates, openDatesKey, activeDate, openDate]);
  useEffect(() => () => onCalendarChangeRef.current?.(null), []);
  // 报给 MCP 的 get_app_context：用户此刻在看哪一天的速递
  useEffect(() => {
    publishDigestDate(activeDate);
    return () => publishDigestDate(null, activeDate);
  }, [activeDate]);

  const digest = (paneId: PaneId, date: string) => (
    <DigestDocument
      root={root}
      date={date}
      dates={dates}
      names={names}
      onFocusIn={() => dispatch({ type: 'focusPane', pane: paneId })}
      onOpenPage={openWikiTarget}
      onPickDate={openDate}
      onStart={onStart}
      onShowItems={onShowItems}
    />
  );

  /** 宿主标签（藏起来的）：速递目录；一期都没有时是开启引导 */
  const archive = (paneId: PaneId) => {
    if (!datesLoaded) return null;
    if (dates.length === 0) return digest(paneId, localDate());
    return <DigestArchive root={root} dates={dates} openDates={openDates} onOpen={openDate} />;
  };

  if (!enabled) {
    return <div className="min-h-0 flex-1">{digest(state.focusedPane, narrowDate)}</div>;
  }

  return (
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
          <span className="text-[11px] text-primary [writing-mode:vertical-rl]">{t('workspace.splitOpen')}</span>
        </div>
      )}
      {state.panes.map((pane, paneIndex) => (
        <div
          key={pane.id}
          // 专注态里另一栏藏起来（不卸载：速递编辑器的光标与撤销栈留着）
          className={cn(
            'flex min-w-0 flex-1 flex-col overflow-hidden bg-background',
            paneIndex > 0 && !focusing && 'border-l border-border',
            focusing && pane.id !== focusPane?.id && 'hidden',
          )}
          onMouseDownCapture={() => dispatch({ type: 'focusPane', pane: pane.id })}
        >
          {!focusing && hasTabs && <TabStrip
            pane={pane}
            index={index}
            mainTitle={t('archive.title')}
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
          <div className="relative min-h-0 flex-1">
            {pane.tabs.map(tab => {
              const itemId = itemIdOfTabRel(tab.rel);
              const date = dateOfTabRel(tab.rel);
              const active = tab.id === pane.activeId;
              return (
                // 速递标签常驻（保住编辑器的光标与撤销栈）；目录与原文标签只挂当前那一个：
                // 阅读器挂载即标已看、还要排版，后台标签没必要一直挂着
                <div key={tab.id} hidden={!active} className="h-full">
                  {tab.main ? (active ? archive(pane.id) : null) : date ? digest(pane.id, date) : itemId && active ? (
                    <FeedItemReaderPane
                      itemId={itemId}
                      prevId={null}
                      nextId={null}
                      embedded
                      focus={{
                        focused: focusing && focusPane?.id === pane.id,
                        onToggle: () => {
                          if (focusing) { setFocusRel(null); return; }
                          dispatch({ type: 'focusPane', pane: pane.id });
                          setFocusRel(tab.rel);
                        },
                      }}
                      onOpenItem={id => openItem(id, false)}
                      onOpenInbox={() => dispatch({ type: 'close', tabId: tab.id })}
                      onOpenBook={onOpenBook}
                      onOpenSavedBook={onOpenSavedBook}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

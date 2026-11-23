/**
 * FeedStreamList — 订阅页「动态」的阅读列表（订阅页动态方案批 2，照原型 Main.dc.html 的 `.list / .it`）。
 *
 * 一行一条消息，不按天分组，新 → 旧（页面用 feedTable.streamItems 排好传进来）：
 * - 最左固定 22px 一列（照原型 Feed.dc.html 的 `.gut`），和标题第一行垂直居中：未看放蓝点、已看空着；
 *   悬停 / 键盘聚焦这一行、或已在多选（有任何一行勾上）时，这一列换成勾选框。标题、摘要、来源三行同一条左边线。
 * - 已看 / 未看只靠蓝点区分，标题、摘要、来源的字重和颜色都不随状态变。
 * - 标题是主角（点了开正文），最多两行；标题下摘要最多两行（没有摘要就不占行）。
 * - 小字来源行只一行、放不下从右截断：源图标 + 源名（点了 = 订阅源筛选只留它）· 主题名（只在概览范围）· 时间 · 已收录到「X」（点了整屏阅读）。
 * - 右上角操作组绝对定位、与标题第一行居中，平时隐藏，悬停 / 键盘聚焦 / 收录菜单开着 / 正在收录时出现：
 *   收录（安静款分裂按钮，已收录的不给）、已看 / 未看切换（已收录的不给——「标记未看」会把收录状态冲掉）、
 *   取消订阅这一条的源（文字按钮，toast 带撤销；2026-11-21 起替掉原来的单条「删除」，删除只留在多选浮条里）。
 *   标题那一行始终在右侧让出操作组的宽度，出现 / 消失都不会让文字重新换行；摘要和来源行用满整行。
 * - Shift+点击勾选框连选一段——选择由页面持有（浮条在页面上）。
 *
 * 分批渲染（消息最多几千条，一次全画会卡）：先画前 PAGE_SIZE 条，列表底下放一个哨兵，哨兵进入页面滚动容器
 * （页面传进来的 scrollRoot）往下约一屏的范围时再追加一批，直到画完。不报「还有几条」。
 * - 范围或筛选（页面给的 listKey）一变：条数退回第一批、滚回顶部。
 * - 从正文返回：按 listKey 在模块级记着已加载条数与滚动位置，重新挂载时 key 对得上就恢复，对不上就作废。
 * - 运行环境没有 IntersectionObserver（jsdom）就不分批、直接全画——测分批的用例自己打桩。
 * 页面的「当前全部已看」与 Shift 连选都按全量消息算，不受这里只画了多少条影响。
 *
 * 单行是 memo 组件（StreamRow），回调经 ref 稳定成不变的引用：勾选 / 标已看一行时别的行不重画
 * （进入 / 退出多选那一下所有行跟着变一次，接受）。
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, EyeOff } from '@/components/ui/icons';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { feedFolderOf, formatUpdatedAt, unfiledFolderName } from '@/services/feed/feedTable';
import { itemTime } from '@/services/feed/itemTime';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { CollectSplitButton, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { FeedAvatar } from './FeedAvatar';
import { unsubscribeFeeds } from './feedActions';

/** 平时隐藏、这一行悬停 / 行内有焦点 / 设备没有悬停能力时出现（行要带 `group`） */
const REVEAL = cn(
  'opacity-0 transition-opacity',
  'group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100',
);
/** 悬停 / 行内有焦点 / 设备没有悬停能力时隐去（勾选框出来时让位的蓝点用） */
const HIDE_ON_REVEAL = 'transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:opacity-0';
/** 操作组里的小图标按钮（.ib） */
const ICON_BTN = 'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3';

/** 每批画多少条 */
export const PAGE_SIZE = 100;

/** 最近一次动态列表的样子：哪个范围 + 筛选（listKey）、画到第几条、滚到哪；组件卸载（进正文）后还留着 */
let lastView: { key: string; limit: number; scrollTop: number } | null = null;

/** 忘掉记着的列表位置（测试在用例之间清场用） */
export function resetStreamListMemory() {
  lastView = null;
}

export function FeedStreamList({
  items, feeds, folders, showTopic, selected, scrollRoot, listKey, onToggleRow, onFocusFeed, onOpenItem, onOpenBook, empty,
}: {
  /** 消息，新 → 旧 */
  items: FeedItem[];
  /** meta 行查源名 / 图标用 */
  feeds: Feed[];
  folders: FeedFolder[];
  /** meta 行报主题名：只在概览（全部）范围 */
  showTopic: boolean;
  /** 勾选的消息 id */
  selected: ReadonlySet<string>;
  /**
   * 页面的滚动容器：哨兵的观察根，也是记 / 恢复滚动位置的地方。页面用 state 回调 ref 拿到它再传进来——
   * 子组件的 layout effect 跑在父级 DOM 的 ref 挂上之前，读 ref 对象会读到 null；首帧为 null，挂上后再来一轮。
   */
  scrollRoot: HTMLElement | null;
  /** 当前范围 + 筛选的身份：一变就退回第一批、滚回顶部 */
  listKey: string;
  /** 勾 / 取消勾一行；shift = 按住 Shift 点的（连选一段） */
  onToggleRow: (itemId: string, shift: boolean) => void;
  /** 点源名：订阅源筛选只留这个源 */
  onFocusFeed: (feedId: string) => void;
  onOpenItem: (itemId: string) => void;
  /** 已收录到「X」：整屏阅读这份资料 */
  onOpenBook: (bookId: string) => void;
  /** 没有消息时显示的空态 */
  empty: ReactNode;
}) {
  const { t } = useTranslation('feeds');
  const setItemsStatus = useInboxStore(s => s.setItemsStatus);
  const { busyId, collect, collectTo, dialog } = useCollectItem();
  const savedLabel = useSavedTopicLabel();
  /** 收录 ⌄ 菜单开着的那一行：鼠标移出也别收起操作区 */
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const feedById = new Map(feeds.map(feed => [feed.id, feed]));
  const selecting = items.some(item => selected.has(item.id));

  // ── 分批 ────────────────────────────────────────────────────────────────
  const [paging, setPaging] = useState(() => ({
    key: listKey,
    limit: lastView?.key === listKey ? lastView.limit : PAGE_SIZE,
  }));
  let limit = paging.limit;
  if (paging.key !== listKey) {
    // 范围或筛选变了：渲染期就退回第一批（React 认可的「随 props 重置 state」写法）
    limit = PAGE_SIZE;
    setPaging({ key: listKey, limit });
  }
  const pageable = typeof IntersectionObserver !== 'undefined';
  const shown = pageable ? items.slice(0, limit) : items;
  const hasMore = shown.length < items.length;
  const sentinelRef = useRef<HTMLDivElement>(null);

  // 挂载时 key 对得上就恢复上次的滚动位置（条数已在 useState 初值里恢复），对不上就从顶部开始
  // （滚动容器的 DOM 节点可能被 React 跨视图复用，带着别处的 scrollTop）；之后 key 每变一次就滚回顶部。
  // 这个 layout effect 必须排在下面记位置的那个前面：先定好位置再记。
  const placedKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!scrollRoot) return;
    if (placedKey.current === null) {
      placedKey.current = listKey;
      scrollRoot.scrollTop = lastView?.key === listKey ? lastView.scrollTop : 0;
      return;
    }
    if (placedKey.current === listKey) return;
    placedKey.current = listKey;
    scrollRoot.scrollTop = 0;
  }, [listKey, scrollRoot]);

  // 记下当前的样子，滚动时跟着更新；用 layout effect，卸载时先于 DOM 移除解绑，不会记到被清空后的位置
  useLayoutEffect(() => {
    if (!scrollRoot) return;
    const record = () => { lastView = { key: listKey, limit, scrollTop: scrollRoot.scrollTop }; };
    record();
    scrollRoot.addEventListener('scroll', record, { passive: true });
    return () => scrollRoot.removeEventListener('scroll', record);
  }, [listKey, limit, scrollRoot]);

  // 哨兵进入滚动容器往下约一屏的范围就追加一批。每批画完重建观察者：新观察者会先报一次当前状态，
  // 追加完哨兵还在范围里（这批太矮）就接着加，不用等用户再滚。
  useEffect(() => {
    const target = sentinelRef.current;
    if (!pageable || !hasMore || !target || !scrollRoot) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setPaging(prev => ({ ...prev, limit: prev.limit + PAGE_SIZE }));
      }
    }, { root: scrollRoot, rootMargin: '0px 0px 100% 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [pageable, hasMore, limit, scrollRoot]);

  // ── 稳定回调：页面每次渲染都给新函数，经 ref 转一道，memo 行才不会白白重画 ──────────
  const latest = useRef({ onToggleRow, onFocusFeed, onOpenItem, onOpenBook });
  useLayoutEffect(() => { latest.current = { onToggleRow, onFocusFeed, onOpenItem, onOpenBook }; });
  const toggleRow = useCallback((id: string, shift: boolean) => latest.current.onToggleRow(id, shift), []);
  const focusFeed = useCallback((feedId: string) => latest.current.onFocusFeed(feedId), []);
  const openItem = useCallback((id: string) => latest.current.onOpenItem(id), []);
  const openBook = useCallback((bookId: string) => latest.current.onOpenBook(bookId), []);
  const menuOpenChange = useCallback((id: string, open: boolean) => {
    setMenuOpenId(current => (open ? id : current === id ? null : current));
  }, []);

  const topicName = (feed: Feed | undefined) => {
    const folderId = feed ? feedFolderOf(feed, folders) : null;
    return folderId === null ? unfiledFolderName() : folders.find(folder => folder.id === folderId)?.name ?? unfiledFolderName();
  };

  if (!items.length) return <>{empty}{dialog}</>;

  return (
    <>
      <ul aria-label={t('nav.updates')} className="flex flex-col">
        {shown.map(item => {
          const feed = feedById.get(item.feedId);
          return (
            <StreamRow
              key={item.id}
              item={item}
              feed={feed}
              topic={showTopic ? topicName(feed) : null}
              isSelected={selected.has(item.id)}
              selecting={selecting}
              busy={busyId === item.id}
              menuOpen={menuOpenId === item.id}
              savedLabel={item.status === 'saved' ? savedLabel(item.savedBookId) : ''}
              onToggleRow={toggleRow}
              onFocusFeed={focusFeed}
              onOpenItem={openItem}
              onOpenBook={openBook}
              onCollect={collect}
              onCollectTo={collectTo}
              onMenuOpenChange={menuOpenChange}
              onSetStatus={setItemsStatus}
            />
          );
        })}
      </ul>
      {hasMore && <div ref={sentinelRef} aria-hidden="true" data-stream-sentinel="" className="h-px" />}
      {dialog}
    </>
  );
}

/** 一行消息。props 全是值或稳定引用：别的行勾选 / 改状态时这一行不重画 */
const StreamRow = memo(function StreamRow({
  item, feed, topic, isSelected, selecting, busy, menuOpen, savedLabel: label,
  onToggleRow, onFocusFeed, onOpenItem, onOpenBook, onCollect, onCollectTo, onMenuOpenChange, onSetStatus,
}: {
  item: FeedItem;
  feed: Feed | undefined;
  /** meta 行报的主题名；null = 不报（主题范围） */
  topic: string | null;
  isSelected: boolean;
  /** 列表里有任何一行勾上了：所有行都亮出勾选框 */
  selecting: boolean;
  /** 这一行正在收录 */
  busy: boolean;
  /** 这一行的收录 ⌄ 菜单开着 */
  menuOpen: boolean;
  /** 已收录去向的说法（没收录给空串） */
  savedLabel: string;
  onToggleRow: (itemId: string, shift: boolean) => void;
  onFocusFeed: (feedId: string) => void;
  onOpenItem: (itemId: string) => void;
  onOpenBook: (bookId: string) => void;
  onCollect: (itemId: string) => Promise<void>;
  onCollectTo: (itemId: string) => Promise<void>;
  onMenuOpenChange: (itemId: string, open: boolean) => void;
  onSetStatus: (ids: string[], status: 'seen' | 'unseen') => Promise<unknown>;
}) {
  const { t } = useTranslation('feeds');
  const unseen = item.status === 'unseen';
  const saved = item.status === 'saved';
  const keep = busy || menuOpen;
  const showBox = selecting || isSelected;
  return (
    <li
      data-feed-item={item.id}
      data-selected={isSelected || undefined}
      className={cn(
        'group relative flex gap-2.5 rounded-lg border-b border-border-soft py-3.5 pr-2.5 pl-1 transition-colors hover:bg-hover',
        isSelected && 'bg-primary/5 hover:bg-primary/6',
      )}
    >
      {/* 左侧固定列：高度 = 标题行高，蓝点和勾选框叠在同一位置、都与标题第一行居中 */}
      <div data-row-gutter="" className="relative h-5 w-[22px] shrink-0">
        {unseen && (
          <span className={cn('absolute inset-0 flex items-center justify-center', showBox ? 'opacity-0' : HIDE_ON_REVEAL)}>
            <span role="img" aria-label={t('filter.status.unseen')} title={t('filter.status.unseen')} className="size-1.5 rounded-full bg-primary" />
          </span>
        )}
        <div className={cn('absolute inset-0 flex items-center justify-center', !showBox && REVEAL)}>
          <Checkbox
            aria-label={t('selectItem', { title: item.title })}
            checked={isSelected}
            onClick={event => onToggleRow(item.id, event.shiftKey)}
          />
        </div>
      </div>

      <div className="min-w-0 flex-1">
        {/* 右侧始终让出操作组的宽度（收录 ⌄ + 已看图标钮 + 「取消订阅」文字钮约 150px），操作组出现 / 消失不重新换行 */}
        <div data-title-row="" className="pr-[160px]">
          <button
            type="button"
            onClick={() => onOpenItem(item.id)}
            className="block max-w-full rounded-sm text-left text-ui leading-5 font-semibold text-foreground underline-offset-[3px] outline-hidden decoration-border hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="line-clamp-2">{item.title}</span>
          </button>
        </div>
        {item.summary && (
          <p className="mt-1 line-clamp-2 text-xs leading-prose text-muted-foreground">
            {item.summary}
          </p>
        )}
        <div className="mt-2 flex items-center gap-1.5 overflow-hidden text-meta whitespace-nowrap text-muted-foreground">
          <button
            type="button"
            title={t('stream.onlyThisFeed')}
            onClick={() => onFocusFeed(item.feedId)}
            className="inline-flex min-w-0 items-center gap-1.5 rounded-sm text-fg-2 underline-offset-2 outline-hidden hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FeedAvatar feed={feed} className="size-4 rounded-sm text-tiny" />
            <span className="min-w-0 truncate">{feed?.title ?? t('reader.unknownSource')}</span>
          </button>
          {topic !== null && <><Sep /><span>{topic}</span></>}
          <Sep />
          {/* 时间按画这一行时的当前时间说（今天 / 昨天）；行是 memo 的，不随页面每次渲染重算 */}
          <span className="tabular-nums">{formatUpdatedAt(itemTime(item), Date.now())}</span>
          {saved && (
            <>
              <Sep />
              {item.savedBookId ? (
                <button
                  type="button"
                  title={t('collect.openSource')}
                  onClick={() => onOpenBook(item.savedBookId!)}
                  className="rounded-sm text-primary underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {label === t('collect.unsorted') ? t('collect.savedToUnsorted') : t('collect.savedTo', { label })}
                </button>
              ) : <span className="text-primary">{t('stream.saved')}</span>}
            </>
          )}
        </div>
      </div>

      {/* 右上角绝对定位：24px 高的按钮与标题第一行（上内边 14、行高 20）居中 → top 12px */}
      <div
        data-row-actions=""
        className={cn(
          'absolute top-3 right-2 flex items-center gap-0.5',
          keep ? 'opacity-100' : cn(REVEAL, 'pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto [@media(hover:none)]:pointer-events-auto'),
        )}
      >
        {!saved && (
          <CollectSplitButton
            variant="quiet"
            className="[&_button]:font-normal"
            busy={busy}
            onCollect={() => void onCollect(item.id)}
            onCollectTo={() => void onCollectTo(item.id)}
            onMenuOpenChange={open => onMenuOpenChange(item.id, open)}
          />
        )}
        {!saved && (
          <button
            type="button"
            aria-label={unseen ? t('bulk.markSeen') : t('stream.markUnseen')}
            title={unseen ? t('bulk.markSeen') : t('stream.markUnseen')}
            onClick={() => void onSetStatus([item.id], unseen ? 'seen' : 'unseen')}
            className={ICON_BTN}
          >
            {unseen ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
          </button>
        )}
        {feed && (
          <button
            type="button"
            aria-label={t('discover.unsubscribeAria', { title: feed.title })}
            title={t('discover.unsubscribeAria', { title: feed.title })}
            onClick={() => unsubscribeFeeds([feed])}
            className="flex h-6 shrink-0 items-center rounded-md px-2 text-xs text-muted-foreground outline-hidden transition-colors hover:bg-destructive/8 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('discover.unsubscribe')}
          </button>
        )}
      </div>
    </li>
  );
});



function Sep() {
  return <span aria-hidden="true" className="text-border">·</span>;
}

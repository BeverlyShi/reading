/**
 * FeedStreamList — 订阅页「动态」的阅读列表（订阅页动态方案批 2，照原型 Main.dc.html 的 `.list / .it`）。
 *
 * 时间线（2026-11-29 订阅页时间线改版，原型 https://claude.ai/artifact/DFt5QD6zaBwRg86QnnMu1G），新 → 旧（页面用 feedTable.streamItems 排好传进来），
 * 按天分段，三列对齐：左列更新时间 HH:mm | 轨道（竖线 + 节点）| 内容。
 * - 每天一个吸顶的日期头：左列 22px 大号日数字（设计规范例外），轨道上一颗实心节点，右边「今天 / 昨天 / 11月」+ 灰字「11月 · 周日」；
 *   这天有未看时悬停出「这天全部已看」（按全量消息算，不受分批影响）。
 * - 节点就是已看状态：未看近黑实心点、已看空心灰圈；悬停 / 键盘聚焦这一行、或已在多选（有任何一行勾上）时换成勾选框。
 * - 标题是主角（点了开正文），最多两行；标题下摘要最多两行（没有摘要就不占行）。
 * - 小字来源行只一行、放不下从右截断：源图标 + 源名（点了 = 订阅源筛选只留它）· 已收录到「X」（点了整屏阅读）。
 *   不报分类；时间在左列，来源行不再重复。
 * - 外刊一期（magazineIssueFormat 认得出的整本 EPUB / PDF）：封面位色块 + 标题 + 「EPUB 外刊整期」，不显示文件大小（摘要里那句不用）。
 * - 右上角操作组绝对定位、与标题第一行居中，平时隐藏，悬停 / 键盘聚焦 / 收录菜单开着 / 正在收录时出现：
 *   收录（安静款分裂按钮，已收录的不给）、已看 / 未看切换（已收录的不给——「标记未看」会把收录状态冲掉）、
 *   取消订阅这一条的源（文字按钮，toast 带撤销；删除只留在多选浮条里）。
 *   标题那一行始终在右侧让出操作组的宽度，出现 / 消失都不会让文字重新换行；摘要和来源行用满整行。
 * - Shift+点击勾选框连选一段——选择由页面持有（浮条在页面上）。
 *
 * 分批渲染（消息最多几千条，一次全画会卡）：先画前 PAGE_SIZE 条，列表底下放一个哨兵，哨兵进入页面滚动容器
 * （页面传进来的 scrollRoot）往下约一屏的范围时再追加一批，直到画完。不报「还有几条」。
 * 一批只画够一屏多一点（2026-12-09 从 100 降到 24）：切到订阅那一下要同步建完首批，100 条约 3300 个节点，
 * 云端实测点侧栏到画面有变化要 260ms；首批小了，切过去的开销固定在一屏，下面的由哨兵在之后几帧里一批批补上。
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
import { BookOpen, CheckCheck, Eye, EyeOff } from '@/components/ui/icons';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { useListMotion } from '@/lib/listMotion';
import { formatClock, formatDayHeading, type DayHeading } from '@/services/feed/formatTime';
import { itemTime, startOfDay } from '@/services/feed/itemTime';
import { magazineIssueFormat } from '@/services/feed/magazineFeeds';
import type { Feed, FeedItem } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { CollectSplitButton, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { FeedAvatar } from './FeedAvatar';
import { markItemsSeen, unsubscribeFeeds } from './feedActions';
import { getStreamListView, setStreamListView } from './streamListMemory';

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
export const PAGE_SIZE = 24;

// 记着的列表位置在 streamListMemory（点侧栏进订阅时 App 要清它）；测试从这里拿清场函数
export { resetStreamListMemory } from './streamListMemory';

export function FeedStreamList({
  items, feeds, selected, scrollRoot, listKey, onToggleRow, onFocusFeed, onOpenItem, onOpenBook, empty,
}: {
  /** 消息，新 → 旧 */
  items: FeedItem[];
  /** meta 行查源名 / 图标用 */
  feeds: Feed[];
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
    limit: getStreamListView()?.key === listKey ? getStreamListView()!.limit : PAGE_SIZE,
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
      const remembered = getStreamListView();
      scrollRoot.scrollTop = remembered?.key === listKey ? remembered.scrollTop : 0;
      return;
    }
    if (placedKey.current === listKey) return;
    placedKey.current = listKey;
    scrollRoot.scrollTop = 0;
  }, [listKey, scrollRoot]);

  // 记下当前的样子，滚动时跟着更新；用 layout effect，卸载时先于 DOM 移除解绑，不会记到被清空后的位置
  useLayoutEffect(() => {
    if (!scrollRoot) return;
    const record = () => setStreamListView({ key: listKey, limit, scrollTop: scrollRoot.scrollTop });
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

  // 按天分段：只分已画出来的这一批；整天的未看（「这天全部已看」）按全量消息算
  const now = Date.now();
  const days: { key: number; items: FeedItem[] }[] = [];
  for (const item of shown) {
    const key = startOfDay(itemTime(item));
    const last = days[days.length - 1];
    if (last?.key === key) last.items.push(item);
    else days.push({ key, items: [item] });
  }
  const unseenByDay = new Map<number, string[]>();
  for (const item of items) {
    if (item.status !== 'unseen') continue;
    const key = startOfDay(itemTime(item));
    unseenByDay.set(key, [...(unseenByDay.get(key) ?? []), item.id]);
  }
  const lastId = shown[shown.length - 1]?.id;
  // 标已看 / 收录后在当前筛选下消失的几行：下面的行 FLIP 上移，新补进来的行淡入。
  // key 带上 listKey：换范围 / 筛选、翻下一批、刷新进来一大片都算整表变化，不动
  const { ref: streamRef, entering } = useListMotion<HTMLDivElement>(shown.map(item => `${listKey}\u0000${item.id}`));

  if (!items.length) return <>{empty}{dialog}</>;

  return (
    <>
      <div ref={streamRef} role="region" aria-label={t('nav.updates')} className="flex flex-col">
        {days.map((day, index) => {
          const heading = formatDayHeading(day.key, now);
          const dayUnseen = unseenByDay.get(day.key) ?? [];
          return (
            <section key={day.key} aria-label={heading.full} data-day={day.key}>
              <DayHeader
                heading={heading}
                first={index === 0}
                unseenIds={dayUnseen}
                markLabel={t('stream.markDaySeenAria', { day: heading.full })}
                markText={t('stream.markDaySeen')}
              />
              <ul className="flex flex-col">
                {day.items.map(item => (
                  <StreamRow
                    key={item.id}
                    item={item}
                    entering={entering.has(`${listKey}\u0000${item.id}`)}
                    feed={feedById.get(item.feedId)}
                    last={item.id === lastId && !hasMore}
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
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {hasMore && <div ref={sentinelRef} aria-hidden="true" data-stream-sentinel="" className="h-px" />}
      {dialog}
    </>
  );
}

/** 时间线三列：时间 | 轨道 | 内容。日期头与每一行共用，轨道上的节点才对得齐 */
const TIMELINE_COLS = 'grid grid-cols-[52px_22px_minmax(0,1fr)] gap-x-2.5';
/** 轨道竖线：画在轨道列的正中，日期头和行各画自己那一段，接起来是一条（日期头的那段要伸进上下内边距 pt-5 / pb-2） */
const RAIL_LINE = 'before:absolute before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-border';
// design-token-exception: 时间线日期头的大号日数字 22（同页头页面名 DOC_H1），整个列表里最醒目的字
const DAY_NUMBER = 'text-right text-[22px] leading-none font-semibold tabular-nums text-foreground';

/** 一天的日期头：吸顶；左列大号日数字，轨道上一颗实心节点，右边「今天 / 11月」+ 灰字；有未看时悬停出「这天全部已看」 */
function DayHeader({ heading, first, unseenIds, markLabel, markText }: {
  heading: DayHeading;
  /** 列表第一天：竖线从节点往下画，上面不出头 */
  first: boolean;
  unseenIds: string[];
  markLabel: string;
  markText: string;
}) {
  return (
    <div
      data-day-header=""
      data-flip-key={`day:${heading.full}`}
      className={cn(TIMELINE_COLS, 'group/day sticky top-0 z-[1] items-center bg-background pb-2', first ? 'pt-1' : 'pt-5')}
    >
      <span aria-hidden="true" className={DAY_NUMBER}>{heading.day}</span>
      <div aria-hidden="true" className={cn('relative flex items-center justify-center self-stretch', RAIL_LINE, first ? 'before:top-1/2 before:-bottom-2' : 'before:-top-5 before:-bottom-2')}>
        <span className="relative size-2.5 rounded-full bg-primary ring-2 ring-background" />
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="flex min-w-0 items-baseline gap-2">
          <span className="sr-only">{heading.full}</span>
          <span aria-hidden="true" className="text-sm font-semibold text-foreground">{heading.title}</span>
          <span aria-hidden="true" className="truncate text-meta text-muted-foreground">{heading.sub}</span>
        </h2>
        {unseenIds.length > 0 && (
          <button
            type="button"
            aria-label={markLabel}
            onClick={() => void markItemsSeen(unseenIds)}
            className={cn(
              'ml-auto flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
              'opacity-0 group-hover/day:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
            )}
          >
            <CheckCheck className="size-3" />{markText}
          </button>
        )}
      </div>
    </div>
  );
}

/** 一行消息。props 全是值或稳定引用：别的行勾选 / 改状态时这一行不重画 */
const StreamRow = memo(function StreamRow({
  item, entering, feed, last, isSelected, selecting, busy, menuOpen, savedLabel: label,
  onToggleRow, onFocusFeed, onOpenItem, onOpenBook, onCollect, onCollectTo, onMenuOpenChange, onSetStatus,
}: {
  item: FeedItem;
  /** 刚补进可见列表的一行：150ms 淡入 */
  entering: boolean;
  feed: Feed | undefined;
  /** 整条时间线的最后一行：竖线到节点为止 */
  last: boolean;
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
  // 外刊一期（整本 EPUB / PDF）：摘要是「EPUB · 5.7 MB」，不显示；换成封面位 + 格式色块
  const issueFormat = magazineIssueFormat(item.link);

  const titleButton = (
    <div data-title-row="" className="pr-[160px]">
      <button
        type="button"
        onClick={() => onOpenItem(item.id)}
        className="block max-w-full rounded-sm text-left text-ui leading-5 font-semibold text-foreground underline-offset-[3px] outline-hidden decoration-border hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="line-clamp-2">{item.title}</span>
      </button>
    </div>
  );

  const metaRow = (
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
  );

  return (
    <li
      data-feed-item={item.id}
      data-flip-key={item.id}
      data-selected={isSelected || undefined}
      className={cn(
        TIMELINE_COLS,
        'group relative scroll-mt-14 rounded-lg transition-colors hover:bg-hover',
        isSelected && 'bg-primary/5 hover:bg-primary/6',
        entering && 'motion-enter',
      )}
    >
      {/* 左列：更新时间，与标题第一行对齐（哪一天由日期头说） */}
      <span data-row-time="" className="pt-3.5 text-right text-meta leading-5 text-fg-4 tabular-nums">
        {formatClock(itemTime(item))}
      </span>

      {/* 轨道列：竖线 + 节点；节点就是已看状态（未看实心、已看空心），悬停 / 聚焦 / 多选时换成勾选框 */}
      <div className={cn('relative pt-3.5', RAIL_LINE, last ? 'before:top-0 before:h-6' : 'before:inset-y-0')}>
        <div data-row-gutter="" className="relative h-5 w-[22px] shrink-0">
          <span className={cn('absolute inset-0 flex items-center justify-center', showBox ? 'opacity-0' : HIDE_ON_REVEAL)}>
            {unseen ? (
              <span role="img" aria-label={t('filter.status.unseen')} title={t('filter.status.unseen')} className="size-1.5 rounded-full bg-primary ring-2 ring-background" />
            ) : (
              <span aria-hidden="true" className="size-1.5 rounded-full border border-fg-5 bg-background ring-2 ring-background" />
            )}
          </span>
          <div className={cn('absolute inset-0 flex items-center justify-center', !showBox && REVEAL)}>
            <Checkbox
              aria-label={t('selectItem', { title: item.title })}
              checked={isSelected}
              onClick={event => onToggleRow(item.id, event.shiftKey)}
              className="bg-background"
            />
          </div>
        </div>
      </div>

      <div className="min-w-0 border-b border-border-soft py-3.5 pr-2.5 group-hover:border-transparent group-data-selected:border-transparent">
        {issueFormat ? (
          <div className="flex items-start gap-3">
            {/* 封面位：列表里还没下载这一期，拿不到封面，用格式色块占位；点了同标题（杂志模式打开） */}
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={() => onOpenItem(item.id)}
              className="flex h-14 w-[42px] shrink-0 items-center justify-center rounded-xs bg-type-epub/12 text-type-epub shadow-card transition-shadow hover:shadow-raise"
            >
              <BookOpen className="size-4" />
            </button>
            <div className="min-w-0 flex-1">
              {titleButton}
              <div className="mt-1 flex items-center gap-1.5 text-meta text-muted-foreground">
                <span className="rounded-xs bg-type-epub/12 px-1 text-tiny text-type-epub">{issueFormat.toUpperCase()}</span>
                <span>{t('stream.issue')}</span>
              </div>
              {metaRow}
            </div>
          </div>
        ) : (
          <>
            {titleButton}
            {item.summary && (
              <p className="mt-1 line-clamp-2 text-xs leading-prose text-muted-foreground">
                {item.summary}
              </p>
            )}
            {metaRow}
          </>
        )}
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

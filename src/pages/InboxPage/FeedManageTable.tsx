/**
 * FeedManageTable — 「管理订阅」的订阅源表格（订阅页动态与管理订阅方案批 3 §3.1，照原型 Main.dc.html 的 `.tbl`）。
 *
 * 一个订阅源一行，列出范围内**全部**源（不看时间、消息状态）：
 * 勾选 | 订阅源（头像 + 名字 + 未看小蓝点；点名字 = 回动态只看它）| 所在主题（chip + ⌄，点开 TopicPicker 选中即移动，可改主题名）|
 * 最近更新（最新一条的相对时间，悬停「最近一条发布于 M月D日」；没有消息「还没有消息」；≥30 天灰掉）|
 * 状态（正常 / 已暂停 / 拉取失败，暂停优先；拉取失败带重试）| ⋯（FeedRowMenu，重命名就地把源名换成输入框）。
 * 订阅源与最近更新的表头可点排序（再点换方向）。
 *
 * 重试：点了「正在重试…」（转圈、不能重复点）→ 成功「重试成功」约 3 秒后回「正常」，toast；失败「重试失败」，
 * 重试图标留着可再点，悬停看失败原因，toast 带原因。重试中 / 刚成功 / 刚失败是这张表自己的内存态，换页就忘。
 *
 * 状态按 design-spec 1.3「彩点 + 灰字」：圆点上语义色，文字一律灰。
 *
 * 表格是 CSS grid（表头与行共用一份列模板），样式照 shadcn Table：外框 `rounded-xl border`、表头 40 高 `bg-muted/50`
 * 12px 灰字、行高 48。勾选列常显：Shift+点击连选一段，表头勾选框全选当前可见行（部分选中显示横杠）；选择由页面持有（浮条在页面上）。
 *
 * 分批渲染（源多了一次全画会卡）：先画前 PAGE_SIZE 行，表格底下放一个哨兵，进入页面滚动容器往下约一屏就再追加一批，
 * 直到画完；筛选或排序（页面给的 listKey）一变退回第一批。不报「还有几行」。表头全选、Shift 连选按全部行算，不管眼下画了多少。
 * 表头吸顶：外框用 overflow-clip 而不是 overflow-auto（后者自成滚动容器，sticky 就只在框里粘），横向放不下由页面滚动容器横滚。
 * 运行环境没有 IntersectionObserver（jsdom）就不分批、直接全画。
 *
 * 行怎么筛、怎么排都在 feed/feedTable 的 manageRows 里，这里只管画。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, ChevronDown, ChevronsUpDown, Loader2, RotateCw } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { unfiledFolderName, type FeedSort, type ManageRow } from '@/services/feed/feedTable';
import { formatAgo, formatMonthDay, STALE_AFTER_MS } from '@/services/feed/formatTime';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { FeedAvatar } from './FeedAvatar';
import { FeedRowMenu, RenameInput } from './FeedRowMenu';
import { TopicPicker } from './TopicPicker';
import { createTopicAndMove, moveFeeds, deleteTopic, renameTopic } from './feedActions';

/** 列模板：勾选 | 订阅源 | 所在主题 | 最近更新 | 状态 | ⋯ */
const COLS = 'grid-cols-[44px_minmax(220px,1.6fr)_160px_150px_130px_48px]';

export const ROW = 'grid min-h-10 items-center border-t border-border/60 text-xs';
export const CELL = 'flex min-w-0 items-center gap-2 px-2.5';
export const CHIP = 'inline-flex h-[22px] max-w-full shrink-0 items-center rounded-full bg-muted px-2 text-[11px] whitespace-nowrap text-foreground/70';
/** 所在主题：可点的 chip（带 ⌄），点开主题选择器 */
const CHIP_BTN = 'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full bg-muted pr-1.5 pl-2.5 text-[11px] whitespace-nowrap text-foreground/70 outline-hidden transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:text-foreground';
const SORT_BTN = 'inline-flex items-center gap-1 rounded-sm text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';
/** 每批画多少行 */
export const MANAGE_PAGE_SIZE = 50;
/** 「重试成功」停留多久再回「正常」 */
const RETRY_OK_MS = 3000;

/** 重试的内存态：正在重试 / 刚成功（几秒后清掉）/ 刚失败（留到下次重试或换页） */
type RetryState = 'busy' | 'ok' | 'fail';

function SortIcon({ active, dir }: { active: boolean; dir: FeedSort['dir'] }) {
  if (!active) return <ChevronsUpDown aria-hidden="true" className="size-2.5" />;
  return dir === 'desc' ? <ArrowDown aria-hidden="true" className="size-2.5" /> : <ArrowUp aria-hidden="true" className="size-2.5" />;
}

/** 所在主题一格：chip 点开 TopicPicker，选了就移动（带撤销）；铅笔给主题改名（全局） */
function TopicCell({ feed, folderId, folders }: { feed: Feed; folderId: string | null; folders: FeedFolder[] }) {
  const { t } = useTranslation('feeds');
  const [open, setOpen] = useState(false);
  const name = folderId === null ? unfiledFolderName() : folders.find(f => f.id === folderId)?.name ?? unfiledFolderName();
  return (
    <TopicPicker
      folders={folders}
      current={folderId}
      open={open}
      onOpenChange={setOpen}
      onPick={target => void moveFeeds([feed.id], target)}
      onCreate={topic => void createTopicAndMove([feed.id], topic)}
      onRename={renameTopic}
      onDelete={folderId => void deleteTopic(folderId)}
      trigger={(
        <button type="button" title={name} aria-label={t('manage.folderChipAria', { name })} className={CHIP_BTN}>
          <span className="min-w-0 truncate">{name}</span>
          <ChevronDown aria-hidden="true" className="size-2.5 shrink-0" />
        </button>
      )}
    />
  );
}

/** 状态一格：彩点 + 灰字；拉取失败后面跟重试图标 */
function StatusCell({ row, retry, onRetry }: { row: ManageRow; retry: RetryState | undefined; onRetry: () => void }) {
  const { t } = useTranslation('feeds');
  const { feed, health } = row;
  const label = (dot: string, text: string, title?: string) => (
    <span title={title} className="inline-flex min-w-0 items-center gap-1.5 text-[11px] whitespace-nowrap text-muted-foreground">
      <span aria-hidden="true" className={cn('size-[7px] shrink-0 rounded-full', dot)} />
      {text}
    </span>
  );

  if (health === 'paused') return label('bg-muted-foreground/50', t('filter.health.paused'));
  if (retry === 'busy') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[11px] whitespace-nowrap text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-2.5 shrink-0 animate-spin" />{t('manage.retrying')}
      </span>
    );
  }
  if (retry === 'ok') return label('bg-success', t('manage.retryOk'));
  if (health !== 'failing') return label('bg-success', t('filter.health.ok'));
  return (
    <>
      {label('bg-destructive', retry === 'fail' ? t('manage.retryFailed') : t('filter.health.failing'), feed.lastError || t('manage.failingHint'))}
      <button
        type="button"
        title={t('manage.retry')}
        aria-label={t('manage.retryAria', { title: feed.title })}
        onClick={onRetry}
        className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <RotateCw className="size-3" />
      </button>
    </>
  );
}

export function FeedManageTable({
  rows, folders, sort, onSort, selected, onToggleRow, onToggleAll, onUnsubscribe, onFocusFeed, scrollRoot = null, listKey = '', empty,
}: {
  rows: ManageRow[];
  folders: FeedFolder[];
  sort: FeedSort;
  onSort: (sort: FeedSort) => void;
  /** 勾选的订阅源 id */
  selected: ReadonlySet<string>;
  /** 勾 / 取消勾一行；shift = 按住 Shift 点的（连选一段） */
  onToggleRow: (feedId: string, shift: boolean) => void;
  /** 表头勾选框：全选 / 全不选当前可见行 */
  onToggleAll: () => void;
  /** 行 ⋯「取消订阅」：交给页面（立即生效、带撤销） */
  onUnsubscribe: (feed: Feed) => void;
  /** 点源名：回动态、只看这个源 */
  onFocusFeed: (feedId: string) => void;
  /** 页面的滚动容器：分批加载的观察根 */
  scrollRoot?: HTMLElement | null;
  /** 筛选 + 排序的身份：一变就退回第一批 */
  listKey?: string;
  /** 没有行时表头下面显示的空态 */
  empty: ReactNode;
}) {
  const { t } = useTranslation('feeds');
  const retryFeed = useInboxStore(s => s.retryFeed);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [retry, setRetry] = useState<Record<string, RetryState>>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const allSelected = rows.length > 0 && rows.every(row => selected.has(row.feed.id));
  const someSelected = !allSelected && rows.some(row => selected.has(row.feed.id));
  const now = Date.now();

  // ── 分批 ────────────────────────────────────────────────────────────────
  const [paging, setPaging] = useState(() => ({ key: listKey, limit: MANAGE_PAGE_SIZE }));
  let limit = paging.limit;
  if (paging.key !== listKey) {
    // 筛选或排序变了：渲染期就退回第一批（React 认可的「随 props 重置 state」写法）
    limit = MANAGE_PAGE_SIZE;
    setPaging({ key: listKey, limit });
  }
  const pageable = typeof IntersectionObserver !== 'undefined';
  const shown = pageable ? rows.slice(0, limit) : rows;
  const hasMore = shown.length < rows.length;
  const sentinelRef = useRef<HTMLDivElement>(null);

  // 哨兵进入滚动容器往下约一屏就追加一批；每批画完重建观察者，这批太矮哨兵还在范围里就接着加
  useEffect(() => {
    const target = sentinelRef.current;
    if (!pageable || !hasMore || !target || !scrollRoot) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setPaging(prev => ({ ...prev, limit: prev.limit + MANAGE_PAGE_SIZE }));
    }, { root: scrollRoot, rootMargin: '0px 0px 100% 0px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [pageable, hasMore, limit, scrollRoot]);

  useEffect(() => {
    const pending = timers.current;
    return () => { for (const timer of pending) clearTimeout(timer); };
  }, []);

  const setRetryOf = (feedId: string, state: RetryState | null) => setRetry(prev => {
    const next = { ...prev };
    if (state) next[feedId] = state; else delete next[feedId];
    return next;
  });

  const runRetry = async (feed: Feed) => {
    if (retry[feed.id] === 'busy') return;
    setRetryOf(feed.id, 'busy');
    const result = await retryFeed(feed.id);
    if (result.ok) {
      setRetryOf(feed.id, 'ok');
      toast(t('manage.retryOkToast', { title: feed.title }));
      const timer = setTimeout(() => { timers.current.delete(timer); setRetryOf(feed.id, null); }, RETRY_OK_MS);
      timers.current.add(timer);
    } else {
      setRetryOf(feed.id, 'fail');
      toast.error(t('manage.retryFailedToast', { title: feed.title, reason: result.error ?? t('errors.fetchFailed') }));
    }
  };

  const sortBy = (key: FeedSort['key']) => {
    if (key === 'name') onSort({ key, dir: sort.key === 'name' && sort.dir === 'asc' ? 'desc' : 'asc' });
    else onSort({ key, dir: sort.key === 'time' && sort.dir === 'desc' ? 'asc' : 'desc' });
  };
  const ariaSort = (key: FeedSort['key']) =>
    (sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');

  return (
    <div className="min-w-[860px] overflow-clip rounded-xl border border-border">
      <div role="table" aria-label={t('filter.feed')}>
        {/* 吸顶：底色要实，滚过去的行不能从表头底下透出来（与 bg-muted/50 叠在白底上同色） */}
        <div role="row" className={cn('sticky top-0 z-10 grid min-h-9 items-center rounded-t-xl bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))] text-[11px] text-muted-foreground', COLS)}>
          <div role="columnheader" className="flex items-center justify-center">
            <Checkbox
              aria-label={t('selectAll')}
              checked={allSelected}
              indeterminate={someSelected}
              disabled={!rows.length}
              onClick={onToggleAll}
            />
          </div>
          <div role="columnheader" aria-sort={ariaSort('name')} className={CELL}>
            <button type="button" onClick={() => sortBy('name')} className={SORT_BTN}>
              <span className="truncate">{t('filter.feed')}</span><SortIcon active={sort.key === 'name'} dir={sort.dir} />
            </button>
          </div>
          <div role="columnheader" className={CELL}><span className="truncate">{t('manage.columns.folder')}</span></div>
          <div role="columnheader" aria-sort={ariaSort('time')} className={CELL}>
            <button type="button" onClick={() => sortBy('time')} className={SORT_BTN}>
              <span className="truncate">{t('manage.columns.updated')}</span><SortIcon active={sort.key === 'time'} dir={sort.dir} />
            </button>
          </div>
          <div role="columnheader" className={CELL}><span className="truncate">{t('filter.statusLabel')}</span></div>
          <div role="columnheader" aria-label={t('manage.columns.actions')} />
        </div>

        {rows.length === 0 ? empty : shown.map(row => {
          const { feed, latestAt } = row;
          const isSelected = selected.has(feed.id);
          const stale = latestAt !== null && now - latestAt >= STALE_AFTER_MS;
          return (
            <div
              key={feed.id}
              role="row"
              aria-selected={isSelected}
              data-feed-row={feed.id}
              className={cn(ROW, 'min-h-10 hover:bg-muted/40', isSelected && 'bg-primary/4 hover:bg-primary/6', COLS)}
            >
              <div role="cell" className="flex items-center justify-center">
                <Checkbox
                  aria-label={t('selectItem', { title: feed.title })}
                  checked={isSelected}
                  onClick={event => onToggleRow(feed.id, event.shiftKey)}
                />
              </div>
              <div role="cell" className={CELL}>
                <FeedAvatar feed={feed} className="size-5 rounded-sm text-[10px]" />
                {renaming === feed.id ? (
                  <RenameInput feed={feed} onDone={() => setRenaming(null)} className="min-w-0 flex-1 text-xs" />
                ) : (
                  <button
                    type="button"
                    title={t('manage.onlyThisFeed')}
                    onClick={() => onFocusFeed(feed.id)}
                    className="min-w-0 truncate rounded-sm text-left underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {feed.title}
                  </button>
                )}
                {row.hasUnseen && (
                  <span role="img" aria-label={t('manage.hasUnseen', { title: feed.title })} className="size-1.5 shrink-0 rounded-full bg-primary" />
                )}
              </div>
              <div role="cell" className={CELL}>
                <TopicCell feed={feed} folderId={row.folderId} folders={folders} />
              </div>
              <div role="cell" className={CELL}>
                <span
                  data-stale={stale || undefined}
                  title={latestAt === null ? undefined : t('manage.latestAt', { date: formatMonthDay(latestAt, now) })}
                  className={cn('text-[11px] whitespace-nowrap tabular-nums', stale ? 'text-muted-foreground/60' : 'text-foreground/70')}
                >
                  {latestAt === null ? t('manage.noItems') : formatAgo(latestAt, now)}
                </span>
              </div>
              <div role="cell" className={cn(CELL, 'gap-1')}>
                <StatusCell row={row} retry={retry[feed.id]} onRetry={() => void runRetry(feed)} />
              </div>
              <div role="cell" className="flex items-center justify-center">
                <FeedRowMenu
                  feed={feed}
                  folderId={row.folderId}
                  folders={folders}
                  hasUnseen={row.hasUnseen}
                  onRename={() => setRenaming(feed.id)}
                  onUnsubscribe={() => onUnsubscribe(feed)}
                />
              </div>
            </div>
          );
        })}
      </div>
      {hasMore && <div ref={sentinelRef} aria-hidden="true" className="h-px" />}
    </div>
  );
}

/**
 * FeedSourceTable — 订阅源表格（订阅页表格化方案 §3，照原型 Main.dc.html 的 `.tbl`）。
 *
 * 一个订阅源一行：订阅源（展开箭头 + 图标 + 名称 + 红点 + 「已暂停」+ 连续失败 ≥3 次的「拉取失败」）｜所在主题（只在全部页）｜消息（筛选范围内最新一条）｜
 * 更新时间｜收录状态。展开箭头只在命中 >1 条时出现，展开后在行下列出其余命中的消息。
 * 点源名 = 订阅源筛选只留这个源（进消息模式）；点消息标题开正文；收录列与条目列表同一套（已收录标签常驻，未收录的安静款「收录 ⌄」悬停才出）。
 *
 * 表格是 CSS grid（表头与行共用一份列模板），样式照 shadcn Table：外框 `rounded-xl border`、表头 40 高 `bg-muted/50`
 * 12px 灰字、行高 46。
 *
 * 最左是勾选列（常显）：Shift+点击连选一段，表头勾选框全选当前可见行（部分选中显示横杠）；展开出来的消息行不可勾。
 * 选择本身由页面持有（浮条在页面上）。所在主题 chip 点开是 TopicPicker；最右的「⋯」见 FeedRowMenu，
 * 重命名就地把源名换成输入框。
 *
 * 行怎么筛、怎么排都在 feed/feedTable 的 buildSourceRows 里，这里只管画。
 */
import { useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ChevronsUpDown } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { formatUpdatedAt, UNFILED_FOLDER_NAME, type FeedSort, type SourceRow } from '@/services/feed/feedTable';
import { itemTime } from '@/services/feed/itemTime';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { CollectSplitButton, REVEAL_ON_HOVER, SavedTag, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { FeedAvatar } from './FeedAvatar';
import { FeedRowMenu, RenameInput } from './FeedRowMenu';
import { TopicPicker } from './TopicPicker';
import { createTopicAndMove, moveFeeds } from './feedActions';

/** 列模板：勾选 | 订阅源 | 所在主题（全部页）| 消息 | 更新时间 | 收录状态 | ⋯ */
const COLS_ALL = 'grid-cols-[44px_minmax(190px,1fr)_104px_minmax(0,1.8fr)_112px_190px_44px]';
const COLS_TOPIC = 'grid-cols-[44px_minmax(200px,1.1fr)_minmax(0,2fr)_112px_190px_44px]';

export const ROW = 'grid min-h-[46px] items-center border-t border-border/60 text-[13px]';
export const CELL = 'flex min-w-0 items-center gap-2 px-2.5';
export const CHIP = 'inline-flex h-[22px] max-w-full shrink-0 items-center rounded-full bg-muted px-2 text-[11px] whitespace-nowrap text-foreground/70';
/** 所在主题：可点的 chip（带 ⌄），点开主题选择器 */
const CHIP_BTN = 'inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full bg-muted pr-1.5 pl-2.5 text-[11px] whitespace-nowrap text-foreground/70 outline-hidden transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:text-foreground';
const SORT_BTN = 'inline-flex items-center gap-1 rounded-sm text-muted-foreground outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

function SortIcon({ active, dir }: { active: boolean; dir: FeedSort['dir'] }) {
  if (!active) return <ChevronsUpDown aria-hidden="true" className="size-3" />;
  return dir === 'desc' ? <ArrowDown aria-hidden="true" className="size-3" /> : <ArrowUp aria-hidden="true" className="size-3" />;
}

/** 连续拉取失败到这个次数才在源名旁报「拉取失败」（偶发一两次不打扰） */
export const FETCH_FAIL_THRESHOLD = 3;

/** 「拉取失败」：彩点 + 灰字（design-spec 功能色规则），悬停 / 聚焦看最近一次的错误 */
export function FetchFailedChip({ feed }: { feed: Feed }) {
  if (feed.failCount < FETCH_FAIL_THRESHOLD) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <span
            tabIndex={0}
            className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full px-1 text-[11px] whitespace-nowrap text-muted-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        )}
      >
        <span aria-hidden="true" className="size-1.5 rounded-full bg-destructive" />
        拉取失败
      </TooltipTrigger>
      <TooltipContent>{feed.lastError || '连续几次没拉下来'}</TooltipContent>
    </Tooltip>
  );
}

/** 未看蓝点：看过之后留同宽空位，标题不跳 */
export function UnseenDot({ on }: { on: boolean }) {
  return on
    ? <span role="img" aria-label="未看" title="未看" className="size-1.5 shrink-0 rounded-full bg-primary" />
    : <span aria-hidden="true" className="size-1.5 shrink-0" />;
}

/** 所在主题一格：chip 点开 TopicPicker，选了就移动（带撤销） */
function TopicCell({ feed, folderId, folders }: { feed: Feed; folderId: string | null; folders: FeedFolder[] }) {
  const [open, setOpen] = useState(false);
  const name = folderId === null ? UNFILED_FOLDER_NAME : folders.find(f => f.id === folderId)?.name ?? UNFILED_FOLDER_NAME;
  return (
    <TopicPicker
      folders={folders}
      current={folderId}
      open={open}
      onOpenChange={setOpen}
      onPick={target => void moveFeeds([feed.id], target)}
      onCreate={topic => void createTopicAndMove([feed.id], topic)}
      trigger={(
        <button type="button" title={name} aria-label={`所在主题：${name}，点击切换`} className={CHIP_BTN}>
          <span className="min-w-0 truncate">{name}</span>
          <ChevronDown aria-hidden="true" className="size-2.5 shrink-0" />
        </button>
      )}
    />
  );
}

export function FeedSourceTable({
  rows, folders, showTopicColumn, sort, onSort, selected, onToggleRow, onToggleAll, onUnsubscribe,
  onFocusFeed, onOpenItem, onOpenBook, empty,
}: {
  rows: SourceRow[];
  folders: FeedFolder[];
  /** 全部页才有「所在主题」列 */
  showTopicColumn: boolean;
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
  /** 点源名：订阅源筛选只留这个源 */
  onFocusFeed: (feedId: string) => void;
  onOpenItem: (itemId: string) => void;
  /** 已收录标签：整屏阅读这份资料 */
  onOpenBook: (bookId: string) => void;
  /** 没有行时表头下面显示的空态 */
  empty: ReactNode;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const allSelected = rows.length > 0 && rows.every(row => selected.has(row.feed.id));
  const someSelected = !allSelected && rows.some(row => selected.has(row.feed.id));
  const { busyId, collect, collectTo, dialog } = useCollectItem();
  const savedLabel = useSavedTopicLabel();
  const cols = showTopicColumn ? COLS_ALL : COLS_TOPIC;

  const toggleExpanded = (feedId: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(feedId)) next.delete(feedId); else next.add(feedId);
    return next;
  });

  const sortBy = (key: FeedSort['key']) => {
    if (key === 'name') onSort({ key, dir: sort.key === 'name' && sort.dir === 'asc' ? 'desc' : 'asc' });
    else onSort({ key, dir: sort.key === 'time' && sort.dir === 'desc' ? 'asc' : 'desc' });
  };
  const ariaSort = (key: FeedSort['key']) =>
    (sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none');

  /** 收录状态一格：已收录常驻标签；未收录的「收录 ⌄」悬停这一行才出 */
  const collectCell = (item: FeedItem) => {
    if (item.status === 'saved') {
      const bookId = item.savedBookId;
      return <SavedTag label={savedLabel(bookId)} onOpen={bookId ? () => onOpenBook(bookId) : undefined} />;
    }
    const busy = busyId === item.id;
    return (
      <CollectSplitButton
        variant="quiet"
        className={cn(REVEAL_ON_HOVER, busy && 'pointer-events-auto opacity-100')}
        busy={busy}
        onCollect={() => void collect(item.id)}
        onCollectTo={() => void collectTo(item.id)}
      />
    );
  };

  /** 消息标题（点了开正文） */
  const itemTitle = (item: FeedItem) => (
    <button
      type="button"
      title={item.title}
      onClick={() => onOpenItem(item.id)}
      className="min-w-0 flex-1 truncate rounded-sm text-left underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {item.title}
    </button>
  );

  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <div role="table" aria-label="订阅源" className="min-w-[880px]">
        <div role="row" className={cn('grid min-h-10 items-center rounded-t-xl bg-muted/50 text-xs font-medium text-muted-foreground', cols)}>
          <div role="columnheader" className="flex items-center justify-center">
            <Checkbox
              aria-label="全选"
              checked={allSelected}
              indeterminate={someSelected}
              disabled={!rows.length}
              onClick={onToggleAll}
            />
          </div>
          <div role="columnheader" aria-sort={ariaSort('name')} className={cn(CELL, 'pl-9.5')}>
            <button type="button" onClick={() => sortBy('name')} className={SORT_BTN}>
              订阅源<SortIcon active={sort.key === 'name'} dir={sort.dir} />
            </button>
          </div>
          {showTopicColumn && <div role="columnheader" className={CELL}>所在主题</div>}
          <div role="columnheader" className={CELL}>消息</div>
          <div role="columnheader" aria-sort={ariaSort('time')} className={CELL}>
            <button type="button" onClick={() => sortBy('time')} className={SORT_BTN}>
              更新时间<SortIcon active={sort.key === 'time'} dir={sort.dir} />
            </button>
          </div>
          <div role="columnheader" className={CELL}>收录状态</div>
          <div role="columnheader" aria-label="操作" />
        </div>

        {rows.length === 0 ? empty : rows.map(row => {
          const { feed, latest } = row;
          const canExpand = row.items.length > 1;
          const open = canExpand && expanded.has(feed.id);
          const isSelected = selected.has(feed.id);
          return (
            <div key={feed.id} role="rowgroup" data-feed-row={feed.id}>
              <div
                role="row"
                aria-selected={isSelected}
                className={cn(ROW, 'group hover:bg-muted/40', isSelected && 'bg-primary/4 hover:bg-primary/6', cols)}
              >
                <div role="cell" className="flex items-center justify-center">
                  <Checkbox
                    aria-label={`选择${feed.title}`}
                    checked={isSelected}
                    onClick={event => onToggleRow(feed.id, event.shiftKey)}
                  />
                </div>
                <div role="cell" className={CELL}>
                  <button
                    type="button"
                    aria-expanded={open}
                    aria-label={open ? '收起这段时间的其他消息' : '展开这段时间的全部消息'}
                    tabIndex={canExpand ? undefined : -1}
                    onClick={() => toggleExpanded(feed.id)}
                    className={cn(
                      'flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                      !canExpand && 'invisible',
                    )}
                  >
                    <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} />
                  </button>
                  <FeedAvatar feed={feed} className="size-5 rounded-sm text-[10px]" />
                  {renaming === feed.id ? (
                    <RenameInput feed={feed} onDone={() => setRenaming(null)} className="min-w-0 flex-1 text-[13px]" />
                  ) : (
                    <button
                      type="button"
                      title={feed.title}
                      onClick={() => onFocusFeed(feed.id)}
                      className="min-w-0 truncate rounded-sm text-left font-medium underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {feed.title}
                    </button>
                  )}
                  {row.hasUnseen && (
                    <span role="img" aria-label={`${feed.title}有未看内容`} className="size-1.5 shrink-0 rounded-full bg-red-500" />
                  )}
                  {!feed.enabled && <span className={CHIP}>已暂停</span>}
                  <FetchFailedChip feed={feed} />
                </div>
                {showTopicColumn && (
                  <div role="cell" className={CELL}>
                    <TopicCell feed={feed} folderId={row.folderId} folders={folders} />
                  </div>
                )}
                <div role="cell" className={CELL}>
                  {latest ? (
                    <>
                      <UnseenDot on={latest.status === 'unseen'} />
                      {itemTitle(latest)}
                    </>
                  ) : (
                    <>
                      <UnseenDot on={false} />
                      <span className="truncate text-muted-foreground">这段时间没有消息</span>
                    </>
                  )}
                </div>
                <div role="cell" className={cn(CELL, 'text-xs text-muted-foreground tabular-nums whitespace-nowrap')}>
                  {latest ? formatUpdatedAt(itemTime(latest)) : '—'}
                </div>
                <div role="cell" className={CELL}>{latest && collectCell(latest)}</div>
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

              {open && row.items.slice(1).map(item => (
                <div
                  key={item.id}
                  role="row"
                  data-feed-item={item.id}
                  className={cn(ROW, 'group min-h-10 bg-muted/20 hover:bg-muted/40', cols)}
                >
                  <div role="cell" />
                  <div role="cell" />
                  {showTopicColumn && <div role="cell" />}
                  <div role="cell" className={CELL}>
                    <UnseenDot on={item.status === 'unseen'} />
                    {itemTitle(item)}
                  </div>
                  <div role="cell" className={cn(CELL, 'text-xs text-muted-foreground tabular-nums whitespace-nowrap')}>
                    {formatUpdatedAt(itemTime(item))}
                  </div>
                  <div role="cell" className={CELL}>{collectCell(item)}</div>
                  <div role="cell" />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {dialog}
    </div>
  );
}

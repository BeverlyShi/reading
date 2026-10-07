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
 *   收录（安静款分裂按钮，已收录的不给）、已看 / 未看切换（已收录的不给——「标记未看」会把收录状态冲掉）、删除（置 ignored，toast 带撤销）。
 *   标题那一行始终在右侧让出操作组的宽度，出现 / 消失都不会让文字重新换行；摘要和来源行用满整行。
 * - Shift+点击勾选框连选一段——选择由页面持有（浮条在页面上）。
 */
import { useState, type ReactNode } from 'react';
import { Eye, EyeOff, Trash2 } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { feedFolderOf, formatUpdatedAt, UNFILED_FOLDER_NAME } from '@/services/feed/feedTable';
import { itemTime } from '@/services/feed/itemTime';
import type { Feed, FeedFolder, FeedItem } from '@/services/feed/types';
import { useInboxStore } from '@/stores/inboxStore';
import { CollectSplitButton, useCollectItem, useSavedTopicLabel } from './CollectControls';
import { FeedAvatar } from './FeedAvatar';
import { deleteItems } from './feedActions';

/** 平时隐藏、这一行悬停 / 行内有焦点 / 设备没有悬停能力时出现（行要带 `group`） */
const REVEAL = cn(
  'opacity-0 transition-opacity',
  'group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100',
);
/** 悬停 / 行内有焦点 / 设备没有悬停能力时隐去（勾选框出来时让位的蓝点用） */
const HIDE_ON_REVEAL = 'transition-opacity group-hover:opacity-0 group-focus-within:opacity-0 [@media(hover:none)]:opacity-0';
/** 操作组里的小图标按钮（.ib） */
const ICON_BTN = 'flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3';

export function FeedStreamList({
  items, feeds, folders, showTopic, selected, onToggleRow, onFocusFeed, onOpenItem, onOpenBook, empty,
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
  const setItemsStatus = useInboxStore(s => s.setItemsStatus);
  const { busyId, collect, collectTo, dialog } = useCollectItem();
  const savedLabel = useSavedTopicLabel();
  /** 收录 ⌄ 菜单开着的那一行：鼠标移出也别收起操作区 */
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const feedById = new Map(feeds.map(feed => [feed.id, feed]));
  const selecting = items.some(item => selected.has(item.id));
  const now = Date.now();

  const topicName = (feed: Feed | undefined) => {
    const folderId = feed ? feedFolderOf(feed, folders) : null;
    return folderId === null ? UNFILED_FOLDER_NAME : folders.find(folder => folder.id === folderId)?.name ?? UNFILED_FOLDER_NAME;
  };

  if (!items.length) return <>{empty}{dialog}</>;

  return (
    <>
      <ul aria-label="动态" className="flex flex-col">
        {items.map(item => {
          const feed = feedById.get(item.feedId);
          const isSelected = selected.has(item.id);
          const unseen = item.status === 'unseen';
          const saved = item.status === 'saved';
          const busy = busyId === item.id;
          const keep = busy || menuOpenId === item.id;
          const label = saved ? savedLabel(item.savedBookId) : '';
          const showBox = selecting || isSelected;
          return (
            <li
              key={item.id}
              data-feed-item={item.id}
              data-selected={isSelected || undefined}
              className={cn(
                'group relative flex gap-2.5 rounded-[10px] border-b border-border/60 py-4 pr-2.5 pl-1 transition-colors hover:bg-muted/40',
                isSelected && 'bg-primary/5 hover:bg-primary/6',
              )}
            >
              {/* 左侧固定列：高度 = 标题行高，蓝点和勾选框叠在同一位置、都与标题第一行居中 */}
              <div data-row-gutter="" className="relative h-5 w-[22px] shrink-0">
                {unseen && (
                  <span className={cn('absolute inset-0 flex items-center justify-center', showBox ? 'opacity-0' : HIDE_ON_REVEAL)}>
                    <span role="img" aria-label="未看" title="未看" className="size-1.5 rounded-full bg-primary" />
                  </span>
                )}
                <div className={cn('absolute inset-0 flex items-center justify-center', !showBox && REVEAL)}>
                  <Checkbox
                    aria-label={`选择${item.title}`}
                    checked={isSelected}
                    onClick={event => onToggleRow(item.id, event.shiftKey)}
                  />
                </div>
              </div>

              <div className="min-w-0 flex-1">
                {/* 右侧始终让出操作组的宽度（收录 ⌄ 约 70px + 两个 24px 图标钮，合计约 122px），操作组出现 / 消失不重新换行 */}
                <div data-title-row="" className="pr-[128px]">
                  <button
                    type="button"
                    onClick={() => onOpenItem(item.id)}
                    className="block max-w-full rounded-sm text-left text-[13px] leading-5 font-semibold text-foreground underline-offset-[3px] outline-hidden decoration-border hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="line-clamp-2">{item.title}</span>
                  </button>
                </div>
                {item.summary && (
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                    {item.summary}
                  </p>
                )}
                <div className="mt-2 flex items-center gap-1.5 overflow-hidden text-[11px] whitespace-nowrap text-muted-foreground">
                  <button
                    type="button"
                    title="只看这个源"
                    onClick={() => onFocusFeed(item.feedId)}
                    className="inline-flex min-w-0 items-center gap-1.5 rounded-sm text-foreground/70 underline-offset-2 outline-hidden hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {/* design-token-exception: 头像首字母，基准原 9px，只缩不放 */}
                    <FeedAvatar feed={feed} className="size-4 rounded-sm text-[9px]" />
                    <span className="min-w-0 truncate">{feed?.title ?? '未知来源'}</span>
                  </button>
                  {showTopic && <><Sep /><span>{topicName(feed)}</span></>}
                  <Sep />
                  <span className="tabular-nums">{formatUpdatedAt(itemTime(item), now)}</span>
                  {saved && (
                    <>
                      <Sep />
                      {item.savedBookId ? (
                        <button
                          type="button"
                          title="打开资料"
                          onClick={() => onOpenBook(item.savedBookId!)}
                          className="rounded-sm text-primary underline-offset-2 outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          已收录到{label === UNFILED_LABEL ? '「未归类」' : label}
                        </button>
                      ) : <span className="text-primary">已收录</span>}
                    </>
                  )}
                </div>
              </div>

              {/* 右上角绝对定位：24px 高的按钮与标题第一行（上内边 16、行高 20）居中 → top 14px */}
              <div
                data-row-actions=""
                className={cn(
                  'absolute top-3.5 right-2 flex items-center gap-0.5',
                  keep ? 'opacity-100' : cn(REVEAL, 'pointer-events-none group-hover:pointer-events-auto group-focus-within:pointer-events-auto [@media(hover:none)]:pointer-events-auto'),
                )}
              >
                {!saved && (
                  <CollectSplitButton
                    variant="quiet"
                    className="[&_button]:font-normal"
                    busy={busy}
                    onCollect={() => void collect(item.id)}
                    onCollectTo={() => void collectTo(item.id)}
                    onMenuOpenChange={open => setMenuOpenId(current => (open ? item.id : current === item.id ? null : current))}
                  />
                )}
                {!saved && (
                  <button
                    type="button"
                    aria-label={unseen ? '标记已看' : '标记未看'}
                    title={unseen ? '标记已看' : '标记未看'}
                    onClick={() => void setItemsStatus([item.id], unseen ? 'seen' : 'unseen')}
                    className={ICON_BTN}
                  >
                    {unseen ? <Eye /> : <EyeOff />}
                  </button>
                )}
                <button
                  type="button"
                  aria-label="删除"
                  title="删除"
                  onClick={() => void deleteItems([item.id])}
                  className={cn(ICON_BTN, 'hover:bg-destructive/8 hover:text-destructive')}
                >
                  <Trash2 />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {dialog}
    </>
  );
}

/** savedTopicLabel 没有主题时的说法 */
const UNFILED_LABEL = '未归类';

function Sep() {
  return <span aria-hidden="true" className="text-border">·</span>;
}

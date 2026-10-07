/**
 * DiscoverTable — 发现页的目录表（发现页表格化方案 §3）：精选目录一行一个源，按目录顺序。
 *
 * 列：勾选 | 信源（图标 + 名称）| 分类（灰底 chip）| 介绍（单行省略，悬停看全文）| 订阅。
 * 订阅列：未订阅右对齐「+ 订阅」，点开 TopicPicker 选主题（或新建）即订进去；已订阅只显示「✓ 已订阅 · 主题名」
 * （改主题在订阅页做，这里不可点）+ 安静的「取消订阅」（悬停变红，立即生效、带撤销）。
 *
 * 表格写法照 FeedSourceTable（CSS grid、表头与行共用一份列模板）。勾选列常显，Shift+点击连选、表头全选当前可见行；
 * 选择由页面持有（浮条在页面上）。行怎么筛见 feed/discoverTable 的 buildDiscoverRows，这里只管画。
 */
import { useState, type ReactNode } from 'react';
import { Check, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { feedFolderOf, UNFILED_FOLDER_NAME } from '@/services/feed/feedTable';
import type { DiscoverRow } from '@/services/feed/discoverTable';
import type { DirectoryFeed } from '@/services/feed/directory';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { FeedAvatar } from './FeedAvatar';
import { CELL, CHIP, ROW } from './FeedSourceTable';
import { TopicPicker } from './TopicPicker';
import { createTopicAndFollow, followToTopic, unsubscribeFeeds } from './feedActions';

/** 列模板：勾选 | 信源 | 分类 | 介绍 | 订阅 */
const COLS = 'grid-cols-[44px_minmax(200px,1.15fr)_184px_minmax(0,2fr)_250px]';

/** 目录里还没订阅的源没进库，也就没有图标，只能拿标题首字撑住——与 FeedAvatar 的占位同款。 */
function SourceAvatar({ feed, title }: { feed?: Feed; title: string }) {
  const shape = 'size-5 rounded-sm text-[10px]';
  if (feed) return <FeedAvatar feed={feed} className={shape} />;
  return (
    <span
      aria-hidden="true"
      className={cn(shape, 'flex shrink-0 items-center justify-center bg-muted font-medium text-muted-foreground')}
    >
      {title.trim().charAt(0) || '?'}
    </span>
  );
}

/** 未订阅：「+ 订阅」点开主题选择器，选完即订进那个主题（带撤销） */
function SubscribeButton({ entry, folders }: { entry: DirectoryFeed; folders: FeedFolder[] }) {
  const [open, setOpen] = useState(false);
  return (
    <TopicPicker
      folders={folders}
      current={undefined}
      hint="订阅到哪个主题"
      open={open}
      onOpenChange={setOpen}
      onPick={folderId => void followToTopic([entry], folderId)}
      onCreate={name => void createTopicAndFollow([entry], name)}
      align="end"
      trigger={(
        <Button variant="outline" size="sm" aria-label={`订阅：${entry.title}`}>
          <Plus />订阅
        </Button>
      )}
    />
  );
}

/** 已订阅：「✓ 已订阅 · 主题名」（只显示）+ 安静的「取消订阅」 */
function SubscribedCell({ feed, title, folders }: { feed: Feed; title: string; folders: FeedFolder[] }) {
  const folderId = feedFolderOf(feed, folders);
  const topic = folderId === null ? UNFILED_FOLDER_NAME : folders.find(f => f.id === folderId)?.name ?? UNFILED_FOLDER_NAME;
  return (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-1 text-[12.5px] whitespace-nowrap text-muted-foreground">
        <Check aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
        已订阅 ·
        <span className="min-w-0 truncate font-medium text-foreground" title={topic}>{topic}</span>
      </span>
      <Button
        variant="ghost"
        size="sm"
        aria-label={`取消订阅：${title}`}
        onClick={() => unsubscribeFeeds([feed])}
        className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
      >
        取消订阅
      </Button>
    </>
  );
}

export function DiscoverTable({ rows, folders, selected, onToggleRow, onToggleAll, empty }: {
  rows: DiscoverRow[];
  folders: FeedFolder[];
  /** 勾选的源（按目录 url） */
  selected: ReadonlySet<string>;
  /** 勾 / 取消勾一行；shift = 按住 Shift 点的（连选一段） */
  onToggleRow: (url: string, shift: boolean) => void;
  /** 表头勾选框：全选 / 全不选当前可见行 */
  onToggleAll: () => void;
  /** 没有行时表头下面显示的空态 */
  empty: ReactNode;
}) {
  const allSelected = rows.length > 0 && rows.every(row => selected.has(row.entry.url));
  const someSelected = !allSelected && rows.some(row => selected.has(row.entry.url));

  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <div role="table" aria-label="精选订阅源" className="min-w-[880px]">
        <div role="row" className={cn('grid min-h-10 items-center rounded-t-xl bg-muted/50 text-xs font-medium text-muted-foreground', COLS)}>
          <div role="columnheader" className="flex items-center justify-center">
            <Checkbox
              aria-label="全选"
              checked={allSelected}
              indeterminate={someSelected}
              disabled={!rows.length}
              onClick={onToggleAll}
            />
          </div>
          <div role="columnheader" className={CELL}>信源</div>
          <div role="columnheader" className={CELL}>分类</div>
          <div role="columnheader" className={CELL}>介绍</div>
          <div role="columnheader" className={CELL}>订阅</div>
        </div>

        {rows.length === 0 ? empty : rows.map(row => {
          const { entry, feed } = row;
          const isSelected = selected.has(entry.url);
          return (
            <div
              key={entry.url}
              role="row"
              aria-selected={isSelected}
              data-discover-row={entry.url}
              className={cn(ROW, 'min-h-12 hover:bg-muted/40', isSelected && 'bg-primary/4 hover:bg-primary/6', COLS)}
            >
              <div role="cell" className="flex items-center justify-center">
                <Checkbox
                  aria-label={`选择${entry.title}`}
                  checked={isSelected}
                  onClick={event => onToggleRow(entry.url, event.shiftKey)}
                />
              </div>
              <div role="cell" className={CELL}>
                <SourceAvatar feed={feed} title={entry.title} />
                <span className="min-w-0 truncate font-medium" title={entry.title}>{entry.title}</span>
              </div>
              <div role="cell" className={CELL}>
                <span className={cn(CHIP, 'text-[11.5px]')}>{row.categoryTitle}</span>
              </div>
              <div role="cell" className={CELL}>
                <span className="min-w-0 truncate text-muted-foreground" title={entry.desc}>{entry.desc}</span>
              </div>
              <div role="cell" className={cn(CELL, feed ? 'justify-between' : 'justify-end')}>
                {feed
                  ? <SubscribedCell feed={feed} title={entry.title} folders={folders} />
                  : <SubscribeButton entry={entry} folders={folders} />}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

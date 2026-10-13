/**
 * DiscoverTable — 发现页的目录表（发现页表格化方案 §3）：精选目录一行一个源，按目录顺序。
 *
 * 列：勾选 | 信源（图标 + 名称 + 标记小标签）| 分类（灰底 chip，悬停看分类说明）| 介绍（单行省略，悬停看全文）| 订阅。
 * 标记（付费墙 / 高频 / 公众号 / 可能拉不到 / 未验证）跟在名称后面、悬停看原因；名称挤了先省略名称，标记不缩。
 * 订阅列：未订阅右对齐「+ 订阅」，点开 TopicPicker 选主题（或新建）即订进去；已订阅只显示「✓ 已订阅 · 主题名」
 * （改主题在订阅页做，这里不可点）+ 安静的「取消订阅」（悬停变红，立即生效、带撤销）。
 *
 * 表格写法照 FeedManageTable（CSS grid、表头与行共用一份列模板）。勾选列常显，Shift+点击连选、表头全选当前可见行；
 * 选择由页面持有（浮条在页面上）。行怎么筛见 feed/discoverTable 的 buildDiscoverRows，这里只管画。
 */
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { feedFolderOf, unfiledFolderName } from '@/services/feed/feedTable';
import type { DiscoverRow } from '@/services/feed/discoverTable';
import type { DirectoryFeed, DirectoryFeedTag } from '@/services/feed/directory';
import type { Feed, FeedFolder } from '@/services/feed/types';
import { FeedAvatar } from './FeedAvatar';
import { CELL, CHIP, ROW } from './FeedManageTable';
import { TopicPicker } from './TopicPicker';
import { createTopicAndFollow, followToTopic, unsubscribeFeeds } from './feedActions';

/** 列模板：勾选 | 信源 | 分类 | 介绍 | 订阅 */
const COLS = 'grid-cols-[44px_minmax(240px,1.15fr)_184px_minmax(0,2fr)_250px]';

/** 标记的名字与原因（文案键，渲染时按当前界面语言取） */
const tagLabelKey = (tag: DirectoryFeedTag) => `discover.tags.${tag}.label` as const;
const tagHintKey = (tag: DirectoryFeedTag) => `discover.tags.${tag}.hint` as const;

/** 目录里还没订阅的源没进库，也就没有图标，只能拿标题首字撑住——与 FeedAvatar 的占位同款。 */
function SourceAvatar({ feed, title }: { feed?: Feed; title: string }) {
  const shape = 'size-5 rounded-sm text-[10px]';
  if (feed) return <FeedAvatar feed={feed} className={shape} />;
  return (
    <span
      aria-hidden="true"
      className={cn(shape, 'flex shrink-0 items-center justify-center bg-muted text-muted-foreground')}
    >
      {title.trim().charAt(0) || '?'}
    </span>
  );
}

/** 未订阅：「+ 订阅」点开主题选择器，选完即订进那个主题（带撤销） */
function SubscribeButton({ entry, folders }: { entry: DirectoryFeed; folders: FeedFolder[] }) {
  const { t } = useTranslation('feeds');
  const [open, setOpen] = useState(false);
  return (
    <TopicPicker
      folders={folders}
      current={undefined}
      hint={t('discover.pickFolder')}
      open={open}
      onOpenChange={setOpen}
      onPick={folderId => void followToTopic([entry], folderId)}
      onCreate={name => void createTopicAndFollow([entry], name)}
      align="end"
      trigger={(
        <Button variant="outline" size="sm" aria-label={t('discover.subscribeAria', { title: entry.title })}>
          <Plus />{t('discover.subscribe')}
        </Button>
      )}
    />
  );
}

/** 已订阅：「✓ 已订阅 · 主题名」（只显示）+ 安静的「取消订阅」 */
function SubscribedCell({ feed, title, folders }: { feed: Feed; title: string; folders: FeedFolder[] }) {
  const { t } = useTranslation('feeds');
  const folderId = feedFolderOf(feed, folders);
  const topic = folderId === null ? unfiledFolderName() : folders.find(f => f.id === folderId)?.name ?? unfiledFolderName();
  return (
    <>
      <span className="flex min-w-0 flex-1 items-center gap-1 text-[11px] whitespace-nowrap text-muted-foreground">
        <Check aria-hidden="true" className="size-2.5 shrink-0 text-primary" />
        {t('discover.subscribedPrefix')}
        <span className="min-w-0 truncate text-foreground" title={topic}>{topic}</span>
      </span>
      <Button
        variant="ghost"
        size="sm"
        aria-label={t('discover.unsubscribeAria', { title })}
        onClick={() => unsubscribeFeeds([feed])}
        className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
      >
        {t('discover.unsubscribe')}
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
  const { t } = useTranslation('feeds');
  const allSelected = rows.length > 0 && rows.every(row => selected.has(row.entry.url));
  const someSelected = !allSelected && rows.some(row => selected.has(row.entry.url));

  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <div role="table" aria-label={t('discover.tableLabel')} className="min-w-[880px]">
        <div role="row" className={cn('grid min-h-9 items-center rounded-t-xl bg-muted/50 text-[11px] text-muted-foreground', COLS)}>
          <div role="columnheader" className="flex items-center justify-center">
            <Checkbox
              aria-label={t('selectAll')}
              checked={allSelected}
              indeterminate={someSelected}
              disabled={!rows.length}
              onClick={onToggleAll}
            />
          </div>
          <div role="columnheader" className={CELL}><span className="truncate">{t('discover.columns.source')}</span></div>
          <div role="columnheader" className={CELL}><span className="truncate">{t('discover.columns.category')}</span></div>
          <div role="columnheader" className={CELL}><span className="truncate">{t('discover.columns.description')}</span></div>
          <div role="columnheader" className={CELL}><span className="truncate">{t('discover.columns.subscribe')}</span></div>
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
              className={cn(ROW, 'min-h-10 hover:bg-muted/40', isSelected && 'bg-primary/4 hover:bg-primary/6', COLS)}
            >
              <div role="cell" className="flex items-center justify-center">
                <Checkbox
                  aria-label={t('selectItem', { title: entry.title })}
                  checked={isSelected}
                  onClick={event => onToggleRow(entry.url, event.shiftKey)}
                />
              </div>
              <div role="cell" className={CELL}>
                <SourceAvatar feed={feed} title={entry.title} />
                <span className="min-w-0 truncate" title={entry.title}>{entry.title}</span>
                {entry.tags?.map(tag => (
                  <span
                    key={tag}
                    title={t(tagHintKey(tag))}
                    className="-ml-1 shrink-0 rounded border border-border px-1 text-[10px] leading-4 whitespace-nowrap text-muted-foreground"
                  >
                    {t(tagLabelKey(tag))}
                  </span>
                ))}
              </div>
              <div role="cell" className={CELL}>
                <span className={CHIP} title={row.categoryDesc || undefined}>{row.categoryTitle}</span>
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

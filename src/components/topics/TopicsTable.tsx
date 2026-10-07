/**
 * TopicsTable — 主题首页的列表布局（照原型 .design/topic-status-groups/PlanC 的 `.table`）。
 *
 * 三列：主题名称 / 状态 / 最近编辑。表头吸顶；点「主题名称」「最近编辑」切排序（与「显示」面板同一个偏好），
 * 「状态」下拉按状态筛选——筛选只在列表里有，组件内 state，不落盘，切回文件夹就没了。
 * 按状态分组时每组一行分组行（状态色浅底，可收起，收起记录与文件夹布局共用）；不分组时直接列行。
 * 行：点名称打开主题，状态胶囊下拉改状态（走页面的 handleSetStatus，带撤销 toast），行尾悬停「⋯」同文件夹卡菜单。
 */
import { useState, type ReactNode } from 'react';
import { ArrowDown, ChevronRight, ListFilter, MoreHorizontal, Pin, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { formatRelativeEdited } from '@/services/topics/topicStats';
import type { TopicsSort } from '@/services/topics/topicsDisplayPrefs';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { MENU_ITEM, TopicMenuContent, TopicStatusRadioGroup } from './TopicActionsMenu';
import { HOME_STATUS_ORDER, STATUS_TINT, StatusRing } from './topicVisuals';
import { isGroupFolded, type TopicEntry, type TopicGroupControls, type TopicItemHandlers } from './topicsLayout';

const COLS = 'grid grid-cols-[minmax(0,1fr)_180px_150px]';
const TH = 'flex h-[42px] items-center gap-1.5 px-4 text-left font-medium outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';

const ALL_SHOWN: Record<QuestionStatus, boolean> = { '未解答': true, '部分回答': true, '已回答': true };

export function TopicsTable({ entries, grouped, searching, sort, onSort, pinned, handlers, groups }: {
  entries: TopicEntry[];
  grouped: boolean;
  searching: boolean;
  sort: TopicsSort;
  onSort: (sort: TopicsSort) => void;
  pinned: Set<string>;
  handlers: TopicItemHandlers;
  groups: TopicGroupControls;
}) {
  const [shown, setShown] = useState<Record<QuestionStatus, boolean>>(ALL_SHOWN);
  const filtered = HOME_STATUS_ORDER.some(status => !shown[status]);
  const visible = entries.filter(({ page }) => shown[page.status ?? '未解答']);
  const clearFilter = () => setShown(ALL_SHOWN);

  const renderRow = ({ page }: TopicEntry) => (
    <TopicRow key={page.rel} page={page} pinned={pinned.has(page.rel)} handlers={handlers} />
  );
  const muted = (text: string) => (
    <div role="row" className="flex h-12 items-center border-b border-border/60 px-4 text-[13px] text-muted-foreground">
      <span role="cell">{text}</span>
    </div>
  );

  let body: ReactNode;
  if (filtered && visible.length === 0) {
    body = (
      <div role="row" className="flex h-24 items-center justify-center gap-2.5 text-[13px] text-muted-foreground">
        <span role="cell">没有符合筛选的主题</span>
        <button type="button" onClick={clearFilter} className="font-medium text-primary hover:underline">全部显示</button>
      </div>
    );
  } else if (grouped) {
    body = HOME_STATUS_ORDER.filter(status => shown[status]).map(status => {
      const label = STATUS_LABEL[status];
      const list = visible.filter(({ page }) => page.status === status);
      const folded = isGroupFolded(groups.collapsed, status, searching);
      return (
        <div key={status} role="rowgroup" aria-label={label} data-topic-section={status}>
          <div role="row" className={cn('group/band flex h-[42px] items-center gap-1 border-b border-border/60 pr-2 pl-1', STATUS_TINT[status])}>
            <button
              type="button"
              aria-expanded={!folded}
              onClick={() => groups.onToggleGroup(status)}
              className="flex h-[42px] min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-200', !folded && 'rotate-90')} />
              <StatusRing status={status} />
              <span className="text-[14px] font-semibold">{label}</span>
            </button>
            <button
              type="button"
              aria-label={`在「${label}」新建`}
              title={`在「${label}」新建`}
              onClick={() => groups.onCreate(status)}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity outline-hidden group-hover/band:opacity-100 hover:bg-black/5 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Plus className="size-[15px]" />
            </button>
          </div>
          {!folded && (list.length === 0 ? muted(searching ? '没有匹配的主题' : '暂无') : list.map(renderRow))}
        </div>
      );
    });
  } else if (visible.length === 0) {
    body = muted(searching ? '没有匹配的主题' : '暂无');
  } else {
    body = visible.map(renderRow);
  }

  return (
    <div role="table" aria-label="主题列表" className="mt-1 rounded-xl border border-border bg-background">
      <div role="row" className={cn(COLS, 'sticky top-0 z-10 rounded-t-xl border-b border-border bg-muted text-[12.5px] text-muted-foreground')}>
        <div role="columnheader" aria-sort={sort === 'name' ? 'ascending' : 'none'}>
          <button type="button" onClick={() => onSort('name')} className={cn(TH, sort === 'name' && 'text-foreground')}>
            主题名称
            {sort === 'name' && <ArrowDown aria-hidden="true" className="size-3" />}
          </button>
        </div>
        <div role="columnheader">
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(TH, filtered && 'text-primary hover:text-primary')}>
              状态
              <ListFilter aria-hidden="true" className="size-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-[184px]">
              {HOME_STATUS_ORDER.map(status => (
                <DropdownMenuCheckboxItem
                  key={status}
                  checked={shown[status]}
                  onCheckedChange={checked => setShown(prev => ({ ...prev, [status]: checked }))}
                  className={cn(MENU_ITEM, 'pr-8')}
                >
                  <StatusRing status={status} />
                  <span className="flex-1">{STATUS_LABEL[status]}</span>
                </DropdownMenuCheckboxItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem className={cn(MENU_ITEM, 'text-muted-foreground')} onClick={clearFilter}>全部显示</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div role="columnheader" aria-sort={sort === 'recent' ? 'descending' : 'none'}>
          <button type="button" onClick={() => onSort('recent')} className={cn(TH, sort === 'recent' && 'text-foreground')}>
            最近编辑
            {sort === 'recent' && <ArrowDown aria-hidden="true" className="size-3" />}
          </button>
        </div>
      </div>
      {body}
    </div>
  );
}

function TopicRow({ page, pinned, handlers }: {
  page: WikiPage;
  pinned: boolean;
  handlers: TopicItemHandlers;
}) {
  const status = page.status ?? '未解答';
  return (
    <div
      role="row"
      data-topic-card={page.rel}
      className={cn(COLS, 'group/row relative min-h-12 items-center border-b border-border/60 hover:bg-muted/50')}
    >
      <div role="cell" className="min-w-0">
        <button
          type="button"
          title={page.title}
          onClick={() => handlers.onOpen(page)}
          className="flex h-12 w-full min-w-0 items-center gap-2 px-4 text-left text-[14px] font-medium outline-hidden focus-visible:underline"
        >
          {pinned && (
            <span role="img" aria-label="已固定到侧栏" title="已固定到侧栏" className="inline-flex shrink-0 text-muted-foreground">
              <Pin className="size-[12px]" />
            </span>
          )}
          <span className="truncate">{page.title}</span>
        </button>
      </div>
      <div role="cell" className="px-2.5">
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`状态：${page.title}`}
            className="inline-flex h-[30px] items-center gap-2 rounded-lg px-2.5 text-[13px] outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted"
          >
            <StatusRing status={status} />
            {STATUS_LABEL[status]}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto min-w-[184px]">
            <TopicStatusRadioGroup status={status} label="状态" onSetStatus={next => handlers.onSetStatus(page, next)} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div role="cell" className="truncate pr-11 pl-4 text-[13px] text-muted-foreground">
        {formatRelativeEdited(page.mtimeMs) ?? '—'}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`主题操作：${page.title}`}
          title="更多"
          className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden group-hover/row:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:opacity-100"
        >
          <MoreHorizontal className="size-[15px]" />
        </DropdownMenuTrigger>
        <TopicMenuContent
          pinned={pinned}
          status={status}
          onTogglePin={() => handlers.onTogglePin(page)}
          onSetStatus={next => handlers.onSetStatus(page, next)}
          onRename={() => handlers.onRename(page)}
          onDelete={() => handlers.onDelete(page)}
        />
      </DropdownMenu>
    </div>
  );
}

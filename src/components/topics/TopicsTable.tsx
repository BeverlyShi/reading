/**
 * TopicsTable — 主题首页的列表布局（照原型 .design/topic-status-groups/PlanC 的 `.table`）。
 *
 * 三列：主题名称 / 状态 / 最近编辑。表头吸顶；点「主题名称」「最近编辑」切排序（与「显示」面板同一个偏好），
 * 「状态」下拉按状态筛选——筛选只在列表里有，组件内 state，不落盘，切回文件夹就没了。
 * 列表永远平铺、不分组（分组偏好只管文件夹布局），按状态看靠排序与状态筛选。
 * 行：点标题文字 = 原地改名（InlineTopicTitle），点行里其余地方 = 打开主题；标题后悬停出「打开 ↗」，是键盘可达的打开入口。
 * 状态胶囊下拉改状态（走页面的 handleSetStatus，带撤销 toast），行尾悬停「⋯」同文件夹卡菜单（「重命名」也是进原地改名）。
 *
 * 多选：最左 44px 一列勾选框，悬停行时出现、页面有选中时常驻；表头这一列是全选框（只管当前可见行，部分选中为半选，全选时再点全取消）。
 * Cmd/Ctrl+点击行切换、Shift+点击按可见行顺序选区间；已有选中时普通点击行 / 标题 / 状态格都是切换，
 * 状态格在选择模式下渲染成普通按钮，不弹下拉。选中行底色 bg-primary/6。
 */
import { useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ListFilter, MoreHorizontal, Pin } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { formatRelativeEdited } from '@/services/topics/topicStats';
import type { TopicsSort } from '@/services/topics/topicsDisplayPrefs';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { InlineTopicTitle, OpenTopicButton } from './InlineTopicTitle';
import { TopicCheckbox } from './TopicCheckbox';
import { MENU_ITEM, TopicMenuContent, TopicStatusRadioGroup } from './TopicActionsMenu';
import { HOME_STATUS_ORDER, StatusRing } from './topicVisuals';
import { groupCheckState, selectionCapture, type TopicEntry, type TopicItemHandlers } from './topicsLayout';
import { useTranslation } from 'react-i18next';

const COLS = 'grid grid-cols-[44px_minmax(0,1fr)_180px_150px]';
const TH = 'flex h-[42px] items-center gap-1.5 px-4 text-left outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset';

// i18n-exception: 状态值做键
const ALL_SHOWN: Record<QuestionStatus, boolean> = { '未解答': true, '部分回答': true, '已回答': true };

export function TopicsTable({ entries, searching, sort, onSort, pinned, handlers }: {
  entries: TopicEntry[];
  searching: boolean;
  sort: TopicsSort;
  onSort: (sort: TopicsSort) => void;
  pinned: Set<string>;
  handlers: TopicItemHandlers;
}) {
  const { t } = useTranslation('topics');
  const [shown, setShown] = useState<Record<QuestionStatus, boolean>>(ALL_SHOWN);
  const filtered = HOME_STATUS_ORDER.some(status => !shown[status]);
  // i18n-exception: 缺省状态是落盘的 frontmatter 值
  const visible = entries.filter(({ page }) => shown[page.status ?? '未解答']);
  const clearFilter = () => setShown(ALL_SHOWN);

  const order = visible.map(({ page }) => page.rel);
  const allChecked = groupCheckState(order, handlers.selected);

  const renderRow = ({ page }: TopicEntry) => (
    <TopicRow key={page.rel} page={page} pinned={pinned.has(page.rel)} handlers={handlers} order={order} />
  );
  const muted = (text: string) => (
    <div role="row" className="flex h-12 items-center border-b border-border/60 px-4 text-xs text-muted-foreground">
      <span role="cell">{text}</span>
    </div>
  );

  let body: ReactNode;
  if (filtered && visible.length === 0) {
    body = (
      <div role="row" className="flex h-24 items-center justify-center gap-2.5 text-xs text-muted-foreground">
        <span role="cell">{t('table.noFilterMatch')}</span>
        <button type="button" onClick={clearFilter} className="text-primary hover:underline">{t('table.showAll')}</button>
      </div>
    );
  } else if (visible.length === 0) {
    body = muted(searching ? t('assign.noMatch') : t('emptyGroup'));
  } else {
    body = visible.map(renderRow);
  }

  return (
    <div role="table" aria-label={t('table.label')} className="mt-1 rounded-xl border border-border bg-background">
      <div role="row" className={cn(COLS, 'group/head sticky top-0 z-10 rounded-t-xl border-b border-border bg-muted text-[11px] text-muted-foreground')}>
        <div role="columnheader" className="flex items-center justify-center">
          {order.length > 0 && (
            <TopicCheckbox
              checked={allChecked}
              label={t('table.selectAll')}
              shown={handlers.selecting}
              revealClassName="group-hover/head:opacity-100"
              onToggle={() => handlers.onSelectMany(order, allChecked !== true)}
              className="h-[42px] w-full"
            />
          )}
        </div>
        <div role="columnheader" aria-sort={sort === 'name' ? 'ascending' : 'none'}>
          <button type="button" onClick={() => onSort('name')} className={cn(TH, 'pl-1', sort === 'name' && 'text-foreground')}>
            <span className="truncate">{t('newTopicDialog.nameLabel')}</span>
            {sort === 'name' && <ArrowDown aria-hidden="true" className="size-2.5" />}
          </button>
        </div>
        <div role="columnheader">
          <DropdownMenu>
            <DropdownMenuTrigger className={cn(TH, filtered && 'text-primary hover:text-primary')}>
              <span className="truncate">{t('menu.status')}</span>
              <ListFilter aria-hidden="true" className="size-2.5" />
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
              <DropdownMenuItem className={cn(MENU_ITEM, 'text-muted-foreground')} onClick={clearFilter}>{t('table.showAll')}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div role="columnheader" aria-sort={sort === 'recent' ? 'descending' : 'none'}>
          <button type="button" onClick={() => onSort('recent')} className={cn(TH, sort === 'recent' && 'text-foreground')}>
            <span className="truncate">{t('display.sortRecent')}</span>
            {sort === 'recent' && <ArrowDown aria-hidden="true" className="size-2.5" />}
          </button>
        </div>
      </div>
      {body}
    </div>
  );
}

function TopicRow({ page, pinned, handlers, order }: {
  page: WikiPage;
  pinned: boolean;
  handlers: TopicItemHandlers;
  /** 当前可见行的顺序，Shift 区间用 */
  order: string[];
}) {
  const { t } = useTranslation('topics');
  // i18n-exception: 缺省状态是落盘的 frontmatter 值
  const status = page.status ?? '未解答';
  const editing = handlers.editingRel === page.rel;
  const selected = handlers.selected.has(page.rel);
  // 按下时还在改名：这次点击只是让输入框失焦收尾，不算打开
  const editingAtPress = useRef(false);
  const select = (range: boolean) => handlers.onSelect(page, { range }, order);
  const capture = selectionCapture({ selecting: handlers.selecting, editing, onSelect: select });
  const statusLook = 'inline-flex h-[30px] items-center gap-2 rounded-lg px-2.5 text-xs outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted';
  return (
    <div
      role="row"
      aria-selected={selected}
      data-topic-card={page.rel}
      onMouseDownCapture={event => {
        editingAtPress.current = editing;
        capture.onMouseDownCapture(event);
      }}
      onClickCapture={capture.onClickCapture}
      onClick={event => {
        // 菜单是传送门渲染的，React 事件照样冒泡上来：只认行内 DOM 上的点击
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (editing || editingAtPress.current) return;
        handlers.onOpen(page);
      }}
      className={cn(
        COLS, 'group/row relative min-h-10 cursor-pointer items-center border-b border-border/60',
        selected ? 'bg-primary/6 hover:bg-primary/6' : 'hover:bg-muted/50',
      )}
    >
      <div role="cell" className="flex h-12 items-center justify-center">
        <TopicCheckbox
          checked={selected}
          label={t('selectItem', { title: page.title })}
          shown={handlers.selecting}
          revealClassName="group-hover/row:opacity-100"
          onToggle={event => select(event.shiftKey)}
          className="size-full"
        />
      </div>
      <div role="cell" className="flex h-12 min-w-0 items-center gap-2 pr-4 pl-1 text-xs">
        {pinned && (
          <span role="img" aria-label={t('pinned')} title={t('pinned')} className="inline-flex shrink-0 text-muted-foreground">
            <Pin className="size-2.5" />
          </span>
        )}
        <InlineTopicTitle
          title={page.title}
          editing={editing}
          onStartEdit={() => handlers.onStartRename(page)}
          validate={next => handlers.validateRename(page, next)}
          onCommit={next => handlers.onCommitRename(page, next)}
          onCancel={handlers.onCancelRename}
          className="truncate py-0.5 leading-6"
          editClassName="flex-1"
          inputClassName="h-7"
        />
        {!editing && (
          <span data-select-ignore="" className="contents">
            <OpenTopicButton title={page.title} onOpen={() => handlers.onOpen(page)} className="group-hover/row:opacity-100" />
          </span>
        )}
      </div>
      <div role="cell" className="px-2.5">
        {handlers.selecting ? (
          // 选择模式：点状态格是切换选中（由行上的捕获拦截处理），不挂下拉，免得按下就弹出菜单
          <button type="button" aria-label={t('table.statusFor', { title: page.title })} className={statusLook}>
            <StatusRing status={status} />
            {STATUS_LABEL[status]}
          </button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={t('table.statusFor', { title: page.title })}
              onClick={event => event.stopPropagation()}
              className={statusLook}
            >
              <StatusRing status={status} />
              {STATUS_LABEL[status]}
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-auto min-w-[184px]">
              <TopicStatusRadioGroup status={status} label={t('menu.status')} onSetStatus={next => handlers.onSetStatus(page, next)} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div role="cell" className="truncate pr-11 pl-4 text-xs text-muted-foreground">
        {formatRelativeEdited(page.mtimeMs) ?? '—'}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t('actionsFor', { title: page.title })}
          title={t('more')}
          data-select-ignore=""
          onClick={event => event.stopPropagation()}
          className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden group-hover/row:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring aria-expanded:opacity-100"
        >
          <MoreHorizontal className="size-3" />
        </DropdownMenuTrigger>
        <TopicMenuContent
          pinned={pinned}
          status={status}
          renameInline
          onTogglePin={() => handlers.onTogglePin(page)}
          onSetStatus={next => handlers.onSetStatus(page, next)}
          onRename={() => handlers.onStartRename(page)}
          onDelete={() => handlers.onDelete(page)}
        />
      </DropdownMenu>
    </div>
  );
}

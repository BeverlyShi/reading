/**
 * FeedFilterBar — 订阅页的两条工具条（订阅页表格化方案 §5；订阅页动态与管理订阅方案批 2–3，照原型 Main.dc.html 的工具条）。
 *
 * 动态（FeedFilterBar）：左边 搜索框 · 时间 · 状态 · 订阅源多选 ·「重置 ×」（与默认筛选不同时才出现）；右边是页面给的动作
 * （「当前全部已看」）。没有主题筛选——侧栏管范围。
 * 管理订阅（ManageFilterBar）：搜索订阅源名 ·（只在概览）主题多选（含「未分类」）· 状态（正常 / 已暂停 / 拉取失败，单选再点取消）·
 * 「重置 ×」；右边「添加订阅源」。筛选值是 inboxStore 的 manageFilters，与动态的各存各的。
 * 筛选按钮是 shadcn-admin 那种虚线款：图标 + 名字，选了值后竖线隔开挂灰底徽标。
 *
 * 订阅源多选：主题页列这个主题的源（不分组）；全部页按主题分组（组名小灰字）。每项勾选框 + 图标 + 名称，
 * 底部「清除筛选」。徽标 1–2 个报源名，多于 2 个报「多个订阅源」。
 *
 * 时间：Popover 里上面月历（周一开头、中文、未来禁用、有消息的日子底部小蓝点）、下面一排预设。
 * 点一天 = 只看那一天（弹层不关），再点另一天 = 两天之间的范围（关弹层）；预设一点即关。
 *
 * 筛选值都在 inboxStore 里（不落盘），本组件只经页面读写它，不自己记筛选。
 *
 * 虚线筛选按钮的样式与小件（FILTER_BTN / OPTION / FilterButtonBody）、搜索框、「重置 ×」也给发现页的工具条用。
 */
import { useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { CalendarDays, CircleDot, Folder, Plus, Rss, Search, X } from 'lucide-react';
import { zhCN } from 'react-day-picker/locale';
import { Button } from '@/components/ui/button';
import { Calendar, CalendarDayButton } from '@/components/ui/calendar';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { startOfDay } from '@/services/feed/itemTime';
import {
  feedFilterBadges, isDefaultFilters, isDefaultManageFilters, matchPreset, resolveTime, timeRangeLabel, UNFILED_FOLDER_NAME,
  type FeedFilters, type FeedHealth, type FeedOptionGroup, type ManageFilters, type StatusFilter, type TimePreset,
} from '@/services/feed/feedTable';
import { FeedAvatar } from './FeedAvatar';
import type { FeedFolder } from '@/services/feed/types';

/** 虚线筛选按钮（.fbtn） */
export const FILTER_BTN = 'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-dashed border-border bg-background px-2.5 text-xs outline-hidden transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted';
/** 按钮里竖线后面的灰底徽标（.bdg） */
export const BADGE = 'rounded-sm bg-muted px-1.5 py-0.5 text-[11px] font-normal text-foreground';
/** 弹层里的一行选项（.opt） */
export const OPTION = 'flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-xs whitespace-nowrap hover:bg-muted';

const PRESETS: Array<{ preset: TimePreset; label: string }> = [
  { preset: 'today', label: '今天' },
  { preset: 'yesterday', label: '昨天' },
  { preset: 'last7', label: '最近 7 天' },
  { preset: 'all', label: '全部时间' },
];

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unseen', label: '未看' },
  { value: 'seen', label: '已看' },
];

const HEALTH_OPTIONS: Array<{ value: FeedHealth; label: string }> = [
  { value: 'ok', label: '正常' },
  { value: 'paused', label: '已暂停' },
  { value: 'failing', label: '拉取失败' },
];

const WEEKDAYS = '日一二三四五六';

export function FilterButtonBody({ icon, label, badges }: { icon: ReactNode; label: string; badges: string[] }) {
  return (
    <>
      {icon}
      {label}
      {badges.length > 0 && (
        <>
          <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
          {badges.map((badge, i) => <span key={i} className={BADGE}>{badge}</span>)}
        </>
      )}
    </>
  );
}

/** 月历的一天：有消息的日子底部一颗小蓝点（选中的实心格里换成白点） */
function DotDayButton({ children, modifiers, ...props }: ComponentProps<typeof CalendarDayButton>) {
  return (
    <CalendarDayButton locale={zhCN} modifiers={modifiers} {...props}>
      {children}
      {modifiers.hasItems && (
        <i
          aria-hidden="true"
          className={cn(
            'absolute bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full',
            modifiers.selected && !modifiers.range_middle ? 'bg-primary-foreground' : 'bg-primary',
          )}
        />
      )}
    </CalendarDayButton>
  );
}

/** 时间筛选：月历 + 预设 */
function TimeFilter({ time, itemDays, onChange }: {
  time: FeedFilters['time'];
  /** 当前范围里有消息的日子（本地日零点） */
  itemDays: Set<number>;
  onChange: (time: FeedFilters['time']) => void;
}) {
  const [open, setOpen] = useState(false);
  /** 点了第一天、等着点第二天（那一天的零点） */
  const [pending, setPending] = useState<number | null>(null);
  const now = Date.now();
  const today = startOfDay(now);
  const preset = matchPreset(time, now);
  const shown = pending !== null ? { from: pending, to: pending } : resolveTime(time, now);

  const pickDay = (date: Date) => {
    const day = startOfDay(date.getTime());
    if (day > today) return;
    if (pending === null) {
      setPending(day);
      onChange({ from: day, to: day });
    } else {
      setPending(null);
      onChange({ from: Math.min(pending, day), to: Math.max(pending, day) });
      setOpen(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); setPending(null); }}>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<CalendarDays className="size-3" />} label="时间" badges={[timeRangeLabel(time, now)]} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto bg-background p-1">
        <Calendar
          mode="range"
          locale={zhCN}
          weekStartsOn={1}
          selected={shown ? { from: new Date(shown.from), to: new Date(shown.to) } : undefined}
          onSelect={() => {}}
          onDayClick={pickDay}
          defaultMonth={new Date(shown?.to ?? today)}
          endMonth={new Date(today)}
          disabled={{ after: new Date(today) }}
          modifiers={{ hasItems: (date: Date) => itemDays.has(startOfDay(date.getTime())) }}
          formatters={{
            formatCaption: (month: Date) => `${month.getFullYear()}年${month.getMonth() + 1}月`,
            formatWeekdayName: (weekday: Date) => WEEKDAYS[weekday.getDay()],
          }}
          components={{ DayButton: DotDayButton }}
          className="[--cell-size:--spacing(8)]"
          classNames={{ weekday: 'flex-1 text-[11px] font-normal text-muted-foreground select-none' }}
        />
        <div className="-mx-1 -mb-1 flex flex-wrap gap-1.5 border-t border-border p-2">
          {PRESETS.map(option => (
            <button
              key={option.preset}
              type="button"
              aria-pressed={preset === option.preset}
              onClick={() => { setPending(null); onChange(option.preset); setOpen(false); }}
              className={cn(
                'h-6 rounded-md border px-2.5 text-xs transition-colors',
                preset === option.preset
                  ? 'border-primary bg-primary/6 text-primary'
                  : 'border-border bg-background hover:bg-muted',
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function StatusFilterMenu({ status, onChange }: { status: StatusFilter; onChange: (status: StatusFilter) => void }) {
  const [open, setOpen] = useState(false);
  const label = STATUS_OPTIONS.find(option => option.value === status)!.label;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<CircleDot className="size-3" />} label="状态" badges={status === 'all' ? [] : [label]} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[160px] bg-background p-1">
        {STATUS_OPTIONS.map(option => (
          <label key={option.value} className={OPTION}>
            <Checkbox
              checked={status === option.value}
              onCheckedChange={() => { onChange(option.value); setOpen(false); }}
            />
            {option.label}
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function TopicFilterMenu({ options, selected, onChange }: {
  options: Array<{ id: string | null; name: string }>;
  selected: (string | null)[];
  onChange: (folderIds: (string | null)[]) => void;
}) {
  const nameOf = (id: string | null) => options.find(option => option.id === id)?.name ?? UNFILED_FOLDER_NAME;
  const badges = selected.length > 2 ? ['多个主题'] : selected.map(nameOf);
  return (
    <Popover>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<Folder className="size-3" />} label="主题" badges={badges} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[200px] bg-background p-1">
        {options.map(option => {
          const on = selected.includes(option.id);
          return (
            <label key={option.id ?? 'unfiled'} className={OPTION}>
              <Checkbox
                checked={on}
                onCheckedChange={() => onChange(on ? selected.filter(id => id !== option.id) : [...selected, option.id])}
              />
              <span className="min-w-0 flex-1 truncate">{option.name}</span>
            </label>
          );
        })}
        {selected.length > 0 && (
          <>
            <div className="-mx-1 my-1 h-px bg-border" />
            <button type="button" onClick={() => onChange([])} className={cn(OPTION, 'justify-center')}>清除筛选</button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FeedSourceFilterMenu({ groups, grouped, selected, onChange }: {
  groups: FeedOptionGroup[];
  /** 全部页按主题分组报组名；主题页只有一组，不报 */
  grouped: boolean;
  selected: string[];
  onChange: (feedIds: string[]) => void;
}) {
  const feeds = groups.flatMap(group => group.feeds);
  return (
    <Popover>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<Rss className="size-3" />} label="订阅源" badges={feedFilterBadges(selected, feeds)} />
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[360px] w-60 overflow-y-auto bg-background p-1">
        {groups.map(group => (
          <div key={group.folderId ?? 'unfiled'} role="group" aria-label={grouped ? group.name : undefined}>
            {grouped && <div className="px-2 pt-1.5 pb-1 text-[11px] text-muted-foreground">{group.name}</div>}
            {group.feeds.map(feed => {
              const on = selected.includes(feed.id);
              return (
                <label key={feed.id} className={OPTION}>
                  <Checkbox
                    checked={on}
                    onCheckedChange={() => onChange(on ? selected.filter(id => id !== feed.id) : [...selected, feed.id])}
                  />
                  {/* design-token-exception: 头像首字母，main 原 9px，只缩不放 */}
                  <FeedAvatar feed={feed} className="size-[18px] rounded-sm text-[9px]" />
                  <span className="min-w-0 flex-1 truncate">{feed.title}</span>
                </label>
              );
            })}
          </div>
        ))}
        {selected.length > 0 && (
          <>
            <div className="-mx-1 my-1 h-px bg-border" />
            <button type="button" onClick={() => onChange([])} className={cn(OPTION, 'justify-center')}>清除筛选</button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** 工具条最左的搜索框（带放大镜） */
export function FilterSearchBox({ value, placeholder, onChange }: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex h-7 w-60 max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-muted-foreground shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/15">
      <Search aria-hidden="true" className="size-3 shrink-0" />
      <input
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label="搜索"
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

/** 「重置 ×」：与默认筛选不同时才由调用方放出来 */
export function ResetFiltersButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" onClick={onClick} className="h-7 gap-1.5 px-2.5 text-xs">
      重置<X className="size-3" />
    </Button>
  );
}

export function FeedFilterBar({
  filters, groupedFeeds, feedGroups, itemDays, searchPlaceholder, onChange, onReset, actions,
}: {
  filters: FeedFilters;
  /** 订阅源筛选按主题分组报组名（概览范围分组，主题范围不分） */
  groupedFeeds: boolean;
  /** 订阅源筛选的选项（feedTable.feedFilterOptions） */
  feedGroups: FeedOptionGroup[];
  itemDays: Set<number>;
  searchPlaceholder: string;
  onChange: (patch: Partial<FeedFilters>) => void;
  onReset: () => void;
  /** 工具条右侧的动作 */
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSearchBox value={filters.q} placeholder={searchPlaceholder} onChange={q => onChange({ q })} />
      <TimeFilter time={filters.time} itemDays={itemDays} onChange={time => onChange({ time })} />
      <StatusFilterMenu status={filters.status} onChange={status => onChange({ status })} />
      <FeedSourceFilterMenu
        groups={feedGroups}
        grouped={groupedFeeds}
        selected={filters.feedIds}
        onChange={feedIds => onChange({ feedIds })}
      />
      {!isDefaultFilters(filters) && <ResetFiltersButton onClick={onReset} />}
      <span className="flex-1" />
      {actions}
    </div>
  );
}

/** 管理订阅的状态筛选：正常 / 已暂停 / 拉取失败单选，再点选中的那个就取消 */
function HealthFilterMenu({ health, onChange }: { health: FeedHealth | null; onChange: (health: FeedHealth | null) => void }) {
  const [open, setOpen] = useState(false);
  const label = HEALTH_OPTIONS.find(option => option.value === health)?.label;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<CircleDot className="size-3" />} label="状态" badges={label ? [label] : []} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[160px] bg-background p-1">
        {HEALTH_OPTIONS.map(option => (
          <label key={option.value} className={OPTION}>
            <Checkbox
              checked={health === option.value}
              onCheckedChange={() => { onChange(health === option.value ? null : option.value); setOpen(false); }}
            />
            {option.label}
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function ManageFilterBar({ filters, showTopics, folders, hasUnfiled, onChange, onReset, actions }: {
  filters: ManageFilters;
  /** 主题多选只在概览范围出现 */
  showTopics: boolean;
  folders: FeedFolder[];
  /** 有没归进主题的源：主题筛选里才列「未分类」 */
  hasUnfiled: boolean;
  onChange: (patch: Partial<ManageFilters>) => void;
  onReset: () => void;
  /** 工具条右侧的动作 */
  actions?: ReactNode;
}) {
  const topicOptions = useMemo(() => [
    ...folders.map(folder => ({ id: folder.id as string | null, name: folder.name })),
    ...(hasUnfiled ? [{ id: null, name: UNFILED_FOLDER_NAME }] : []),
  ], [folders, hasUnfiled]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSearchBox value={filters.q} placeholder="搜索订阅源" onChange={q => onChange({ q })} />
      {showTopics && (
        <TopicFilterMenu options={topicOptions} selected={filters.folderIds} onChange={folderIds => onChange({ folderIds })} />
      )}
      <HealthFilterMenu health={filters.health} onChange={health => onChange({ health })} />
      {!isDefaultManageFilters(filters) && <ResetFiltersButton onClick={onReset} />}
      <span className="flex-1" />
      {actions}
    </div>
  );
}

/** 工具条右侧的「添加订阅源」 */
export function AddSourceButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="outline" onClick={onClick} className="h-7 gap-1.5 px-3 text-xs">
      <Plus className="size-3" />添加订阅源
    </Button>
  );
}

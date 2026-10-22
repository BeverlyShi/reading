/**
 * FeedFilterBar — 订阅页的两条工具条（订阅页表格化方案 §5；订阅页动态与管理订阅方案批 2–3，照原型 Main.dc.html 的工具条）。
 *
 * 动态（FeedFilterBar）：左边 搜索框 · 时间 · 状态 · 来源多选 ·「重置 ×」（与默认筛选不同时才出现）；右边是页面给的动作
 * （「当前全部已看」「管理订阅源」、刷新）。分类不在侧栏里了，按分类看就是在「来源」里勾整组。
 * 管理订阅（ManageFilterBar）：搜索订阅源名 ·（只在概览）主题多选（含「未分类」）· 状态（正常 / 已暂停 / 拉取失败，单选再点取消）·
 * 「重置 ×」；右边「添加订阅源」。筛选值是 inboxStore 的 manageFilters，与动态的各存各的。
 * 筛选按钮是 shadcn-admin 那种虚线款：图标 + 名字，选了值后竖线隔开挂灰底徽标。
 *
 * 来源多选：按分类分两级（见 FeedSourceFilterMenu），有未看的分类和源后面一颗红点，按钮右上角也带一颗（有任何未看就亮）。
 * 底部「清除筛选」。徽标规则见 feedTable.feedFilterBadges。
 *
 * 时间：Popover 里上面月历（周一开头、中文、未来禁用、有消息的日子底部小蓝点）、下面一排预设。
 * 点一天 = 只看那一天（弹层不关），再点另一天 = 两天之间的范围（关弹层）；预设一点即关。
 *
 * 筛选值都在 inboxStore 里（不落盘），本组件只经页面读写它，不自己记筛选。
 *
 * 虚线筛选按钮的样式与小件（FILTER_BTN / OPTION / FilterButtonBody）、搜索框、「重置 ×」也给发现页的工具条用。
 */
import { useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarDays, ChevronRight, CircleDot, Folder, Plus, Rss, Search, X } from 'lucide-react';
import { enUS, zhCN } from 'react-day-picker/locale';
import { Button } from '@/components/ui/button';
import { Calendar, CalendarDayButton } from '@/components/ui/calendar';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { currentUiLanguage } from '@/i18n';
import { cn } from '@/lib/utils';
import { startOfDay } from '@/services/feed/itemTime';
import {
  feedFilterBadges, isDefaultFilters, isDefaultManageFilters, matchPreset, resolveTime, timeRangeLabel, unfiledFolderName,
  type FeedFilters, type FeedHealth, type FeedOptionGroup, type ManageFilters, type StatusFilter, type TimePreset,
} from '@/services/feed/feedTable';
import { FeedAvatar } from './FeedAvatar';
import type { Feed, FeedFolder } from '@/services/feed/types';

/** 虚线筛选按钮（.fbtn） */
export const FILTER_BTN = 'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-dashed border-border bg-background px-2.5 text-xs outline-hidden transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted';
/** 按钮里竖线后面的灰底徽标（.bdg） */
export const BADGE = 'rounded-sm bg-muted px-1.5 py-0.5 text-[11px] font-normal text-foreground';
/** 有未看的红点（与侧栏同一颗） */
const UNSEEN_DOT = 'size-1.5 shrink-0 rounded-full bg-red-500';
/** 弹层里的一行选项（.opt） */
export const OPTION = 'flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-xs whitespace-nowrap hover:bg-muted';

const PRESETS: TimePreset[] = ['today', 'yesterday', 'last7', 'all'];

/** 状态 / 健康筛选的值；显示名渲染时按 feeds:filter.status.* / feeds:filter.health.* 取 */
const STATUS_OPTIONS: StatusFilter[] = ['all', 'unseen', 'seen'];

const HEALTH_OPTIONS: FeedHealth[] = ['ok', 'paused', 'failing'];

const dayPickerLocale = () => (currentUiLanguage() === 'en' ? enUS : zhCN);
const intlLocale = () => (currentUiLanguage() === 'en' ? 'en' : 'zh-CN');

/** 月历标题：zh「2026年10月」/ en「October 2026」 */
const formatCaption = (month: Date) =>
  new Intl.DateTimeFormat(intlLocale(), { year: 'numeric', month: 'long' }).format(month);

/** 星期表头：zh 单字「一」/ en「Mon」 */
const formatWeekdayName = (weekday: Date) =>
  new Intl.DateTimeFormat(intlLocale(), { weekday: intlLocale() === 'en' ? 'short' : 'narrow' }).format(weekday);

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
    <CalendarDayButton locale={dayPickerLocale()} modifiers={modifiers} {...props}>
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
  const { t } = useTranslation('feeds');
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
        <FilterButtonBody icon={<CalendarDays className="size-3" />} label={t('filter.time')} badges={[timeRangeLabel(time, now)]} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto bg-background p-1">
        <Calendar
          mode="range"
          locale={dayPickerLocale()}
          weekStartsOn={1}
          selected={shown ? { from: new Date(shown.from), to: new Date(shown.to) } : undefined}
          onSelect={() => {}}
          onDayClick={pickDay}
          defaultMonth={new Date(shown?.to ?? today)}
          endMonth={new Date(today)}
          disabled={{ after: new Date(today) }}
          modifiers={{ hasItems: (date: Date) => itemDays.has(startOfDay(date.getTime())) }}
          formatters={{ formatCaption, formatWeekdayName }}
          components={{ DayButton: DotDayButton }}
          className="[--cell-size:--spacing(8)]"
          classNames={{ weekday: 'flex-1 text-[11px] font-normal text-muted-foreground select-none' }}
        />
        <div className="-mx-1 -mb-1 flex flex-wrap gap-1.5 border-t border-border p-2">
          {PRESETS.map(option => (
            <button
              key={option}
              type="button"
              aria-pressed={preset === option}
              onClick={() => { setPending(null); onChange(option); setOpen(false); }}
              className={cn(
                'h-6 rounded-md border px-2.5 text-[11px] whitespace-nowrap transition-colors',
                preset === option
                  ? 'border-primary bg-primary/6 text-primary'
                  : 'border-border bg-background hover:bg-muted',
              )}
            >
              {t(`time.presets.${option}`)}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function StatusFilterMenu({ status, onChange }: { status: StatusFilter; onChange: (status: StatusFilter) => void }) {
  const { t } = useTranslation('feeds');
  const [open, setOpen] = useState(false);
  const label = t(`filter.status.${status}`);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<CircleDot className="size-3" />} label={t('filter.statusLabel')} badges={status === 'all' ? [] : [label]} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[160px] bg-background p-1">
        {STATUS_OPTIONS.map(option => (
          <label key={option} className={OPTION}>
            <Checkbox
              checked={status === option}
              onCheckedChange={() => { onChange(option); setOpen(false); }}
            />
            {t(`filter.status.${option}`)}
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
  const { t } = useTranslation('feeds');
  const nameOf = (id: string | null) => options.find(option => option.id === id)?.name ?? unfiledFolderName();
  const badges = selected.length > 2 ? [t('filter.multipleFolders')] : selected.map(nameOf);
  return (
    <Popover>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<Folder className="size-3" />} label={t('filter.folder')} badges={badges} />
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
            <button type="button" onClick={() => onChange([])} className={cn(OPTION, 'justify-center')}>{t('filter.clearFilter')}</button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/**
 * 订阅源筛选：全部页是「分类 → 分类下的源」两级，分类与源前面都是勾选框——勾分类 = 这个分类的源全选 / 全不选，
 * 选了一部分时分类的框是半选；分类右边的箭头展开它的源，开弹层时选了一部分的分类自动展开。分类页只有一组，平铺不分级。
 * 选中仍记成源 id 的列表（filters.feedIds），徽标里整组选中的报分类名（feedFilterBadges）。
 */
function FeedSourceFilterMenu({ groups, grouped, selected, unseen, onChange }: {
  groups: FeedOptionGroup[];
  /** 全部页按分类分两级；分类页只有一组，平铺 */
  grouped: boolean;
  selected: string[];
  /** 有未看消息的源 */
  unseen: Set<string>;
  onChange: (feedIds: string[]) => void;
}) {
  const { t } = useTranslation('feeds');
  return (
    <Popover>
      <PopoverTrigger className={cn(FILTER_BTN, 'relative')}>
        <FilterButtonBody icon={<Rss className="size-3" />} label={t('filter.source')} badges={feedFilterBadges(selected, groups)} />
        {unseen.size > 0 && (
          <span role="img" aria-label={t('filter.hasUnseen')} className={cn(UNSEEN_DOT, 'absolute -top-0.5 -right-0.5 ring-2 ring-background')} />
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[360px] w-64 overflow-y-auto bg-background p-1">
        {grouped
          ? <FeedSourceTree groups={groups} selected={selected} unseen={unseen} onChange={onChange} />
          : groups.flatMap(group => group.feeds).map(feed => (
            <FeedOption key={feed.id} feed={feed} selected={selected} unseen={unseen} onChange={onChange} />
          ))}
        {selected.length > 0 && (
          <>
            <div className="-mx-1 my-1 h-px bg-border" />
            <button type="button" onClick={() => onChange([])} className={cn(OPTION, 'justify-center')}>{t('filter.clearFilter')}</button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FeedOption({ feed, selected, unseen, onChange }: {
  feed: Feed;
  selected: string[];
  unseen: Set<string>;
  onChange: (feedIds: string[]) => void;
}) {
  const { t } = useTranslation('feeds');
  const on = selected.includes(feed.id);
  // 红点放在 label 外面：勾选框的名字只是源名
  return (
    <div className="flex items-center pr-2">
      <label className={cn(OPTION, 'min-w-0 flex-1')}>
        <Checkbox
          checked={on}
          onCheckedChange={() => onChange(on ? selected.filter(id => id !== feed.id) : [...selected, feed.id])}
        />
        <FeedAvatar feed={feed} className="size-[18px] rounded-sm text-[10px]" />
        <span className="min-w-0 flex-1 truncate">{feed.title}</span>
      </label>
      {unseen.has(feed.id) && <span role="img" aria-label={t('filter.feedHasUnseen', { name: feed.title })} className={UNSEEN_DOT} />}
    </div>
  );
}

/** 两级的那一块：弹层每次打开都重新挂，展开状态从「选了一部分的分类」起步 */
function FeedSourceTree({ groups, selected, unseen, onChange }: {
  groups: FeedOptionGroup[];
  selected: string[];
  unseen: Set<string>;
  onChange: (feedIds: string[]) => void;
}) {
  const { t } = useTranslation('feeds');
  const keyOf = (group: FeedOptionGroup) => group.folderId ?? 'unfiled';
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(groups
    .filter(group => {
      const count = group.feeds.filter(feed => selected.includes(feed.id)).length;
      return count > 0 && count < group.feeds.length;
    })
    .map(keyOf)));
  const toggleExpanded = (key: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return groups.map(group => {
    const key = keyOf(group);
    const ids = group.feeds.map(feed => feed.id);
    const count = ids.filter(id => selected.includes(id)).length;
    const all = count === ids.length;
    const open = expanded.has(key);
    return (
      <div key={key} role="group" aria-label={group.name}>
        <div className="flex items-center">
          <label className={cn(OPTION, 'min-w-0 flex-1')}>
            <Checkbox
              checked={all}
              indeterminate={count > 0 && !all}
              onCheckedChange={() => onChange(all
                ? selected.filter(id => !ids.includes(id))
                : [...selected, ...ids.filter(id => !selected.includes(id))])}
            />
            <span className="min-w-0 flex-1 truncate">{group.name}</span>
          </label>
          {ids.some(id => unseen.has(id)) && (
            <span role="img" aria-label={t('filter.feedHasUnseen', { name: group.name })} className={cn(UNSEEN_DOT, 'mx-1')} />
          )}
          <button
            type="button"
            aria-expanded={open}
            aria-label={t(open ? 'filter.collapseFolder' : 'filter.expandFolder', { name: group.name })}
            onClick={() => toggleExpanded(key)}
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ChevronRight className={cn('size-3 transition-transform duration-150', open && 'rotate-90')} />
          </button>
        </div>
        {open && (
          <div className="pl-5">
            {group.feeds.map(feed => <FeedOption key={feed.id} feed={feed} selected={selected} unseen={unseen} onChange={onChange} />)}
          </div>
        )}
      </div>
    );
  });
}

/** 工具条最左的搜索框（带放大镜） */
export function FilterSearchBox({ value, placeholder, onChange }: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation('feeds');
  return (
    <label className="flex h-7 w-60 max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-muted-foreground shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/15">
      <Search aria-hidden="true" className="size-3 shrink-0" />
      <input
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={t('filter.search')}
        className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

/** 「重置 ×」：与默认筛选不同时才由调用方放出来 */
export function ResetFiltersButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation('feeds');
  return (
    <Button variant="ghost" onClick={onClick} className="h-7 gap-1.5 px-2.5 text-xs">
      {t('filter.reset')}<X className="size-3" />
    </Button>
  );
}

export function FeedFilterBar({
  filters, groupedFeeds, feedGroups, unseenFeeds, itemDays, searchPlaceholder, onChange, onReset, actions,
}: {
  filters: FeedFilters;
  /** 有未看消息的源：来源筛选里给分类、源和按钮挂红点 */
  unseenFeeds: Set<string>;
  /** 来源筛选按分类分两级（全部范围分级，分类范围只有一组、平铺） */
  groupedFeeds: boolean;
  /** 来源筛选的选项（feedTable.feedFilterOptions） */
  feedGroups: FeedOptionGroup[];
  itemDays: Set<number>;
  searchPlaceholder: string;
  onChange: (patch: Partial<FeedFilters>) => void;
  onReset: () => void;
  /** 工具条右侧的动作 */
  actions?: ReactNode;
}) {
  return (
    <div className="flex w-full flex-wrap items-center gap-2">
      <FilterSearchBox value={filters.q} placeholder={searchPlaceholder} onChange={q => onChange({ q })} />
      <TimeFilter time={filters.time} itemDays={itemDays} onChange={time => onChange({ time })} />
      <StatusFilterMenu status={filters.status} onChange={status => onChange({ status })} />
      <FeedSourceFilterMenu
        groups={feedGroups}
        grouped={groupedFeeds}
        selected={filters.feedIds}
        unseen={unseenFeeds}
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
  const { t } = useTranslation('feeds');
  const [open, setOpen] = useState(false);
  const label = health ? t(`filter.health.${health}`) : undefined;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<CircleDot className="size-3" />} label={t('filter.statusLabel')} badges={label ? [label] : []} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[160px] bg-background p-1">
        {HEALTH_OPTIONS.map(option => (
          <label key={option} className={OPTION}>
            <Checkbox
              checked={health === option}
              onCheckedChange={() => { onChange(health === option ? null : option); setOpen(false); }}
            />
            {t(`filter.health.${option}`)}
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
  const { t } = useTranslation('feeds');
  const topicOptions = useMemo(() => [
    ...folders.map(folder => ({ id: folder.id as string | null, name: folder.name })),
    ...(hasUnfiled ? [{ id: null, name: unfiledFolderName() }] : []),
  ], [folders, hasUnfiled]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSearchBox value={filters.q} placeholder={t('filter.searchFeeds')} onChange={q => onChange({ q })} />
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
  const { t } = useTranslation('feeds');
  return (
    <Button variant="outline" onClick={onClick} className="h-7 gap-1.5 px-3 text-xs">
      <Plus className="size-3" />{t('filter.addFeed')}
    </Button>
  );
}

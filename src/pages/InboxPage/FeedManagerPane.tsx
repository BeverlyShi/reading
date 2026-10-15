/**
 * FeedManagerPane — 「发现」页，订阅档右栏的另一种内容；入口是「管理源」页工具条上的「发现更多源」，面包屑「订阅 / 管理源 / 发现」。
 *
 * 只管「找源、加源」（发现页表格化方案 §3）：内置精选目录摊成一张表（DiscoverTable），一行一个源、按目录顺序，
 * 上面一条工具条：搜索（名称 / 介绍 / 分类名）· 分类（多选）· 状态（已订阅 / 未订阅，单选可取消；默认「未订阅」，取消掉看全部）
 * · 语言（中文 / 英文，单选可取消）· 隐藏（付费墙 / 高频 / 公众号，多选）·「重置 ×」。
 * 筛选只在本页内存里（不进 inboxStore、不落盘），行怎么筛见 feed/discoverTable。
 * 表里每行订阅 / 取消订阅；勾选后底部浮条（DiscoverBulkBar）批量「订阅到…」/「取消订阅」。改筛选就清掉勾选。
 * 订阅、取消订阅都立即生效、带撤销（feedActions）。
 *
 * 已订阅的源怎么管（频率、暂停、所在主题、改名）都在订阅表格里（订阅页表格化方案 §11），这里只显示它在哪个主题。
 * 加源的三条入口收进「添加来源」弹窗（见 AddSourceDialog），这里只留导出 OPML。
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, CircleDot, EyeOff, Languages, LayoutGrid } from 'lucide-react';
import { toast } from 'sonner';
import { Breadcrumb } from '@/components/Breadcrumb';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useInboxStore } from '@/stores/inboxStore';
import { exportOpml } from '@/services/feed/opml';
import { loadLocalizedFeedDirectory, type DirectoryCategory, type HideableFeedTag } from '@/services/feed/directory';
import {
  buildDiscoverRows, defaultDiscoverFilters, isDefaultDiscoverFilters, type DiscoverFilters, type DiscoverStatus,
} from '@/services/feed/discoverTable';
import { isTauri } from '@/services/env';
import { cn } from '@/lib/utils';
import { AddSourceDialog } from './AddSourceDialog';
import { DiscoverBulkBar } from './DiscoverBulkBar';
import { DiscoverTable } from './DiscoverTable';
import { FILTER_BTN, FilterButtonBody, FilterSearchBox, OPTION, ResetFiltersButton } from './FeedFilterBar';
import { useRowSelection } from './useRowSelection';

/** 各筛选的取值；显示名渲染时按 feeds:discover.filter.* 取 */
const STATUS_OPTIONS: Array<Exclude<DiscoverStatus, 'all'>> = ['subscribed', 'unsubscribed'];

type DiscoverLang = DiscoverFilters['lang'];

const LANG_OPTIONS: Array<Exclude<DiscoverLang, 'all'>> = ['zh', 'en'];

const HIDE_OPTIONS: HideableFeedTag[] = ['paywall', 'frequent', 'wechat'];

/** 分类多选：徽标 1–2 个报名字，多于 2 个报「多个分类」（同订阅源筛选） */
function CategoryFilterMenu({ categories, selected, onChange }: {
  categories: DirectoryCategory[];
  selected: string[];
  onChange: (categoryIds: string[]) => void;
}) {
  const { t } = useTranslation('feeds');
  const badges = selected.length > 2
    ? [t('discover.filter.multipleCategories')]
    : categories.filter(category => selected.includes(category.id)).map(category => category.title);
  return (
    <Popover>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<LayoutGrid className="size-3" />} label={t('discover.columns.category')} badges={badges} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[200px] bg-background p-1">
        {categories.map(category => {
          const on = selected.includes(category.id);
          return (
            <label key={category.id} className={OPTION}>
              <Checkbox
                checked={on}
                onCheckedChange={() => onChange(on ? selected.filter(id => id !== category.id) : [...selected, category.id])}
              />
              <span className="min-w-0 flex-1 truncate">{category.title}</span>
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

/** 状态：已订阅 / 未订阅二选一，再点选中的那个就取消（回到全部） */
function StatusFilterMenu({ status, onChange }: { status: DiscoverStatus; onChange: (status: DiscoverStatus) => void }) {
  const { t } = useTranslation('feeds');
  const [open, setOpen] = useState(false);
  const label = status === 'all' ? undefined : t(`discover.filter.status.${status}`);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<CircleDot className="size-3" />} label={t('filter.statusLabel')} badges={label ? [label] : []} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[160px] bg-background p-1">
        {STATUS_OPTIONS.map(option => (
          <label key={option} className={OPTION}>
            <Checkbox
              checked={status === option}
              onCheckedChange={() => { onChange(status === option ? 'all' : option); setOpen(false); }}
            />
            {t(`discover.filter.status.${option}`)}
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** 语言：中文 / 英文二选一，再点选中的那个就取消（回到全部） */
function LangFilterMenu({ lang, onChange }: { lang: DiscoverLang; onChange: (lang: DiscoverLang) => void }) {
  const { t } = useTranslation('feeds');
  const [open, setOpen] = useState(false);
  const label = lang === 'all' ? undefined : t(`discover.filter.lang.${lang}`);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<Languages className="size-3" />} label={t('discover.filter.langLabel')} badges={label ? [label] : []} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[160px] bg-background p-1">
        {LANG_OPTIONS.map(option => (
          <label key={option} className={OPTION}>
            <Checkbox
              checked={lang === option}
              onCheckedChange={() => { onChange(lang === option ? 'all' : option); setOpen(false); }}
            />
            {t(`discover.filter.lang.${option}`)}
          </label>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** 隐藏：勾上的标记，带其中任一的源整条不显示；多选，弹层不自动关 */
function HideFilterMenu({ hide, onChange }: { hide: HideableFeedTag[]; onChange: (hide: HideableFeedTag[]) => void }) {
  const { t } = useTranslation('feeds');
  const badges = HIDE_OPTIONS.filter(option => hide.includes(option)).map(option => t(`discover.tags.${option}.label`));
  return (
    <Popover>
      <PopoverTrigger className={FILTER_BTN}>
        <FilterButtonBody icon={<EyeOff className="size-3" />} label={t('discover.filter.hideLabel')} badges={badges} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto min-w-[160px] bg-background p-1">
        {HIDE_OPTIONS.map(option => {
          const on = hide.includes(option);
          return (
            <label key={option} className={OPTION}>
              <Checkbox
                checked={on}
                onCheckedChange={() => onChange(on ? hide.filter(tag => tag !== option) : [...hide, option])}
              />
              {t(`discover.tags.${option}.label`)}
            </label>
          );
        })}
        {hide.length > 0 && (
          <>
            <div className="-mx-1 my-1 h-px bg-border" />
            <button type="button" onClick={() => onChange([])} className={cn(OPTION, 'justify-center')}>{t('filter.clearFilter')}</button>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function FeedManagerPane({ onOpenInbox }: {
  /** 回订阅列表（面包屑第一段）。 */
  onOpenInbox: () => void;
}) {
  const { t } = useTranslation('feeds');
  const feeds = useInboxStore(s => s.feeds);
  const folders = useInboxStore(s => s.folders);

  const directory = useMemo(() => loadLocalizedFeedDirectory(), []);
  const [filters, setFilters] = useState<DiscoverFilters>(defaultDiscoverFilters);
  const [addOpen, setAddOpen] = useState(false);
  const { selected, clear: clearSelection, toggleIn, toggleAllIn } = useRowSelection();

  const feedsByUrl = useMemo(() => new Map(feeds.map(f => [f.url, f])), [feeds]);
  const rows = useMemo(
    () => buildDiscoverRows(directory.categories, feedsByUrl, filters),
    [directory.categories, feedsByUrl, filters],
  );
  const order = rows.map(row => row.entry.url);
  const selectedRows = rows.filter(row => selected.has(row.entry.url));

  useEffect(() => { clearSelection(); }, [filters, clearSelection]);

  const patchFilters = (patch: Partial<DiscoverFilters>) => setFilters(prev => ({ ...prev, ...patch }));
  const resetFilters = () => setFilters(defaultDiscoverFilters());

  const exportToFile = async () => {
    if (!isTauri()) return;
    try {
      const { save } = await import('@tauri-apps/plugin-dialog');
      // i18n-exception: 导出文件的默认文件名（与 OPML 里的标题一致）
      const target = await save({ defaultPath: t('exportFileName'), filters: [{ name: 'OPML', extensions: ['opml'] }] });
      if (!target) return;
      const { writeTextFile } = await import('@tauri-apps/plugin-fs');
      await writeTextFile(target, exportOpml(feeds, useInboxStore.getState().folders));
      toast.success(t('discover.exported'));
    } catch (error) {
      toast.error(error instanceof Error ? t('discover.exportFailedWithReason', { reason: error.message }) : t('discover.exportFailed'));
    }
  };

  const empty = (
    <div className="flex flex-col items-center gap-2.5 border-t border-border/60 px-4 py-14 text-xs text-muted-foreground">
      <span>{t('discover.noMatch')}</span>
      <Button variant="outline" className="h-7 px-3 text-xs text-foreground" onClick={resetFilters}>
        {t('discover.resetFilters')}
      </Button>
    </div>
  );

  /** 面包屑「管理源」：回到全部范围的管理源视图 */
  const backToManage = () => {
    const inbox = useInboxStore.getState();
    inbox.setScope({ kind: 'all' });
    inbox.setFeedView('manage');
    onOpenInbox();
  };

  return (
    <>
      <div data-tauri-drag-region="deep" className="flex min-h-9 shrink-0 items-center gap-3">
        <Breadcrumb
          className="flex-1"
          items={[{ label: t('nav.feeds') }, { label: t('views.manage'), onClick: backToManage }, { label: t('nav.discover') }]}
        />
        <Button size="sm" onClick={() => setAddOpen(true)}>{t('addSource.title')}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
            OPML<ChevronDown className="text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => void exportToFile()}>{t('discover.export')}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="mt-3 mb-3 flex shrink-0 flex-wrap items-center gap-2">
        <FilterSearchBox value={filters.q} placeholder={t('discover.searchPlaceholder')} onChange={q => patchFilters({ q })} />
        <CategoryFilterMenu
          categories={directory.categories}
          selected={filters.categoryIds}
          onChange={categoryIds => patchFilters({ categoryIds })}
        />
        <StatusFilterMenu status={filters.status} onChange={status => patchFilters({ status })} />
        <LangFilterMenu lang={filters.lang} onChange={lang => patchFilters({ lang })} />
        <HideFilterMenu hide={filters.hide} onChange={hide => patchFilters({ hide })} />
        {!isDefaultDiscoverFilters(filters) && <ResetFiltersButton onClick={resetFilters} />}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        {/* 底部留出浮条的高度，最后几行不被它盖住 */}
        <div className="pr-1 pb-20">
          <DiscoverTable
            rows={rows}
            folders={folders}
            selected={selected}
            onToggleRow={toggleIn(order)}
            onToggleAll={toggleAllIn(order)}
            empty={empty}
          />
        </div>
      </ScrollArea>

      <DiscoverBulkBar rows={selectedRows} folders={folders} onClear={clearSelection} />
      <AddSourceDialog open={addOpen} onOpenChange={setAddOpen} />
    </>
  );
}

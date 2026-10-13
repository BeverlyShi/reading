/**
 * TopicsDisplayMenu — 主题首页页头的「显示」按钮与面板、「地图」开关（照原型 .design/topic-status-groups/PlanC 的 `.hbtn .pop`）。
 *
 * 面板从上到下：布局大块按钮（文件夹 / 列表 / 看板，数组驱动）、分组（按状态 / 不分组）、排序（最近编辑 / 名称）、恢复默认。
 * 看板固定按状态分列、列表永远平铺：这两种布局下分组一行变淡禁用，下面一行小字说明（分组偏好本身不动，只管文件夹布局）；
 * 排序照常决定顺序。
 * 切布局不关面板；在地图里点任一布局即退出地图。
 */
import { ChevronDown, Columns3, LayoutGrid, Share2, Table2, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { TopicsDisplayPrefs, TopicsGroup, TopicsLayout, TopicsSort } from '@/services/topics/topicsDisplayPrefs';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useTranslation } from 'react-i18next';

/** labelKey 是 topics namespace 下的键，渲染时再翻 */
export const TOPICS_LAYOUT_OPTIONS = [
  { key: 'folder', labelKey: 'display.layout.folder', Icon: LayoutGrid },
  { key: 'list', labelKey: 'display.layout.list', Icon: Table2 },
  { key: 'board', labelKey: 'display.layout.board', Icon: Columns3 },
] as const satisfies ReadonlyArray<{ key: TopicsLayout; labelKey: string; Icon: LucideIcon }>;

/** 页头细边框按钮（「显示」「地图」同款） */
const HEADER_BTN = 'inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground/80 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

function Segmented<T extends string>({ label, value, options, onChange, disabled = false }: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className={cn('flex min-h-[34px] items-center justify-between gap-3 text-xs', disabled && 'pointer-events-none opacity-40')}>
      <span>{label}</span>
      <div role="group" aria-label={label} className="flex gap-0.5 rounded-lg bg-muted p-0.5">
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            aria-pressed={value === key}
            disabled={disabled}
            onClick={() => onChange(key)}
            className={cn(
              'h-7 rounded-md px-2.5 text-xs text-muted-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
              value === key && 'bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,.08)]',
            )}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

export function TopicsDisplayMenu({ prefs, mapOn, onPickLayout, onSetGroup, onSetSort, onReset }: {
  prefs: TopicsDisplayPrefs;
  /** 地图视图中：布局块都不高亮，点任一块即退出地图 */
  mapOn: boolean;
  onPickLayout: (layout: TopicsLayout) => void;
  onSetGroup: (group: TopicsGroup) => void;
  onSetSort: (sort: TopicsSort) => void;
  onReset: () => void;
}) {
  const { t } = useTranslation('topics');
  const current = TOPICS_LAYOUT_OPTIONS.find(option => option.key === prefs.layout) ?? TOPICS_LAYOUT_OPTIONS[0];
  const CurrentIcon = current.Icon;
  // 只有文件夹布局按偏好分组：看板固定按状态分列，列表不分组
  const groupNote = prefs.layout === 'board' ? t('display.boardNote') : prefs.layout === 'list' ? t('display.listNote') : null;
  return (
    <Popover>
      <PopoverTrigger aria-label={t('display.triggerLabel', { layout: t(current.labelKey) })} className={cn(HEADER_BTN, 'aria-expanded:bg-muted')}>
        <CurrentIcon aria-hidden="true" className="size-3" />
        {t('display.trigger')}
        <ChevronDown aria-hidden="true" className="size-2.5 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent aria-label={t('display.options')} className="flex w-[300px] flex-col gap-2.5 bg-background px-3.5 py-3">
        <div role="group" aria-label={t('display.layoutLabel')} className="grid grid-cols-3 gap-2">
          {TOPICS_LAYOUT_OPTIONS.map(({ key, labelKey, Icon }) => {
            const on = !mapOn && prefs.layout === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => onPickLayout(key)}
                className={cn(
                  'flex h-16 flex-col items-center justify-center gap-1.5 rounded-[10px] border border-border text-xs text-muted-foreground outline-hidden hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                  on && 'border-primary bg-primary/6 text-primary shadow-[inset_0_0_0_1px_var(--primary)] hover:bg-primary/6 hover:text-primary',
                )}
              >
                <Icon aria-hidden="true" className="size-3.5" />
                {t(labelKey)}
              </button>
            );
          })}
        </div>
        <div className="-mx-3.5 h-px bg-border/70" />
        <div>
          <Segmented<TopicsGroup>
            label={t('display.group')}
            value={prefs.group}
            options={[['status', t('display.groupByStatus')], ['none', t('display.noGroup')]]}
            onChange={onSetGroup}
            disabled={groupNote !== null}
          />
          {groupNote && <p className="text-[11px] text-muted-foreground">{groupNote}</p>}
        </div>
        <Segmented<TopicsSort>
          label={t('display.sort')}
          value={prefs.sort}
          options={[['recent', t('display.sortRecent')], ['name', t('display.sortName')]]}
          onChange={onSetSort}
        />
        <div className="-mx-3.5 h-px bg-border/70" />
        <div className="flex justify-end">
          <button type="button" onClick={onReset} className="rounded-md px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
            {t('display.reset')}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function TopicsMapToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  const { t } = useTranslation('topics');
  return (
    <button type="button" aria-pressed={on} onClick={onToggle} className={cn(HEADER_BTN, on && 'bg-muted text-foreground')}>
      <Share2 aria-hidden="true" className="size-3" />
      {t('header.map')}
    </button>
  );
}

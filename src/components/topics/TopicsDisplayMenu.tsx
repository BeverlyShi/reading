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

export const TOPICS_LAYOUT_OPTIONS: Array<{ key: TopicsLayout; label: string; Icon: LucideIcon }> = [
  { key: 'folder', label: '文件夹', Icon: LayoutGrid },
  { key: 'list', label: '列表', Icon: Table2 },
  { key: 'board', label: '看板', Icon: Columns3 },
];

/** 页头细边框按钮（「显示」「地图」同款） */
const HEADER_BTN = 'inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[13px] text-foreground/80 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

function Segmented<T extends string>({ label, value, options, onChange, disabled = false }: {
  label: string;
  value: T;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className={cn('flex min-h-[34px] items-center justify-between gap-3 text-[13px]', disabled && 'pointer-events-none opacity-40')}>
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
              'h-7 rounded-md px-2.5 text-[12.5px] text-muted-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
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
  const current = TOPICS_LAYOUT_OPTIONS.find(option => option.key === prefs.layout) ?? TOPICS_LAYOUT_OPTIONS[0];
  const CurrentIcon = current.Icon;
  // 只有文件夹布局按偏好分组：看板固定按状态分列，列表不分组
  const groupNote = prefs.layout === 'board' ? '看板按状态分列' : prefs.layout === 'list' ? '列表不分组' : null;
  return (
    <Popover>
      <PopoverTrigger aria-label={`显示：${current.label}`} className={cn(HEADER_BTN, 'aria-expanded:bg-muted')}>
        <CurrentIcon aria-hidden="true" className="size-3.5" />
        显示
        <ChevronDown aria-hidden="true" className="size-3 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent aria-label="显示选项" className="flex w-[300px] flex-col gap-2.5 bg-background px-3.5 py-3">
        <div role="group" aria-label="布局" className="grid grid-cols-3 gap-2">
          {TOPICS_LAYOUT_OPTIONS.map(({ key, label, Icon }) => {
            const on = !mapOn && prefs.layout === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => onPickLayout(key)}
                className={cn(
                  'flex h-16 flex-col items-center justify-center gap-1.5 rounded-[10px] border border-border text-[13px] text-muted-foreground outline-hidden hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
                  on && 'border-primary bg-primary/6 text-primary shadow-[inset_0_0_0_1px_var(--primary)] hover:bg-primary/6 hover:text-primary',
                )}
              >
                <Icon aria-hidden="true" className="size-[18px]" />
                {label}
              </button>
            );
          })}
        </div>
        <div className="-mx-3.5 h-px bg-border/70" />
        <div>
          <Segmented<TopicsGroup>
            label="分组"
            value={prefs.group}
            options={[['status', '按状态'], ['none', '不分组']]}
            onChange={onSetGroup}
            disabled={groupNote !== null}
          />
          {groupNote && <p className="text-[11.5px] text-muted-foreground">{groupNote}</p>}
        </div>
        <Segmented<TopicsSort> label="排序" value={prefs.sort} options={[['recent', '最近编辑'], ['name', '名称']]} onChange={onSetSort} />
        <div className="-mx-3.5 h-px bg-border/70" />
        <div className="flex justify-end">
          <button type="button" onClick={onReset} className="rounded-md px-1.5 py-1 text-[12.5px] text-muted-foreground hover:bg-muted hover:text-foreground">
            恢复默认
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function TopicsMapToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onToggle} className={cn(HEADER_BTN, on && 'bg-muted text-foreground')}>
      <Share2 aria-hidden="true" className="size-3.5" />
      地图
    </button>
  );
}

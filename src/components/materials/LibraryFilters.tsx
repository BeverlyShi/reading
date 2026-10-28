/**
 * LibraryFilters — 资料列表筛选条上的筛选按钮（格式 / 主题）。
 *
 * 两组筛选共用同一个下拉：差别只在图标、按钮文字和选项左边的记号，所以做成一个组件由页面喂数据。
 * 选了条件后按钮自己变成「主题：A、B」的高亮态，不另起一行 chip。
 * 选项两种点法：点名字 = 只看这一项并关掉下拉；点左边的勾选框 = 多选，下拉不关。界面上不显示数量。
 */

import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { useTranslation } from 'react-i18next';

/** 筛选条上的小按钮外观（24px 高、11px 灰字）；主题首页的「显示 / 资料 / 地图」也用这一款，两页对齐 */
export const FILTER_CHIP = 'flex h-6 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-foreground/70 outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

export interface LibraryFilterOption {
  value: string;
  label: string;
  /** 左边的记号（类型色块 / 状态圆点 / 未归类的虚线圈） */
  mark: ReactNode;
  /** 名字后面的淡色补充说明 */
  hint?: string;
  /** 画完这一项后跟一条分隔线（「未归类」和真主题之间） */
  divider?: boolean;
}

export function LibraryFilterMenu({
  label, icon, width, options, selected, searchPlaceholder, onChange,
}: {
  label: string;
  icon: ReactNode;
  /** PopoverContent 的宽度 class */
  width: string;
  options: LibraryFilterOption[];
  selected: string[];
  /** 给了就在顶上出搜索框 */
  searchPlaceholder?: string;
  onChange: (values: string[]) => void;
}) {
  const { t } = useTranslation('materials');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter(option => option.label.toLowerCase().includes(q)) : options;
  const names = options.filter(option => selected.includes(option.value)).map(option => option.label);
  const active = names.length > 0;

  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setQuery(''); }}>
      <PopoverTrigger
        className={cn(
          FILTER_CHIP, 'max-w-[320px]',
          active && 'border-primary/20 bg-primary/8 text-primary hover:bg-primary/12 hover:text-primary',
        )}
      >
        {icon}
        <span className="min-w-0 truncate">{active ? t('filters.active', { label, names: names.join(t('listSeparator')) }) : label}</span>
        <ChevronDown className="size-2 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className={cn('p-1', width)}>
        {searchPlaceholder && (
          <label className="mb-1 flex h-8 items-center gap-1.5 border-b border-border/70 px-2 text-muted-foreground">
            <Search aria-hidden="true" className="size-3 shrink-0" />
            <input
              autoFocus
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
            />
          </label>
        )}
        <div className="max-h-[300px] overflow-y-auto">
          {shown.map(option => {
            const checked = selected.includes(option.value);
            return (
              <div key={option.value}>
                <div className="flex h-8 items-center rounded-md pl-1 hover:bg-muted">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={t('filters.multiSelectOf', { label: option.label })}
                    title={t('filters.multiSelect')}
                    onClick={() => onChange(checked ? selected.filter(v => v !== option.value) : [...selected, option.value])}
                    className="flex size-6 shrink-0 items-center justify-center rounded-[5px] hover:bg-foreground/8"
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-3.5 items-center justify-center rounded-[4px] border text-primary-foreground',
                        checked ? 'border-primary bg-primary' : 'border-foreground/20 bg-background',
                      )}
                    >
                      {checked && <Check className="size-2.5" />}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { onChange([option.value]); setOpen(false); setQuery(''); }}
                    className="flex h-full min-w-0 flex-1 items-center gap-2 px-1.5 text-left text-xs"
                  >
                    {option.mark}
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {option.hint && <span className="shrink-0 text-[11px] text-muted-foreground">{option.hint}</span>}
                  </button>
                </div>
                {option.divider && !q && <div className="mx-1.5 my-1 h-px bg-border" />}
              </div>
            );
          })}
          {shown.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('filters.noMatch')}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

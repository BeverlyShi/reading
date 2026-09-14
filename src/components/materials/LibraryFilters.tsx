/**
 * LibraryFilters — 资料列表「全部」视图工具栏上的筛选控件（格式 / 主题）与筛完那行 chip。
 *
 * 两组筛选共用同一个多选下拉：差别只在图标、标题和选项左边的记号（格式是类型色圆点，
 * 主题是 #），所以做成一个组件由页面喂数据，免得两处样式各飘各的。
 * 选项计数与置灰由页面按「另一组筛完的集合」算好传进来——这里只管画。
 */

import type { ReactNode } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Command, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface LibraryFilterOption {
  value: string;
  label: string;
  count: number;
  /** 给了就在左边画一枚类型色圆点，没给就是一个 # */
  dotColor?: string;
  /** 「未归入主题」这类兜底项：记号与文字都压灰，和真主题拉开 */
  muted?: boolean;
}

export function LibraryFilterMenu({
  label, icon, heading, width, options, selected, onToggle, onClear,
}: {
  label: string;
  icon: ReactNode;
  heading: string;
  /** PopoverContent 的宽度 class；不给就是浮层默认的 270px */
  width: string;
  options: LibraryFilterOption[];
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
}) {
  const active = selected.length > 0;

  return (
    <Popover>
      <PopoverTrigger
        className={cn(
          // .btn.ghost：与排序钮同款
          'flex items-center gap-1.5 h-8 px-3 rounded-lg text-[13px] font-medium text-foreground/70 hover:bg-muted hover:text-foreground transition-colors',
          active && 'text-primary bg-primary/10 hover:bg-primary/10 hover:text-primary',
        )}
      >
        {icon}
        {label}
        {active && (
          <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground tabular-nums">
            {selected.length}
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5 opacity-55" />
      </PopoverTrigger>
      <PopoverContent align="end" className={width}>
        {/* Command 自带不透明的 bg-popover，会盖掉浮层那层毛玻璃，这里让它透出去 */}
        <Command shouldFilter={false} className="bg-transparent">
          <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted-foreground">{heading}</div>
          <CommandList>
            {options.map(option => {
              const checked = selected.includes(option.value);
              return (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  // 已选中的即使算出来是 0 也得留着能点，否则筛到空集就再也取消不掉
                  disabled={option.count === 0 && !checked}
                  data-checked={checked}
                  onSelect={() => onToggle(option.value)}
                  className={cn('text-[13px]', checked && 'font-medium')}
                >
                  {option.dotColor ? (
                    <span className="size-2 shrink-0 rounded-full" style={{ background: option.dotColor }} />
                  ) : (
                    <span className={cn('w-3.5 shrink-0 text-[13px] text-muted-foreground', option.muted && 'opacity-45')}>
                      {option.muted ? '—' : '#'}
                    </span>
                  )}
                  <span className={cn(option.muted && 'text-muted-foreground')}>{option.label}</span>
                  <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">{option.count}</span>
                </CommandItem>
              );
            })}
          </CommandList>
          {active && (
            <>
              <div className="mx-1.5 my-1 h-px bg-border" />
              <button
                onClick={onClear}
                className="flex w-full justify-center rounded-sm p-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                清除{label}筛选
              </button>
            </>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export interface LibraryFilterChip {
  key: string;
  label: string;
  /** 格式 chip 是类型色，主题 chip 是一枚淡灰点 */
  dotColor: string;
  dotMuted?: boolean;
  onRemove: () => void;
}

export function LibraryFilterChips({ chips, total, matched, onClearAll }: {
  chips: LibraryFilterChip[];
  /** 库里一共多少份资料 */
  total: number;
  /** 当前筛出多少份 */
  matched: number;
  onClearAll: () => void;
}) {
  // 没筛就整行不渲染：工具栏和书网格之间不留一条空带子
  if (chips.length === 0) return null;

  return (
    <div className="flex items-center flex-wrap gap-1.5 px-6 pb-3">
      {chips.map(chip => (
        // Badge 原生 h-5 放不下可点的 ×，这里放到 h-6
        <Badge key={chip.key} variant="secondary" className="h-6 gap-1.5 pl-2.5 pr-1.5 text-xs">
          <span
            className={cn('size-[7px] shrink-0 rounded-full', chip.dotMuted && 'opacity-45')}
            style={{ background: chip.dotColor }}
          />
          {chip.label}
          <button
            onClick={chip.onRemove}
            aria-label="移除筛选"
            className="flex size-4 items-center justify-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground transition-colors"
          >
            <X className="size-[11px]" />
          </button>
        </Badge>
      ))}
      <button
        onClick={onClearAll}
        className="flex h-6 items-center rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        清除全部
      </button>
      <span className="ml-0.5 text-xs text-muted-foreground">{matched} / {total} 份资料</span>
    </div>
  );
}

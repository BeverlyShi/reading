/**
 * TopicsDisplayMenu — 主题首页页头的小按钮与状态筛选（照原型「主题首页改版」方案 B）。
 *
 * - TopicsSortMenu：「排序」下拉（最近编辑 / 名称），单选，选完即关。
 * - TopicsMapToggle：「地图」开关，进整库地图，再点回到文件夹。
 * - TopicsStatusFilter：页头下一排状态筛选「全部 / 研究中 / 待研究 / 阶段完成」，状态项带 StatusRing。
 * 页头小按钮：带细边框的 24 高小按钮（HEADER_BTN）。
 */
import { ArrowUpDown, ChevronDown, Share2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import type { TopicsFilter, TopicsSort } from '@/services/topics/topicsDisplayPrefs';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MENU_ITEM } from './TopicActionsMenu';
import { HOME_STATUS_ORDER, StatusRing } from './topicVisuals';
import { useTranslation } from 'react-i18next';

/** 页头小按钮（「排序」「资料」「地图」）：与资料页筛选按钮同款，激活态加 bg-muted */
export const HEADER_BTN = 'flex h-6 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-foreground/70 outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

export function TopicsSortMenu({ sort, onSetSort }: { sort: TopicsSort; onSetSort: (sort: TopicsSort) => void }) {
  const { t } = useTranslation('topics');
  const labels: Record<TopicsSort, string> = { recent: t('display.sortRecent'), name: t('display.sortName') };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('display.sortLabel', { sort: labels[sort] })} className={cn(HEADER_BTN, 'aria-expanded:bg-muted')}>
        <ArrowUpDown aria-hidden="true" className="size-2.5 shrink-0" />
        {t('display.sort')}
        <ChevronDown aria-hidden="true" className="size-2 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-[160px]">
        <DropdownMenuRadioGroup value={sort} onValueChange={value => onSetSort(value as TopicsSort)}>
          {(['recent', 'name'] as const).map(key => (
            <DropdownMenuRadioItem key={key} value={key} closeOnClick className={cn(MENU_ITEM, 'pr-8')}>
              {labels[key]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TopicsMapToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  const { t } = useTranslation('topics');
  return (
    <button type="button" aria-pressed={on} onClick={onToggle} className={cn(HEADER_BTN, on && 'bg-muted text-foreground')}>
      <Share2 aria-hidden="true" className="size-2.5 shrink-0" />
      {t('header.map')}
    </button>
  );
}

/** 状态筛选：分段切换 12px / 400，当前项 bg-muted 深字，其余灰字悬停变深 */
export function TopicsStatusFilter({ value, onChange }: { value: TopicsFilter; onChange: (value: TopicsFilter) => void }) {
  const { t } = useTranslation('topics');
  const options: TopicsFilter[] = ['all', ...HOME_STATUS_ORDER];
  return (
    <div role="group" aria-label={t('display.filterLabel')} className="mb-4 flex flex-wrap items-center gap-0.5 border-b border-border pb-2.5">
      {options.map(key => {
        const on = value === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(key)}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground outline-hidden transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
              on && 'bg-muted text-foreground hover:bg-muted',
            )}
          >
            {key !== 'all' && <StatusRing status={key} className="size-3" />}
            {key === 'all' ? t('display.filterAll') : STATUS_LABEL[key]}
          </button>
        );
      })}
    </div>
  );
}

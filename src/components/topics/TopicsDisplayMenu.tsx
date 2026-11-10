/**
 * TopicsDisplayMenu — 主题首页页头的小按钮（照原型「主题首页优化」Page 2）。
 *
 * - TopicsStatusFilter：「状态」下拉，三个状态可多选、勾完不关，底部「清除筛选」；
 *   筛着时按钮 bg-muted，后面跟所选状态的圈和名字（不报数）。空 = 全部，三个全勾也等于全部。
 * - TopicsSortMenu：「排序」下拉（最近编辑 / 名称），单选，选完即关。
 * - TopicsMapToggle：「地图」开关，进整库地图，再点回到文件夹。
 * 页头小按钮：带细边框的 24 高小按钮（HEADER_BTN）。
 */
import { ArrowUpDown, ChevronDown, ChevronLeft, ListFilter, Share2 } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { normalizeStatuses, type TopicsSort } from '@/services/topics/topicsDisplayPrefs';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { MENU_ITEM } from './TopicActionsMenu';
import { HOME_STATUS_ORDER, StatusRing } from './topicVisuals';
import { useTranslation } from 'react-i18next';

/** 页头小按钮（「排序」「资料」「地图」）：与资料页筛选按钮同款，激活态加 bg-muted */
export const HEADER_BTN = 'flex h-6 items-center gap-1 rounded-md border border-border px-2 text-meta text-fg-2 outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

export function TopicsSortMenu({ sort, onSetSort }: { sort: TopicsSort; onSetSort: (sort: TopicsSort) => void }) {
  const { t } = useTranslation('topics');
  const labels: Record<TopicsSort, string> = { recent: t('display.sortRecent'), name: t('display.sortName') };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={t('display.sortLabel', { sort: labels[sort] })} className={cn(HEADER_BTN, 'aria-expanded:bg-muted')}>
        <ArrowUpDown aria-hidden="true" className="size-2.5 shrink-0" />
        {t('display.sort')}
        <ChevronDown aria-hidden="true" className="size-2.5 shrink-0 opacity-60" />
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
  // 地图是首页上一层的整页视图：进去后这里换成返回
  if (on) return (
    <button type="button" onClick={onToggle} className="-ml-1.5 flex h-6 items-center gap-0.5 rounded-md px-1.5 text-meta text-fg-2 outline-hidden transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      <ChevronLeft aria-hidden="true" className="size-3 shrink-0" />
      {t('header.topics')}
    </button>
  );
  return (
    <button type="button" aria-pressed={false} onClick={onToggle} className={HEADER_BTN}>
      <Share2 aria-hidden="true" className="size-2.5 shrink-0" />
      {t('header.map')}
    </button>
  );
}

/** 状态筛选：「状态」下拉，可多选。value 空 = 全部 */
export function TopicsStatusFilter({ value, onChange }: { value: QuestionStatus[]; onChange: (value: QuestionStatus[]) => void }) {
  const { t } = useTranslation('topics');
  const on = HOME_STATUS_ORDER.filter(status => value.includes(status));
  const filtered = on.length > 0;
  const names = on.map(status => STATUS_LABEL[status]).join(t('listSeparator'));
  const toggle = (status: QuestionStatus, checked: boolean) =>
    onChange(normalizeStatuses(checked ? [...on, status] : on.filter(s => s !== status)));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={filtered ? t('display.statusLabelOn', { statuses: names }) : t('display.filterLabel')}
        className={cn(HEADER_BTN, 'aria-expanded:bg-muted', filtered && 'bg-muted text-foreground')}
      >
        <ListFilter aria-hidden="true" className="size-2.5 shrink-0" />
        {t('display.status')}
        {filtered && (
          <>
            <span aria-hidden="true" className="mx-0.5 h-3 w-px bg-fg-5" />
            <span aria-hidden="true" className="flex items-center">
              {/* 两个圈叠一点，外圈描一道底色隔开 */}
              {on.map((status, i) => (
                <span key={status} className={cn('flex rounded-full bg-muted p-px', i > 0 && '-ml-1')}>
                  <StatusRing status={status} className="size-2.5" />
                </span>
              ))}
            </span>
            <span className="truncate">{names}</span>
          </>
        )}
        <ChevronDown aria-hidden="true" className="size-2.5 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-[176px]">
        {HOME_STATUS_ORDER.map(status => (
          <DropdownMenuCheckboxItem
            key={status}
            checked={on.includes(status)}
            onCheckedChange={checked => toggle(status, checked)}
            className={cn(MENU_ITEM, 'pr-8')}
          >
            <StatusRing status={status} className="size-3" />
            {STATUS_LABEL[status]}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!filtered} onClick={() => onChange([])} className={cn(MENU_ITEM, 'text-muted-foreground')}>
          {t('display.clearFilter')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

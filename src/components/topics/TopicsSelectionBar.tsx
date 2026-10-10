/**
 * TopicsSelectionBar — 主题首页多选时的底部操作条（照已验收原型）。
 *
 * 有选中时出现在页面底部居中，白底细边框、圆角 12、阴影，淡入上浮；不显示选了几个。
 * 按钮：「取消选择」｜「改状态」（下拉三项状态，不标当前态）｜「删除」（打开删除确认弹窗）。
 * 改状态选定、删除确认成功后页面清空选择，操作条随之消失；删除弹窗取消则选择保留。
 */
import { ChevronDown, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { MENU_ITEM } from './TopicActionsMenu';
import { HOME_STATUS_ORDER, StatusRing } from './topicVisuals';
import { useTranslation } from 'react-i18next';

const BAR_BTN = 'inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs whitespace-nowrap outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';

export function TopicsSelectionBar({ onClear, onSetStatus, onDelete }: {
  onClear: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('topics');
  return (
    <div
      role="toolbar"
      aria-label={t('selectionBar.label')}
      className="absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-border bg-background p-1.5 shadow-[0_8px_28px_rgba(0,0,0,.12)] duration-200 animate-in fade-in-0 slide-in-from-bottom-2"
    >
      <button type="button" onClick={onClear} className={cn(BAR_BTN, 'text-muted-foreground hover:text-foreground')}>
        <X aria-hidden="true" className="size-3" />
        {t('selectionBar.clear')}
      </button>
      <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
      <DropdownMenu>
        <DropdownMenuTrigger className={cn(BAR_BTN, 'aria-expanded:bg-muted')}>
          {t('selectionBar.setStatus')}
          <ChevronDown aria-hidden="true" className="size-3 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="center" sideOffset={8} className="w-auto min-w-[168px]">
          {HOME_STATUS_ORDER.map(status => (
            <DropdownMenuItem key={status} className={MENU_ITEM} onClick={() => onSetStatus(status)}>
              <StatusRing status={status} />
              <span className="flex-1">{STATUS_LABEL[status]}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <button type="button" onClick={onDelete} className={cn(BAR_BTN, 'text-destructive hover:bg-destructive/8')}>
        <Trash2 aria-hidden="true" className="size-3" />
        {t('delete')}
      </button>
    </div>
  );
}

/**
 * TopicsSelectionBar — 主题首页多选时的底部操作条（照原型「主题首页优化」Page 2）。
 *
 * 有选中时出现在页面底部居中，白底细边框、圆角 14、浮层阴影，淡入上浮；不显示选了几个。
 * 按钮：「取消选择」｜「标为」三个状态直接点（研究中 / 待研究 / 阶段完成，带状态圈，一次点完）｜「删除」（打开删除确认弹窗）。
 * 改状态、删除确认成功后页面清空选择，操作条随之消失；删除弹窗取消则选择保留。
 * 开合由 open 驱动：上浮 300ms 进场，收起时下沉淡出 200ms 再卸（motion-rise），退场途中不接点击。
 */
import { MOTION, usePresence } from '@/lib/motion';
import { Trash2, X } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { HOME_STATUS_ORDER, StatusRing } from './topicVisuals';
import { useTranslation } from 'react-i18next';

const BAR_BTN = 'inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-xs whitespace-nowrap outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';
const SEP = 'mx-0.5 h-5 w-px bg-border';

export function TopicsSelectionBar({ open, onClear, onSetStatus, onDelete }: {
  open: boolean;
  onClear: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('topics');
  const { mounted, state } = usePresence(open, MOTION.exitPanel);
  if (!mounted) return null;
  return (
    <div
      role="toolbar"
      aria-label={t('selectionBar.label')}
      data-state={state}
      className="motion-rise absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-xl border border-border bg-background p-1.5 shadow-float"
    >
      <button type="button" onClick={onClear} className={cn(BAR_BTN, 'text-muted-foreground hover:text-foreground')}>
        <X aria-hidden="true" className="size-3" />
        {t('selectionBar.clear')}
      </button>
      <span aria-hidden="true" className={SEP} />
      <div role="group" aria-label={t('selectionBar.setStatus')} className="flex items-center gap-1">
        <span aria-hidden="true" className="pr-0.5 pl-1.5 text-meta text-muted-foreground">{t('selectionBar.markAs')}</span>
        {HOME_STATUS_ORDER.map(status => (
          <button key={status} type="button" onClick={() => onSetStatus(status)} className={BAR_BTN}>
            <StatusRing status={status} className="size-3" />
            {STATUS_LABEL[status]}
          </button>
        ))}
      </div>
      <span aria-hidden="true" className={SEP} />
      <button type="button" onClick={onDelete} className={cn(BAR_BTN, 'text-destructive hover:bg-destructive/10')}>
        <Trash2 aria-hidden="true" className="size-3" />
        {t('delete')}
      </button>
    </div>
  );
}

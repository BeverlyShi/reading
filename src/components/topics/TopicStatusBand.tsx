/**
 * TopicStatusBand — 文件夹布局里每个状态组的分组条（照原型 .design/topic-status-groups 的 `.bandwrap .band`）。
 *
 * 整条横跨内容区、状态色浅底；外层一圈不透明底色并吸顶，滚动时卡片不会从条下透出来。
 * 左边整块是收起 / 展开按钮（箭头 + 状态圈 + 状态名），右边「+」在该状态下新建，悬停或聚焦才出现。不报组内数量。
 * 传了 selection 时「+」左边出组勾选框（悬停出现，页面有选中时常驻）：选上 / 取消本组全部，部分选中是半选。
 * 勾选框放右侧、不传就不画也不占位，标题位置与有无勾选框无关。
 */
import { ChevronRight, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { TopicCheckbox } from './TopicCheckbox';
import { STATUS_TINT, StatusRing } from './topicVisuals';
import { useTranslation } from 'react-i18next';

export function TopicStatusBand({ status, open, onToggle, onCreate, selection }: {
  status: QuestionStatus;
  open: boolean;
  onToggle: () => void;
  onCreate: () => void;
  /** 组勾选框；不传就不画（组收起或为空时） */
  selection?: { checked: boolean | 'mixed'; shown: boolean; onToggle: () => void };
}) {
  const { t } = useTranslation('topics');
  const label = STATUS_LABEL[status];
  return (
    <div className="sticky top-0 z-10 bg-background pt-2.5 pb-1">
      <div className={cn('group/band flex h-10 items-center gap-1 rounded-[10px] pr-1.5 pl-1', STATUS_TINT[status])}>
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight aria-hidden="true" className={cn('size-3 shrink-0 text-muted-foreground transition-transform duration-200', open && 'rotate-90')} />
          <StatusRing status={status} />
          <span className="text-[13px] font-semibold">{label}</span>
        </button>
        {selection && (
          <TopicCheckbox
            checked={selection.checked}
            label={t('selectGroup')}
            shown={selection.shown}
            revealClassName="group-hover/band:opacity-100"
            onToggle={selection.onToggle}
            className="size-7 rounded-md"
          />
        )}
        <button
          type="button"
          aria-label={t('createIn', { label })}
          title={t('createIn', { label })}
          onClick={onCreate}
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity outline-hidden group-hover/band:opacity-100 hover:bg-black/5 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="size-3" />
        </button>
      </div>
    </div>
  );
}

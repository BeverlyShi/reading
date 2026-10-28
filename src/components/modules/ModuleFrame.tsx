/**
 * ModuleFrame — 页面里可交互模块的统一外框（照片集页面的「照片网格」、总结页里的照片模块共用）。
 *
 * 浅灰细边框 + 圆角 xl；标题行左边是「⌄ 图标 模块名」，点它收起 / 展开（grid-rows 1fr ↔ 0fr，300ms）。
 * 收起后只剩标题行：模块名右边出一句浅灰概要，右侧按钮隐藏。全屏时不能收起（不画 chevron）。
 */

import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export function ModuleFrame({
  icon: Icon, title, summary, actions, headerExtra, fullscreen = false, defaultOpen = true, className, children,
}: {
  icon: LucideIcon;
  title: string;
  /** 收起后标题右侧的一句浅灰概要 */
  summary?: string;
  /** 右侧按钮；收起时不渲染 */
  actions?: ReactNode;
  /** 标题右边、按钮左边（来源行放这里） */
  headerExtra?: ReactNode;
  /** 全屏时不能收起 */
  fullscreen?: boolean;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation('editor');
  const [openState, setOpen] = useState(defaultOpen);
  const open = fullscreen || openState;
  const bodyId = useId();

  return (
    <section aria-label={title} className={cn('rounded-xl border border-border bg-background', className)}>
      <div className="flex h-10 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            title={fullscreen ? undefined : open ? t('moduleFrame.collapse') : t('moduleFrame.expand')}
            disabled={fullscreen}
            onClick={() => setOpen(v => !v)}
            className="-ml-1.5 inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none"
          >
            {!fullscreen && (
              <ChevronDown aria-hidden="true" className={cn('size-3 transition-transform duration-300', !open && '-rotate-90')} />
            )}
            <Icon aria-hidden="true" className="size-3" />
            {title}
          </button>
          {headerExtra}
          {!open && summary && (
            <span data-module-summary="" className="min-w-0 truncate text-xs text-muted-foreground/70">{summary}</span>
          )}
        </div>
        {open && actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
      <div
        id={bodyId}
        aria-hidden={!open}
        inert={!open}
        className={cn('grid transition-[grid-template-rows] duration-300', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}
      >
        {/* clip 而不是 hidden：hidden 会让里面的吸顶日期行（sticky）以这一层为滚动容器而失效 */}
        <div className="min-h-0 overflow-clip">
          <div className="px-3 pb-3">{children}</div>
        </div>
      </div>
    </section>
  );
}

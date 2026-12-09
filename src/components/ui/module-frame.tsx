/**
 * ModuleFrame — 可交互模块的统一外框（PRD 第 6 节「可交互模块的外框」）：自定义模块、照片网格（照片集页与总结页里的）、
 * 播放器都套它，一个模块一套外观，不分放在哪种文档里。
 *
 * 浅灰细边框、圆角 xl；标题行左边「⌄ 图标 模块名」点了收起 / 展开，高度用 grid-template-rows 1fr→0fr 过渡。
 * 模块名右边是 headerExtra（照片网格的「引用自…」），收起后再接一句浅灰概要（summary），右侧动作区（actions）隐藏。
 * 收起态另有 collapsedExtra：标题行里收起时才出现的内容（播放器的迷你播放条控件），以及 footer：贴着底边的一条（进度线）。
 * 内容区用 overflow:clip 而不是 hidden，里面的 sticky 元素（吸顶日期行）才不失效。
 * 受控（collapsed + onToggle）或不受控（defaultCollapsed）都行；collapsible=false（全屏时）不能收起。
 * 拖动、对齐、宽度、删除不在这里：可编辑文档里由 ModuleToolbar 浮在外框上沿之外，只读文档不出。
 */

import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

export function ModuleFrame({
  title, icon, summary, headerExtra, actions, collapsedExtra, footer,
  collapsed: collapsedProp, defaultCollapsed = false, onToggle, collapsible = true,
  className, bodyClassName = 'px-3 pb-3', children,
}: {
  title: string;
  icon?: ReactNode;
  /** 收起后标题行里那句浅灰概要 */
  summary?: ReactNode;
  /** 模块名右边、展开收起都在（照片网格的来源行） */
  headerExtra?: ReactNode;
  /** 标题行右侧的动作按钮，收起时隐藏 */
  actions?: ReactNode;
  /** 收起时才出现在标题行里的内容（在概要之后、占满剩余宽度） */
  collapsedExtra?: ReactNode;
  /** 贴着外框底边的一条（例如迷你播放条的进度线），展开收起都在 */
  footer?: ReactNode;
  collapsed?: boolean;
  defaultCollapsed?: boolean;
  onToggle?: (collapsed: boolean) => void;
  collapsible?: boolean;
  className?: string;
  /** 内容区内边距；默认左右 12、底 12，内容要贴边（播放画面、iframe）时自己给 */
  bodyClassName?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation('common');
  const [inner, setInner] = useState(defaultCollapsed);
  const collapsed = collapsible && (collapsedProp ?? inner);
  const bodyId = useId();
  const toggle = () => {
    if (!collapsible) return;
    const next = !collapsed;
    if (collapsedProp === undefined) setInner(next);
    onToggle?.(next);
  };

  return (
    <section
      aria-label={title}
      data-module-frame=""
      data-collapsed={collapsed ? '' : undefined}
      className={cn('relative overflow-clip rounded-xl border border-border bg-background', className)}
    >
      <div className="flex h-10 min-w-0 items-center gap-2 px-3">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          aria-label={collapsed ? t('module.expand', { name: title }) : t('module.collapse', { name: title })}
          disabled={!collapsible}
          onClick={toggle}
          className="-ml-1.5 inline-flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
        >
          {collapsible && (
            <ChevronDown aria-hidden="true" className={cn('size-3 shrink-0 transition-transform duration-200', collapsed && '-rotate-90')} />
          )}
          {icon && <span aria-hidden="true" className="flex shrink-0 items-center [&_svg]:size-3">{icon}</span>}
          <span className="truncate">{title}</span>
        </button>
        {headerExtra}
        {collapsed && summary != null && (
          <span data-module-summary="" className="min-w-0 shrink truncate text-xs text-fg-4">{summary}</span>
        )}
        {collapsed && collapsedExtra}
        {!collapsed && <div className="min-w-0 flex-1" />}
        {!collapsed && actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
      <div
        id={bodyId}
        className="grid"
        style={{ gridTemplateRows: collapsed ? '0fr' : '1fr' }}
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
      >
        {/* 高度一步到位（不再逐帧过渡 grid-template-rows），展开时内容 150ms 淡入 */}
        <div className={cn('min-h-0 overflow-clip transition-opacity duration-(--motion-micro) ease-(--ease-out)', collapsed && 'opacity-0')}>
          <div className={bodyClassName}>{children}</div>
        </div>
      </div>
      {footer}
    </section>
  );
}

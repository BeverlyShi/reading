/**
 * ModuleFrame — 可交互模块的统一外框（PRD 第 6 节「可交互模块的外框」）：播放器、照片网格、总结页照片模块共用。
 *
 * 浅灰细边框、圆角；左上「小箭头 + 图标 + 模块名」这一块点了收起 / 展开，高度用 grid-template-rows 1fr→0fr 过渡。
 * 收起后只剩标题行：模块名后面一句浅灰概要（summary），右侧动作区（actions）隐藏。
 * 收起态另有 collapsedExtra：标题行里收起时才出现的内容（播放器的迷你播放条控件），以及 footer：贴着底边的一条（进度线）。
 * 内容区用 overflow:clip 而不是 hidden，里面的 sticky 元素才不失效。
 * 受控（collapsed + onToggle）或不受控（defaultCollapsed）都行；collapsible=false（全屏时）不能收起。
 */

import { useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

export function ModuleFrame({
  title, icon, summary, actions, collapsedExtra, footer,
  collapsed: collapsedProp, defaultCollapsed = false, onToggle, collapsible = true,
  className, bodyClassName, children,
}: {
  title: string;
  icon?: ReactNode;
  /** 收起后标题行里模块名后面那句浅灰概要 */
  summary?: ReactNode;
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
  bodyClassName?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation('common');
  const [inner, setInner] = useState(defaultCollapsed);
  const collapsed = collapsible && (collapsedProp ?? inner);
  const toggle = () => {
    if (!collapsible) return;
    const next = !collapsed;
    if (collapsedProp === undefined) setInner(next);
    onToggle?.(next);
  };

  return (
    <section
      data-module-frame=""
      data-collapsed={collapsed ? '' : undefined}
      className={cn('relative overflow-clip rounded-lg border border-border bg-background', className)}
    >
      <div className="flex h-9 min-w-0 items-center gap-2 px-2.5">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? t('module.expand', { name: title }) : t('module.collapse', { name: title })}
          disabled={!collapsible}
          onClick={toggle}
          className="flex min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-md py-1 pr-1.5 text-xs text-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
        >
          {collapsible && (
            <ChevronDown className={cn('size-2.5 shrink-0 text-muted-foreground transition-transform', collapsed && '-rotate-90')} />
          )}
          {icon && <span className="flex shrink-0 items-center text-muted-foreground [&_svg]:size-3">{icon}</span>}
          <span className="truncate">{title}</span>
        </button>
        {collapsed && summary != null && (
          <span className="min-w-0 shrink truncate text-[11px] text-muted-foreground">{summary}</span>
        )}
        {collapsed && collapsedExtra}
        {!collapsed && <div className="min-w-0 flex-1" />}
        {!collapsed && actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
      </div>
      <div
        className="grid transition-[grid-template-rows] duration-200 ease-out"
        style={{ gridTemplateRows: collapsed ? '0fr' : '1fr' }}
        aria-hidden={collapsed || undefined}
        inert={collapsed || undefined}
      >
        <div className={cn('min-h-0 overflow-clip', bodyClassName)}>{children}</div>
      </div>
      {footer}
    </section>
  );
}

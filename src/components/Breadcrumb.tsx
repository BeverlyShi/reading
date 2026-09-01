/**
 * Breadcrumb — 书库页与阅读器顶栏共用的面包屑
 *
 * 形状：「‹ 返回 | 书库 / 主题名 / 当前项 附注」。前面各段可点即跳，最后一项是当前所在处
 * （粗体、不可点）。字号与分隔符以书库页为基准，两处保持一致。
 */

import { Fragment } from 'react';
import { ChevronLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface BreadcrumbItem {
  label: string;
  /** 缺省 = 不可点（最后一项恒不可点） */
  onClick?: () => void;
}

export function Breadcrumb({ items, onBack, suffix, className }: {
  items: BreadcrumbItem[];
  /** 给一枚返回钮：书库页回一级、阅读器弹导航栈 */
  onBack?: () => void;
  /** 当前项后面的附注（书库页的「N 项」） */
  suffix?: React.ReactNode;
  className?: string;
}) {
  const last = items.length - 1;
  return (
    <div className={cn('flex items-center gap-2 min-w-0', className)}>
      {onBack && (
        <button
          onClick={onBack}
          title="返回"
          className="flex items-center shrink-0 h-8 px-1 -ml-1 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      )}
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="shrink-0 text-muted-foreground/50">/</span>}
          {i === last ? (
            <h1 className="text-base font-bold min-w-0 truncate">{item.label}</h1>
          ) : item.onClick ? (
            <button
              onClick={item.onClick}
              className="shrink-0 h-8 px-2 rounded-md text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              {item.label}
            </button>
          ) : (
            <span className="shrink-0 text-[13px] text-muted-foreground">{item.label}</span>
          )}
        </Fragment>
      ))}
      {suffix}
    </div>
  );
}

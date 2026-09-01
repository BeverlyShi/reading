/**
 * Breadcrumb — 书库页与阅读器顶栏共用的面包屑
 *
 * 形状：「‹ 返回 | 书库 / 主题名 / 当前项 附注」。前面各段可点即跳，最后一项是当前所在处
 * （粗体、不可点）。字号、分隔符、段间距全部由本组件定死，使用方只给 flex 约束，不再各自
 * 加 gap/padding——这样从主题页点进书页时，「‹ 书库 / 主题名」三段原地不动，只是尾巴换了。
 *
 * 可点段的 hover 底色靠 `px-1.5 -mx-1.5` 撑出来：内边距被同量负外边距抵消，布局里只占文字
 * 宽度，所以「同一个词在可点/不可点两种形态下 x 相同」。
 */

import { Fragment } from 'react';
import { ChevronLeft } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface BreadcrumbItem {
  label: string;
  /** 缺省 = 不可点（最后一项恒不可点） */
  onClick?: () => void;
}

/**
 * 面包屑所在头部的左内边距：书库页与三种阅读器顶栏共用同一套值、同一套红绿灯让位规则，
 * 保证「‹」在两屏的 x 起点严格一致（返回钮的负左边距把图标顶到这个位置上）。
 *
 * @param trafficLightInset 主舞台顶到了窗口左上角（内容库侧栏收起），要让开 macOS 红绿灯
 */
export function breadcrumbHeaderPl(trafficLightInset?: boolean) {
  return trafficLightInset ? 'pl-12' : 'pl-6';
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
    <div className={cn('flex items-center gap-1.5 min-w-0', className)}>
      {onBack && (
        <button
          onClick={onBack}
          title="返回"
          className="flex items-center justify-center shrink-0 h-7 w-7 -ml-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      )}
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="shrink-0 text-[13px] text-muted-foreground/50">/</span>}
          {i === last ? (
            <h1 className="text-base font-bold min-w-0 truncate">{item.label}</h1>
          ) : item.onClick ? (
            <button
              onClick={item.onClick}
              className="shrink-0 h-7 px-1.5 -mx-1.5 rounded-md text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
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

/**
 * Breadcrumb — App 统一顶栏（AppTopBar）里的面包屑
 *
 * 形状：「‹ 返回 | 书库 / 主题名 / 当前项 附注」。前面各段可点即跳，最后一项是当前所在处
 * （粗体、不可点）。上一级、分隔符「/」、当前页同为 16px：上一级灰字、悬停变深，分隔符浅灰，当前页深色加粗。
 * 字号、分隔符、段间距全部由本组件定死，使用方只给 flex 约束，不再各自
 * 加 gap/padding——这样从主题页点进书页时，「‹ 书库 / 主题名」三段原地不动，只是尾巴换了。
 *
 * 可点段的 hover 底色靠 `px-1.5 -mx-1.5` 撑出来：内边距被同量负外边距抵消，布局里只占文字
 * 宽度，所以「同一个词在可点/不可点两种形态下 x 相同」。当前项可点时按钮的最大宽度要比 h1 宽出这 12px
 * （calc(100%+0.75rem)），否则文字区比字本身窄，「全部条目」会被截成「全部…」。
 */

import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from '@/components/ui/icons';
import { cn } from '@/lib/utils';

export interface BreadcrumbItem {
  label: string;
  /** 缺省 = 不可点（最后一项恒不可点） */
  onClick?: () => void;
}

export function Breadcrumb({ items, onBack, backTitle, onCurrentClick, suffix, className }: {
  items: BreadcrumbItem[];
  /** 当前项（最后一项）也可点：订阅条目在读原文时点列表名回列表。不给就照旧不可点 */
  onCurrentClick?: () => void;
  /** 给一枚返回钮：书库页回一级、阅读器弹导航栈 */
  onBack?: () => void;
  /** 返回钮的悬停提示与读屏名（「返回订阅」）；不给就是「返回」 */
  backTitle?: string;
  /** 当前项后面的附注（书库页的「N 项」） */
  suffix?: React.ReactNode;
  className?: string;
}) {
  const { t } = useTranslation('app');
  const last = items.length - 1;
  return (
    <div className={cn('flex items-center gap-1.5 min-w-0', className)}>
      {onBack && (
        <button
          onClick={onBack}
          title={backTitle ?? t('breadcrumb.back')}
          aria-label={backTitle ?? t('breadcrumb.back')}
          className="flex items-center justify-center shrink-0 h-7 w-7 -ml-1.5 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="size-3.5" />
        </button>
      )}
      {items.map((item, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="shrink-0 text-sm text-fg-5">/</span>}
          {i === last ? (
            <h1 className="text-sm font-semibold min-w-0 truncate">
              {onCurrentClick ? (
                <button
                  onClick={onCurrentClick}
                  className="max-w-[calc(100%+0.75rem)] truncate h-7 px-1.5 -mx-1.5 rounded-md hover:bg-muted transition-colors"
                >
                  {item.label}
                </button>
              ) : item.label}
            </h1>
          ) : item.onClick ? (
            <button
              onClick={item.onClick}
              className="shrink-0 h-7 px-1.5 -mx-1.5 rounded-md text-sm text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              {item.label}
            </button>
          ) : (
            <span className="shrink-0 text-sm text-muted-foreground">{item.label}</span>
          )}
        </Fragment>
      ))}
      {suffix}
    </div>
  );
}

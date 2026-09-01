/**
 * ColumnFrame — 栏区里一栏的卡片外壳（局部关系图 · 多栏并置）
 *
 * 主栏和只读预览栏长同一个样：一样的圆角边框、一样的 38px 栏头（类型色点 + 标题 + 右侧动作区）。
 * 外壳只管框，宽度、内容区内边距、边框强调由调用方给——主栏 MAIN_W、预览栏 PEEK_W，
 * 固定的预览栏描主色边。样式写一处，两边以后不会各自走形。
 */

import { type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function ColumnFrame({ width, dot, title, titleHint, actions, accent, bodyClassName, dataPeek, children }: {
  /** 栏宽（px）：主栏 MAIN_W、预览栏 PEEK_W */
  width: number;
  /** 类型色点的背景类（TYPE_META[..].dot）；不给就不出点 */
  dot?: string;
  title: string;
  /** 标题的 title 属性，一般给 rel 路径 */
  titleHint?: string;
  /** 栏头右侧动作区 */
  actions?: ReactNode;
  /** 描主色边并带阴影：预览栏被固定时用 */
  accent?: boolean;
  /** 内容区内边距由调用方给（主栏比预览栏宽松） */
  bodyClassName?: string;
  /** 栏区横向滚动定位用的标记 */
  dataPeek?: string;
  children: ReactNode;
}) {
  return (
    <section
      data-peek={dataPeek}
      style={{ width }}
      className={cn(
        'shrink-0 h-full flex flex-col rounded-xl border bg-card overflow-hidden',
        accent ? 'border-primary shadow-sm' : 'border-border',
      )}
    >
      <div className="h-[38px] shrink-0 flex items-center gap-2 px-3 border-b border-border">
        {dot && <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', dot)} />}
        <span className="flex-1 min-w-0 truncate text-[13px] font-semibold" title={titleHint}>
          {title}
        </span>
        {actions}
      </div>
      <div className={cn('flex-1 min-h-0 overflow-y-auto', bodyClassName)}>{children}</div>
    </section>
  );
}

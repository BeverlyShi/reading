/**
 * ColumnFrame — 一栏里那张内容卡片（标签页 · 主题标签与预览标签同款）
 *
 * 主题页与预览页长同一个样：一样的圆角边框、一样的 38px 栏头（类型色点 + 标题 + 右侧动作区），
 * 宽度铺满所在的栏。样式写一处，两边以后不会各自走形。
 *
 * `className` 留给外壳接标签条：当前标签的底边要与卡片顶边连成一体，卡片那一侧就去掉上边框与上圆角。
 */

import { type ReactNode, type Ref } from 'react';
import { cn } from '@/lib/utils';

export function ColumnFrame({ dot, title, titleHint, actions, accent, focused, onFocusIn, bodyClassName, bodyRef, dataPeek, className, children }: {
  /** 类型色点的完整类名（typeDotClass）；不给就不出点 */
  dot?: string;
  title: string;
  /** 标题的 title 属性，一般给 rel 路径 */
  titleHint?: string;
  /** 栏头右侧动作区 */
  actions?: ReactNode;
  /** 描主色边并带阴影：标签被钉住时用 */
  accent?: boolean;
  /** 聚焦栏（分屏时右栏元信息正在讲的那一栏）：描主色边，与 accent 叠加不冲突 */
  focused?: boolean;
  /** 卡片内一有鼠标按下或焦点进来就认作聚焦：右栏跟着换页 */
  onFocusIn?: () => void;
  /** 内容区内边距由调用方给（主题页比预览页宽松） */
  bodyClassName?: string;
  bodyRef?: Ref<HTMLDivElement>;
  /** 测试与定位用的标记 */
  dataPeek?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      data-peek={dataPeek}
      onMouseDownCapture={onFocusIn}
      onFocusCapture={onFocusIn}
      className={cn(
        'h-full flex flex-col rounded-xl border bg-card overflow-hidden',
        accent ? 'border-primary shadow-sm' : focused ? 'border-primary' : 'border-border',
        className,
      )}
    >
      <div className="h-[38px] shrink-0 flex items-center gap-2 px-3 border-b border-border">
        {dot && <span className={dot} />}
        <span className="flex-1 min-w-0 truncate text-[13px] font-semibold" title={titleHint}>
          {title}
        </span>
        {actions}
      </div>
      <div ref={bodyRef} className={cn('flex-1 min-h-0 overflow-y-auto', bodyClassName)}>{children}</div>
    </section>
  );
}

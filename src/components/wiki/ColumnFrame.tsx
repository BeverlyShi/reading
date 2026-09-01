/**
 * ColumnFrame — 栏区里一栏的外壳（局部关系图 · 单页 / 多栏两态）
 *
 * 多栏模式下主栏和只读预览栏长同一个样：一样的圆角边框、一样的 38px 栏头（类型色点 + 标题 +
 * 右侧动作区），宽度都是 COL_W。样式写一处，两边以后不会各自走形。
 *
 * `bare` 是单页模式的主栏：不出卡片边框也不出栏头，宽度撑满栏区。外壳本身仍然在——
 * 两态之间只换类名不换结构，主栏正文里的常驻编辑器才不会因为开第一栏被卸载重建
 * （光标与 undo 栈都在那个实例上）。
 */

import { type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function ColumnFrame({ width, bare, dot, title, titleHint, actions, accent, bodyClassName, dataPeek, children }: {
  /** 栏宽（px）：多栏模式下主栏与预览栏同为 COL_W；bare 时忽略 */
  width: number;
  /** 单页模式：去掉卡片外壳与栏头，宽度改为撑满 */
  bare?: boolean;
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
      style={bare ? undefined : { width }}
      className={cn(
        'h-full flex flex-col',
        bare
          ? 'flex-1 min-w-0'
          : cn(
              'shrink-0 rounded-xl border bg-card overflow-hidden',
              accent ? 'border-primary shadow-sm' : 'border-border',
            ),
      )}
    >
      {!bare && (
        <div className="h-[38px] shrink-0 flex items-center gap-2 px-3 border-b border-border">
          {dot && <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', dot)} />}
          <span className="flex-1 min-w-0 truncate text-[13px] font-semibold" title={titleHint}>
            {title}
          </span>
          {actions}
        </div>
      )}
      <div className={cn('flex-1 min-h-0 overflow-y-auto', bodyClassName)}>{children}</div>
    </section>
  );
}

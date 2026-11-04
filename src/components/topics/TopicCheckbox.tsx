/**
 * TopicCheckbox — 主题首页多选的勾选框（列表行 / 表头、文件夹卡、看板卡、分组条与看板列头共用）。
 *
 * 勾选态实心底 + 白色对勾，半选（mixed）白色横杠，未勾选白底灰边。square 是表格里的小方框（品牌近黑）；
 * round 是文件夹卡左上角收在卡片托里的 18px 圆（选中用链接蓝 --link，与卡片的蓝色选中托同色，2026-11-04）。
 * 显隐：默认透明，悬停所在行 / 卡片 / 组头时出现（revealClassName 传对应的 group-hover 类）；
 * 页面有任何选中（shown）、自身已勾选、键盘聚焦时常驻。点击不往外冒泡；Shift 按下时阻止默认，免得拖出文字选区。
 */
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Check, Minus } from '@/components/ui/icons';
import { cn } from '@/lib/utils';

export function TopicCheckbox({ checked, label, onToggle, shown, revealClassName, shape = 'square', className }: {
  checked: boolean | 'mixed';
  /** 「选择：标题」/「选择本组」/「全选」 */
  label: string;
  /** 拿到原始事件，调用方据 shiftKey 判断区间 */
  onToggle: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  /** 页面有选中：常驻显示 */
  shown: boolean;
  /** 悬停显隐类，如 `group-hover/row:opacity-100` */
  revealClassName?: string;
  shape?: 'square' | 'round';
  /** 定位与命中区 */
  className?: string;
}) {
  const on = checked !== false;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      data-select-ignore=""
      onMouseDown={event => { if (event.shiftKey) event.preventDefault(); }}
      onClick={event => {
        event.stopPropagation();
        onToggle(event);
      }}
      className={cn(
        'group/check flex shrink-0 cursor-pointer items-center justify-center outline-hidden transition-opacity',
        shown || on ? 'opacity-100' : cn('opacity-0 focus-visible:opacity-100', revealClassName),
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'flex items-center justify-center border text-white transition-colors group-focus-visible/check:ring-2 group-focus-visible/check:ring-ring',
          shape === 'round'
            ? 'size-4.5 rounded-full border-[1.5px] shadow-card'
            : 'size-4 rounded-xs',
          on
            ? (shape === 'round' ? 'border-link bg-link' : 'border-primary bg-primary')
            : (shape === 'round' ? 'border-fg-5 bg-background hover:border-fg-4' : 'border-foreground/25 bg-background hover:border-foreground/40'),
        )}
      >
        {checked === 'mixed'
          ? <Minus className="size-2.5" />
          : checked && <Check className="size-2.5" />}
      </span>
    </button>
  );
}

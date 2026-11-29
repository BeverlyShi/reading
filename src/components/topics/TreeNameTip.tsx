/**
 * 主题目录树的名字悬停提示（2026-11-29）：名字被截成「…」时，停 500ms 在行右侧弹小黑条写全名。
 *
 * 整棵树只挂一个 Tooltip，锚到当前悬停的那一行——几百行的目录不必每行各挂一个。
 * 名字完整显示的行不弹（原生 title 不管截没截都弹，还要等一秒）；
 * 挪到相邻行时已经「热」了，直接换内容不再等，扫读一串长标题不卡顿。
 * 引用进来的资料另起一行写「也在某主题里」，取代原来的原生 title。
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { Tooltip, TooltipContent } from '@/components/ui/tooltip';

export const TREE_NAME_TIP_DELAY = 500;
/** 收起后这么久内移到别的行，直接出、不再等 */
const WARM_MS = 400;

interface Tip { anchor: HTMLElement; name: string | null; note: string | null }

/** 名字 span 是否被截断（按悬停时的宽度算：悬停时行尾按钮会让位，名字可能更短） */
function isTruncated(el: Element | null): boolean {
  return !!el && el.scrollWidth > el.clientWidth + 0.5;
}

export function useTreeNameTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const warmUntil = useRef(0);
  const openRef = useRef(false);

  const hide = useCallback(() => {
    clearTimeout(timer.current);
    if (openRef.current) warmUntil.current = Date.now() + WARM_MS;
    openRef.current = false;
    setOpen(false);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  /**
   * 展开到每行的名字按钮上；按钮里装名字的 span 带 data-tree-name，用来判断截没截。
   * note 是额外说明（可选），有说明时名字没截也弹。
   */
  const bind = useCallback((name: string, note?: string) => ({
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'touch' || event.buttons !== 0) return;
      const button = event.currentTarget;
      const anchor = (button.closest('[data-tree-rel]') as HTMLElement | null) ?? button;
      const reveal = () => {
        const truncated = isTruncated(button.querySelector('[data-tree-name]'));
        if (!truncated && !note) return;
        setTip({ anchor, name: truncated ? name : null, note: note ?? null });
        openRef.current = true;
        setOpen(true);
      };
      clearTimeout(timer.current);
      if (openRef.current || Date.now() < warmUntil.current) reveal();
      else timer.current = setTimeout(reveal, TREE_NAME_TIP_DELAY);
    },
    onPointerLeave: hide,
    onPointerDown: hide,
  }), [hide]);

  const element = (
    <Tooltip open={open} onOpenChange={next => { if (!next) hide(); }}>
      <TooltipContent
        anchor={tip?.anchor}
        side="right"
        sideOffset={10}
        className="pointer-events-none max-w-80 flex-col items-start gap-0.5 break-words leading-snug"
      >
        {tip?.name && <span>{tip.name}</span>}
        {tip?.note && <span className="opacity-70">{tip.note}</span>}
      </TooltipContent>
    </Tooltip>
  );

  return { bind, hide, element };
}

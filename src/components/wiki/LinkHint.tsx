/**
 * LinkHint — 正文链接的悬停提示：停 300ms 弹一个小黑条，写「类型 · 名称」或网址（2026-10-15）。
 *
 * 取代原生 title（要等一秒、写的是文件路径）。children 必须是能挂 ref 的单个元素，
 * 由 Tooltip.Trigger 的 render 接管，原来的 onClick / onMouseDown / className 照常生效。
 */

import type { ReactElement } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export const LINK_HINT_DELAY = 300;

export function LinkHint({ hint, children }: { hint: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger delay={LINK_HINT_DELAY} render={children} />
      <TooltipContent className="max-w-sm break-all">{hint}</TooltipContent>
    </Tooltip>
  );
}

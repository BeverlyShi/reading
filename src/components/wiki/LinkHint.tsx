/**
 * LinkHint — 正文链接的悬停提示：停 300ms 弹一个小黑条，写「类型 · 名称」或网址（2026-10-15）。
 *
 * 取代原生 title（要等一秒、写的是文件路径）。children 必须是能挂 ref 的单个元素，
 * 由 Tooltip.Trigger 的 render 接管，原来的 onClick / onMouseDown / className 照常生效。
 */

import { useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { TYPE_META, typeDotClass } from './wikiVisuals';

export const LINK_HINT_DELAY = 300;

/**
 * 按着鼠标（正在划选）时不弹：从链接上拖着选字，预览卡会盖住下面一行，拖过去就停在卡片上了
 * （2026-12-02）。按下时已经开着的也收起来。
 */
let pressing = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', () => { pressing = true; }, true);
  window.addEventListener('pointerup', () => { pressing = false; }, true);
  window.addEventListener('blur', () => { pressing = false; });
}

function useHintOpen() {
  const [open, setOpen] = useState(false);
  return { open, onOpenChange: (next: boolean) => setOpen(next && !pressing) };
}

export function LinkHint({ hint, children }: { hint: string; children: ReactElement }) {
  return (
    <Tooltip {...useHintOpen()}>
      <TooltipTrigger delay={LINK_HINT_DELAY} render={children} />
      <TooltipContent className="max-w-sm break-all">{hint}</TooltipContent>
    </Tooltip>
  );
}

/** 预览卡比黑条信息多，鼠标划过正文时不该一路闪，停得比黑条久一点才出 */
export const PAGE_PREVIEW_DELAY = 500;

/**
 * PagePreviewHint — 正文里 wiki 页链接的悬停预览卡（2026-11-21）：类型 · 页名、正文开头一行摘要，
 * 底下一行写 ⇧ / ⌘ 点击的打开方式。只想瞄一眼写了什么就不用开标签。
 * 摘要取页面索引里现成的 summary（正文首段，最多 80 字），不额外读文件。
 * 卡片不可交互：鼠标离开链接就收，与 LinkHint 同用 Tooltip 底座（原子节点 / contentEditable 里已验证可用）。
 */
export function PagePreviewHint({ page, children }: {
  page: Pick<WikiPage, 'type' | 'title' | 'summary'>;
  children: ReactElement;
}) {
  const { t } = useTranslation('editor');
  return (
    <TooltipPrimitive.Root {...useHintOpen()}>
      <TooltipPrimitive.Trigger delay={PAGE_PREVIEW_DELAY} render={children} />
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner side="bottom" align="start" sideOffset={6} className="isolate z-50">
          <TooltipPrimitive.Popup
            data-slot="page-preview"
            className={cn(
              'w-72 rounded-lg border border-border bg-popover px-3.5 pt-3 pb-2.5 shadow-raise outline-none',
              'data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
            )}
          >
            <div className="flex items-center gap-1.5 text-meta text-muted-foreground">
              <span className={typeDotClass(page.type)} aria-hidden />
              {TYPE_META[page.type]?.label}
            </div>
            <div className="mt-1 text-ui font-semibold leading-tight text-foreground line-clamp-2">{page.title}</div>
            {page.summary
              ? <p className="mt-1.5 text-xs leading-prose text-fg-2 line-clamp-3">{page.summary}</p>
              : <p className="mt-1.5 text-xs text-fg-4">{t('link.previewEmpty')}</p>}
            <div className="mt-2.5 border-t border-border-soft pt-2 text-meta text-fg-4">{t('link.previewKeys')}</div>
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

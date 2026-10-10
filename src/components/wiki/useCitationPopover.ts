/**
 * useCitationPopover — 角标悬停浮层的开合（订阅条目角标、书角标共用）。
 *
 * 角标点一下就离开这一页（开原文标签 / 跳阅读器），角标所在的标签随即被藏起来。浮层要是还开着，
 * 就没有锚点可贴，会飘到窗口左上角。三道闸：
 *   1. 只认悬停打开：点角标、角标拿到焦点都不开（base-ui 会把「悬停后再点」当成钉住打开，
 *      在 WebKit 里这一下排在我们的关闭之后，点完浮层又回来了）；
 *   2. 角标看不见（getClientRects 为空，所在标签被 hidden）时不开；
 *   3. 开着期间盯住角标尺寸，一旦变成看不见就收起。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

type OpenChangeDetails = { reason?: string } | undefined;

export function useCitationPopover() {
  const [open, setOpenRaw] = useState(false);
  // 触发器实际渲染成 <sup>，类型按按钮声明只为过 PopoverTrigger 的 ref 签名；只用到 getClientRects
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const visible = () => !!triggerRef.current?.getClientRects().length;

  const setOpen = useCallback((next: boolean, details?: OpenChangeDetails) => {
    if (next && (details?.reason === 'trigger-press' || details?.reason === 'trigger-focus' || !visible())) return;
    setOpenRaw(next);
  }, []);

  const close = useCallback(() => setOpenRaw(false), []);

  useEffect(() => {
    const el = triggerRef.current;
    if (!open || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (!visible()) setOpenRaw(false); });
    observer.observe(el);
    return () => observer.disconnect();
  }, [open]);

  return { open, setOpen, close, triggerRef };
}

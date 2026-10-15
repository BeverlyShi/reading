/**
 * ExternalLinkHint — 正文里普通网址链接 `[文字](网址)` 的点击与悬停（2026-10-15）。
 *
 * 这类链接是 Tiptap 的 link mark，渲染成普通 <a>，没有 React 节点可挂提示，
 * 所以在正文那一栏上做事件代理：
 * - 点击：用系统浏览器打开（编辑器里 openOnClick 关着，原来点了没反应）；
 * - 悬停 300ms：在链接上方弹同款小黑条，写网址（与 LinkHint 一致）。
 * 站内链接（[[双链]]、书、角标）是原子节点，各自处理，不走这里。
 */

import { useEffect, useState } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';
import { Tooltip, TooltipContent } from '@/components/ui/tooltip';
import { LINK_HINT_DELAY } from './LinkHint';

/** 只认会离开 app 的地址；其余（站内 scheme、锚点）不管 */
export function externalHref(target: EventTarget | null, root: HTMLElement): HTMLAnchorElement | null {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest('a[href]');
  if (!(anchor instanceof HTMLAnchorElement) || !root.contains(anchor) || !anchor.closest('.ProseMirror')) return null;
  return /^(https?:|mailto:)/i.test(anchor.getAttribute('href') ?? '') ? anchor : null;
}

export function ExternalLinkHint({ container }: { container: HTMLElement | null }) {
  const [anchor, setAnchor] = useState<HTMLAnchorElement | null>(null);

  useEffect(() => {
    if (!container) return;
    let timer: number | undefined;
    const onClick = (event: MouseEvent) => {
      const link = externalHref(event.target, container);
      if (!link) return;
      event.preventDefault();
      setAnchor(null);
      openUrl(link.href).catch(() => {});
    };
    const onOver = (event: MouseEvent) => {
      const link = externalHref(event.target, container);
      window.clearTimeout(timer);
      if (!link) { setAnchor(null); return; }
      timer = window.setTimeout(() => setAnchor(link), LINK_HINT_DELAY);
    };
    const onLeave = () => { window.clearTimeout(timer); setAnchor(null); };
    container.addEventListener('click', onClick);
    container.addEventListener('mouseover', onOver);
    container.addEventListener('mouseleave', onLeave);
    return () => {
      window.clearTimeout(timer);
      container.removeEventListener('click', onClick);
      container.removeEventListener('mouseover', onOver);
      container.removeEventListener('mouseleave', onLeave);
    };
  }, [container]);

  return (
    <Tooltip open={anchor !== null && anchor.isConnected}>
      {anchor && <TooltipContent anchor={anchor} className="max-w-sm break-all">{anchor.getAttribute('href')}</TooltipContent>}
    </Tooltip>
  );
}

/**
 * ExternalLinkHint — 正文里普通网址链接 `[文字](网址)` 的点击与悬停（2026-10-15）。
 *
 * 这类链接是 Tiptap 的 link mark，渲染成普通 <a>，没有 React 节点可挂提示，
 * 所以在正文那一栏上做事件代理：
 * - 点击：用系统浏览器打开（编辑器里 openOnClick 关着，原来点了没反应）；
 * - 悬停 300ms：在链接上方弹同款小黑条，写网址（与 LinkHint 一致）。
 * 站内链接（[[双链]]、书、角标）是原子节点，各自处理，不走这里。
 *
 * 2026-12-02 起可编辑页面里的 http(s) 链接改出一张可交互的小卡（正文链接一键导入）：
 * 第一行地球 + 网址，第二行按资料库里有没有这个网址给「导入到本主题」或「链接到已收录的这篇」。
 * 鼠标从链接移到卡上不收，离开 180ms 才收。只读页、mailto 仍是原来的小黑条。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { openUrl } from '@/platform';
import { Button } from '@/components/ui/button';
import { Download, Globe, Link2, LoaderCircle } from '@/components/ui/icons';
import { Tooltip, TooltipContent } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';
import { isImportableHref, linkCardState, normalizeLinkUrl } from '@/services/wiki/linkImport';
import { useLinkImportStore } from '@/stores/linkImportStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { LINK_HINT_DELAY } from './LinkHint';
import { importLinkIntoPage, relinkPage } from './linkImportActions';

/** 鼠标离开「链接 + 通道 + 卡片」这块区域后多久收起 */
const CARD_HIDE_DELAY = 250;
/** 判定区域往外放宽的像素，免得擦边就收 */
const CARD_SLACK = 6;

/** 鼠标是否在链接、卡片，或两者之间的通道里（从链接挪到卡上的路上不收） */
export function inCardZone(x: number, y: number, link: DOMRect, card: DOMRect | null): boolean {
  const inside = (r: { left: number; right: number; top: number; bottom: number }) =>
    x >= r.left - CARD_SLACK && x <= r.right + CARD_SLACK && y >= r.top - CARD_SLACK && y <= r.bottom + CARD_SLACK;
  if (inside(link)) return true;
  if (!card) return false;
  if (inside(card)) return true;
  const bridge = {
    left: Math.min(link.left, card.left),
    right: Math.max(link.right, card.right),
    top: Math.min(link.bottom, card.bottom),
    bottom: Math.max(link.top, card.top),
  };
  return bridge.top <= bridge.bottom && inside(bridge);
}

/** 只认会离开 app 的地址；其余（站内 scheme、锚点）不管 */
export function externalHref(target: EventTarget | null, root: HTMLElement): HTMLAnchorElement | null {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest('a[href]');
  if (!(anchor instanceof HTMLAnchorElement) || !root.contains(anchor) || !anchor.closest('.ProseMirror')) return null;
  return /^(https?:|mailto:)/i.test(anchor.getAttribute('href') ?? '') ? anchor : null;
}

export function ExternalLinkHint({ container, editable = false, rel, getTopicRel, getBooks }: {
  container: HTMLElement | null;
  /** 页面可编辑：http(s) 链接出带按钮的卡片；只读页只出网址小黑条 */
  editable?: boolean;
  /** 当前页 rel：导入的落点与改链接的范围 */
  rel?: string;
  /** 当前页所在的主题：判断「已在本主题」、老布局导入后放进哪个主题 */
  getTopicRel?: () => string | undefined;
  /** 书库现取（书库 store 不静态引进编辑器，见 WikiEditor 的 preloadBookStore） */
  getBooks?: () => readonly Book[];
}) {
  const [anchor, setAnchor] = useState<HTMLAnchorElement | null>(null);
  const hideTimer = useRef<number | undefined>(undefined);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const withCard = editable && !!rel;

  useEffect(() => {
    if (!container) return;
    let timer: number | undefined;
    const cancelHide = () => { window.clearTimeout(hideTimer.current); hideTimer.current = undefined; };
    // 卡片何时收起交给下面的 pointermove 判定区域；小黑条照旧立刻收
    const hide = () => { if (!withCard) setAnchor(null); };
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
      if (!link) { hide(); return; }
      cancelHide();
      timer = window.setTimeout(() => setAnchor(link), LINK_HINT_DELAY);
    };
    const onLeave = () => { window.clearTimeout(timer); hide(); };
    container.addEventListener('click', onClick);
    container.addEventListener('mouseover', onOver);
    container.addEventListener('mouseleave', onLeave);
    return () => {
      window.clearTimeout(timer);
      cancelHide();
      container.removeEventListener('click', onClick);
      container.removeEventListener('mouseover', onOver);
      container.removeEventListener('mouseleave', onLeave);
    };
  }, [container, withCard]);

  // 卡片开着时跟踪鼠标：在链接、通道、卡片里就保持，离开这块区域 CARD_HIDE_DELAY 后收起
  useEffect(() => {
    if (!withCard || !anchor) return;
    const onMove = (event: PointerEvent) => {
      const card = cardRef.current?.getBoundingClientRect() ?? null;
      if (inCardZone(event.clientX, event.clientY, anchor.getBoundingClientRect(), card)) {
        window.clearTimeout(hideTimer.current);
        hideTimer.current = undefined;
      } else if (hideTimer.current === undefined) {
        hideTimer.current = window.setTimeout(() => { hideTimer.current = undefined; setAnchor(null); }, CARD_HIDE_DELAY);
      }
    };
    document.addEventListener('pointermove', onMove);
    return () => {
      document.removeEventListener('pointermove', onMove);
      window.clearTimeout(hideTimer.current);
      hideTimer.current = undefined;
    };
  }, [withCard, anchor]);

  const href = anchor?.getAttribute('href') ?? '';
  const open = anchor !== null && anchor.isConnected;

  if (withCard && isImportableHref(href)) {
    return (
      <TooltipPrimitive.Root open={open}>
        {anchor && (
          <TooltipPrimitive.Portal>
            <TooltipPrimitive.Positioner anchor={anchor} side="bottom" align="start" sideOffset={6} className="isolate z-50">
              <TooltipPrimitive.Popup
                ref={cardRef}
                data-slot="link-import-card"
                className={cn(
                  'flex w-72 flex-col gap-2 rounded-lg border border-border bg-popover px-3 py-2.5 text-xs shadow-float outline-none',
                  'data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
                )}
              >
                <LinkImportCard url={href} rel={rel!} getTopicRel={getTopicRel} books={getBooks?.() ?? []} />
              </TooltipPrimitive.Popup>
            </TooltipPrimitive.Positioner>
          </TooltipPrimitive.Portal>
        )}
      </TooltipPrimitive.Root>
    );
  }

  return (
    <Tooltip open={open}>
      {anchor && <TooltipContent anchor={anchor} className="max-w-sm break-all">{href}</TooltipContent>}
    </Tooltip>
  );
}

/** 卡片正文：网址一行 + 按资料库状态给一个按钮（导入中 / 失败另有样子） */
export function LinkImportCard({ url, rel, getTopicRel, books }: {
  url: string;
  rel: string;
  getTopicRel?: () => string | undefined;
  books: readonly Book[];
}) {
  const { t } = useTranslation('editor');
  const index = useWikiIndexStore(s => s.index);
  const key = normalizeLinkUrl(url);
  const job = useLinkImportStore(s => s.jobs[key]);
  const topicRel = getTopicRel?.();
  const state = useMemo(() => linkCardState({ url, books, index, topicRel }), [url, books, index, topicRel]);

  // 按钮不抢编辑器的光标：用户点完接着写
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();
  const startImport = () => { void importLinkIntoPage({ url, rel, topicRel }); };

  let body: React.ReactNode;
  if (job?.status === 'busy') {
    body = (
      <div className="flex items-center gap-2">
        <Button size="sm" disabled>
          <LoaderCircle className="size-3 motion-safe:animate-spin" />
          {t('linkImport.importing')}
        </Button>
        <span className="text-meta text-muted-foreground">{t('linkImport.keepWriting')}</span>
      </div>
    );
  } else if (state.kind === 'collected') {
    body = (
      <>
        {state.ownerTitle && (
          <div className="flex items-center gap-1.5 text-meta text-muted-foreground">
            <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
            <span className="min-w-0 truncate">{t('linkImport.inOtherTopic', { topic: state.ownerTitle })}</span>
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            onMouseDown={keepFocus}
            onClick={() => { void relinkPage({ rel, url, book: state.book, imported: false }); }}
          >
            <Link2 className="size-3" />
            {t('linkImport.linkExisting')}
          </Button>
        </div>
      </>
    );
  } else if (job?.status === 'failed') {
    body = (
      <>
        <div className="flex items-start gap-1.5 text-meta text-muted-foreground">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />
          <span>{t('linkImport.failed', { reason: job.reason })}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" onMouseDown={keepFocus} onClick={startImport}>
            <Download className="size-3" />
            {t('linkImport.retry')}
          </Button>
        </div>
      </>
    );
  } else {
    body = (
      <div className="flex items-center gap-2">
        <Button size="sm" onMouseDown={keepFocus} onClick={startImport}>
          <Download className="size-3" />
          {t('linkImport.importToTopic')}
        </Button>
      </div>
    );
  }

  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5 text-fg-2">
        <Globe className="size-3 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">{url}</span>
      </div>
      {body}
    </>
  );
}

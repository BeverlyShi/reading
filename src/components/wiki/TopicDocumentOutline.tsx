import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronsLeft, List } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { Scrollspy } from '@/components/reui/scrollspy';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

type OutlineHeading = { element: HTMLHeadingElement; text: string; level: number };

/**
 * 正文里已渲染的标题（正文变了跟着变）；不向编辑器或磁盘写入目录锚点。
 * 正文每改一下（打字、大页面分帧装正文）DOM 都在变：一帧只重查一次，标题没变就不重渲目录
 */
function useOutlineHeadings(body: HTMLElement | null): OutlineHeading[] {
  const [headings, setHeadings] = useState<OutlineHeading[]>([]);
  useEffect(() => {
    if (!body) { setHeadings([]); return; }
    const update = () => {
      const next = Array.from(body.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4, h5, h6'))
        .filter(element => element.textContent?.trim())
        .map(element => ({ element, text: element.textContent!.trim(), level: Number(element.tagName[1]) }));
      setHeadings(prev => (sameHeadings(prev, next) ? prev : next));
    };
    update();
    let frame = 0;
    const observer = new MutationObserver(() => {
      if (!frame) frame = window.requestAnimationFrame(() => { frame = 0; update(); });
    });
    observer.observe(body, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); window.cancelAnimationFrame(frame); };
  }, [body]);
  return headings;
}

function sameHeadings(a: OutlineHeading[], b: OutlineHeading[]): boolean {
  return a.length === b.length && a.every((h, i) => h.element === b[i].element && h.text === b[i].text && h.level === b[i].level);
}

/**
 * 读到哪一节：顶端越过滚动容器上沿 offset 的最后一个标题（与 Scrollspy 同一偏移）。
 * 标题按文档顺序、位置单调递增，二分只量 log n 个；滚动一帧最多算一次
 */
function useActiveHeading(headings: OutlineHeading[], scrollRef: RefObject<HTMLDivElement | null>, offset = 64): number {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || headings.length === 0) { setActive(0); return; }
    const update = () => {
      const top = container.getBoundingClientRect().top + offset;
      let lo = 0;
      let hi = headings.length - 1;
      let current = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (headings[mid].element.getBoundingClientRect().top <= top) { current = mid; lo = mid + 1; } else hi = mid - 1;
      }
      setActive(current);
    };
    // 首次也排到下一帧：刚挂上的整篇正文还没排过版，这里一量就是一次整页强制排版
    let frame = window.requestAnimationFrame(() => { frame = 0; update(); });
    const onScroll = () => { if (!frame) frame = window.requestAnimationFrame(() => { frame = 0; update(); }); };
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => { container.removeEventListener('scroll', onScroll); window.cancelAnimationFrame(frame); };
  }, [headings, scrollRef, offset]);
  return active;
}

/** 目录列表：标题行（可带动作）+ 随滚动高亮当前一节的标题按钮 */
export function TopicDocumentOutline({ body, scrollRef, action }: {
  body: HTMLElement | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** 标题行右侧的动作（收起按钮） */
  action?: ReactNode;
}) {
  const { t } = useTranslation('page');
  const id = useId();
  const navRef = useRef<HTMLElement | null>(null);
  const headings = useOutlineHeadings(body);

  const getSectionElement = useCallback((anchor: string) => headings[Number(anchor.slice(id.length + 1))]?.element ?? null, [headings, id]);
  const revealActive = useCallback(() => {
    const viewport = navRef.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]');
    const active = navRef.current?.querySelector<HTMLElement>('[data-active=true]');
    if (!viewport || !active) return;
    const area = viewport.getBoundingClientRect();
    const item = active.getBoundingClientRect();
    if (item.top < area.top) viewport.scrollTop += item.top - area.top;
    else if (item.bottom > area.bottom) viewport.scrollTop += item.bottom - area.bottom;
  }, []);
  const minLevel = Math.min(...headings.map(heading => heading.level));
  return (
    <nav ref={navRef} aria-label={t('outline.label')}>
      <div className="mb-2 flex h-6 items-center gap-1 pl-[11px]">
        <h2 className="flex-1 text-xs font-semibold text-muted-foreground">{t('outline.title')}</h2>
        {action}
      </div>
      {headings.length === 0 ? <p className="pl-[11px] text-meta leading-prose text-muted-foreground">{t('outline.empty')}</p> : (
        <ScrollArea className="max-h-[calc(100dvh-220px)] [&_[data-slot=scroll-area-viewport]]:max-h-[calc(100dvh-220px)]">
          {/* 照原型：每项左边一道 1px 细线连成一条，读到的那一节细线与文字加深、文字加粗。标题一行放不下截断，悬停（title）看全文。
              App.css 里有条不分层的 `* { border-color }` 会压过所有边框色工具类，加深那一下得用 ! 才盖得住 */}
          <Scrollspy targetRef={scrollRef} getSectionElement={getSectionElement} onUpdate={revealActive} history={false} offset={64}>
            {headings.map((heading, index) => (
              <button key={index} type="button" title={heading.text} data-scrollspy-anchor={`${id}-${index}`} className="block w-full truncate border-0 border-l border-solid border-l-border py-1 pr-2.5 text-left text-xs leading-normal text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[active=true]:border-l-foreground data-[active=true]:font-semibold data-[active=true]:text-foreground" style={{ paddingLeft: 10 + Math.min(heading.level - minLevel, 3) * 12 }}>
                {heading.text}
              </button>
            ))}
          </Scrollspy>
        </ScrollArea>
      )}
    </nav>
  );
}

const FOLD_BTN = 'flex size-6 shrink-0 items-center justify-center rounded-md text-fg-4 outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

/** 外层版面告诉目录：窗口太窄，目录改成浮层（只占一列小横线，点开浮在正文上，不挤正文） */
export const OutlineFloatContext = createContext(false);

/**
 * 可收起的目录（在正文左边）：展开是完整目录（标题行带「收起」）；收起后缩成一列小横线，一节一根，
 * 读到的那一节更长更深，点它展开回来（照 Notion 的目录条，左右镜像）。开合由调用方记（跨标签、跨重开保持一致）。
 * 窗口窄时（OutlineFloatContext）不管调用方记的开合，始终是小横线，点开的目录浮在正文上、开合只在本地。
 */
export function CollapsibleOutline({ body, scrollRef, open, onToggle }: {
  body: HTMLElement | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation('page');
  const floating = useContext(OutlineFloatContext);
  const [floatOpen, setFloatOpen] = useState(false);
  const headings = useOutlineHeadings(body);
  const expanded = floating ? floatOpen : open;
  const toggle = floating ? () => setFloatOpen(value => !value) : onToggle;
  const active = useActiveHeading(expanded && !floating ? [] : headings, scrollRef);
  const panel = (
    <TopicDocumentOutline
      body={body}
      scrollRef={scrollRef}
      action={(
        <button type="button" aria-label={t('outline.collapse')} title={t('outline.collapse')} onClick={toggle} className={FOLD_BTN}>
          <ChevronsLeft className="size-3" />
        </button>
      )}
    />
  );
  if (expanded && !floating) return panel;
  const minLevel = Math.min(...headings.map(heading => heading.level));
  return (
    <div className="relative">
      <button
        type="button"
        aria-label={t('outline.expand')}
        title={t('outline.expand')}
        aria-expanded={expanded}
        onClick={toggle}
        className="flex w-7 flex-col items-start gap-2 rounded-md px-1.5 py-2 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
      >
        {headings.length === 0 ? <List aria-hidden="true" className="size-3 text-muted-foreground" /> : headings.map((heading, index) => (
          <span
            key={index}
            aria-hidden="true"
            data-outline-dash={index === active ? 'active' : ''}
            className={cn(
              'block h-0.5 shrink-0 rounded-full',
              index === active ? 'w-4 bg-foreground' : cn('bg-muted-foreground/30', heading.level - minLevel > 0 ? 'w-2' : 'w-3'),
            )}
          />
        ))}
      </button>
      {floating && expanded && (
        <div className="absolute top-0 left-0 z-30 w-[220px] rounded-xl bg-popover py-2.5 pr-2.5 pl-0.5 shadow-lg ring-1 ring-foreground/5">
          {panel}
        </div>
      )}
    </div>
  );
}

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronsLeft, List } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { viewportWindowOf } from './viewportWindow';

type OutlineHeading = { element: HTMLHeadingElement; text: string; level: number };

const HEADING = 'h1, h2, h3, h4, h5, h6';
/** 目录高亮与跳转共用的偏移：标题顶端越过滚动容器上沿这么多才算读到这一节 */
const OFFSET = 64;

/** 这一批 DOM 变动碰没碰到标题：打字改的是段落里的字，目录不用重查 */
function touchesHeadings(records: MutationRecord[]): boolean {
  const isOrHasHeading = (node: Node) => node instanceof Element && (node.matches(HEADING) || node.querySelector(HEADING) !== null);
  for (const record of records) {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    if (target?.closest(HEADING)) return true;
    if (record.type !== 'childList') continue;
    for (const node of record.addedNodes) if (isOrHasHeading(node)) return true;
    for (const node of record.removedNodes) if (isOrHasHeading(node)) return true;
  }
  return false;
}

/**
 * 正文里已渲染的标题（正文变了跟着变）；不向编辑器或磁盘写入目录锚点。
 * 正文每改一下（打字、大页面分帧装正文）DOM 都在变：只有碰到标题的变动才重查，一帧最多查一次，标题没变就不重渲目录。
 * body 给 null 就不观察（目录由上层传进来时）
 */
function useOutlineHeadings(body: HTMLElement | null): OutlineHeading[] {
  const [headings, setHeadings] = useState<OutlineHeading[]>([]);
  useEffect(() => {
    if (!body) { setHeadings([]); return; }
    const update = () => {
      const next = Array.from(body.querySelectorAll<HTMLHeadingElement>(HEADING))
        .filter(element => element.textContent?.trim())
        .map(element => ({ element, text: element.textContent!.trim(), level: Number(element.tagName[1]) }));
      setHeadings(prev => (sameHeadings(prev, next) ? prev : next));
    };
    update();
    let frame = 0;
    const observer = new MutationObserver(records => {
      if (!frame && touchesHeadings(records)) frame = window.requestAnimationFrame(() => { frame = 0; update(); });
    });
    observer.observe(body, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); window.cancelAnimationFrame(frame); };
  }, [body]);
  return headings;
}

function sameHeadings(a: OutlineHeading[], b: OutlineHeading[]): boolean {
  return a.length === b.length && a.every((h, i) => h.element === b[i].element && h.text === b[i].text && h.level === b[i].level);
}

/** 标题顶端在视口里的位置：大页面里离视野远的块不排版（viewportWindow），按估算的位置给 */
function headingTop(element: Element): number {
  return viewportWindowOf(element)?.virtualTop(element) ?? element.getBoundingClientRect().top;
}

/** 滚动容器的可视区上沿（视口坐标） */
function containerTop(container: HTMLElement): number {
  return container.getBoundingClientRect().top + container.clientTop;
}

/**
 * 读到哪一节：顶端越过滚动容器上沿 OFFSET 的最后一个标题；滚到底就是最后一节。
 * 标题按文档顺序、位置单调递增，二分只量 log n 个。滚动事件本来就一帧最多一次，当场算；
 * 首次排到下一帧：刚挂上的整篇正文还没排过版，这里一量就是一次整页强制排版。
 * 容器或正文尺寸变了（开分栏、窗口缩放）也重算
 */
function useActiveHeading(headings: OutlineHeading[], scrollRef: RefObject<HTMLDivElement | null>, body: HTMLElement | null): [number, (index: number) => void] {
  const [active, setActive] = useState(0);
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || headings.length === 0) { setActive(0); return; }
    const update = () => {
      if (container.scrollHeight > container.clientHeight && container.scrollTop + container.clientHeight >= container.scrollHeight - 2) {
        setActive(headings.length - 1);
        return;
      }
      const top = containerTop(container) + OFFSET + 1;
      let lo = 0;
      let hi = headings.length - 1;
      let current = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (headingTop(headings[mid].element) <= top) { current = mid; lo = mid + 1; } else hi = mid - 1;
      }
      setActive(current);
    };
    let frame = window.requestAnimationFrame(() => { frame = 0; update(); });
    container.addEventListener('scroll', update, { passive: true });
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => update());
    resizeObserver?.observe(container);
    if (body) resizeObserver?.observe(body);
    return () => {
      container.removeEventListener('scroll', update);
      resizeObserver?.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [headings, scrollRef, body]);
  return [active, setActive];
}

/** 点目录里的一节：滚到标题离容器上沿 OFFSET 处（远处没排版的块先放进窗口） */
function scrollToHeading(container: HTMLElement, element: HTMLElement): void {
  viewportWindowOf(element)?.reveal(element);
  const top = element.getBoundingClientRect().top - OFFSET + container.scrollTop - containerTop(container);
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  container.scrollTo({ top, left: 0, behavior: reduced ? 'auto' : 'smooth' });
}

/** 目录列表：标题行（可带动作）+ 随滚动高亮当前一节的标题按钮 */
export function TopicDocumentOutline({ body, scrollRef, action, headings: given }: {
  body: HTMLElement | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  /** 标题行右侧的动作（收起按钮） */
  action?: ReactNode;
  /** 上层已经在收集标题（CollapsibleOutline）就直接用，不再另起一个观察者 */
  headings?: OutlineHeading[];
}) {
  const { t } = useTranslation('page');
  const id = useId();
  const navRef = useRef<HTMLElement | null>(null);
  const own = useOutlineHeadings(given ? null : body);
  const headings = given ?? own;
  const [active, setActive] = useActiveHeading(headings, scrollRef, body);

  // 读到的那一节露在目录的可视区里
  useEffect(() => {
    const viewport = navRef.current?.querySelector<HTMLElement>('[data-slot=scroll-area-viewport]');
    const item = navRef.current?.querySelector<HTMLElement>('[data-active=true]');
    if (!viewport || !item) return;
    const area = viewport.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    if (rect.top < area.top) viewport.scrollTop += rect.top - area.top;
    else if (rect.bottom > area.bottom) viewport.scrollTop += rect.bottom - area.bottom;
  }, [active, headings]);

  const jump = useCallback((index: number) => {
    const container = scrollRef.current;
    const heading = headings[index];
    if (!container || !heading) return;
    scrollToHeading(container, heading.element);
    setActive(index);
  }, [headings, scrollRef, setActive]);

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
          <div data-slot="scrollspy">
            {headings.map((heading, index) => (
              <button
                key={index}
                type="button"
                title={heading.text}
                data-scrollspy-anchor={`${id}-${index}`}
                data-active={index === active ? 'true' : undefined}
                aria-current={index === active ? 'location' : undefined}
                onClick={() => jump(index)}
                className="block w-full truncate border-0 border-l border-solid border-l-border py-1 pr-2.5 text-left text-xs leading-normal text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[active=true]:border-l-foreground data-[active=true]:font-semibold data-[active=true]:text-foreground"
                style={{ paddingLeft: 10 + Math.min(heading.level - minLevel, 3) * 12 }}
              >
                {heading.text}
              </button>
            ))}
          </div>
        </ScrollArea>
      )}
    </nav>
  );
}

const NO_HEADINGS: OutlineHeading[] = [];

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
  // 展开的完整目录自己算高亮；这里只给收起的小横线用
  const [active] = useActiveHeading(expanded && !floating ? NO_HEADINGS : headings, scrollRef, body);
  const panel = (
    <TopicDocumentOutline
      body={body}
      headings={headings}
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

import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { Scrollspy } from '@/components/reui/scrollspy';
import { ScrollArea } from '@/components/ui/scroll-area';

/** 直接读取已渲染的正文标题，不向编辑器或磁盘写入目录锚点。 */
export function TopicDocumentOutline({ body, scrollRef }: { body: HTMLElement | null; scrollRef: RefObject<HTMLDivElement | null> }) {
  const id = useId();
  const navRef = useRef<HTMLElement | null>(null);
  const [headings, setHeadings] = useState<{ element: HTMLHeadingElement; text: string; level: number }[]>([]);

  useEffect(() => {
    if (!body) { setHeadings([]); return; }
    const update = () => {
      setHeadings(Array.from(body.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4, h5, h6'))
        .filter(element => element.textContent?.trim())
        .map(element => ({ element, text: element.textContent!.trim(), level: Number(element.tagName[1]) })));
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(body, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [body]);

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
    <nav ref={navRef} aria-label="文档目录">
      <h2 className="mb-4 px-3 text-sm font-medium text-foreground">文档目录</h2>
      {headings.length === 0 ? <p className="px-2 text-xs leading-relaxed text-muted-foreground">添加正文标题后会显示在这里。</p> : (
        <ScrollArea className="max-h-[calc(100dvh-220px)] [&_[data-slot=scroll-area-viewport]]:max-h-[calc(100dvh-220px)]">
          <Scrollspy targetRef={scrollRef} getSectionElement={getSectionElement} onUpdate={revealActive} history={false} offset={64} className="space-y-1 border-l border-border/60">
            {headings.map((heading, index) => (
              <button key={index} type="button" title={heading.text} data-scrollspy-anchor={`${id}-${index}`} className="block w-full border-l-2 border-transparent py-1.5 pr-3 text-left text-xs leading-relaxed break-words text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[active=true]:border-primary data-[active=true]:font-medium data-[active=true]:text-primary" style={{ paddingLeft: 12 + Math.min(heading.level - minLevel, 3) * 12 }}>
                {heading.text}
              </button>
            ))}
          </Scrollspy>
        </ScrollArea>
      )}
    </nav>
  );
}

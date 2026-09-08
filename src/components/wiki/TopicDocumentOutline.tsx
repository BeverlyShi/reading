import { useEffect, useState } from 'react';
import { Separator } from '@/components/ui/separator';

/** 直接读取已渲染的正文标题，不向编辑器或磁盘写入目录锚点。 */
export function TopicDocumentOutline({ body }: { body: HTMLElement | null }) {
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

  const minLevel = Math.min(...headings.map(heading => heading.level));
  return (
    <nav aria-label="文档目录" className="mt-6">
      <Separator className="mb-5 bg-border/60" />
      <h2 className="mb-2 px-2 text-xs font-medium text-muted-foreground">文档目录</h2>
      {headings.length === 0 ? <p className="px-2 text-xs leading-relaxed text-muted-foreground">添加正文标题后会显示在这里。</p> : (
        <div className="space-y-1">
          {headings.map((heading, index) => (
            <button key={index} type="button" title={heading.text} onClick={() => heading.element.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="block w-full rounded-md py-1.5 pr-2 text-left text-xs leading-relaxed break-words text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" style={{ paddingLeft: 8 + Math.min(heading.level - minLevel, 3) * 12 }}>
              {heading.text}
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}

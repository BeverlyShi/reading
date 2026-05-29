import { useEffect } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import type { TocItem } from '@/types/book';

/**
 * Returns true when `itemHref` matches `locationHref`.  Location hrefs from epubjs are
 * fully-qualified epuCFI location strings (e.g. "/6/4[chap01ref]!/4/2/1:0"), while TOC
 * hrefs are path-style (e.g. "OEBPS/chapter01.html#ref").  We consider them matching
 * when the last segment (after `#`) of the location href equals the last segment of the
 * TOC href.  Split-only comparison avoids the complexity and false-negatives of full CFI
 * parsing in every TOC traversal.
 */
export function matchesLocation(itemHref: string, locationHref: string): boolean {
  if (!itemHref || !locationHref) return false;
  const normalize = (s: string) => {
    const idx = s.lastIndexOf('#');
    return idx === -1 ? s : s.slice(idx + 1);
  };
  return normalize(itemHref) === normalize(locationHref);
}

interface TocPanelProps {
  toc: TocItem[];
  activeHref: string | null;
  onSelect: (href: string) => void;
  onClose: () => void;
}

export function TocPanel({ toc, activeHref, onSelect, onClose }: TocPanelProps) {
  useEffect(() => {
    if (!activeHref) return;
    const t = setTimeout(() => {
      document
        .querySelector(`[data-toc-href="${CSS.escape(activeHref)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => clearTimeout(t);
  }, [activeHref]);

  return (
    <div className="absolute inset-0 z-20 flex">
      <div className="w-72 flex flex-col bg-background/75 backdrop-blur-2xl border-r border-white/10 shadow-2xl">
        <div className="h-11 flex items-center justify-between px-4 shrink-0 border-b border-white/10">
          <span className="text-sm font-medium">目录</span>
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <ScrollArea className="flex-1 min-h-0">
          <div className="py-2">
            {toc.length > 0
              ? <TocItems items={toc} depth={0} activeHref={activeHref} onSelect={onSelect} onClose={onClose} />
              : <p className="px-4 py-3 text-xs text-muted-foreground">暂无目录</p>
            }
          </div>
        </ScrollArea>
      </div>
      <div className="flex-1 bg-black/20 backdrop-blur-[1px]" onClick={onClose} />
    </div>
  );
}

interface TocItemsProps {
  items: TocItem[];
  depth: number;
  activeHref: string | null;
  onSelect: (href: string) => void;
  onClose: () => void;
}

function TocItems({ items, depth, activeHref, onSelect, onClose }: TocItemsProps) {
  return (
    <>
      {items.map(item => {
        const isActive = activeHref ? matchesLocation(item.href, activeHref) : false;
        return (
          <div key={item.id}>
            <button
              data-toc-href={item.href}
              style={{ paddingLeft: `${16 + depth * 16}px` }}
              className={cn(
                'w-full text-left py-2 pr-4 text-sm rounded-sm transition-colors',
                'hover:bg-muted/50 active:bg-muted',
                isActive ? 'text-primary font-medium bg-primary/8' : 'text-foreground/80'
              )}
              onClick={() => { onSelect(item.href); onClose(); }}
            >
              {item.label}
            </button>
            {item.subitems.length > 0 && (
              <TocItems items={item.subitems} depth={depth + 1} activeHref={activeHref} onSelect={onSelect} onClose={onClose} />
            )}
          </div>
        );
      })}
    </>
  );
}


import { useEffect, useRef } from 'react';
import { X } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { PresenceState } from '@/lib/motion';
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
  /**
   * 定位在阅读器容器内（容器须 relative），而不是贴着视口右上角的统一顶栏弹出。
   * 嵌入阅读器用：≡ 按钮在它自己的顶部工具行里，面板跟着落在正文区右上角。
   */
  contained?: boolean;
  /** usePresence 给的开合态：closed 期间仍挂着播退场（motion-drop），不传就当开着 */
  state?: PresenceState;
}

export function TocPanel({ toc, activeHref, onSelect, onClose, contained = false, state = 'open' }: TocPanelProps) {
  const { t } = useTranslation('reader');
  const panelRef = useRef<HTMLDivElement>(null);

  // 自动滚动到当前章节
  useEffect(() => {
    if (!activeHref) return;
    const t = setTimeout(() => {
      document
        .querySelector(`[data-toc-href="${CSS.escape(activeHref)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => clearTimeout(t);
  }, [activeHref]);

  // 点击外部 / Esc 关闭（无遮罩浮层）。点击触发按钮本身不在此处理，
  // 由按钮自己的 toggle 负责，避免「关了又开」的抖动。
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if ((target as HTMLElement).closest?.('[data-toc-trigger]')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={panelRef}
      data-wheel-passthrough
      data-state={state}
      className={cn(
        // ≡ 按钮在统一顶栏右侧，面板跟着从右边弹出
        contained ? 'absolute right-2 top-2 max-h-[calc(100%-16px)]' : 'fixed right-2 top-[46px]',
        'z-30 w-[300px] flex flex-col',
        'rounded-2xl border border-white/20 shadow-float overflow-hidden',
        'bg-background/55 backdrop-blur-2xl backdrop-saturate-150',
        // 进 150 从上方落下、退 100 收回（design-spec §7.2）
        'motion-drop',
      )}
    >
      <div className="h-11 flex items-center justify-between pl-4 pr-2 shrink-0 border-b border-white/10">
        <span className="text-sm font-semibold">{t('toc.title')}</span>
        <Button variant="ghost" size="icon" className="size-7" onClick={onClose}>
          <X className="size-3" />
        </Button>
      </div>
      {/* 原生滚动容器：max-height 作用于容器自身，溢出即滚动。
          不用 base-ui ScrollArea —— 其 viewport 为 height:100%，
          父级仅有 max-height 时百分比高度无法解析，溢出不触发滚动。 */}
      <div className={cn('overflow-y-auto overscroll-contain py-2', contained ? 'min-h-0' : 'max-h-[calc(100vh-102px)]')}>
        {toc.length > 0
          ? <TocItems items={toc} depth={0} activeHref={activeHref} onSelect={onSelect} onClose={onClose} />
          : <p className="px-4 py-3 text-meta text-muted-foreground">{t('toc.empty')}</p>
        }
      </div>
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
          <div key={item.id} className="relative">
            {isActive && (
              <span className="absolute left-0 top-1 bottom-1 w-[3px] rounded-full bg-primary" />
            )}
            <button
              data-toc-href={item.href}
              style={{ paddingLeft: `${16 + depth * 16}px` }}
              className={cn(
                'w-full text-left py-2 pr-4 text-ui rounded-sm transition-colors',
                'hover:bg-hover active:bg-muted',
                isActive ? 'text-primary bg-primary/8'
 : 'text-fg-2'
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


/**
 * NotesPanel — 这本书的高亮与笔记，按原文顺序列出（阅读区右上角的「笔记」打开）
 *
 * 长相、开合照 EPUB 目录浮层（TocPanel contained）：落在阅读区右上角、毛玻璃、点外面或 Esc 收起。
 * 每条：一行左边带高亮色竖线的原文 + 笔记（有才出）。点一条回到原文那一处。
 * 原文顺序：EPUB 按 CFI 比，文章按段号，再按在摘录页里的先后。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { HIGHLIGHT_LINE } from '@/lib/highlightStyles';
import { cn } from '@/lib/utils';
import type { PresenceState } from '@/lib/motion';
import type { Highlight } from '@/services/wiki/highlights';
import { parsePdfRange, parsePosition } from '@/types/reader';

type Filter = 'all' | 'notes';

/** 原文顺序的比较键：段号 / 页码（PDF 再按页内起始字）；EPUB 的 CFI 由调用方给的比较函数排 */
function orderKey(h: Highlight): number {
  const pos = parsePosition(h.position);
  if (pos.type === 'para') return pos.para;
  // PDF：页码在前，同一页里按起始字（老的整页位置排在那页最前）
  if (pos.type === 'page') return pos.page + (parsePdfRange(h.position)?.start ?? 0) / 1e9;
  return 0;
}

export function NotesPanel({ highlights, compare, onSelect, onClose, state = 'open' }: {
  highlights: Highlight[];
  /** EPUB 给 CFI 比较；不给就按段号 */
  compare?: (a: Highlight, b: Highlight) => number;
  onSelect: (id: string) => void;
  onClose: () => void;
  /** usePresence 给的开合态：closed 期间仍挂着播退场（motion-drop），不传就当开着 */
  state?: PresenceState;
}) {
  const { t } = useTranslation('reader');
  const panelRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<Filter>('all');

  const items = useMemo(() => {
    const sorted = highlights
      .map((h, i) => ({ h, i }))
      .sort((a, b) => (compare ? compare(a.h, b.h) : orderKey(a.h) - orderKey(b.h)) || a.i - b.i)
      .map(({ h }) => h);
    return filter === 'notes' ? sorted.filter(h => h.note) : sorted;
  }, [highlights, compare, filter]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (panelRef.current?.contains(target) || target.closest?.('[data-notes-trigger]')) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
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
        'absolute top-2 right-2 z-30 flex max-h-[calc(100%-16px)] w-[300px] flex-col overflow-hidden',
        'rounded-2xl border border-white/20 shadow-float',
        'bg-background/55 backdrop-blur-2xl backdrop-saturate-150',
        // 进 150 从上方落下、退 100 收回（design-spec §7.2）
        'motion-drop',
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-white/10 pr-2 pl-4">
        <span className="text-sm font-semibold">{t('highlight.panelTitle')}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{highlights.length}</span>
        <span className="flex-1" />
        <Button variant="ghost" size="icon" className="size-7" aria-label={t('highlight.close')} onClick={onClose}>
          <X className="size-3" />
        </Button>
      </div>
      <div className="flex shrink-0 gap-1 px-4 pt-2.5 pb-1.5">
        {(['all', 'notes'] as const).map(f => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            className={cn(
              'h-6 rounded-full px-2.5 text-xs text-muted-foreground transition-colors duration-150 hover:text-foreground',
              filter === f && 'bg-muted text-foreground',
            )}
            onClick={() => setFilter(f)}
          >
            {t(f === 'all' ? 'highlight.filterAll' : 'highlight.filterNotes')}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
        {items.length === 0 ? (
          <p className="px-2 py-8 text-center text-xs leading-prose text-muted-foreground">
            {t(filter === 'notes' ? 'highlight.emptyNotes' : 'highlight.empty')}
          </p>
        ) : items.map(h => (
          <button
            key={h.id}
            type="button"
            className="block w-full rounded-lg p-2.5 text-left transition-colors duration-150 hover:bg-foreground/[0.04]"
            onClick={() => onSelect(h.id)}
          >
            <p className={cn('line-clamp-2 border-l-2 pl-2 text-xs text-muted-foreground', HIGHLIGHT_LINE[h.color])}>
              {h.paragraphs.join(' ')}
            </p>
            {h.note && (
              <p className="mt-1.5 rounded-md bg-muted px-2 py-1.5 text-ui leading-prose whitespace-pre-wrap text-foreground">
                {h.note}
              </p>
            )}
          </button>
        ))}
      </div>
      <p className="shrink-0 border-t border-white/10 px-4 py-2 text-meta text-muted-foreground">{t('highlight.storedIn')}</p>
    </div>
  );
}

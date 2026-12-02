/**
 * NoteMarkers — 文章页边的笔记标记：写过笔记的高亮，在它第一行的右侧页边出一个同色小方块。
 *
 * 悬停预览笔记，点开编辑（交给阅读器的笔记卡片）。同一行有好几条笔记时并成一个，角上标条数，点开第一条。
 * 位置跟着 Range 走：高亮重新落位（layoutVersion）或页面尺寸变了都重算。
 */

import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageSquareText } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import { HIGHLIGHT_TINT } from '@/lib/highlightStyles';
import type { Highlight, HighlightColor } from '@/services/wiki/highlights';

/** 同一行的判定：两条高亮第一行的顶差不到这么多 */
const SAME_ROW_PX = 6;

interface Row {
  top: number;
  color: HighlightColor;
  ids: string[];
}


export function NoteMarkers({ highlights, ranges, layoutVersion, containerRef, suppressPreview, onOpen }: {
  highlights: Highlight[];
  ranges: RefObject<Map<string, Range>>;
  layoutVersion: number;
  /** 标记挂在哪个 relative 容器里（页面卡片，正文的右边距就是页边） */
  containerRef: RefObject<HTMLElement | null>;
  /** 笔记卡片开着时不出悬停预览，免得两张卡叠在一起 */
  suppressPreview: boolean;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation('reader');
  const [rows, setRows] = useState<Row[]>([]);
  const [resized, setResized] = useState(0);
  const [hovered, setHovered] = useState<Row | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setResized(n => n + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const top = container.getBoundingClientRect().top;
    const next: Row[] = [];
    for (const h of highlights) {
      if (!h.note) continue;
      const first = ranges.current.get(h.id)?.getClientRects()[0];
      if (!first) continue;
      const y = first.top - top;
      const row = next.find(r => Math.abs(r.top - y) < SAME_ROW_PX);
      if (row) row.ids.push(h.id);
      else next.push({ top: y, color: h.color, ids: [h.id] });
    }
    setRows(next);
  }, [highlights, ranges, layoutVersion, resized, containerRef]);

  const noteOf = (id: string) => highlights.find(h => h.id === id)?.note ?? '';

  return (
    <>
      {rows.map(row => (
        <button
          key={row.ids[0]}
          type="button"
          aria-label={t('highlight.openNote')}
          className={cn(
            'absolute right-2 flex size-5 items-center justify-center rounded-sm text-fg-2 transition-[filter] duration-150 hover:saturate-200',
            HIGHLIGHT_TINT[row.color],
          )}
          style={{ top: row.top }}
          onMouseEnter={() => setHovered(row)}
          onMouseLeave={() => setHovered(null)}
          onMouseDown={e => e.stopPropagation()}
          onClick={() => { setHovered(null); onOpen(row.ids[0]); }}
        >
          <MessageSquareText className="size-3" />
          {row.ids.length > 1 && (
            <span className="absolute -top-1.5 -right-1.5 min-w-3.5 rounded-full bg-primary px-0.5 text-center text-tiny text-primary-foreground tabular-nums">
              {row.ids.length}
            </span>
          )}
        </button>
      ))}
      {hovered && !suppressPreview && (
        <div
          className="pointer-events-none absolute right-10 z-30 w-60 rounded-lg border border-border bg-popover px-3 py-2.5 text-xs leading-prose whitespace-pre-wrap text-foreground shadow-raise"
          style={{ top: hovered.top }}
        >
          {hovered.ids.map((id, i) => (
            <p key={id} className={cn(i > 0 && 'mt-2 border-t border-border-soft pt-2')}>{noteOf(id)}</p>
          ))}
        </div>
      )}
    </>
  );
}

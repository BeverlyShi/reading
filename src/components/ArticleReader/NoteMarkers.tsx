/**
 * NoteMarkers — 文章页边的笔记标记：写过笔记的高亮，在它第一行的右侧页边出一个灰色的空心气泡。
 *
 * 不铺底色：页边只是个提示，色块配小图标缩起来会糊成一团，颜色交给正文里的高亮本身。
 * 悬停预览笔记，点开编辑（交给阅读器的笔记卡片）。同一行有好几条笔记时并成一个，气泡旁边写条数，点开第一条。
 * 位置跟着 Range 走：高亮重新落位（layoutVersion）或页面尺寸变了都重算。
 */

import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageSquare } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import type { Highlight } from '@/services/wiki/highlights';

/** 同一行的判定：两条高亮第一行的顶差不到这么多 */
const SAME_ROW_PX = 6;

export interface NoteMarkerRow {
  top: number;
  ids: string[];
}
type Row = NoteMarkerRow;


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
  const [rows, setRows] = useState<Row[]>([]);
  const [resized, setResized] = useState(0);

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
      else next.push({ top: y, ids: [h.id] });
    }
    setRows(next);
  }, [highlights, ranges, layoutVersion, resized, containerRef]);

  const noteOf = (id: string) => highlights.find(h => h.id === id)?.note ?? '';
  return <NoteMarkerRows rows={rows} noteOf={noteOf} suppressPreview={suppressPreview} onOpen={onOpen} />;
}

/**
 * 页边那一列标记本身（文章、PDF 共用）：行的位置由调用方算好（相对标记所在的 relative 容器的 top）。
 * 气泡贴容器右边；悬停在左边出笔记预览。
 */
export function NoteMarkerRows({ rows, noteOf, suppressPreview, onOpen }: {
  rows: NoteMarkerRow[];
  noteOf: (id: string) => string;
  suppressPreview: boolean;
  onOpen: (id: string) => void;
}) {
  const { t } = useTranslation('reader');
  const [hovered, setHovered] = useState<NoteMarkerRow | null>(null);
  return (
    <>
      {rows.map(row => (
        <button
          key={row.ids[0]}
          type="button"
          aria-label={t('highlight.openNote')}
          className={cn(
            'absolute right-2 flex h-5 min-w-5 items-center justify-center gap-0.5 rounded-sm px-1 text-meta text-fg-4 tabular-nums',
            'transition-colors duration-150 hover:bg-muted hover:text-fg-2',
            hovered === row && 'bg-muted text-fg-2',
          )}
          style={{ top: row.top }}
          onMouseEnter={() => setHovered(row)}
          onMouseLeave={() => setHovered(null)}
          onMouseDown={e => e.stopPropagation()}
          onClick={() => { setHovered(null); onOpen(row.ids[0]); }}
        >
          <MessageSquare className="size-3" />
          {row.ids.length > 1 && row.ids.length}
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

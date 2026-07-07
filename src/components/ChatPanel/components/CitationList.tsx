import { useMemo, useState } from 'react';
import { BookOpen, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatTimecode } from '@/services/transcriptReadService';
import type { Citation } from '@/services/aiChatService';

/* ── BEV-155：底部原文来源 ──
   出处书 chips 常显（《书名》×N，「有出处」的信任信号不再折叠埋掉；无 bookTitle 时归入「本书原文」），
   点 chip 或「展开引文」再看逐条原文列表。 */
export function CitationList({
  citations,
  onJump,
}: {
  citations: Citation[];
  onJump?: (citation: Citation) => void;
}) {
  const [open, setOpen] = useState(false);

  // 按出处书聚合（保持首次出现顺序）；bookTitle 缺省（单书情境）归为「本书原文」
  const byBook = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of citations) {
      const key = c.bookTitle ?? '';
      m.set(key, (m.get(key) ?? 0) + 1);
    }
    return [...m.entries()];
  }, [citations]);

  return (
    <div className="not-prose mt-2 border-t border-border/40 pt-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {byBook.map(([title, n]) => (
          <button
            key={title || '__self__'}
            type="button"
            onClick={() => setOpen(o => !o)}
            title={open ? '收起引文' : '展开引文'}
            className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-foreground/[0.03] px-2.5 py-0.5 text-[11px] text-muted-foreground hover:bg-foreground/[0.06] transition-colors"
          >
            <BookOpen className="h-3 w-3" />
            <span className="font-medium text-foreground/80">{title ? `《${title}》` : '本书原文'}</span>
            ×{n}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground transition-colors"
        >
          {open ? '收起' : '展开引文'}
          <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
        </button>
      </div>
      {open && (
        <ol className="mt-1.5 flex flex-col gap-1">
          {citations.map((c) => {
            const jumpable = !!c.jumpCfi && !!onJump;
            // BEV-218③：转写引用的 jumpCfi 是合成时间码 t:<ms> → 显示对应时间点（标到那一刻）
            const tMatch = /^t:(\d+)/.exec(c.jumpCfi);
            return (
              <li key={c.no} className="flex gap-1.5 text-xs leading-snug">
                <span className="shrink-0 text-muted-foreground/70 tabular-nums">{c.no}.</span>
                <button
                  type="button"
                  onClick={jumpable ? () => onJump!(c) : undefined}
                  disabled={!jumpable}
                  title={jumpable ? '跳转到原文' : '该段无法定位'}
                  className={cn(
                    'min-w-0 flex-1 text-left line-clamp-2',
                    jumpable
                      ? 'text-foreground/80 hover:text-primary transition-colors cursor-pointer'
                      : 'text-muted-foreground cursor-default',
                  )}
                >
                  {c.bookTitle && (
                    <span className="mr-1 rounded bg-foreground/[0.06] px-1 py-px text-[10px] font-medium text-muted-foreground">
                      《{c.bookTitle}》
                    </span>
                  )}
                  {tMatch && (
                    <span className="mr-1 rounded bg-type-video/12 px-1 py-px font-mono text-[10px] font-bold text-type-video">
                      {formatTimecode(Number(tMatch[1]))}
                    </span>
                  )}
                  「{c.text.trim()}」
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

import { useState } from 'react';
import { BookOpen, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatTimecode } from '@/services/transcriptReadService';
import type { Citation } from '@/services/aiChatService';

/* ── BEV-155：底部原文来源列表（可折叠） ── */
export function CitationList({
  citations,
  onJump,
}: {
  citations: Citation[];
  onJump?: (citation: Citation) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="not-prose mt-2 border-t border-border/40 pt-1.5">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
      >
        <BookOpen className="h-3 w-3" />
        引用了 {citations.length} 处原文
        <ChevronRight className={cn('h-3 w-3 transition-transform', open && 'rotate-90')} />
      </button>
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

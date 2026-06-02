import { Book } from "@/types/book";
import { cn } from "@/lib/utils";
import { getPlaceholderColor, getReadingStatus, formatLastRead } from "@/lib/cover";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { BookOpen, FileText, Globe } from "lucide-react";

const STATUS_CONFIG = {
  unread:  { label: '未读',   dotClass: 'bg-muted-foreground/30', textClass: 'text-muted-foreground/60' },
  reading: { label: '阅读中', dotClass: 'bg-amber-500',           textClass: 'text-amber-600 dark:text-amber-400' },
  done:    { label: '已完成', dotClass: 'bg-emerald-500',         textClass: 'text-emerald-600 dark:text-emerald-400' },
} as const;

const FORMAT_LABEL = { epub: 'EPUB', pdf: 'PDF', article: '文章' } as const;
const ACTION_LABEL = { unread: '打开', reading: '继续', done: '回顾' } as const;

function Thumb({ book }: { book: Book }) {
  if (book.format === 'epub') {
    return book.coverData ? (
      <img src={book.coverData} alt={book.title} className="w-full h-full object-cover" />
    ) : (
      <div
        className="w-full h-full flex items-center justify-center"
        style={{ backgroundColor: getPlaceholderColor(book.title) }}
      >
        <span className="text-white text-xl font-bold select-none">{book.title[0]}</span>
      </div>
    );
  }
  if (book.format === 'pdf') {
    return (
      <div className="w-full h-full flex items-center justify-center bg-orange-500/15">
        <FileText className="h-6 w-6 text-orange-400" />
      </div>
    );
  }
  return (
    <div className="w-full h-full flex items-center justify-center bg-violet-500/15">
      <Globe className="h-6 w-6 text-violet-400" />
    </div>
  );
}

function getDescription(book: Book): string {
  const parts: string[] = [];
  const pct = book.progress?.progressPercent;
  if (pct && pct > 0 && pct < 100) parts.push(`${pct}%`);
  if (book.aiSummary) {
    const sentence = book.aiSummary.split(/[。！？.!?]/)[0];
    parts.push(sentence.length > 56 ? sentence.slice(0, 56) + '…' : sentence);
  } else if (book.tags?.length) {
    parts.push(book.tags.slice(0, 3).join(' · '));
  } else {
    const t = formatLastRead(book.progress?.lastReadAt);
    if (t) parts.push(t);
    else parts.push(`${book.author || ''}`.trim() || '刚导入');
  }
  return parts.join(' · ');
}

interface ContentCardProps {
  book: Book;
  onOpen: (id: string) => void;
  onRemove?: (id: string) => void;
  onReanalyze?: (id: string) => void;
}

export function ContentCard({ book, onOpen, onRemove, onReanalyze }: ContentCardProps) {
  const status = getReadingStatus(book);
  const statusCfg = STATUS_CONFIG[status];
  const desc = getDescription(book);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        className="group rounded-xl p-4 flex gap-3.5 items-center cursor-pointer hover:bg-muted/40 transition-colors min-h-[88px]"
        onClick={() => onOpen(book.id)}
      >
          <div className="w-[58px] h-[58px] rounded-xl overflow-hidden flex-shrink-0">
            <Thumb book={book} />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-[10px] font-mono text-muted-foreground/40 uppercase tracking-wider">
                {FORMAT_LABEL[book.format]}
              </span>
              <span className="flex items-center gap-1">
                <span className={cn('w-1.5 h-1.5 rounded-full flex-shrink-0', statusCfg.dotClass)} />
                <span className={cn('text-[10px] font-medium', statusCfg.textClass)}>{statusCfg.label}</span>
              </span>
            </div>
            <p className="text-[15px] font-bold leading-tight truncate">{book.title}</p>
            {desc && (
              <p className="text-[13px] text-muted-foreground mt-1 truncate">{desc}</p>
            )}
          </div>

          <button
            className="flex-shrink-0 text-[12px] font-bold bg-muted text-muted-foreground rounded-lg px-3 py-2 opacity-0 group-hover:opacity-100 hover:bg-primary hover:text-primary-foreground transition-all"
            onClick={e => { e.stopPropagation(); onOpen(book.id); }}
          >
            {ACTION_LABEL[status]}
          </button>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-44">
        <ContextMenuItem onClick={() => onOpen(book.id)}>
          <BookOpen className="mr-2 h-3.5 w-3.5" />
          {ACTION_LABEL[status]}
        </ContextMenuItem>
        {onReanalyze && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => onReanalyze(book.id)}>
              重新分析主题和摘要
            </ContextMenuItem>
          </>
        )}
        {onRemove && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => onRemove(book.id)}
            >
              从内容库移除
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

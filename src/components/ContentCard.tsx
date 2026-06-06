import { useRef, useCallback, useState } from "react";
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
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { BookOpen, FileText, Globe, MoreHorizontal, Trash2, RefreshCw } from "lucide-react";

const STATUS_CONFIG = {
  unread:  { label: '未读',   dotClass: 'bg-muted-foreground/30', textClass: 'text-muted-foreground/60' },
  reading: { label: '阅读中', dotClass: 'bg-amber-500',           textClass: 'text-amber-600 dark:text-amber-400' },
  done:    { label: '已完成', dotClass: 'bg-emerald-500',         textClass: 'text-emerald-600 dark:text-emerald-400' },
} as const;

const FORMAT_CONFIG = {
  epub:    { label: 'EPUB',   icon: BookOpen,  iconClass: 'text-slate-500' },
  pdf:     { label: 'PDF',    icon: FileText,  iconClass: 'text-orange-500' },
  article: { label: '文章',   icon: Globe,     iconClass: 'text-violet-500' },
} as const;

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
  if (book.aiSummary) {
    const sentence = book.aiSummary.split(/[。！？.!?]/)[0];
    parts.push(sentence.length > 56 ? sentence.slice(0, 56) + '\u2026' : sentence);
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
  const fmtCfg = FORMAT_CONFIG[book.format];
  const FmtIcon = fmtCfg.icon;
  const desc = getDescription(book);
  const pct = book.progress?.progressPercent ?? 0;
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const handleTouchStart = useCallback(() => {
    longPressRef.current = setTimeout(() => {
      setMenuOpen(true);
    }, 500);
  }, []);

  const handleTouchEnd = useCallback(() => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  }, []);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        className="group rounded-xl p-4 flex gap-3.5 items-center cursor-pointer hover:bg-muted/40 transition-colors min-h-[88px]"
        onClick={() => onOpen(book.id)}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchMove={handleTouchEnd}
      >
          <div className="w-16 h-16 rounded-xl overflow-hidden flex-shrink-0">
            <Thumb book={book} />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1.5">
              <span className={cn("flex items-center gap-1 text-[10px] font-medium", fmtCfg.iconClass)}>
                <FmtIcon className="h-3 w-3" />
                {fmtCfg.label}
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
            {pct > 0 && pct < 100 && (
              <div className="flex items-center gap-2 mt-2">
                <div className="h-1 flex-1 max-w-[180px] rounded-full bg-muted overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span className="text-[11px] font-bold tabular-nums text-muted-foreground">{pct}%</span>
              </div>
            )}
          </div>

          {/* Desktop hover action button */}
          <button
            className="flex-shrink-0 text-[12px] font-bold bg-muted text-muted-foreground rounded-lg px-3 py-2 opacity-0 group-hover:opacity-100 hover:bg-primary hover:text-primary-foreground transition-all"
            onClick={e => { e.stopPropagation(); onOpen(book.id); }}
          >
            {ACTION_LABEL[status]}
          </button>

          {/* Three-dot menu */}
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <PopoverTrigger
              className="flex-shrink-0 w-8 h-8 flex items-center justify-center rounded-lg opacity-0 group-hover:opacity-100 hover:bg-muted transition-all"
              onClick={e => e.stopPropagation()}
            >
              <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
            </PopoverTrigger>
            <PopoverContent
              align="end"
              sideOffset={4}
              className="w-40 p-1.5"
              onClick={e => e.stopPropagation()}
            >
              <button
                onClick={() => { setMenuOpen(false); onOpen(book.id); }}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium hover:bg-muted transition-colors"
              >
                <BookOpen className="h-3.5 w-3.5" />
                {ACTION_LABEL[status]}
              </button>
              {onReanalyze && (
                <button
                  onClick={() => { setMenuOpen(false); onReanalyze(book.id); }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium hover:bg-muted transition-colors"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重新分析
                </button>
              )}
              {onRemove && (
                <button
                  onClick={() => { setMenuOpen(false); onRemove?.(book.id); }}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-md text-[13px] font-medium text-destructive hover:bg-destructive/10 transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  移除
                </button>
              )}
            </PopoverContent>
          </Popover>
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

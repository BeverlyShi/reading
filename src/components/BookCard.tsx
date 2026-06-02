import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Book } from "@/types/book";
import { getPlaceholderColor, getStatusLabel } from "@/lib/cover";
import { BookOpen, Play } from "lucide-react";

interface BookCardProps {
  book: Book;
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onReanalyze?: (id: string) => void;
}

export function BookCard({ book, onOpen, onEdit, onRemove, onReanalyze }: BookCardProps) {
  const statusLabel = getStatusLabel(book);
  const bgColor = getPlaceholderColor(book.title);

  return (
    <ContextMenu>
      <ContextMenuTrigger
        className="group cursor-pointer flex flex-col gap-2"
        onClick={() => onOpen(book.id)}
      >
        <div className="relative aspect-[2/3] rounded-lg overflow-hidden bg-muted">
          {book.coverData ? (
            <img
              src={book.coverData}
              alt={book.title}
              className="w-full h-full object-cover"
            />
          ) : (
            <div
              className="w-full h-full flex flex-col items-center justify-center px-3 gap-1.5"
              style={{ backgroundColor: bgColor }}
            >
              <span className="text-white text-sm font-medium text-center leading-snug line-clamp-3">
                {book.title}
              </span>
              <span className="text-white/50 text-xs text-center truncate w-full">
                {book.author || "未知作者"}
              </span>
            </div>
          )}

          <Badge
            variant="secondary"
            className="absolute top-2 right-2 text-[10px] px-1.5 h-[18px] uppercase font-mono"
          >
            {book.format}
          </Badge>

          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
            <div className="rounded-full bg-white/20 backdrop-blur-sm p-2.5">
              <Play className="h-5 w-5 text-white fill-white" />
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1 px-0.5">
          <p className="font-semibold text-sm leading-tight truncate">
            {book.title}
          </p>
          <p className="text-xs text-muted-foreground truncate">
            {book.author || "未知作者"}
          </p>
          <div className="flex items-center gap-2 mt-0.5">
            <Progress
              value={book.progress?.progressPercent ?? 0}
              className="h-[3px] flex-1"
            />
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {book.progress?.progressPercent ?? 0}%
            </span>
          </div>
          <p className="text-[11px] text-muted-foreground/60">{statusLabel}</p>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className="w-44">
        <ContextMenuItem onClick={() => onOpen(book.id)}>
          <BookOpen className="mr-2 h-3.5 w-3.5" />
          继续阅读
        </ContextMenuItem>
        <ContextMenuItem onClick={() => onEdit(book.id)}>
          编辑书籍信息
        </ContextMenuItem>
        <ContextMenuItem>在 Finder 中显示</ContextMenuItem>
        {onReanalyze && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => onReanalyze(book.id)}>
              重新分析主题和摘要
            </ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem
          className="text-destructive focus:text-destructive"
          onClick={() => onRemove(book.id)}
        >
          从书架移除
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

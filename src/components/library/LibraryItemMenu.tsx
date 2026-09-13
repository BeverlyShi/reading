/**
 * LibraryItemMenu — 资料库条目的 ⋯ 菜单。
 *
 * 书封面与文章行共用一套：资料空间、来源页（没有就不出）、复制书籍 ID、移除。
 */

import { useState } from 'react';
import { Copy, FileText, FolderOpen, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';

/** 复制书籍 id——写来源页 frontmatter 的 book_id 时要用（Tauri WKWebView 支持
    navigator.clipboard；兜底走临时 textarea，同 MessageBubble） */
async function copyBookId(id: string) {
  try {
    await navigator.clipboard.writeText(id);
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = id;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch {
      toast.error('复制失败，请手动记录书籍 ID');
      return;
    }
  }
  toast.success('已复制书籍 ID');
}

export function LibraryItemMenu({ book, sourceRel, onOpenSpace, onOpenSummary, onRemove, className, triggerClassName }: {
  book: Book;
  /** 该书在 wiki 里的来源页 rel；null = 还没有，菜单里不出这一项 */
  sourceRel: string | null;
  onOpenSpace: (id: string) => void;
  onOpenSummary: (rel: string) => void;
  onRemove: (book: Book) => void;
  className?: string;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className={className}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          title="更多"
          aria-label={`更多操作：${book.title}`}
          className={cn(
            'flex items-center justify-center text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
            triggerClassName,
          )}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-44 p-1.5">
          <button
            type="button"
            onClick={() => { setOpen(false); onOpenSpace(book.id); }}
            className="w-full flex items-center gap-1.5 text-left px-2 py-1.5 rounded-md text-[13px] text-foreground hover:bg-muted transition-colors"
          >
            <FolderOpen className="h-3.5 w-3.5 shrink-0" />
            资料空间
          </button>
          {sourceRel && (
            <button
              type="button"
              onClick={() => { setOpen(false); onOpenSummary(sourceRel); }}
              title="打开这本书的内容总结"
              className="w-full flex items-center gap-1.5 text-left px-2 py-1.5 rounded-md text-[13px] text-foreground hover:bg-muted transition-colors"
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              内容总结
            </button>
          )}
          <button
            type="button"
            onClick={() => { setOpen(false); void copyBookId(book.id); }}
            title="写来源页 frontmatter 的 book_id 时用"
            className="w-full flex items-center gap-1.5 text-left px-2 py-1.5 rounded-md text-[13px] text-foreground hover:bg-muted transition-colors"
          >
            <Copy className="h-3.5 w-3.5 shrink-0" />
            复制书籍 ID
          </button>
          <div className="my-1 h-px bg-border" />
          <button
            type="button"
            onClick={() => { setOpen(false); onRemove(book); }}
            className="w-full text-left px-2 py-1.5 rounded-md text-[13px] text-destructive hover:bg-destructive/10 transition-colors"
          >
            移除
          </button>
        </PopoverContent>
      </Popover>
    </div>
  );
}

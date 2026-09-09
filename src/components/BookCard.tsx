/**
 * BookCard — 书库平铺资料卡。
 *
 * 磨砂文件夹 + 标题/作者/「格式 · 添加时间」，点击进入资料空间。
 * 阅读与来源页入口保持独立；⋯ 菜单管「复制书籍 ID」与「移除」。
 */

import { useState } from 'react';
import { BookOpen, Copy, FileText, MoreHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { FolderVisual } from '@/components/library/FolderVisual';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';

const FORMAT_LABELS: Record<Book['format'], string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  article: '文章',
  transcript: '音视频',
};

/** 添加时间只到「几月几号」——书卡上不需要更精确 */
function shortDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function BookCard({ book, sourceRel, onOpen, onRead, onOpenSummary, onRemove }: {
  book: Book;
  /** 该书在 wiki 里的来源页 rel；null = 还没有，来源页入口禁用 */
  sourceRel: string | null;
  onOpen: (id: string) => void;
  onRead: (id: string) => void;
  onOpenSummary: (rel: string) => void;
  onRemove: (book: Book) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);

  // 复制书籍 id——写来源页 frontmatter 的 book_id 时要用（Tauri WKWebView 支持
  // navigator.clipboard；兜底走临时 textarea，同 MessageBubble）
  const copyId = async () => {
    setMenuOpen(false);
    try {
      await navigator.clipboard.writeText(book.id);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = book.id;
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
  };

  return (
    <div className="group relative flex min-w-0 flex-col gap-2">
      <button
        type="button"
        onClick={() => onOpen(book.id)}
        aria-label={`打开资料空间：${book.title}`}
        className="library-folder-trigger relative min-w-0 cursor-pointer rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {/* 未读红点（见迁移 v100）：点进资料空间或阅读器即消。放左上角，右上角是 ⋯ 菜单 */}
        {book.firstOpenedAt == null && (
          <span role="img" aria-label="未读" className="pointer-events-none absolute left-1.5 top-1.5 z-10 size-2.5 rounded-full bg-red-500 ring-2 ring-background" />
        )}
        <FolderVisual book={book} />
        <span className="line-clamp-2 h-10 px-0.5 text-[13px] font-semibold leading-5 break-words" title={book.title}>{book.title}</span>
      </button>

      <div className="flex flex-col gap-0.5 px-0.5">
        <p className="text-xs text-muted-foreground truncate" title={book.author || '未知作者'}>{book.author || '未知作者'}</p>
        <p className="truncate text-[11px] text-muted-foreground/70">
          {FORMAT_LABELS[book.format]} · {shortDate(book.createdAt)}
        </p>
      </div>
      <div className="mt-auto flex items-center gap-1">
        <button
          type="button"
          onClick={() => onRead(book.id)}
          className="inline-flex items-center gap-1 h-7 px-1.5 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <BookOpen className="h-3.5 w-3.5" />
          阅读
        </button>
        <button
          type="button"
          onClick={() => { if (sourceRel) onOpenSummary(sourceRel); }}
          disabled={!sourceRel}
          title={sourceRel ? '打开这本书的来源页' : '这本书还没有来源页'}
          className="inline-flex items-center gap-1 h-7 px-1.5 rounded-md text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-ring"
        >
          <FileText className="h-3.5 w-3.5" />
          来源页
        </button>
      </div>

      <div className={cn(
        'absolute top-0 right-0 transition-opacity group-focus-within:opacity-100',
        menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100',
      )}>
        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverTrigger
            title="更多"
            aria-label={`更多操作：${book.title}`}
            className="w-7 h-7 flex items-center justify-center rounded-md bg-background/85 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-44 p-1.5">
            <button
              type="button"
              onClick={copyId}
              title="写来源页 frontmatter 的 book_id 时用"
              className="w-full flex items-center gap-1.5 text-left px-2 py-1.5 rounded-md text-[13px] text-foreground hover:bg-muted transition-colors"
            >
              <Copy className="h-3.5 w-3.5 shrink-0" />
              复制书籍 ID
            </button>
            <div className="my-1 h-px bg-border" />
            <button
              type="button"
              onClick={() => { setMenuOpen(false); onRemove(book); }}
              className="w-full text-left px-2 py-1.5 rounded-md text-[13px] text-destructive hover:bg-destructive/10 transition-colors"
            >
              移除
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

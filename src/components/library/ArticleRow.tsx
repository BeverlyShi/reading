/**
 * ArticleRow — 资料库里的一篇文章 / 一段音视频转写。
 *
 * 文章没有封面可看，做成卡片只是浪费一屏，所以退回一行：图标、标题、来源与导入日期。
 * 整行可点直接进阅读器，动作悬停才出，免得一列按钮抢标题的注意力。
 */

import { AudioLines, BookOpen, FileText } from 'lucide-react';
import { LibraryItemMenu } from '@/components/library/LibraryItemMenu';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';

/** 来源域名：去掉 www. 前缀，取不到（没有 sourceUrl / 不是合法 URL）就不显示这一段 */
export function sourceHost(url?: string): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** 导入日期用 YYYY-MM-DD——文章按天扫，比「几月几号」好对齐 */
export function importDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function ArticleRow({ book, sourceRel, onOpen, onRead, onOpenSummary, onRemove }: {
  book: Book;
  /** 该书在 wiki 里的来源页 rel；null = 还没有 */
  sourceRel: string | null;
  onOpen: (id: string) => void;
  onRead: (id: string) => void;
  onOpenSummary: (rel: string) => void;
  onRemove: (book: Book) => void;
}) {
  const Icon = book.format === 'transcript' ? AudioLines : FileText;
  const host = sourceHost(book.sourceUrl);

  return (
    // 整行可点，但右侧还有按钮与菜单——按钮不能套在 button 里，所以外层是 div，
    // 主点击区是它里面那个撑满的 button。
    <div className="group/row flex items-center transition-colors hover:bg-muted/60">
      <button
        type="button"
        onClick={() => onRead(book.id)}
        aria-label={`阅读：${book.title}`}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium" title={book.title}>{book.title}</span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {host ? `${host} · ${importDate(book.createdAt)}` : importDate(book.createdAt)}
          </span>
        </span>
      </button>

      <div className="flex shrink-0 items-center gap-1 pr-3">
        {/* 未读（见迁移 v100）：一颗钴蓝点；点进阅读器即消 */}
        {book.firstOpenedAt == null && (
          <span role="img" aria-label="未读" className="mr-1 size-1.5 rounded-full bg-primary" />
        )}
        <button
          type="button"
          onClick={() => onRead(book.id)}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
            'group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100',
          )}
        >
          <BookOpen className="h-3.5 w-3.5" />
          阅读
        </button>
        <LibraryItemMenu
          book={book}
          sourceRel={sourceRel}
          onOpenSpace={onOpen}
          onOpenSummary={onOpenSummary}
          onRemove={onRemove}
          className="opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[data-state=open]]:opacity-100 [@media(hover:none)]:opacity-100"
          triggerClassName="size-7 rounded-md"
        />
      </div>
    </div>
  );
}

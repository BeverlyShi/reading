/**
 * BookScopeRow — 「本主题的书」单行（封面 + 书名 + 进度 + 阅读 + 靶心）
 *
 * 供 TopicNavigator 合并下拉的「本主题的书」段复用。
 * 阅读（openReader）与聚焦（toggleFocus）两个独立按钮，互不触发对方。
 */

import { Eye, Target } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getPlaceholderColor } from '@/lib/cover';
import type { NavBook } from './TopicNavigator';

export function BookCover({ book, className }: { book: NavBook; className?: string }) {
  return book.coverData ? (
    <img src={book.coverData} alt="" className={cn('rounded object-cover shrink-0', className)} />
  ) : (
    <span
      className={cn('rounded shrink-0 flex items-end justify-center pb-0.5 text-white font-bold', className)}
      style={{ backgroundColor: getPlaceholderColor(book.title) }}
    >
      <span className="text-[10px] leading-none">{book.title?.[0] ?? '·'}</span>
    </span>
  );
}

export function BookScopeRow({
  book,
  isFocused,
  onOpenReader,
  onToggleFocus,
}: {
  book: NavBook;
  isFocused: boolean;
  onOpenReader: () => void;
  onToggleFocus: () => void;
}) {
  const progressText = book.progressPercent > 0 ? `${Math.round(book.progressPercent)}%` : '未开始';

  return (
    <div
      className={cn(
        'flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors',
        isFocused ? 'bg-primary/10' : 'hover:bg-muted',
      )}
    >
      <BookCover book={book} className="h-[30px] w-5 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className={cn('truncate text-xs', isFocused ? 'text-primary font-semibold' : 'text-foreground font-medium')}>
          {book.title}
        </div>
        <div className="text-[11px] text-muted-foreground mt-0.5">{progressText}</div>
      </div>
      <button
        type="button"
        onClick={onOpenReader}
        title="打开阅读"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-background text-muted-foreground hover:text-foreground"
      >
        <Eye className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={onToggleFocus}
        title={isFocused ? '取消聚焦' : '聚焦这本书'}
        className={cn(
          'flex h-7 w-7 shrink-0 items-center justify-center rounded-md transition-colors',
          isFocused
            ? 'bg-primary text-primary-foreground'
            : 'text-muted-foreground hover:bg-background hover:text-foreground',
        )}
      >
        <Target className="h-4 w-4" />
      </button>
    </div>
  );
}

/**
 * BookCover — 资料库里的一本书。
 *
 * 3D 立体书：有封面就铺封面，没有就按 id 稳定挑一档渐变、正面印书名与作者。
 * 封面下不再重复书名——一排书摆在一起，看的就是封面本身。
 * 点封面直接进阅读器，其余动作收进右上角的 ⋯ 菜单。
 */

import { useState } from 'react';
import { Book as BookVisual, BookDescription, BookTitle, BOOK_COLOR_MAP, type BookColor } from '@/components/ui/book';
import { LibraryItemMenu } from '@/components/library/LibraryItemMenu';
import type { Book } from '@/types/book';

const FORMAT_LABELS: Record<Book['format'], string> = {
  epub: 'EPUB',
  pdf: 'PDF',
  article: '文章',
  transcript: '音视频',
};

const BOOK_COLORS = Object.keys(BOOK_COLOR_MAP) as BookColor[];

/** 按 id 稳定取色——同一本每次都是同一档，一排书之间不撞色（同 getPlaceholderColor 的手法） */
export function bookColorFromId(id: string): BookColor {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash << 5) - hash + id.charCodeAt(i);
    hash = hash & hash;
  }
  return BOOK_COLORS[Math.abs(hash) % BOOK_COLORS.length];
}

export function BookCover({ book, sourceRel, onOpen, onRead, onOpenSummary, onRemove }: {
  book: Book;
  /** 该书在 wiki 里的来源页 rel；null = 还没有 */
  sourceRel: string | null;
  onOpen: (id: string) => void;
  onRead: (id: string) => void;
  onOpenSummary: (rel: string) => void;
  onRemove: (book: Book) => void;
}) {
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const cover = book.coverData && book.coverData !== failedCover ? book.coverData : undefined;
  const meta = [book.author, FORMAT_LABELS[book.format]].filter(Boolean).join(' · ');

  return (
    <div className="group/card relative w-min">
      <button
        type="button"
        onClick={() => onRead(book.id)}
        aria-label={`阅读：${book.title}`}
        className="block cursor-pointer rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {/* 封面图坏掉（asset:// 失效等）就退回渐变书名，换了新封面还能再试 */}
        <BookVisual size="md" color={bookColorFromId(book.id)} cover={cover} onCoverError={() => setFailedCover(cover ?? null)}>
          <BookTitle className="line-clamp-3 text-lg leading-snug">{book.title || '未命名资料'}</BookTitle>
          {meta && <BookDescription>{meta}</BookDescription>}
        </BookVisual>
      </button>

      {/* 未读（见迁移 v100）：左上角一颗钴蓝点；点进阅读器即消 */}
      {book.firstOpenedAt == null && (
        <span
          role="img"
          aria-label="未读"
          className="absolute top-2 left-2 z-20 size-2 rounded-full bg-primary ring-2 ring-background"
        />
      )}

      <LibraryItemMenu
        book={book}
        sourceRel={sourceRel}
        onOpenSpace={onOpen}
        onOpenSummary={onOpenSummary}
        onRemove={onRemove}
        className="absolute top-2 right-2 z-20 opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100 has-[[data-state=open]]:opacity-100 [@media(hover:none)]:opacity-100"
        triggerClassName="size-7 rounded-full bg-background/85 shadow-sm"
      />
    </div>
  );
}

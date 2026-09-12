/**
 * LibraryBook — 资料库里的一本「书」。
 *
 * 书、文章、音视频转写共用这一种形态：都是带书脊与厚度的 3D 立体书，不再按格式分平卡片。
 * 有封面就铺封面（书与 PDF 不叠字，文章与音视频在底部压一条渐变写标题），没有封面就是一本
 * 浅灰纸色的书，正面印深色的标题与来源域名。音视频右下角多一枚播放角标。
 * 点封面直接进阅读器，其余动作收进右上角的 ⋯ 菜单。
 */

import { useState } from 'react';
import { Play } from 'lucide-react';
import { Book as BookVisual, BookDescription, BookTitle } from '@/components/ui/book';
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

/** 实体书（EPUB/PDF）的封面自带书名，铺上去就不再叠字；文章与音视频的封面是配图，得压标题 */
function isVolume(book: Book): boolean {
  return book.format === 'epub' || book.format === 'pdf';
}

export function LibraryBook({ book, sourceRel, onOpen, onRead, onOpenSummary, onRemove }: {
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
  const title = book.title || '未命名资料';
  const host = sourceHost(book.sourceUrl);
  const isTranscript = book.format === 'transcript';

  return (
    <div className="group/card relative w-min">
      <button
        type="button"
        onClick={() => onRead(book.id)}
        aria-label={`阅读：${title}`}
        className="block cursor-pointer rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {/* 封面图坏掉（asset:// 失效等）就退回纸色的书名封面，换了新封面还能再试 */}
        <BookVisual
          size="xs"
          radius="sm"
          color="paper"
          cover={cover}
          onCoverError={() => setFailedCover(cover ?? null)}
          overlay={(
            <>
              {/* 文章与音视频的封面只是配图，底部压一条渐变把标题写回去 */}
              {cover && !isVolume(book) && (
                <>
                  <div className="absolute inset-x-0 bottom-0 h-1/2 bg-linear-to-t from-black/70 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 p-2">
                    <span className="line-clamp-2 text-xs leading-snug font-semibold text-balance text-white select-none">{title}</span>
                  </div>
                </>
              )}
              {/* 音视频转写：右下角一枚播放角标，一眼跟纯文章分开 */}
              {isTranscript && (
                <span
                  role="img"
                  aria-label="音视频"
                  className="absolute right-2 bottom-2 flex size-6 items-center justify-center rounded-full bg-black/60 backdrop-blur-sm"
                >
                  <Play className="size-3 fill-white text-white" />
                </span>
              )}
            </>
          )}
        >
          {/* 角标压在右下角，无封面时给文字留出让位的右内边距 */}
          <BookTitle className={cn('mt-2 line-clamp-4 text-sm leading-snug text-neutral-900', isTranscript && 'pr-7')}>{title}</BookTitle>
          {host && <BookDescription className={cn('truncate text-[11px]/relaxed text-neutral-500', isTranscript && 'pr-7')}>{host}</BookDescription>}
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
        triggerClassName="size-6 rounded-full bg-background/85 shadow-sm"
      />
    </div>
  );
}

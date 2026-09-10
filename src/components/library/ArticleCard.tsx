/**
 * ArticleCard — 资料库里的一篇文章 / 一段音视频转写。
 *
 * 和书同尺寸，混在同一排里摆：书有书脊是厚的，文章是平的一张卡，靠厚薄区分。
 * 有封面就铺封面、底部压渐变写标题；没有就是一张黑卡，白字标题加一行来源域名。
 * 悬停跟着鼠标倾斜（CardContainer），标题与播放图标浮起一点，倾斜时才有层次。
 */

import { useState } from 'react';
import { Play } from 'lucide-react';
import { CardBody, CardContainer, CardItem } from '@/components/ui/card-3d';
import { BOOK_SIZE_MAP } from '@/components/ui/book';
import { LibraryItemMenu } from '@/components/library/LibraryItemMenu';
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

export function ArticleCard({ book, sourceRel, onOpen, onRead, onOpenSummary, onRemove }: {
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
  const host = sourceHost(book.sourceUrl);
  const title = book.title || '未命名资料';

  return (
    <div className="group/card relative w-min [--shadowColor:#bbb]">
      <button
        type="button"
        onClick={() => onRead(book.id)}
        aria-label={`阅读：${title}`}
        className="block cursor-pointer rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <CardContainer containerClassName="p-0">
          <CardBody
            style={{ width: BOOK_SIZE_MAP.md.width, boxShadow: '5px 5px 20px var(--shadowColor)' }}
            className="relative aspect-3/4 overflow-hidden rounded-md bg-zinc-900 text-white"
          >
            {cover ? (
              <>
                {/* 封面图不浮起——加了 translateZ 倾斜时会露出卡片边 */}
                <img
                  src={cover}
                  alt=""
                  draggable={false}
                  className="size-full object-cover"
                  onError={() => setFailedCover(cover)}
                />
                <div className="absolute inset-x-0 bottom-0 h-1/2 bg-linear-to-t from-black/90 to-transparent" />
                <CardItem translateZ={30} className="absolute inset-x-0 bottom-0 w-full p-4">
                  <span className="line-clamp-2 text-sm leading-snug font-semibold text-balance select-none">{title}</span>
                </CardItem>
              </>
            ) : (
              <CardItem translateZ={20} className="absolute inset-0 flex w-full flex-col justify-end p-6">
                <span className="line-clamp-4 text-lg leading-snug font-bold text-balance select-none">{title}</span>
                {host && <span className="mt-1 block truncate text-xs text-white/55 select-none">{host}</span>}
              </CardItem>
            )}

            {/* 音视频转写：右下角一枚播放角标，一眼跟纯文章分开 */}
            {book.format === 'transcript' && (
              <CardItem translateZ={40} className="absolute right-3 bottom-3">
                <span
                  role="img"
                  aria-label="音视频"
                  className="flex size-8 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm"
                >
                  <Play className="size-3.5 fill-white text-white" />
                </span>
              </CardItem>
            )}
          </CardBody>
        </CardContainer>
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

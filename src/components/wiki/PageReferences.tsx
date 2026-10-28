/**
 * PageReferences — 总结页正文下面的「引用」块：这篇引用到的每份原文一行，点了开那份原文的标签。
 *
 * 引用的口径与索引一致（extractLinks：`[[book:…]]` 角标、引原文的引用块、嵌进来的照片模块），
 * 但按正文的当前文字现算，编辑中加删照片模块立刻跟上。照片集写「「名」里的 N 张照片」（N = 本页各照片模块里
 * 用到的不同照片数），其他原文写「《名》」。资料库里已经没有的原文不列；一条都没有整块不出。
 */

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { findPhotoFences, parsePhotoFence } from '@reading/core/wikiPhotoFence';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { extractLinks } from '@/services/wiki/links';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { useBookStore } from '@/stores/bookStore';
import type { Book } from '@/types/book';
import { FormatTile } from '@/components/topics/topicVisuals';
import type { OpenBook } from './peekContext';

/** 正文里各照片模块用到的照片：照片集 id → 不同照片 id */
export function photosByAlbum(markdown: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const fence of findPhotoFences(markdown)) {
    const attrs = parsePhotoFence(fence.raw);
    if (!attrs) continue;
    const set = out.get(attrs.album) ?? new Set<string>();
    for (const id of attrs.photos) set.add(id);
    out.set(attrs.album, set);
  }
  return out;
}

export function PageReferences({ page, markdown, onOpenBook }: {
  page: WikiPage | undefined;
  /** 本页正文（不含页头）：编辑中就是编辑器里的当前文字 */
  markdown: string;
  onOpenBook?: OpenBook;
}) {
  const { t } = useTranslation('editor');
  const books = useBookStore(s => s.books);
  const isOutput = page?.type === 'output';

  const rows = useMemo(() => {
    if (!isOutput) return [];
    const ids = referencedBookIds(markdown ? extractLinks(markdown) : page?.linkNames ?? []);
    const photos = photosByAlbum(markdown);
    const byId = new Map(books.map(b => [b.id, b]));
    return ids
      .map(id => byId.get(id))
      .filter((book): book is Book => book !== undefined)
      .map(book => {
        const count = photos.get(book.id)?.size ?? 0;
        return {
          book,
          label: book.format === 'photos' && count > 0
            ? t('references.albumPhotos', { title: book.title, count })
            : t('references.book', { title: book.title }),
        };
      });
  }, [isOutput, markdown, page?.linkNames, books, t]);

  if (rows.length === 0) return null;
  return (
    <section data-page-references="" aria-label={t('references.title')} className="mt-8 border-t border-border pt-3">
      <div className="text-[11px] text-muted-foreground">{t('references.title')}</div>
      <div className="mt-1.5 flex flex-col items-start gap-0.5">
        {rows.map(({ book, label }) => (
          <button
            key={book.id}
            type="button"
            onClick={() => onOpenBook?.(book.id)}
            className="-mx-1.5 inline-flex h-7 max-w-full items-center gap-2 rounded-md px-1.5 text-xs text-foreground hover:bg-muted"
          >
            <FormatTile format={book.format} />
            <span className="min-w-0 truncate">{label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

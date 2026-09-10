/**
 * LibraryPage — 资料库 tab。
 *
 * 资料库按单份原始资料平铺展示。学习主题与资料库旧的 SQLite topic 分组相互独立，
 * 因此这里不读取、不创建也不修改旧 topic 分组；主题内资料关联由主题工作台负责。
 * 本页只保留资料浏览、排序、导入和条目上的既有动作。展示分两段：书（EPUB/PDF）用 3D
 * 立体封面一排排摆，文章与音视频转写没有封面可看，退回紧凑列表行。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpDown, BookPlus } from 'lucide-react';
import { toast } from 'sonner';
import { ArticleRow } from '@/components/library/ArticleRow';
import { BookCover } from '@/components/library/BookCover';
import { ConfirmDeleteDialog } from '@/components/ConfirmDeleteDialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';

type SortOption = 'newest' | 'oldest';

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'newest', label: '最新添加' },
  { value: 'oldest', label: '最早添加' },
];

/** 书 = 有实体封面的那两种格式；其余（文章 / 音视频转写）走列表行 */
export function isVolume(book: Book): boolean {
  return book.format === 'epub' || book.format === 'pdf';
}

export function sortBooksByCreatedAt(books: Book[], order: SortOption): Book[] {
  return [...books].sort((a, b) => {
    const delta = a.createdAt - b.createdAt;
    return order === 'newest' ? -delta : delta;
  });
}

export function LibraryPage({ onOpenBookSpace, onOpenBook, onOpenWikiPage, onImport }: {
  onOpenBookSpace: (bookId: string) => void;
  onOpenBook: (bookId: string) => void;
  onOpenWikiPage: (rel: string) => void;
  onImport: () => void;
}) {
  const books = useBookStore(s => s.books);
  const loadBooks = useBookStore(s => s.loadBooks);
  const removeBook = useBookStore(s => s.removeBook);
  const loadWikiRoot = useWikiStore(s => s.loadRoot);
  // 书 → 来源页：全库索引里的 bookIdToSource，wiki 根变化 / 窗口聚焦时跟着重建。
  const { index: wikiIndex } = useWikiIndex();
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [sortOpen, setSortOpen] = useState(false);
  const [pendingBook, setPendingBook] = useState<Book | null>(null);

  useEffect(() => { void loadBooks(); }, [loadBooks]);
  useEffect(() => { void loadWikiRoot(); }, [loadWikiRoot]);

  const shelfBooks = useMemo(() => sortBooksByCreatedAt(books, sortBy), [books, sortBy]);
  const shelfVolumes = useMemo(() => shelfBooks.filter(isVolume), [shelfBooks]);
  const shelfArticles = useMemo(() => shelfBooks.filter(b => !isVolume(b)), [shelfBooks]);

  const doRemoveBook = useCallback(async (book: Book) => {
    try {
      await removeBook(book.id);
      toast.success(`已移除《${book.title}》`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '移除失败，请重试');
    }
  }, [removeBook]);

  const topBarSlot = useAppTopBarStore(s => s.actionsSlot);

  return (
    <div className="flex flex-col h-full bg-background">
      {topBarSlot && createPortal(
        <div className="flex items-center gap-2">
          <Popover open={sortOpen} onOpenChange={setSortOpen}>
            <PopoverTrigger className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors">
              <ArrowUpDown className="h-3.5 w-3.5" />
              {SORT_OPTIONS.find(o => o.value === sortBy)?.label}
            </PopoverTrigger>
            <PopoverContent align="end" className="w-36 p-1.5">
              {SORT_OPTIONS.map(opt => (
                <button
                  key={opt.value}
                  onClick={() => { setSortBy(opt.value); setSortOpen(false); }}
                  className={cn(
                    'w-full text-left px-2 py-1.5 rounded-md text-[13px] transition-colors',
                    sortBy === opt.value
                      ? 'bg-primary/10 text-primary font-semibold'
                      : 'text-foreground hover:bg-muted',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </PopoverContent>
          </Popover>
          <button
            onClick={onImport}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 transition-colors"
          >
            <BookPlus className="h-3.5 w-3.5" />
            导入
          </button>
        </div>,
        topBarSlot,
      )}

      <div className="flex-1 min-h-0 overflow-y-auto px-6 pt-4 pb-10">
        {shelfBooks.length === 0 ? (
          <div className="max-w-[420px] rounded-2xl border border-dashed border-border p-6 flex flex-col items-start gap-2">
            <div className="text-sm font-semibold">还没有资料</div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">导入一本书、文章或音视频，开始你的阅读。</p>
            <button
              onClick={onImport}
              className="mt-2 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 transition-colors"
            >
              <BookPlus className="h-3.5 w-3.5" />
              导入资料
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-8">
            {shelfVolumes.length > 0 && (
              <section>
                <h2 className="mb-4 text-[13px] font-semibold text-muted-foreground">书</h2>
                <div className="flex flex-wrap gap-6">
                  {shelfVolumes.map(book => (
                    <BookCover
                      key={book.id}
                      book={book}
                      sourceRel={wikiIndex.bookIdToSource.get(book.id) ?? null}
                      onOpen={onOpenBookSpace}
                      onRead={onOpenBook}
                      onOpenSummary={onOpenWikiPage}
                      onRemove={setPendingBook}
                    />
                  ))}
                </div>
              </section>
            )}
            {shelfArticles.length > 0 && (
              <section>
                <h2 className="mb-2 text-[13px] font-semibold text-muted-foreground">文章</h2>
                <div className="divide-y divide-border">
                  {shelfArticles.map(book => (
                    <ArticleRow
                      key={book.id}
                      book={book}
                      sourceRel={wikiIndex.bookIdToSource.get(book.id) ?? null}
                      onOpen={onOpenBookSpace}
                      onRead={onOpenBook}
                      onOpenSummary={onOpenWikiPage}
                      onRemove={setPendingBook}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>

      <ConfirmDeleteDialog
        open={pendingBook !== null}
        title={`移除《${pendingBook?.title ?? ''}》？`}
        description="该书的摘录与划线将一并删除，此操作不可恢复。"
        onOpenChange={open => { if (!open) setPendingBook(null); }}
        onConfirm={() => {
          if (pendingBook) void doRemoveBook(pendingBook);
          setPendingBook(null);
        }}
      />
    </div>
  );
}

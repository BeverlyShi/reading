/**
 * LibraryPage — 资料库 tab。
 *
 * 内容区分两档，顶上一个胶囊分段控件切：前面「书架」是自己收下来的资料，后面「订阅」是
 * 关注源的流水（原收件箱那一屏整块搬进来，见 InboxPage）。两档共用同一行工具栏，
 * 右侧那两个按钮跟着档位换——书架是「排序 / 导入」，订阅是「刷新 / 添加来源」。
 *
 * 书架按单份原始资料平铺展示。学习主题与资料库旧的 SQLite topic 分组相互独立，
 * 因此这里不读取、不创建也不修改旧 topic 分组；主题内资料关联由主题工作台负责。
 * 本页只保留资料浏览、排序、导入和条目上的既有动作。所有资料按当前排序混在一排排里摆，
 * 不分格式一律是 3D 立体书，一行固定五本。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpDown, BookPlus, Plus, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { LibraryBook } from '@/components/library/LibraryBook';
import { LibrarySectionSwitch } from '@/components/library/LibrarySectionSwitch';
import { ConfirmDeleteDialog } from '@/components/ConfirmDeleteDialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { InboxPage } from '@/pages/InboxPage';
import { AddSourceDialog } from '@/pages/InboxPage/AddSourceDialog';
import { useBookStore } from '@/stores/bookStore';
import { useLibrarySectionStore, type LibrarySection } from '@/stores/librarySectionStore';
import { unseenFeedIds, useInboxStore } from '@/stores/inboxStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { cn } from '@/lib/utils';
import type { Book } from '@/types/book';

type SortOption = 'newest' | 'oldest';

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'newest', label: '最新添加' },
  { value: 'oldest', label: '最早添加' },
];

export function sortBooksByCreatedAt(books: Book[], order: SortOption): Book[] {
  return [...books].sort((a, b) => {
    const delta = a.createdAt - b.createdAt;
    return order === 'newest' ? -delta : delta;
  });
}

export function LibraryPage({
  onOpenBookSpace, onOpenBook, onOpenWikiPage, onImport,
  inboxView = 'list', inboxItemId, onOpenFeedItem, onOpenFeedManager, onOpenInbox, onOpenSavedFeedBook,
}: {
  onOpenBookSpace: (bookId: string) => void;
  onOpenBook: (bookId: string) => void;
  onOpenWikiPage: (rel: string) => void;
  onImport: () => void;
  /** 订阅档当前是哪种视图：list = 条目列表，manager = 订阅源管理，item = 条目正文。 */
  inboxView?: 'list' | 'manager' | 'item';
  /** inboxView='item' 时要读的那一条。 */
  inboxItemId?: string;
  onOpenFeedItem: (itemId: string) => void;
  onOpenFeedManager: () => void;
  /** 回订阅档的列表那一层；给了 feedId 顺带把左栏切到那个源。 */
  onOpenInbox: (feedId?: string | null) => void;
  onOpenSavedFeedBook: (bookId: string) => void;
}) {
  const books = useBookStore(s => s.books);
  const loadBooks = useBookStore(s => s.loadBooks);
  const removeBook = useBookStore(s => s.removeBook);
  const loadWikiRoot = useWikiStore(s => s.loadRoot);
  // 书 → 来源页：全库索引里的 bookIdToSource，wiki 根变化 / 窗口聚焦时跟着重建。
  const { index: wikiIndex } = useWikiIndex();
  const storedSection = useLibrarySectionStore(s => s.section);
  const setSection = useLibrarySectionStore(s => s.setSection);
  const feedItems = useInboxStore(s => s.items);
  const inboxLoading = useInboxStore(s => s.loading);
  const refreshNow = useInboxStore(s => s.refreshNow);
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [sortOpen, setSortOpen] = useState(false);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [pendingBook, setPendingBook] = useState<Book | null>(null);

  // 条目正文与订阅源管理是订阅档的下一级，停在那儿时档位不由存下来的偏好说了算。
  const section: LibrarySection = inboxView === 'list' ? storedSection : 'subscriptions';
  // 「订阅」那颗红点与左栏每行那颗同一口径：还有没看过的条目就亮（不掐时间）。
  const hasUnseenItems = useMemo(() => unseenFeedIds(feedItems).size > 0, [feedItems]);

  useEffect(() => { void loadBooks(); }, [loadBooks]);
  useEffect(() => { void loadWikiRoot(); }, [loadWikiRoot]);

  const shelfBooks = useMemo(() => sortBooksByCreatedAt(books, sortBy), [books, sortBy]);

  const selectSection = useCallback((next: LibrarySection) => {
    // 先从条目正文 / 订阅源管理回到资料库那一层，再落档位——回列表那一步会把档位拨回订阅。
    if (inboxView !== 'list') onOpenInbox();
    setSection(next);
  }, [inboxView, onOpenInbox, setSection]);

  const doRemoveBook = useCallback(async (book: Book) => {
    try {
      await removeBook(book.id);
      toast.success(`已移除《${book.title}》`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '移除失败，请重试');
    }
  }, [removeBook]);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 分段控件与右侧动作同一行，压在内容之上不吸顶 */}
      <div className="flex shrink-0 items-center justify-between gap-4 px-6 pt-5">
        <LibrarySectionSwitch section={section} hasUnseen={hasUnseenItems} onSelect={selectSection} />
        {section === 'shelf' ? (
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
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              onClick={() => void refreshNow()}
              disabled={inboxLoading}
              className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors disabled:opacity-60"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', inboxLoading && 'animate-spin')} />
              刷新
            </button>
            <button
              onClick={() => setAddSourceOpen(true)}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 transition-colors"
            >
              <Plus className="h-3.5 w-3.5" />
              添加来源
            </button>
          </div>
        )}
      </div>

      {/* 两档一直挂着，切档只换可见性（见 App.css 的 .library-section-pane）：
          来回切不闪空白，订阅那档也不会重新拉一遍数据 */}
      <div className="relative min-h-0 flex-1">
        <div
          data-section="shelf"
          aria-hidden={section !== 'shelf'}
          inert={section !== 'shelf'}
          className="library-section-pane absolute inset-0 overflow-y-auto px-6 pt-6 pb-10"
        >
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
            // 一行固定五本：窗口变宽只是间距变大，书不跟着变多也不换行错位
            <div className="grid grid-cols-5 gap-y-8">
              {shelfBooks.map(book => (
                <div key={book.id} className="flex justify-center">
                  <LibraryBook
                    book={book}
                    sourceRel={wikiIndex.bookIdToSource.get(book.id) ?? null}
                    onOpen={onOpenBookSpace}
                    onRead={onOpenBook}
                    onOpenSummary={onOpenWikiPage}
                    onRemove={setPendingBook}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        {/* 订阅档整块交给收件箱那一屏：左栏订阅源常驻，只换右栏（列表 / 管理 / 正文）。
            双栏直接从工具行下面开始，不隔线也不留空带，两栏各自的标题自己留间距 */}
        <div
          data-section="subscriptions"
          aria-hidden={section !== 'subscriptions'}
          inert={section !== 'subscriptions'}
          className="library-section-pane absolute inset-0 flex"
        >
          <InboxPage
            view={inboxView}
            itemId={inboxItemId}
            onOpenItem={onOpenFeedItem}
            onOpenManager={onOpenFeedManager}
            onOpenInbox={onOpenInbox}
            onOpenBook={onOpenBook}
            onOpenSavedBook={onOpenSavedFeedBook}
          />
        </div>
      </div>

      <AddSourceDialog open={addSourceOpen} onOpenChange={setAddSourceOpen} />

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

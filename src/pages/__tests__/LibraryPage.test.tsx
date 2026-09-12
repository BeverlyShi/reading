import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { useLibrarySectionStore } from '@/stores/librarySectionStore';
import { LibraryPage, sortBooksByCreatedAt } from '../LibraryPage';

const state = vi.hoisted(() => ({
  books: [] as Book[],
  loadBooks: vi.fn(async () => {}),
  removeBook: vi.fn(async () => {}),
  loadWikiRoot: vi.fn(async () => {}),
  openBook: vi.fn(),
  openSpace: vi.fn(),
  openSummary: vi.fn(),
  importBooks: vi.fn(),
  openFeedItem: vi.fn(),
  openFeedManager: vi.fn(),
  openInbox: vi.fn(),
  openSavedFeedBook: vi.fn(),
  refreshNow: vi.fn(async () => {}),
  feedItems: [] as Array<{ feedId: string; status: string }>,
}));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: unknown) => unknown) => selector({
    books: state.books,
    loadBooks: state.loadBooks,
    removeBook: state.removeBook,
  }),
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (selector: (value: unknown) => unknown) => selector({ loadRoot: state.loadWikiRoot }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: { bookIdToSource: new Map([['old-topic', 'sources/old-topic.md']]) } }),
}));
// 订阅档整块是收件箱那一屏，这里只验「切过去挂上了」，内部行为归收件箱自己的用例
vi.mock('@/pages/InboxPage', () => ({
  InboxPage: ({ view }: { view?: string }) => <div>订阅内容 {view}</div>,
}));
vi.mock('@/pages/InboxPage/AddSourceDialog', () => ({
  AddSourceDialog: ({ open }: { open: boolean }) => open ? <div role="dialog">添加来源弹窗</div> : null,
}));
vi.mock('@/stores/inboxStore', () => ({
  useInboxStore: (selector: (value: unknown) => unknown) => selector({
    items: state.feedItems,
    loading: false,
    refreshNow: state.refreshNow,
  }),
  unseenFeedIds: (items: Array<{ feedId: string; status: string }>) =>
    new Set(items.filter(item => item.status === 'unseen').map(item => item.feedId)),
}));
vi.mock('@/components/ConfirmDeleteDialog', () => ({
  ConfirmDeleteDialog: ({ open, title, onConfirm, onOpenChange }: {
    open: boolean;
    title: string;
    onConfirm: () => void;
    onOpenChange: (open: boolean) => void;
  }) => open ? (
    <div role="dialog">
      <div>{title}</div>
      <button onClick={onConfirm}>确认移除</button>
      <button onClick={() => onOpenChange(false)}>取消</button>
    </div>
  ) : null,
}));
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => <button>{children}</button>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
type ItemProps = {
  book: Book;
  sourceRel: string | null;
  onOpen: (id: string) => void;
  onRead: (id: string) => void;
  onOpenSummary: (rel: string) => void;
  onRemove: (book: Book) => void;
};

/** 所有条目共用这一副骨架，页面只负责排序与接线 */
vi.mock('@/components/library/LibraryBook', () => ({
  LibraryBook: ({ book, sourceRel, onOpen, onRead, onOpenSummary, onRemove }: ItemProps) => (
    <article data-testid={`book-card-${book.id}`}>
      <button onClick={() => onOpen(book.id)}>{book.title}</button>
      <button onClick={() => onRead(book.id)}>阅读</button>
      <button disabled={!sourceRel} onClick={() => sourceRel && onOpenSummary(sourceRel)}>看摘要</button>
      <button onClick={() => onRemove(book)}>移除</button>
    </article>
  ),
}));

function book(id: string, title: string, createdAt: number, topicId?: string | null): Book {
  return {
    id, filePath: `/${id}.epub`, title, author: '作者', language: 'zh', format: 'epub', createdAt, topicId,
  };
}

function article(id: string, title: string, createdAt: number): Book {
  return {
    id, filePath: `/${id}.html`, title, author: '', language: 'zh', format: 'article', createdAt,
  };
}

/** 订阅档的接线由 App 传进来；书架用例只关心前四个回调，其余给桩件 */
function renderPage() {
  return render(
    <LibraryPage
      onOpenBookSpace={state.openSpace}
      onOpenBook={state.openBook}
      onOpenWikiPage={state.openSummary}
      onImport={state.importBooks}
      onOpenFeedItem={state.openFeedItem}
      onOpenFeedManager={state.openFeedManager}
      onOpenInbox={state.openInbox}
      onOpenSavedFeedBook={state.openSavedFeedBook}
    />,
  );
}

beforeEach(() => {
  state.books = [book('old-topic', '旧主题资料', 100, 'legacy-topic'), book('inbox', '未归类资料', 200, null)];
  state.feedItems = [];
  useLibrarySectionStore.setState({ section: 'shelf' });
  vi.clearAllMocks();
});

describe('LibraryPage', () => {
  it('书与文章都渲染成同一种立体书，混在一个区域里不分段', () => {
    state.books = [book('epub-1', '一本书', 100), article('art-1', '一篇文章', 200)];
    renderPage();

    expect(screen.getByTestId('book-card-epub-1')).toBeInTheDocument();
    expect(screen.getByTestId('book-card-art-1')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '书' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '文章' })).not.toBeInTheDocument();
  });

  it('书与文章按同一个排序混排，不因类型分先后', () => {
    state.books = [book('epub-1', '一本书', 100), article('art-1', '一篇文章', 200), book('epub-2', '另一本书', 300)];
    renderPage();

    const items = [...document.querySelectorAll('[data-testid]')].map(el => el.getAttribute('data-testid'));
    expect(items).toEqual(['book-card-epub-2', 'book-card-art-1', 'book-card-epub-1']);
  });

  it('一行固定五本：容器是五列网格，不靠换行排', () => {
    state.books = [book('epub-1', '一本书', 100), article('art-1', '一篇文章', 200)];
    const { container } = renderPage();

    const grid = container.querySelector('.grid-cols-5');
    expect(grid).not.toBeNull();
    expect(grid).toHaveClass('grid');
    expect(grid!.querySelectorAll('[data-testid^="book-card-"]')).toHaveLength(2);
    expect(container.querySelector('.flex-wrap')).toBeNull();
  });

  it('平铺显示有旧 topicId 与无 topicId 的资料，并按最新添加排序', () => {
    renderPage();

    expect(screen.getByTestId('book-card-old-topic')).toBeInTheDocument();
    expect(screen.getByTestId('book-card-inbox')).toBeInTheDocument();
    const cards = [...document.querySelectorAll('[data-testid^="book-card-"]')];
    expect(cards.map(card => card.getAttribute('data-testid'))).toEqual(['book-card-inbox', 'book-card-old-topic']);
  });

  it('排序与导入留在页面里，排在书网格之前', () => {
    state.books = [book('epub-1', '一本书', 100)];
    const { container } = renderPage();

    // 弹层桩件把选项一并渲染出来，取第一个（触发钮）比位置
    const sort = screen.getAllByRole('button', { name: '最新添加' })[0];
    const importBtn = screen.getByRole('button', { name: '导入' });
    const grid = container.querySelector('.grid-cols-5')!;
    expect(sort.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(importBtn.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(importBtn);
    expect(state.importBooks).toHaveBeenCalledOnce();
  });

  // 切档的入口搬到左侧栏了（见 AppSidebar），页面这边只跟着档位换标题与可见的那一档
  it('切到订阅档只换可见的那一档，书网格留在 DOM 里被藏起来，工具行标题跟着换', () => {
    state.feedItems = [{ feedId: 'feed-1', status: 'unseen' }];
    const { container } = renderPage();
    const shelfPane = container.querySelector('[data-section="shelf"]')!;
    const subsPane = container.querySelector('[data-section="subscriptions"]')!;

    expect(screen.getByText('书架')).toBeInTheDocument();
    expect(shelfPane).toHaveAttribute('aria-hidden', 'false');
    expect(subsPane).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText(/订阅内容/)).toBeInTheDocument();

    act(() => useLibrarySectionStore.getState().setSection('subscriptions'));

    expect(screen.getByText('订阅')).toBeInTheDocument();
    expect(screen.queryByText('书架')).not.toBeInTheDocument();

    // 两档同时挂着：书网格不销毁重建，只是藏起来（不可见、不抢焦点）
    expect(container.querySelector('.grid-cols-5')).not.toBeNull();
    expect(shelfPane).toHaveAttribute('aria-hidden', 'true');
    expect(shelfPane).toHaveAttribute('inert');
    expect(subsPane).toHaveAttribute('aria-hidden', 'false');
    expect(subsPane).not.toHaveAttribute('inert');
    // 右侧那两个动作还是跟着档位换
    expect(screen.queryByRole('button', { name: '导入' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(state.refreshNow).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '添加来源' }));
    expect(screen.getByText('添加来源弹窗')).toBeInTheDocument();
  });

  it('档位记在页面之外：重挂仍停在订阅档', () => {
    const view = renderPage();
    act(() => useLibrarySectionStore.getState().setSection('subscriptions'));
    view.unmount();

    const { container } = renderPage();
    expect(container.querySelector('[data-section="subscriptions"]')).toHaveAttribute('aria-hidden', 'false');
    expect(container.querySelector('[data-section="shelf"]')).toHaveAttribute('aria-hidden', 'true');
  });

  it('排序函数支持最新到最旧与最旧到最新', () => {
    const rows = [book('a', 'A', 100), book('b', 'B', 300), book('c', 'C', 200)];
    expect(sortBooksByCreatedAt(rows, 'newest').map(row => row.id)).toEqual(['b', 'c', 'a']);
    expect(sortBooksByCreatedAt(rows, 'oldest').map(row => row.id)).toEqual(['a', 'c', 'b']);
  });

  it('保留阅读、来源摘要与删除动作', async () => {
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: '未归类资料' }));
    expect(state.openSpace).toHaveBeenCalledWith('inbox');
    expect(state.openBook).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByRole('button', { name: '阅读' })[0]);
    expect(state.openBook).toHaveBeenCalledWith('inbox');
    fireEvent.click(screen.getAllByRole('button', { name: '看摘要' })[1]);
    expect(state.openSummary).toHaveBeenCalledWith('sources/old-topic.md');
    fireEvent.click(screen.getAllByRole('button', { name: '移除' })[0]);
    fireEvent.click(screen.getByRole('button', { name: '确认移除' }));
    expect(state.removeBook).toHaveBeenCalledWith('inbox');
  });
});

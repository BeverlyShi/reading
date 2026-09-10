import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { LibraryPage, isVolume, sortBooksByCreatedAt } from '../LibraryPage';

const state = vi.hoisted(() => ({
  books: [] as Book[],
  loadBooks: vi.fn(async () => {}),
  removeBook: vi.fn(async () => {}),
  loadWikiRoot: vi.fn(async () => {}),
  openBook: vi.fn(),
  openSpace: vi.fn(),
  openSummary: vi.fn(),
  importBooks: vi.fn(),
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
vi.mock('@/stores/appTopBarStore', () => ({ useAppTopBarStore: () => null }));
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

/** 书封面与文章卡都桩成同一副骨架，页面只负责排序与接线 */
function stubItem(kind: string) {
  return ({ book, sourceRel, onOpen, onRead, onOpenSummary, onRemove }: ItemProps) => (
    <article data-testid={`${kind}-${book.id}`}>
      <button onClick={() => onOpen(book.id)}>{book.title}</button>
      <button onClick={() => onRead(book.id)}>阅读</button>
      <button disabled={!sourceRel} onClick={() => sourceRel && onOpenSummary(sourceRel)}>看摘要</button>
      <button onClick={() => onRemove(book)}>移除</button>
    </article>
  );
}

vi.mock('@/components/library/BookCover', () => ({ BookCover: stubItem('book-card') }));
vi.mock('@/components/library/ArticleCard', () => ({ ArticleCard: stubItem('article-card') }));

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

beforeEach(() => {
  state.books = [book('old-topic', '旧主题资料', 100, 'legacy-topic'), book('inbox', '未归类资料', 200, null)];
  vi.clearAllMocks();
});

describe('LibraryPage', () => {
  it('书用立体封面、文章用平卡片，混在一个区域里不分段', () => {
    state.books = [book('epub-1', '一本书', 100), article('art-1', '一篇文章', 200)];
    render(<LibraryPage onOpenBookSpace={state.openSpace} onOpenBook={state.openBook} onOpenWikiPage={state.openSummary} onImport={state.importBooks} />);

    expect(screen.getByTestId('book-card-epub-1')).toBeInTheDocument();
    expect(screen.getByTestId('article-card-art-1')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '书' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '文章' })).not.toBeInTheDocument();
  });

  it('书与文章按同一个排序混排，不因类型分先后', () => {
    state.books = [book('epub-1', '一本书', 100), article('art-1', '一篇文章', 200), book('epub-2', '另一本书', 300)];
    render(<LibraryPage onOpenBookSpace={state.openSpace} onOpenBook={state.openBook} onOpenWikiPage={state.openSummary} onImport={state.importBooks} />);

    const items = [...document.querySelectorAll('[data-testid]')].map(el => el.getAttribute('data-testid'));
    expect(items).toEqual(['book-card-epub-2', 'article-card-art-1', 'book-card-epub-1']);
  });

  it('展示口径：EPUB/PDF 归书，文章与音视频归平卡片', () => {
    expect(isVolume(book('a', 'A', 1))).toBe(true);
    expect(isVolume({ ...book('b', 'B', 1), format: 'pdf' })).toBe(true);
    expect(isVolume(article('c', 'C', 1))).toBe(false);
    expect(isVolume({ ...article('d', 'D', 1), format: 'transcript' })).toBe(false);
  });

  it('平铺显示有旧 topicId 与无 topicId 的资料，并按最新添加排序', () => {
    render(<LibraryPage onOpenBookSpace={state.openSpace} onOpenBook={state.openBook} onOpenWikiPage={state.openSummary} onImport={state.importBooks} />);

    expect(screen.getByTestId('book-card-old-topic')).toBeInTheDocument();
    expect(screen.getByTestId('book-card-inbox')).toBeInTheDocument();
    const cards = [...document.querySelectorAll('[data-testid^="book-card-"]')];
    expect(cards.map(card => card.getAttribute('data-testid'))).toEqual(['book-card-inbox', 'book-card-old-topic']);
  });

  it('排序函数支持最新到最旧与最旧到最新', () => {
    const rows = [book('a', 'A', 100), book('b', 'B', 300), book('c', 'C', 200)];
    expect(sortBooksByCreatedAt(rows, 'newest').map(row => row.id)).toEqual(['b', 'c', 'a']);
    expect(sortBooksByCreatedAt(rows, 'oldest').map(row => row.id)).toEqual(['a', 'c', 'b']);
  });

  it('保留阅读、来源摘要与删除动作', async () => {
    render(<LibraryPage onOpenBookSpace={state.openSpace} onOpenBook={state.openBook} onOpenWikiPage={state.openSummary} onImport={state.importBooks} />);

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

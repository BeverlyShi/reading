import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { emptyRelations } from '@/services/wiki/frontmatter';
import { emptyWikiIndex, type WikiIndex, type WikiPage } from '@/services/wiki/wikiIndex';
import { TopicMaterialsRail } from '../TopicMaterialsRail';

const state = vi.hoisted(() => ({ books: [] as Book[] }));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: { books: Book[] }) => unknown) => selector({ books: state.books }),
}));

function page(rel: string, type: WikiPage['type'], title: string, overrides: Partial<WikiPage> = {}): WikiPage {
  return {
    rel, type, title, status: '未解答', createdAt: null, mtimeMs: null, mergedFrom: [],
    relations: emptyRelations(), bookId: null, bookIds: [], summary: '', outLinks: [],
    danglingLinks: [], linkNames: [], parseWarnings: [], ...overrides,
  };
}

function indexWith(pages: WikiPage[], sources: Record<string, string[]> = {}): WikiIndex {
  const index = emptyWikiIndex();
  for (const current of pages) {
    index.byRel.set(current.rel, current);
    index.byType[current.type].push(current);
  }
  for (const [bookId, rels] of Object.entries(sources)) {
    index.bookIdToSources.set(bookId, rels);
    if (rels[0]) index.bookIdToSource.set(bookId, rels[0]);
  }
  return index;
}

function book(id: string, title: string): Book {
  return { id, filePath: `/${id}.epub`, title, author: '作者', language: 'zh', format: 'epub', createdAt: 1 };
}

const baseProps = (currentPage: WikiPage, index: WikiIndex, callbacks: {
  onChangeBookIds?: (ids: string[]) => void;
  onOpenBook?: (id: string) => void;
  onOpenPage?: (rel: string) => void;
  onInsertLink?: (title: string) => void;
}) => ({
  page: currentPage,
  index,
  onChangeBookIds: callbacks.onChangeBookIds ?? vi.fn(),
  onOpenBook: callbacks.onOpenBook ?? vi.fn(),
  onOpenPage: callbacks.onOpenPage ?? vi.fn(),
  onInsertLink: callbacks.onInsertLink,
});

beforeEach(() => {
  state.books = [book('book-1', '第一本'), book('book-2', '第二本')];
});

describe('TopicMaterialsRail', () => {
  it('无来源页的显式关联资料仍可显示、添加和移出', () => {
    const onChangeBookIds = vi.fn();
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'] });
    const index = indexWith([currentPage]);
    render(<TopicMaterialsRail {...baseProps(currentPage, index, { onChangeBookIds })} />);

    expect(screen.getByText('第一本')).toBeInTheDocument();
    expect(screen.getByText('暂无来源页，可先阅读原文。')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('关联资料'));
    fireEvent.click(screen.getByRole('button', { name: '第二本' }));
    expect(onChangeBookIds).toHaveBeenCalledWith(['book-1', 'book-2']);
    fireEvent.click(screen.getByTitle('解除关联'));
    expect(onChangeBookIds).toHaveBeenLastCalledWith([]);
  });

  it('同一本书的多个来源页全部可访问', () => {
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'] });
    const sourceA = page('sources/第一篇.md', 'source', '相同标题', { bookId: 'book-1' });
    const sourceB = page('sources/第二篇.md', 'source', '相同标题', { bookId: 'book-1' });
    const index = indexWith([currentPage, sourceA, sourceB], { 'book-1': [sourceA.rel, sourceB.rel] });
    const onOpenPage = vi.fn();
    const onInsertLink = vi.fn();
    render(<TopicMaterialsRail {...baseProps(currentPage, index, { onOpenPage, onInsertLink })} />);

    expect(screen.getAllByText('相同标题')).toHaveLength(2);
    fireEvent.click(screen.getByTitle(sourceA.rel));
    fireEvent.click(screen.getByTitle(sourceB.rel));
    expect(onOpenPage).toHaveBeenNthCalledWith(1, sourceA.rel);
    expect(onOpenPage).toHaveBeenNthCalledWith(2, sourceB.rel);
    const citations = screen.getAllByTitle('插入引用');
    fireEvent.click(citations[0]);
    fireEvent.click(citations[1]);
    expect(onInsertLink).toHaveBeenNthCalledWith(1, sourceA.rel);
    expect(onInsertLink).toHaveBeenNthCalledWith(2, sourceB.rel);
  });

  it('旧主题正文里的来源链接（含无 bookId 来源）继续显示', () => {
    const currentPage = page('questions/旧主题.md', 'question', '旧主题', {
      outLinks: ['sources/有书来源.md', 'sources/无书来源.md'],
    });
    const linkedSource = page('sources/有书来源.md', 'source', '有书来源', { bookId: 'book-1' });
    const sourceWithoutBook = page('sources/无书来源.md', 'source', '无书来源');
    const index = indexWith([currentPage, linkedSource, sourceWithoutBook]);
    render(<TopicMaterialsRail {...baseProps(currentPage, index, {})} />);

    expect(screen.getByText('关联来源页')).toBeInTheDocument();
    expect(screen.getByText('有书来源')).toBeInTheDocument();
    expect(screen.getByText('无书来源')).toBeInTheDocument();
  });

  it('默认打开来源侧栏，阅读原文是明确的次级动作；概念实体可打开并可插入引用', () => {
    const currentPage = page('questions/topic.md', 'question', '主题', {
      bookIds: ['book-1'], outLinks: ['sources/来源.md', 'concepts/概念A.md', 'entities/实体B.md'],
    });
    const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1' });
    const concept = page('concepts/概念A.md', 'concept', '概念A');
    const entity = page('entities/实体B.md', 'entity', '实体B');
    const index = indexWith([currentPage, source, concept, entity], { 'book-1': [source.rel] });
    const onOpenBook = vi.fn();
    const onOpenPage = vi.fn();
    const onInsertLink = vi.fn();
    render(<TopicMaterialsRail {...baseProps(currentPage, index, { onOpenBook, onOpenPage, onInsertLink })} />);

    fireEvent.click(screen.getByTitle(source.rel));
    expect(onOpenPage).toHaveBeenCalledWith(source.rel);
    expect(onOpenBook).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle('阅读《第一本》'));
    expect(onOpenBook).toHaveBeenCalledWith('book-1');

    fireEvent.click(screen.getByTitle(concept.rel));
    fireEvent.click(screen.getByTitle(entity.rel));
    expect(onOpenPage).toHaveBeenCalledWith(concept.rel);
    expect(onOpenPage).toHaveBeenCalledWith(entity.rel);
    const conceptRow = screen.getByText('概念A').parentElement;
    expect(conceptRow).toBeTruthy();
    fireEvent.click(within(conceptRow!).getByTitle('插入引用'));
    expect(onInsertLink).toHaveBeenCalledWith(concept.rel);
  });
});

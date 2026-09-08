import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

    expect(screen.getByLabelText('2 项资料')).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole('button', { name: '插入引用：概念A' }));
    expect(onInsertLink).toHaveBeenCalledWith(concept.rel);
    expect(onOpenPage).toHaveBeenCalledTimes(3);
  });

  it('资料默认展开、数量按去重后的实际条目计算，折叠后仍可添加', async () => {
    const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1' });
    const concept = page('concepts/概念.md', 'concept', '概念');
    const currentPage = page('questions/topic.md', 'question', '主题', {
      bookIds: ['book-1'], outLinks: [source.rel, concept.rel, concept.rel],
    });
    const onChangeBookIds = vi.fn();
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source, concept], {
      'book-1': [source.rel],
    }), { onChangeBookIds })} />);

    const folder = screen.getByRole('button', { name: '主题资料' });
    expect(folder).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('3 项资料')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '预览：来源' })).toHaveLength(1);
    fireEvent.click(folder);
    expect(folder).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(screen.queryByRole('button', { name: '预览：来源' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '关联资料' }));
    expect(folder).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '第二本' })).toBeInTheDocument();
    fireEvent.click(folder);
    await waitFor(() => expect(screen.queryByRole('button', { name: '第二本' })).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '关联资料' }));
    expect(folder).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: '第二本' }));
    expect(onChangeBookIds).toHaveBeenCalledWith(['book-1', 'book-2']);
  });

  it('资料预览与阅读、解除关联、引用按钮分别响应，不连带触发预览', () => {
    const source = page('sources/来源.md', 'source', '来源', { bookId: 'book-1' });
    const currentPage = page('questions/topic.md', 'question', '主题', { bookIds: ['book-1'] });
    const callbacks = { onOpenPage: vi.fn(), onOpenBook: vi.fn(), onChangeBookIds: vi.fn(), onInsertLink: vi.fn() };
    const { container } = render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source], {
      'book-1': [source.rel],
    }), callbacks)} />);

    expect(container.querySelector('button button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '阅读《第一本》原文' }));
    expect(callbacks.onOpenBook).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '解除关联：第一本' }));
    expect(callbacks.onChangeBookIds).toHaveBeenCalledWith([]);
    fireEvent.click(screen.getByRole('button', { name: '插入引用：来源' }));
    expect(callbacks.onInsertLink).toHaveBeenCalledWith(source.rel);
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '预览《第一本》的来源页' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledExactlyOnceWith(source.rel);
  });

  it('缺失书籍禁用原文入口，保留可用来源预览和解除关联', () => {
    const source = page('sources/遗留来源.md', 'source', '遗留来源', { bookId: 'missing-with-source' });
    const currentPage = page('questions/topic.md', 'question', '主题', {
      bookIds: ['missing', 'missing-with-source'],
    });
    const callbacks = { onOpenPage: vi.fn(), onOpenBook: vi.fn(), onChangeBookIds: vi.fn() };
    render(<TopicMaterialsRail {...baseProps(currentPage, indexWith([currentPage, source], {
      'missing-with-source': [source.rel],
    }), callbacks)} />);

    const missing = screen.getByRole('button', { name: '阅读《missing》' });
    expect(missing).toBeDisabled();
    fireEvent.click(missing);
    for (const id of currentPage.bookIds!) {
      const original = screen.getByRole('button', { name: `原书已不在书库（${id}）` });
      expect(original).toBeDisabled();
      fireEvent.click(original);
    }
    expect(callbacks.onOpenBook).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '预览《missing-with-source》的来源页' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledExactlyOnceWith(source.rel);
    fireEvent.click(screen.getByRole('button', { name: '解除关联：missing' }));
    expect(callbacks.onChangeBookIds).toHaveBeenCalledWith(['missing-with-source']);
  });
});

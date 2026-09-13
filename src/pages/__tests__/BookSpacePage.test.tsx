import { useImperativeHandle, useState, type Ref } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, emptyWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import { BookSpacePage } from '../BookSpacePage';
import type { WikiPageNavigation } from '../WikiPage';

const state = vi.hoisted(() => ({
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  index: null as unknown as WikiIndex,
  loading: false,
  error: null as string | null,
  flush: vi.fn(async () => true),
  loadRoot: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
  onBack: vi.fn(),
  onOpenBook: vi.fn(),
  onOpenPage: vi.fn(),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (value: unknown) => unknown) => select({ books: [
    { id: 'a', title: '第一本书', author: '作者', format: 'epub' },
    { id: 'b', title: '第二本书', author: '作者', format: 'pdf' },
    { id: 'empty', title: '空资料', format: 'article' },
    { id: 'media', title: '待转写', format: 'transcript', transcriptReady: false },
  ] }),
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, loading: state.loading }),
  useWikiIndexStore: (select: (value: typeof state) => unknown) => select(state),
}));
vi.mock('@/pages/WikiPage', () => ({
  WikiPage: ({ rel, navigationRef, onOpenPage, onOpenBook }: { rel: string; navigationRef?: Ref<WikiPageNavigation>; onOpenPage: (rel: string) => void; onOpenBook: (id: string) => void }) => {
    useImperativeHandle(navigationRef, () => ({ flush: state.flush }), []);
    return <div data-testid="wiki-document">{rel}<button onClick={() => onOpenPage('questions/关联主题.md')}>打开关联页</button><button onClick={() => onOpenBook('a')}>阅读关联原文</button></div>;
  },
}));

const files: Record<string, string> = {
  'sources/来源一.md': '---\nbook_id: a\n---\n[[共享概念]] [[共享实体]]',
  'sources/来源二.md': '---\nbook_id: a\n---\n[[共享概念]]',
  'sources/另一本来源.md': '---\nbook_id: b\n---\n[[共享概念]] [[共享实体]]',
  'concepts/共享概念.md': '[[二跳概念]]',
  'concepts/反向概念.md': '[[来源二]]',
  'concepts/二跳概念.md': '正文',
  'entities/共享实体.md': '正文',
};

beforeEach(async () => {
  vi.clearAllMocks();
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  state.flush.mockResolvedValue(true);
  state.index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  });
});

function Space({ bookId = 'a' }: { bookId?: string }) {
  const [selectedRel, select] = useState<string | null>();
  return <BookSpacePage bookId={bookId} selectedRel={selectedRel} onSelectPage={select} onBack={state.onBack} onOpenBook={state.onOpenBook} onOpenPage={state.onOpenPage} />;
}

describe('书籍空间', () => {
  it('面包屑保留书籍上下文，替代侧栏返回入口并等待正文保存后返回资料列表', async () => {
    render(<Space />);
    const breadcrumb = within(screen.getByRole('navigation', { name: '资料导航' }));
    expect(breadcrumb.getByRole('link', { name: '第一本书' })).toHaveAttribute('aria-current', 'page');
    expect(breadcrumb.getByRole('link', { name: '第一本书' })).toHaveAttribute('title', '第一本书');
    expect(within(screen.getByRole('complementary', { name: '书籍空间目录' })).queryByRole('button', { name: '全部资料' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '共享概念' }));
    await waitFor(() => expect(screen.getByTestId('wiki-document')).toHaveTextContent('concepts/共享概念.md'));
    expect(breadcrumb.getByRole('link', { name: '第一本书' })).toBeInTheDocument();

    let resolve!: (value: boolean) => void;
    state.flush.mockImplementationOnce(() => new Promise<boolean>(r => { resolve = r; }));
    fireEvent.click(breadcrumb.getByRole('button', { name: '全部资料' }));
    expect(state.onBack).not.toHaveBeenCalled();
    await act(async () => resolve(true));
    expect(state.onBack).toHaveBeenCalledOnce();
  });

  it('保留全部来源，跨书复用同一概念实体，仅汇总直接关系', () => {
    const a = collectBookKnowledge(state.index, 'a');
    const b = collectBookKnowledge(state.index, 'b');
    expect(a[0].pages.map(page => page.rel)).toEqual(['sources/来源一.md', 'sources/来源二.md']);
    expect(a[1].pages.map(page => page.title).sort()).toEqual(['共享概念', '反向概念']);
    expect(a[1].pages.find(page => page.title === '共享概念')).toBe(b[1].pages[0]);
    expect(a[2].pages[0]).toBe(b[2].pages[0]);
  });

  it('默认首个来源，切目录复用唯一文档，索引刷新不卸载正在编辑的页面', async () => {
    const view = render(<Space />);
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源一.md');
    expect(screen.getAllByRole('button', { name: '共享概念' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '来源二' }));
    await waitFor(() => expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源二.md'));
    const doc = screen.getByTestId('wiki-document');
    state.loading = true;
    view.rerender(<Space />);
    expect(screen.getByTestId('wiki-document')).toBe(doc);
    expect(screen.getAllByTestId('wiki-document')).toHaveLength(1);
  });

  it('切页与返回先保存，失败保留原文档；重试成功可切至原文', async () => {
    render(<Space />);
    state.flush.mockResolvedValue(false);
    fireEvent.click(screen.getByRole('button', { name: '共享概念' }));
    await waitFor(() => expect(state.flush).toHaveBeenCalledOnce());
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源一.md');
    fireEvent.click(screen.getByRole('button', { name: '全部资料' }));
    await waitFor(() => expect(state.flush).toHaveBeenCalledTimes(2));
    expect(state.onBack).not.toHaveBeenCalled();
    state.flush.mockResolvedValue(true);
    fireEvent.click(screen.getByRole('button', { name: '原文' }));
    fireEvent.click(await screen.findByRole('button', { name: '阅读原文' }));
    expect(state.onOpenBook).toHaveBeenCalledWith('a');
    expect(screen.queryByTestId('wiki-document')).not.toBeInTheDocument();
  });

  it('无来源显示原文概览与真实空态，不创建文档；待转写仍可进入空间', () => {
    const view = render(<Space bookId="empty" />);
    expect(screen.getByText('尚未整理内容总结')).toBeInTheDocument();
    expect(screen.getByText('暂无关联概念')).toBeInTheDocument();
    expect(screen.getByText('暂无关联实体')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '阅读原文' })).toBeInTheDocument();
    view.rerender(<Space key="media" bookId="media" />);
    expect(screen.getByText('转写完成后即可阅读原文。')).toBeInTheDocument();
    expect(screen.queryByTestId('wiki-document')).not.toBeInTheDocument();
  });

  it('未设置目录、旧索引、错误和部分读取失败区别于真实空态', () => {
    state.indexedRoot = '/old';
    const view = render(<Space />);
    expect(screen.getByText('正在加载相关知识…')).toBeInTheDocument();
    expect(screen.queryByText('暂无关联概念')).not.toBeInTheDocument();
    expect(screen.queryByTestId('wiki-document')).not.toBeInTheDocument();
    state.error = '失败';
    view.rerender(<Space />);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(state.refresh).toHaveBeenCalledOnce();
    state.root = null;
    view.rerender(<Space />);
    expect(screen.getByText('尚未设置知识库目录，仍可阅读原文。')).toBeInTheDocument();
    state.root = state.indexedRoot = '/wiki';
    state.error = null;
    state.index = { ...emptyWikiIndex(), readFailures: ['sources/无法读取.md'] };
    view.rerender(<Space />);
    expect(screen.getByText('部分知识页读取失败，列表可能不完整。')).toBeInTheDocument();
  });

  it('未知资料可返回；保存未结束就卸载时不触发迟到导航', async () => {
    const view = render(<Space bookId="missing" />);
    expect(screen.getByText('这份资料已不存在。')).toBeInTheDocument();
    view.rerender(<Space key="a" />);
    let resolve!: (value: boolean) => void;
    state.flush.mockImplementationOnce(() => new Promise<boolean>(r => { resolve = r; }));
    fireEvent.click(screen.getByRole('button', { name: '全部资料' }));
    view.unmount();
    await act(async () => resolve(true));
    expect(state.onBack).not.toHaveBeenCalled();
  });
});

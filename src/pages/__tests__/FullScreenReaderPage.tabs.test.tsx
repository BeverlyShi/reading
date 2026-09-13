/**
 * 阅读器三栏（宽屏）：左栏「相关知识」+ 阅读区标签页。
 * 老版面（窄屏退回的正文 + 右侧相关知识栏）的用例仍在 FullScreenReaderPage.test.tsx。
 */

import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { FullScreenReaderPage } from '../FullScreenReaderPage';

const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  error: null as string | null,
  loading: false,
  wide: true,
  openPage: vi.fn(),
  mountReader: vi.fn(),
  unmountReader: vi.fn(),
}));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: unknown) => unknown) => selector({ books: [
    { id: 'a', format: 'epub', title: '一本书' },
  ] }),
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (selector: (value: unknown) => unknown) => selector({ root: state.root }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, loading: state.loading }),
  useWikiIndexStore: (selector: (value: unknown) => unknown) => selector(state),
}));
vi.mock('@/pages/ReaderPage', () => ({
  ReaderPage: ({ bookId }: { bookId: string }) => {
    useEffect(() => {
      state.mountReader(bookId);
      return () => state.unmountReader(bookId);
    }, [bookId]);
    return <div data-testid="reader">原文 {bookId}</div>;
  },
}));
vi.mock('@/pages/TranscriptReaderPage', () => ({
  TranscriptReaderPage: () => <div>音视频原文</div>,
}));
// 标签里那一页的内容不是这只外壳的事（自带一整套读改存审），只看它被挂上了哪一页
vi.mock('@/components/wiki/PeekColumn', () => ({
  PeekColumn: ({ rel }: { rel: string }) => <div data-testid="peek">{rel}</div>,
}));

const files = {
  'sources/笔记一.md': '---\nbook_id: a\nrelations:\n  related: [共享概念]\n---\n来源正文',
  'sources/笔记二.md': '---\nbook_id: a\n---\n正文',
  'concepts/共享概念.md': '概念正文',
};

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  state.root = '/wiki';
  state.indexedRoot = '/wiki';
  state.error = null;
  state.loading = false;
  state.wide = true;
  useAppTopBarStore.setState({ immersive: false });
  state.index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel as keyof typeof files],
  });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: state.wide, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});

function reader(bookId = 'a') {
  return <FullScreenReaderPage bookId={bookId} onBack={() => {}} onOpenPage={state.openPage} />;
}

/** 左栏默认收起，用例要点列表就先展开 */
function expandSide() {
  fireEvent.click(screen.getByRole('button', { name: '展开相关知识' }));
}

describe('阅读器三栏 · 宽屏', () => {
  it('左栏默认收起，收展状态记进 localStorage', () => {
    const view = render(reader());
    expect(screen.getByRole('button', { name: '展开相关知识' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '打开：笔记一' })).not.toBeInTheDocument();

    expandSide();
    expect(screen.getByRole('button', { name: '打开：笔记一' })).toBeInTheDocument();
    expect(localStorage.getItem('readerSideCollapsed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '收起相关知识' }));
    expect(localStorage.getItem('readerSideCollapsed')).toBe('true');
    // 记的是全局一个值：重开一本书照样按它来
    view.unmount();
    localStorage.setItem('readerSideCollapsed', 'false');
    render(reader());
    expect(screen.getByRole('button', { name: '收起相关知识' })).toBeInTheDocument();
  });

  it('点知识页开成新标签并激活，同一条不重复开', () => {
    render(reader());
    expandSide();
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['一本书', '笔记一']);
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('peek')).toHaveTextContent('sources/笔记一.md');
    // 开着的那条在左栏高亮
    expect(screen.getByRole('button', { name: '打开：笔记一' })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: '打开：笔记二' }));
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('知识页标签能关，正文标签关不掉且始终挂载', () => {
    render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    const original = screen.getByTestId('reader');
    // 切到知识页只是把正文藏起来
    expect(original.parentElement).toHaveAttribute('hidden');

    expect(screen.queryByRole('button', { name: '关闭 一本书' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭 笔记一' }));
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByTestId('reader')).toBe(original);
    expect(original.parentElement).not.toHaveAttribute('hidden');
    expect(state.mountReader).toHaveBeenCalledTimes(1);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('沉浸阅读收走左栏与标签条并强制显示正文，退出回到原来的标签', () => {
    render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    const original = screen.getByTestId('reader');

    act(() => useAppTopBarStore.getState().setImmersive(true));
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '相关知识' })).not.toBeInTheDocument();
    expect(original.parentElement).not.toHaveAttribute('hidden');

    act(() => useAppTopBarStore.getState().setImmersive(false));
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
    expect(original.parentElement).toHaveAttribute('hidden');
    expect(screen.getByTestId('reader')).toBe(original);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('标签布局落在 readerTabs:<书>，重开还在，不碰主题页那套键', async () => {
    const view = render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    await waitFor(() => expect(localStorage.getItem('readerTabs:a')).toContain('sources/笔记一.md'));
    expect(Object.keys(localStorage).filter(key => key.startsWith('pageTabs:'))).toEqual([]);

    view.unmount();
    render(reader());
    await waitFor(() => expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['一本书', '笔记一']));
  });

  it('窄屏退回老版面：不出标签条，右侧仍是相关知识栏', () => {
    state.wide = false;
    render(reader());
    expect(screen.getByTestId('reader')).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    // 老版面那一栏贴在右边（新左栏是 border-r）
    expect(screen.getByRole('complementary', { name: '相关知识' })).toHaveClass('border-l');
  });
});

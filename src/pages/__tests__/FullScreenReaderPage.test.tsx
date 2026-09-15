/**
 * 阅读器的老版面（窄屏退回的正文 + 右侧相关知识栏）与 collectBookKnowledge 本身。
 * 宽屏三栏（左栏 + 阅读区标签页）的用例在 FullScreenReaderPage.tabs.test.tsx。
 */

import { useEffect } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, emptyWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { collectBookKnowledge } from '@/components/wiki/ReaderKnowledgePanel';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { FullScreenReaderPage } from '../FullScreenReaderPage';

const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  error: null as string | null,
  loading: false,
  wide: true,
  readFile: vi.fn(),
  openPage: vi.fn(),
  mountReader: vi.fn(),
  unmountReader: vi.fn(),
  loadRoot: vi.fn(async () => {}),
  refreshTree: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
}));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: unknown) => unknown) => selector({ books: [
    { id: 'a', format: 'epub' }, { id: 'b', format: 'article' }, { id: 'media', format: 'transcript' },
  ] }),
}));
vi.mock('@/stores/wikiStore', () => {
  const store = (selector: (value: unknown) => unknown) => selector({ root: state.root, tree: [], loadRoot: state.loadRoot, refreshTree: state.refreshTree });
  store.getState = () => ({ root: state.root, tree: [], refreshTree: state.refreshTree });
  return { useWikiStore: store };
});
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, loading: state.loading }),
  useWikiIndexStore: (selector: (value: unknown) => unknown) => selector({ ...state, refresh: state.refresh }),
}));
vi.mock('@/services/wiki/wikiService', () => ({ readFile: (...args: unknown[]) => state.readFile(...args) }));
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

const files = {
  'sources/笔记一.md': '---\nbook_id: a\nrelations:\n  related: [共享概念, Reef]\n---\n来源正文 [[共享概念]]',
  'sources/笔记二.md': '---\nbook_id: a\n---\n[[共享概念]]',
  'sources/别的资料.md': '---\nbook_id: b\n---\n[[无关概念]]',
  'concepts/共享概念.md': '概念正文 [[二跳概念]]',
  'concepts/反向概念.md': '[[笔记二]]',
  'concepts/二跳概念.md': '不应出现在第一本资料下',
  'concepts/无关概念.md': '不应出现在第一本资料下',
  'entities/Reef.md': 'Reef 说明',
  'questions/相关主题.md': '[[笔记一]]',
};

beforeEach(async () => {
  vi.clearAllMocks();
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
  state.readFile.mockImplementation(async (_root: string, rel: string) => files[rel as keyof typeof files]);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: state.wide, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});

function reader(bookId = 'a') {
  return (
    <FullScreenReaderPage
      bookId={bookId}
      onBack={() => {}}
      onOpenPage={state.openPage}
      onOpenBook={() => {}}
      onDeleted={() => {}}
    />
  );
}

/** 老版面的相关知识栏窄屏下默认收起，用例要点列表就先展开 */
function expandPanel() {
  fireEvent.click(screen.getByRole('button', { name: '展开相关知识' }));
}

describe('资料阅读相关知识', () => {
  it('汇总全部来源、正反向一跳知识并去重，不扩大到主题、二跳或别的资料', () => {
    const groups = collectBookKnowledge(state.index, 'a');
    expect(groups[0].pages.map(page => page.title)).toEqual(['笔记一', '笔记二']);
    expect(groups[1].pages).toEqual([]);
    expect(groups[2].pages.map(page => page.title).sort()).toEqual(['共享概念', '反向概念']);
    expect(groups[3].pages.map(page => page.title)).toEqual(['Reef']);
    expect(collectBookKnowledge(state.index, 'missing').every(group => group.pages.length === 0)).toBe(true);
  });

  it('预览、内部链接、返回列表和收起均保持原文挂载，完整页通过回调打开', async () => {
    state.wide = false;
    render(reader());
    const original = screen.getByTestId('reader');
    original.scrollTop = 240;
    expandPanel();
    fireEvent.click(screen.getByRole('button', { name: '预览：笔记一' }));
    // 预览正文由只读编辑器出（选中复制才带得出出处），`[[名]]` 是 NodeView 画的可点 span
    const link = await screen.findByTitle('concepts/共享概念.md');
    expect(screen.queryByText('book_id: a')).not.toBeInTheDocument();
    fireEvent.click(link);
    expect(await screen.findByTitle('concepts/二跳概念.md')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '打开完整页' }));
    expect(state.openPage).toHaveBeenCalledWith('concepts/共享概念.md');
    fireEvent.click(screen.getByRole('button', { name: '返回列表' }));
    expect(screen.getByRole('button', { name: '预览：笔记二' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收起相关知识' }));
    fireEvent.click(screen.getByRole('button', { name: '展开相关知识' }));
    expect(screen.getByTestId('reader')).toBe(original);
    expect(original.scrollTop).toBe(240);
    expect(state.mountReader).toHaveBeenCalledTimes(1);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('切书复位预览，上一份资料的迟到读取不串入新资料', async () => {
    let resolveRead!: (content: string) => void;
    state.readFile.mockImplementationOnce(() => new Promise<string>(resolve => { resolveRead = resolve; }));
    state.wide = false;
    const view = render(reader());
    expandPanel();
    fireEvent.click(screen.getByRole('button', { name: '预览：笔记一' }));
    view.rerender(reader('b'));
    await act(async () => resolveRead('旧资料的迟到正文'));
    expect(screen.queryByText('旧资料的迟到正文')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '返回列表' })).not.toBeInTheDocument();
    expandPanel();
    expect(screen.getByRole('button', { name: '预览：别的资料' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '预览：笔记一' })).not.toBeInTheDocument();
  });

  it('切知识库目录隐藏旧索引与旧预览，读盘失败有明确反馈', async () => {
    state.wide = false;
    const view = render(reader());
    expandPanel();
    fireEvent.click(screen.getByRole('button', { name: '预览：笔记一' }));
    await screen.findByTitle('concepts/共享概念.md');
    state.root = '/other';
    view.rerender(reader());
    expect(screen.getByText('正在加载相关知识…')).toBeInTheDocument();
    expect(screen.queryByTitle('concepts/共享概念.md')).not.toBeInTheDocument();
    state.indexedRoot = '/other';
    state.readFile.mockRejectedValueOnce(new Error('read failed'));
    view.rerender(reader());
    fireEvent.click(screen.getByRole('button', { name: '预览：笔记一' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('页面读取失败');
  });

  it('窄屏默认收起，可打开侧栏且音视频阅读使用同一知识入口', () => {
    state.wide = false;
    render(reader('media'));
    expect(screen.getByText('音视频原文')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开相关知识' })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: '展开相关知识' }));
    expect(screen.getByText('这份资料还没有整理成内容总结。')).toBeInTheDocument();
  });

  it('沉浸阅读隐藏整个知识侧栏，退出后恢复预览且不重挂原文', async () => {
    state.wide = false;
    render(reader());
    expandPanel();
    fireEvent.click(screen.getByRole('button', { name: '预览：笔记一' }));
    await screen.findByTitle('concepts/共享概念.md');
    const panel = screen.getByRole('complementary', { name: '相关知识' });
    act(() => useAppTopBarStore.getState().setImmersive(true));
    expect(panel).toHaveClass('hidden');
    act(() => useAppTopBarStore.getState().setImmersive(false));
    expect(panel).not.toHaveClass('hidden');
    expect(screen.getByTitle('concepts/共享概念.md')).toBeInTheDocument();
    expect(state.mountReader).toHaveBeenCalledTimes(1);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('索引失败与未整理区分，部分失败提示列表不完整', () => {
    state.index = emptyWikiIndex();
    state.error = '读取失败';
    state.wide = false;
    const view = render(reader());
    expandPanel();
    expect(screen.getByRole('alert')).toHaveTextContent('相关知识读取失败');
    expect(screen.queryByText('这份资料还没有整理成内容总结。')).not.toBeInTheDocument();
    state.error = null;
    state.index.readFailures = ['sources/笔记一.md'];
    view.rerender(reader());
    expect(screen.getByRole('status')).toHaveTextContent('列表可能不完整');
    expect(within(screen.getByRole('region', { name: '内容总结' })).getByText('这份资料还没有整理成内容总结。')).toBeInTheDocument();
  });
});

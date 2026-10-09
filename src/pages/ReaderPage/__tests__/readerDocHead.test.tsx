/**
 * 嵌入阅读器的文档头：书名 +「作者 · 格式」；书还在别的主题里时接所在主题 chip；
 * 不属于当前主题时给「放进「主题」」，写入走 setBooksTopics（这里桩掉，桩里把索引刷成写入后的样子）。
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

const mocks = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
  setBooksTopics: vi.fn(),
  revertBooksTopics: vi.fn(async () => {}),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/services/topics/setBooksTopics', () => ({
  setBooksTopics: mocks.setBooksTopics,
  revertBooksTopics: mocks.revertBooksTopics,
}));
// DocCard 连着书库 store（→ 解析器 → pdfjs，jsdom 里加载不了），桩掉
vi.mock('@/stores/bookStore', () => ({ useBookStore: (selector: (state: { books: [] }) => unknown) => selector({ books: [] }) }));

import { ReaderDocHead } from '../components/ReaderDocHead';

const CURRENT = 'questions/当前主题.md';
const OTHER = 'questions/别的主题.md';

/** 当前主题收 inCurrent、别的主题收 inOther */
function topicIndex(inCurrent: string[], inOther: string[]): Promise<WikiIndex> {
  const files: Record<string, string> = {
    [CURRENT]: `---\nstatus: 未解答\nbook_ids: [${inCurrent.join(', ')}]\n---\n`,
    [OTHER]: `---\nstatus: 部分回答\nbook_ids: [${inOther.join(', ')}]\n---\n`,
  };
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/')[1], isDir: false })),
    readFile: async rel => files[rel],
  });
}

const book = (id: string, author = '某作者') => ({ id, title: `书${id}`, author, format: 'epub' as const });
const head = () => document.querySelector<HTMLElement>('[data-reader-doc-head]')!;

beforeEach(() => {
  vi.clearAllMocks();
  useWikiStore.setState({ root: '/wiki' });
});
afterEach(cleanup);

describe('ReaderDocHead', () => {
  it('只在当前主题里：第二行只有「作者 · 格式」，没有所在主题也没有放进按钮', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], []) });
    render(<ReaderDocHead book={book('b1')} embedded={{ onOpenFullScreen: vi.fn(), topicRel: CURRENT }} />);
    expect(within(head()).getByRole('heading', { name: '书b1' })).toBeInTheDocument();
    expect(within(head()).getByText('某作者 · EPUB')).toBeInTheDocument();
    expect(screen.queryByText('· 所在主题')).toBeNull();
    expect(screen.queryByRole('group', { name: '所在主题' })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('作者为空就略去作者那一段', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], []) });
    render(<ReaderDocHead book={book('b1', '')} embedded={{ onOpenFullScreen: vi.fn(), topicRel: CURRENT }} />);
    expect(within(head()).getByText('EPUB')).toBeInTheDocument();
  });

  it('还在别的主题里：接「· 所在主题」和每个主题一枚 chip，点了打开那个主题', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], ['b1']) });
    const onOpenTopic = vi.fn();
    render(<ReaderDocHead book={book('b1')} embedded={{ onOpenFullScreen: vi.fn(), topicRel: CURRENT, onOpenTopic }} />);
    expect(within(head()).getByText('· 所在主题')).toBeInTheDocument();
    const chips = within(screen.getByRole('group', { name: '所在主题' })).getAllByRole('button');
    // 当前主题也列在里面，顺序跟索引走
    expect(chips.map(chip => chip.textContent).sort()).toEqual(['别的主题', '当前主题'].sort());
    fireEvent.click(chips.find(chip => chip.textContent === '别的主题')!);
    expect(onOpenTopic).toHaveBeenCalledWith(OTHER);
    expect(screen.queryByRole('button', { name: /放进/ })).toBeNull();
  });

  it('不属于当前主题：给「放进「主题」」，点了写入并 toast 可撤销，按钮消失、chip 行多出当前主题', async () => {
    useWikiIndexStore.setState({ index: await topicIndex([], ['b1']) });
    const changes = [{ rel: CURRENT, added: ['b1'], removed: [], placements: {} }];
    mocks.setBooksTopics.mockImplementation(async () => {
      useWikiIndexStore.setState({ index: await topicIndex(['b1'], ['b1']) });
      return changes;
    });
    render(<ReaderDocHead book={book('b1')} embedded={{ onOpenFullScreen: vi.fn(), topicRel: CURRENT, onOpenTopic: vi.fn() }} />);
    const chips = () => within(screen.getByRole('group', { name: '所在主题' })).getAllByRole('button').map(chip => chip.textContent);
    expect(chips()).toEqual(['别的主题']);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '放进「当前主题」' })); });
    expect(mocks.setBooksTopics).toHaveBeenCalledWith('/wiki', ['b1'], [CURRENT], []);
    expect(mocks.toast).toHaveBeenCalledWith('已放进「当前主题」', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) }));
    expect(screen.queryByRole('button', { name: /放进/ })).toBeNull();
    expect(chips().sort()).toEqual(['别的主题', '当前主题'].sort());

    const undo = mocks.toast.mock.calls[0][1] as { action: { onClick: () => void } };
    undo.action.onClick();
    expect(mocks.revertBooksTopics).toHaveBeenCalledWith('/wiki', changes);
  });

  it('不在主题工作区（没给 topicRel）：不出放进按钮', async () => {
    useWikiIndexStore.setState({ index: await topicIndex([], []) });
    render(<ReaderDocHead book={book('b1')} embedded={{ onOpenFullScreen: vi.fn() }} />);
    expect(within(head()).getByText('某作者 · EPUB')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

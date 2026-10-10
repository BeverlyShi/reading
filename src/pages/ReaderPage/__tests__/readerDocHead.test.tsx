/**
 * 阅读器的一行文档头：「作者 · 格式 · 所在主题」+ 主题 chip（最多两枚，当前主题排第一、实底，其余收进「…」）；
 * 不属于当前主题时给「放进「主题」」，写入走 moveBooksToTopic（这里桩掉，桩里把索引刷成写入后的样子）；
 * 右侧目录 / 阅读设置 / 专注三枚图标。放进主题弹窗桩成只记 bookIds 的壳。
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

const mocks = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
  moveBooksToTopic: vi.fn(),
  revertBooksTopics: vi.fn(async () => {}),
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/services/topics/setBooksTopics', () => ({
  moveBooksToTopic: mocks.moveBooksToTopic,
  revertBooksTopics: mocks.revertBooksTopics,
}));
// DocCard 连着书库 store（→ 解析器 → pdfjs，jsdom 里加载不了），桩掉
vi.mock('@/stores/bookStore', () => ({ useBookStore: (selector: (state: { books: [] }) => unknown) => selector({ books: [] }) }));
vi.mock('@/components/topics/AssignTopicsDialog', () => ({
  AssignTopicsDialog: ({ bookIds }: { bookIds: string[] | null }) => (bookIds ? <div role="dialog" aria-label="放进主题">{bookIds.join(',')}</div> : null),
}));

import { ReaderDocHead } from '../components/ReaderDocHead';

const CURRENT = 'questions/当前主题.md';
const OTHER = 'questions/别的主题.md';
const THIRD = 'questions/第三个主题.md';

/** 每个主题收哪些书 */
function topicIndex(inCurrent: string[], inOther: string[], inThird: string[] = []): Promise<WikiIndex> {
  const files: Record<string, string> = {
    [CURRENT]: `---\nstatus: 未解答\nbook_ids: [${inCurrent.join(', ')}]\n---\n`,
    [OTHER]: `---\nstatus: 部分回答\nbook_ids: [${inOther.join(', ')}]\n---\n`,
    [THIRD]: `---\nstatus: 已回答\nbook_ids: [${inThird.join(', ')}]\n---\n`,
  };
  return buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/')[1], isDir: false })),
    readFile: async rel => files[rel],
  });
}

const book = (id: string, author = '某作者') => ({ id, title: `书${id}`, author, format: 'epub' as const });
const head = () => document.querySelector<HTMLElement>('[data-reader-doc-head]')!;
const chips = () => within(screen.getByRole('group', { name: '所在主题' })).getAllByRole('button')
  .filter(button => button.getAttribute('aria-label') !== '全部所在主题')
  .map(chip => chip.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  useWikiStore.setState({ root: '/wiki' });
});
afterEach(cleanup);

describe('ReaderDocHead', () => {
  it('只有一行：不写书名；只在当前主题里时那一枚 chip 实底标为当前，没有放进按钮', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], []) });
    render(<ReaderDocHead book={book('b1')} embedded={{ onToggleFocus: vi.fn(), topicRel: CURRENT, onOpenTopic: vi.fn() }} />);
    expect(within(head()).queryByRole('heading')).toBeNull();
    expect(within(head()).queryByText('书b1')).toBeNull();
    expect(within(head()).getByText('某作者 · EPUB')).toBeInTheDocument();
    expect(within(head()).getByText('· 所在主题')).toBeInTheDocument();
    expect(chips()).toEqual(['当前主题']);
    expect(screen.getByRole('button', { name: '当前主题' })).toHaveAttribute('aria-current', 'true');
    expect(screen.queryByRole('button', { name: /放进/ })).toBeNull();
  });

  it('作者为空就略去作者那一段', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], []) });
    render(<ReaderDocHead book={book('b1', '')} embedded={{ onToggleFocus: vi.fn(), topicRel: CURRENT }} />);
    expect(within(head()).getByText('EPUB')).toBeInTheDocument();
  });

  it('多个主题：当前主题排第一，点 chip 打开那个主题', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], ['b1']) });
    const onOpenTopic = vi.fn();
    render(<ReaderDocHead book={book('b1')} embedded={{ onToggleFocus: vi.fn(), topicRel: CURRENT, onOpenTopic }} />);
    expect(chips()).toEqual(['当前主题', '别的主题']);
    expect(screen.getByRole('button', { name: '别的主题' })).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByRole('button', { name: '别的主题' }));
    expect(onOpenTopic).toHaveBeenCalledWith(OTHER);
    expect(screen.queryByRole('button', { name: '全部所在主题' })).toBeNull();
  });

  it('超过两个主题：只摆两枚，其余收进「…」，点开是放进主题弹窗；不写计数', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], ['b1'], ['b1']) });
    render(<ReaderDocHead book={book('b1')} embedded={{ onToggleFocus: vi.fn(), topicRel: CURRENT, onOpenTopic: vi.fn() }} />);
    expect(chips()).toHaveLength(2);
    expect(chips()[0]).toBe('当前主题');
    expect(within(head()).queryByText(/\d+ 个主题/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '全部所在主题' }));
    expect(screen.getByRole('dialog', { name: '放进主题' })).toHaveTextContent('b1');
  });

  it('不属于当前主题：给「放进「主题」」，点了写入并 toast 可撤销，按钮消失、当前主题 chip 排到第一', async () => {
    useWikiIndexStore.setState({ index: await topicIndex([], ['b1']) });
    const changes = [{ rel: CURRENT, added: ['b1'], removed: [], placements: {} }];
    mocks.moveBooksToTopic.mockImplementation(async () => {
      useWikiIndexStore.setState({ index: await topicIndex(['b1'], ['b1']) });
      return changes;
    });
    render(<ReaderDocHead book={book('b1')} embedded={{ onToggleFocus: vi.fn(), topicRel: CURRENT, onOpenTopic: vi.fn() }} />);
    expect(chips()).toEqual(['别的主题']);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '放进「当前主题」' })); });
    expect(mocks.moveBooksToTopic).toHaveBeenCalledWith('/wiki', ['b1'], CURRENT);
    expect(mocks.toast).toHaveBeenCalledWith('已放进「当前主题」', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) }));
    expect(screen.queryByRole('button', { name: /放进/ })).toBeNull();
    expect(chips()).toEqual(['当前主题', '别的主题']);

    const undo = mocks.toast.mock.calls[0][1] as { action: { onClick: () => void } };
    undo.action.onClick();
    expect(mocks.revertBooksTopics).toHaveBeenCalledWith('/wiki', changes);
  });

  it('未归类且不在主题工作区：写「未归类」，给「放进主题」开弹窗', async () => {
    useWikiIndexStore.setState({ index: await topicIndex([], []) });
    render(<ReaderDocHead book={book('b1')} embedded={{ onToggleFocus: vi.fn() }} />);
    expect(within(head()).getByText('未归类')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '放进主题' }));
    expect(screen.getByRole('dialog', { name: '放进主题' })).toHaveTextContent('b1');
  });

  it('右侧三枚图标：目录 / 阅读设置只在给了时出现，⤢ 进出专注', async () => {
    useWikiIndexStore.setState({ index: await topicIndex(['b1'], []) });
    const onToggleFocus = vi.fn();
    const { rerender } = render(<ReaderDocHead book={book('b1')} embedded={{ onToggleFocus, topicRel: CURRENT }} />);
    const toolbar = () => within(screen.getByRole('toolbar', { name: '阅读工具' }));
    expect(toolbar().getAllByRole('button')).toHaveLength(1);
    fireEvent.click(toolbar().getByRole('button', { name: '整屏阅读' }));
    expect(onToggleFocus).toHaveBeenCalledOnce();

    const onToggleToc = vi.fn();
    const onOpenSettings = vi.fn();
    rerender(
      <ReaderDocHead
        book={book('b1')}
        embedded={{ onToggleFocus, topicRel: CURRENT, focused: true }}
        toc={{ open: false, onToggle: onToggleToc }}
        onOpenSettings={onOpenSettings}
      />,
    );
    fireEvent.click(toolbar().getByRole('button', { name: '目录' }));
    expect(onToggleToc).toHaveBeenCalledOnce();
    fireEvent.click(toolbar().getByRole('button', { name: '阅读设置' }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect(toolbar().getByRole('button', { name: '退出整屏阅读' })).toHaveAttribute('aria-pressed', 'true');
  });
});

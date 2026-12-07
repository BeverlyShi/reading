/**
 * WorkbenchHomePage.test.tsx — 工作台首页：标题行报待办数与研究中主题数、「最近」
 * （记录现取标题与副标题、跳过已删除、最多 8 条、空态、点击回原处、索引没就绪时不出内容）。
 *
 * 索引用真的 buildWikiIndex 喂内存文件（文档归属、资料未归类都走真实计算），最近记录用真的 localStorage。
 * 待办栏本身的交互见 components/workbench/__tests__/TodoSection.test.tsx，这里只喂 todoStore 的状态验副标题。
 * 启动时读 wiki 根与索引（真 store）见 WorkbenchHomePage.startup.test.tsx。
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import { recordRecent, type RecentEntry } from '@/services/recent/recentStore';
import type { TodoItem } from '@/services/todos/todoFile';
import { useTodoStore, __resetTodoStore } from '@/stores/todoStore';
import type { Book } from '@/types/book';
import { WorkbenchHomePage } from '../WorkbenchHomePage';

const state = vi.hoisted(() => ({
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  index: null as unknown as WikiIndex,
  reviewStates: new Map<string, PageReviewState>(),
  books: [] as Book[],
  loaded: true,
  loadRoot: vi.fn(async () => {}),
}));

vi.mock('@/stores/wikiStore', () => {
  const store = () => ({ root: state.root, tree: [], loadRoot: state.loadRoot, refreshTree: vi.fn(async () => {}), chooseRoot: vi.fn() });
  return { useWikiStore: Object.assign((select: (s: unknown) => unknown) => select(store()), { getState: store }) };
});
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, reviewStates: state.reviewStates }),
  useWikiIndexLoader: () => {},
  useWikiIndexStore: (select: (s: unknown) => unknown) => select({ index: state.index, indexedRoot: state.indexedRoot }),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({ books: state.books, loaded: state.loaded }),
}));

const head = (status: string, bookIds: string[] = []) => `---\nstatus: ${status}\nbook_ids: [${bookIds.join(', ')}]\n---\n\n`;

const book = (id: string, format: Book['format'], title: string): Book => ({
  id, filePath: `/${id}`, title, author: '', language: 'zh', format, createdAt: 1, firstOpenedAt: 1,
});

const handlers = { onOpenPage: vi.fn(), onOpenBook: vi.fn(), onOpenTopic: vi.fn(), onOpenTriage: vi.fn(), onShowFeedDay: vi.fn() };
const renderPage = () => render(<WorkbenchHomePage {...handlers} />);
const recent = () => within(screen.getByRole('region', { name: '最近' }));
const record = (...entries: RecentEntry[]) => [...entries].reverse().forEach(entry => recordRecent('/wiki', entry));

const todo = (text: string, done = false): TodoItem => ({ id: text, text, done, link: null, doneDate: null, viaTopic: false, line: 0 });

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  __resetTodoStore();
  state.root = state.indexedRoot = '/wiki';
  state.loaded = true;
  state.reviewStates = new Map();
  const files = new Map(Object.entries({
    'questions/研究一.md': head('部分回答', ['b1']),
    'questions/研究二.md': head('部分回答'),
    'questions/待研究.md': head('未解答'),
    '输出/稿一.md': '---\nrelations:\n  parent:\n    - 研究一\n---\n\n[[研究一]]',
    '输出/散稿.md': '没有挂主题',
    'concepts/上下文工程.md': '---\n---\n\n概念',
    'excerpts/某篇摘录.md': '---\n---\n\n总结',
  }));
  state.index = await buildWikiIndex({
    listTree: async () => [...files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
    readFile: async rel => files.get(rel)!,
  });
  state.books = [book('b1', 'article', '归了主题的文章'), book('b2', 'pdf', '没归类的 PDF')];
});

describe('标题行', () => {
  it('页头只有「概览」（侧栏一级项），不报数；左栏是每日速递', () => {
    useTodoStore.setState({ root: '/wiki', status: 'ready', items: [todo('甲'), todo('乙'), todo('丙', true)] });
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: '概览' })).toBeInTheDocument();
    expect(screen.queryByText('工作台')).toBeNull();
    expect(screen.getByRole('article', { name: '每日速递' })).toBeInTheDocument();
    expect(screen.queryByText(/个主题在研究中|件待办/)).toBeNull();
  });

  it('有还没放进主题的资料时右栏顶上出待整理提醒，点了进待整理列表；都放好了就不出', () => {
    const { unmount } = renderPage();
    fireEvent.click(screen.getByRole('button', { name: /有资料待整理/ }));
    expect(handlers.onOpenTriage).toHaveBeenCalledOnce();
    unmount();
    state.books = [book('b1', 'article', '归了主题的文章')];
    renderPage();
    expect(screen.queryByRole('button', { name: /有资料待整理/ })).toBeNull();
  });

  it('有待审查的页也不出提示条（待审查只在标签与清单行上出小点）', () => {
    state.reviewStates = new Map<string, PageReviewState>([['concepts/上下文工程.md', 'dirty']]);
    renderPage();
    expect(screen.queryByText(/待确认|未审查/)).toBeNull();
  });
});

describe('待办栏', () => {
  it('待办还没就绪时待办栏出对应空态', () => {
    renderPage();
    const section = within(screen.getByRole('region', { name: '待办' }));
    expect(section.getByText('先选择 wiki 目录')).toBeInTheDocument();
  });

  it('挂载时读一次 wiki 根（启动直接停在首页也有数据）', () => {
    renderPage();
    expect(state.loadRoot).toHaveBeenCalledTimes(1);
  });
});

describe('最近', () => {
  it('没有记录时显示空态', () => {
    renderPage();
    expect(recent().getByText('打开过的主题、页面和资料会按顺序出现在这里，点一下回到原处。')).toBeInTheDocument();
  });

  it('按记录顺序列出，标题与副标题现取，已删除的跳过', () => {
    record(
      { kind: 'wiki', key: 'questions/研究一.md' },
      { kind: 'outputDoc', key: '输出/稿一.md' },
      { kind: 'reader', key: 'b2' },
      { kind: 'wiki', key: 'questions/已删掉.md' },
      { kind: 'reader', key: 'b1' },
      { kind: 'wiki', key: 'concepts/上下文工程.md' },
      { kind: 'outputDoc', key: '输出/散稿.md' },
      { kind: 'reader', key: 'gone' },
      { kind: 'wiki', key: 'excerpts/某篇摘录.md' },
      { kind: 'wiki', key: 'questions/待研究.md' },
    );
    renderPage();
    const rows = recent().getAllByRole('button').map(el => el.textContent);
    expect(rows).toEqual([
      '研究一主题 · 研究中',
      '稿一页面 · 研究一',
      '没归类的 PDF资料 · PDF · 未归类',
      '归了主题的文章资料 · 网页文章',
      '上下文工程页面',
      '散稿页面',
      '某篇摘录摘录',
      '待研究主题 · 待研究',
    ]);
  });

  it('最多显示 8 条', () => {
    record(...Array.from({ length: 10 }, (_, i) => ({ kind: 'reader' as const, key: `b${i}` })));
    state.books = Array.from({ length: 10 }, (_, i) => book(`b${i}`, 'epub', `书${i}`));
    renderPage();
    expect(recent().getAllByRole('button')).toHaveLength(8);
  });

  it('点 wiki 页 / 文档给 rel，点资料给 bookId', () => {
    record({ kind: 'outputDoc', key: '输出/稿一.md' }, { kind: 'reader', key: 'b2' });
    renderPage();
    fireEvent.click(recent().getByRole('button', { name: /稿一/ }));
    expect(handlers.onOpenPage).toHaveBeenCalledWith('输出/稿一.md');
    fireEvent.click(recent().getByRole('button', { name: /没归类的 PDF/ }));
    expect(handlers.onOpenBook).toHaveBeenCalledWith('b2');
  });

  it('索引还没对上当前根、或书库没加载完时先不出内容（也不出空态）', () => {
    record({ kind: 'wiki', key: 'questions/研究一.md' });
    state.indexedRoot = null;
    const { unmount } = renderPage();
    expect(recent().queryByRole('button')).toBeNull();
    expect(recent().queryByText(/打开过的主题/)).toBeNull();
    unmount();

    state.indexedRoot = '/wiki';
    state.loaded = false;
    renderPage();
    expect(recent().queryByRole('button')).toBeNull();
    expect(recent().queryByText(/打开过的主题/)).toBeNull();
  });
});

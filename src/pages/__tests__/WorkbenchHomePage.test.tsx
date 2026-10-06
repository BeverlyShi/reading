/**
 * WorkbenchHomePage.test.tsx — 工作台首页：标题行报待办数与研究中主题数、审查提示条、「最近」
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
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, reviewStates: state.reviewStates }),
  useWikiIndexStore: (select: (s: unknown) => unknown) => select({ index: state.index, indexedRoot: state.indexedRoot }),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({ books: state.books, loaded: state.loaded }),
}));

const head = (status: string, bookIds: string[] = []) => `---\nstatus: ${status}\nbook_ids: [${bookIds.join(', ')}]\n---\n\n`;

const book = (id: string, format: Book['format'], title: string): Book => ({
  id, filePath: `/${id}`, title, author: '', language: 'zh', format, createdAt: 1, firstOpenedAt: 1,
});

const handlers = { onOpenPage: vi.fn(), onOpenBook: vi.fn(), onOpenTopic: vi.fn() };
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
    '输出/稿一.md': '[[研究一]]',
    '输出/散稿.md': '没有挂主题',
    'concepts/上下文工程.md': '---\n---\n\n概念',
    'sources/某篇总结.md': '---\n---\n\n总结',
  }));
  state.index = await buildWikiIndex({
    listTree: async () => [...files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
    readFile: async rel => files.get(rel)!,
  });
  state.books = [book('b1', 'article', '归了主题的文章'), book('b2', 'pdf', '没归类的 PDF')];
});

describe('标题行与审查提示条', () => {
  it('报研究中主题数；没有未审查改动时不出提示条', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: '工作台' })).toBeInTheDocument();
    expect(screen.getByText('2 个主题在研究中')).toBeInTheDocument();
    expect(screen.queryByText(/个页面有未审查改动/)).toBeNull();
  });

  it('有未审查改动的页面时出提示条，展开后点页面打开', () => {
    state.reviewStates = new Map<string, PageReviewState>([
      ['concepts/上下文工程.md', 'dirty'],
      ['questions/研究一.md', 'clean'],
      ['concepts/已删掉.md', 'dirty'],
    ]);
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /1 个页面有未审查改动/ }));
    fireEvent.click(screen.getByRole('button', { name: '上下文工程' }));
    expect(handlers.onOpenPage).toHaveBeenCalledWith('concepts/上下文工程.md');
  });

  it('没选 wiki 目录时不报主题数、不出提示条', () => {
    state.root = null;
    state.reviewStates = new Map<string, PageReviewState>([['concepts/上下文工程.md', 'dirty']]);
    renderPage();
    expect(screen.queryByText(/个主题在研究中/)).toBeNull();
    expect(screen.queryByText(/个页面有未审查改动/)).toBeNull();
  });
});

describe('副标题与待办栏', () => {
  it('待办就绪后报未完成的待办数', () => {
    useTodoStore.setState({ root: '/wiki', status: 'ready', items: [todo('甲'), todo('乙'), todo('丙', true)] });
    renderPage();
    expect(screen.getByText('2 件待办 · 2 个主题在研究中')).toBeInTheDocument();
  });

  it('待办还没就绪时只报主题数，待办栏出对应空态', () => {
    renderPage();
    expect(screen.getByText('2 个主题在研究中')).toBeInTheDocument();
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
    expect(recent().getByText('打开过的主题、文档和资料会按顺序出现在这里，点一下回到原处。')).toBeInTheDocument();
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
      { kind: 'wiki', key: 'sources/某篇总结.md' },
      { kind: 'wiki', key: 'questions/待研究.md' },
    );
    renderPage();
    const rows = recent().getAllByRole('button').map(el => el.textContent);
    expect(rows).toEqual([
      '研究一主题 · 研究中',
      '稿一文档 · 研究一',
      '没归类的 PDF资料 · PDF · 未归类',
      '归了主题的文章资料 · 网页文章',
      '上下文工程概念',
      '散稿文档',
      '某篇总结内容总结',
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

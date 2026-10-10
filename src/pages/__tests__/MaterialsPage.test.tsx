/**
 * MaterialsPage.test.tsx — 资料列表：两种分段、搜索、排序、筛选、行动作、选中与浮条、删除资料。
 *
 * 索引用真的 buildWikiIndex 喂内存文件，放进主题 / 新建主题 / 删除走真实服务，磁盘命令与归属落库打桩。
 */
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { parsePage } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import { MaterialsPage, type MaterialsFilter } from '../MaterialsPage';

const state = vi.hoisted(() => ({
  root: '/wiki',
  files: new Map<string, string>(),
  index: null as unknown as WikiIndex,
  books: [] as Book[],
  removeBook: vi.fn(async (_id: string) => {}),
  refresh: vi.fn(async () => {}),
  markUserEdit: vi.fn(async () => {}),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  wiki: {
    readFile: vi.fn(),
    writeFile: vi.fn(),
    createFile: vi.fn(),
    deleteFile: vi.fn(),
    seedWiki: vi.fn(async () => {}),
    listTree: vi.fn(),
  },
  handlers: {
    onChangeFilter: vi.fn(),
    onOpenWorkbenchHome: vi.fn(),
    onOpenBook: vi.fn(),
    onOpenPage: vi.fn(),
    onImport: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: unknown) => unknown) => select({ books: state.books, loaded: true, removeBook: state.removeBook }),
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ root: state.root, loadRoot: async () => {}, refreshTree: async () => {} }),
    { getState: () => ({ root: state.root }) },
  ),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index }),
  useWikiIndexStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ index: state.index, indexedRoot: state.root }),
    { getState: () => ({ refresh: state.refresh, index: state.index }) },
  ),
}));
vi.mock('@/services/wiki/wikiService', () => state.wiki);
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));
// 筛选下拉的弹层桩成平铺：选项一直在，直接点
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children: ReactNode }) => <button>{children}</button>,
  PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

const head = (status: string, bookIds: string[] = []) => `---\nstatus: ${status}\nbook_ids: [${bookIds.join(', ')}]\n---\n\n`;
const day = (n: number) => new Date(2026, 8, n).getTime();
const book = (id: string, title: string, format: Book['format'], createdAt: number, extra: Partial<Book> = {}): Book => ({
  id, filePath: `/${id}`, title, author: '', language: 'zh', format, createdAt, firstOpenedAt: 1, ...extra,
});

async function rebuild() {
  state.index = await buildWikiIndex({
    listTree: async () => [...state.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
    readFile: async rel => state.files.get(rel)!,
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  state.books = [
    book('a', '甲文章', 'article', day(1), { sourceUrl: 'https://www.alpha.com/x', firstOpenedAt: null }),
    book('b', '乙书', 'epub', day(2)),
    book('c', '丙报告', 'pdf', day(3), { sourceUrl: 'https://beta.org/r' }),
    book('d', '丁播客', 'transcript', day(4)),
  ];
  state.files = new Map(Object.entries({
    'questions/研究一.md': head('部分回答', ['b', 'c']),
    'questions/研究二.md': head('未解答', ['c']),
    // 丙同时在三个主题的页头里：单一归属下不会再写出这种数据，留着验证界面对存量脏数据的容错（chip 折叠、删除时全摘）
    'questions/研究三.md': `${head('已回答', ['c'])}[[book:c]]`,
  }));
  await rebuild();
  state.wiki.readFile.mockImplementation(async (_root: string, rel: string) => {
    const text = state.files.get(rel);
    if (text === undefined) throw new Error(`not found ${rel}`);
    return text;
  });
  state.wiki.writeFile.mockImplementation(async (_root: string, rel: string, text: string) => { state.files.set(rel, text); });
  state.wiki.createFile.mockImplementation(async (_root: string, rel: string, text: string) => {
    if (state.files.has(rel)) throw new Error('文件已存在');
    state.files.set(rel, text);
  });
});

const renderPage = (filter: MaterialsFilter) => render(<MaterialsPage filter={filter} {...state.handlers} />);
const rowIds = () => [...document.querySelectorAll<HTMLElement>('[data-material-row]')].map(el => el.dataset.materialRow);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-material-row="${id}"]`)!;
const bookIdsOf = (rel: string) => parsePage(state.files.get(rel)!).meta.bookIds;

describe('分段', () => {
  it('未归类：只列不属于任何主题的资料，新→旧，有说明、分段不带计数，不出筛选与所在主题', () => {
    renderPage('unclassified');
    expect(rowIds()).toEqual(['d', 'a']);
    expect(screen.getByRole('tab', { name: /^未归类/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /^未归类/ })).toHaveTextContent(/^未归类$/);
    expect(screen.getByRole('tab', { name: /^全部/ })).toHaveTextContent(/^全部$/);
    expect(screen.getByText('新导入、订阅收录的资料先放在这里。想归类时勾选后放进主题；只想读、不想整理也没关系。')).toBeInTheDocument();
    expect(screen.queryByText('格式')).not.toBeInTheDocument();
    expect(screen.queryByTestId('material-topics')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /^未归类/ }));
    expect(state.handlers.onChangeFilter).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: /^全部/ }));
    expect(state.handlers.onChangeFilter).toHaveBeenCalledWith('all');
    fireEvent.click(within(screen.getByRole('navigation', { name: '资料导航' })).getByRole('button', { name: '工作台' }));
    expect(state.handlers.onOpenWorkbenchHome).toHaveBeenCalledOnce();
  });

  it('全部：所在主题最多两个 chip，多出的折成「…」（悬停列出其余主题），没有主题显示未归类，点 chip 打开主题', () => {
    renderPage('all');
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a']);
    expect(screen.getByText('所有资料都在这里。在主题里「移出」不会删资料；真正删除只能在这里做。')).toBeInTheDocument();

    const topicsOfC = within(within(row('c')).getByTestId('material-topics'));
    expect(topicsOfC.getAllByRole('button')).toHaveLength(2);
    const shown = topicsOfC.getAllByRole('button').map(button => button.getAttribute('title'));
    const rest = ['研究一', '研究二', '研究三'].filter(title => !shown.includes(title));
    expect(topicsOfC.getByText('…')).toHaveAttribute('title', rest.join('、'));
    expect(topicsOfC.queryByText(/\+\d/)).toBeNull();
    expect(within(within(row('a')).getByTestId('material-topics')).getByText('未归类')).toBeInTheDocument();

    fireEvent.click(within(within(row('b')).getByTestId('material-topics')).getByRole('button', { name: '研究一' }));
    expect(state.handlers.onOpenPage).toHaveBeenCalledWith('questions/研究一.md');
  });

  it('行：未读蓝点、来源 · 格式、日期；点标题与「阅读」都进整屏阅读，带上分段', () => {
    renderPage('all');
    expect(within(row('a')).getByRole('img', { name: '未读' })).toBeInTheDocument();
    expect(within(row('b')).queryByRole('img', { name: '未读' })).not.toBeInTheDocument();
    expect(row('a')).toHaveTextContent('alpha.com · 网页文章');
    expect(row('b')).toHaveTextContent('EPUB');
    expect(row('a')).toHaveTextContent('9月1日');

    fireEvent.click(within(row('c')).getByRole('button', { name: '丙报告' }));
    expect(state.handlers.onOpenBook).toHaveBeenCalledWith('c', 'all');
    fireEvent.click(within(row('c')).getByRole('button', { name: '阅读' }));
    expect(state.handlers.onOpenBook).toHaveBeenCalledWith('c', 'all');
    fireEvent.click(screen.getByRole('button', { name: '导入资料' }));
    expect(state.handlers.onImport).toHaveBeenCalledOnce();
  });
});

describe('搜索与排序', () => {
  it('搜索匹配标题或来源；没匹配上写「没有匹配的资料」', () => {
    renderPage('unclassified');
    const search = screen.getByPlaceholderText('搜索标题或来源');
    fireEvent.change(search, { target: { value: 'ALPHA' } });
    expect(rowIds()).toEqual(['a']);
    fireEvent.change(search, { target: { value: '丁' } });
    expect(rowIds()).toEqual(['d']);
    fireEvent.change(search, { target: { value: '不存在' } });
    expect(rowIds()).toEqual([]);
    expect(screen.getByText('没有匹配的资料')).toBeInTheDocument();
  });

  it('未归类清空且没有搜索时写「未归类已清空」', async () => {
    state.files.set('questions/研究二.md', head('未解答', ['c', 'a', 'd']));
    await rebuild();
    renderPage('unclassified');
    expect(screen.getByText('未归类已清空，资料都有主题了')).toBeInTheDocument();
  });

  it('加入时间可切到旧→新', async () => {
    renderPage('all');
    fireEvent.click(screen.getByRole('button', { name: '排序' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: '旧 → 新' }));
    await waitFor(() => expect(rowIds()).toEqual(['a', 'b', 'c', 'd']));
  });
});

describe('筛选', () => {
  it('按格式与主题筛（且），chip 可摘掉，没有「未归入主题」选项', () => {
    renderPage('all');
    expect(screen.queryByText('未归入主题')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('网页文章'));
    expect(rowIds()).toEqual(['a']);
    expect(screen.queryByText(/份资料/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '移除筛选' }));
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a']);

    const option = screen.getAllByText('研究一').find(el => el.closest('[data-slot="command-item"]'))!;
    fireEvent.click(option);
    expect(rowIds()).toEqual(['c', 'b']);
    fireEvent.click(screen.getByText('PDF'));
    expect(rowIds()).toEqual(['c']);
    fireEvent.click(screen.getByRole('button', { name: '清除全部' }));
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe('选中与浮条', () => {
  it('勾选出现浮条，× 取消选择；放进主题… 带上选中的资料', async () => {
    renderPage('unclassified');
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：丁播客' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：甲文章' }));
    const bar = within(screen.getByRole('toolbar', { name: '批量操作' }));
    expect(bar.queryByText(/已选/)).toBeNull();
    expect(screen.getByRole('toolbar', { name: '批量操作' })).not.toHaveTextContent(/\d/);
    expect(row('d')).toHaveAttribute('data-selected', 'true');

    fireEvent.click(bar.getByRole('button', { name: '取消选择' }));
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: '选择：丁播客' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：甲文章' }));
    fireEvent.click(screen.getByRole('button', { name: '放进主题…' }));
    expect(await screen.findByRole('dialog', { name: '放进主题' })).toHaveTextContent('选中的资料只能放进一个主题，放进新主题会从原主题移出。');

    fireEvent.click(screen.getByRole('radio', { name: '研究二' }));
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    await waitFor(() => expect(bookIdsOf('questions/研究二.md')).toEqual(['c', 'd', 'a']));
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument());
  });

  it('新建主题并放入：默认研究中，建好留在列表页并清空选择', async () => {
    renderPage('unclassified');
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：丁播客' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：甲文章' }));
    fireEvent.click(screen.getByRole('button', { name: '新建主题并放入' }));
    const dialog = await screen.findByRole('dialog', { name: '新建主题' });
    expect(within(dialog).getByRole('radio', { name: '研究中' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题名称' }), { target: { value: '新主题' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '新主题的简介' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(state.files.has('questions/新主题.md')).toBe(true));
    expect(bookIdsOf('questions/新主题.md')).toEqual(['d', 'a']);
    expect(parsePage(state.files.get('questions/新主题.md')!).meta.status).toBe('部分回答');
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已新建主题并放入 2 份资料', expect.anything()));
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();
    expect(state.handlers.onOpenPage).not.toHaveBeenCalled();
  });
});

describe('删除资料', () => {
  it('弹窗写主题数与名字，确认后把资料从各主题 book_ids 摘掉再删除', async () => {
    renderPage('all');
    fireEvent.click(within(row('c')).getByRole('button', { name: '更多操作：丙报告' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除资料' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('「丙报告」还在 3 个主题里：');
    expect(dialog).toHaveTextContent('删除后会从这些主题里一起消失。');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除资料' }));
    await waitFor(() => expect(state.removeBook).toHaveBeenCalledWith('c'));
    expect(bookIdsOf('questions/研究一.md')).toEqual(['b']);
    expect(bookIdsOf('questions/研究二.md')).toEqual([]);
    expect(state.toast).toHaveBeenCalledWith('资料已删除');
  });

  it('不在主题里写「不在任何主题里。」；单条「放进主题」写资料标题', async () => {
    renderPage('all');
    fireEvent.click(within(row('a')).getByRole('button', { name: '更多操作：甲文章' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除资料' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('「甲文章」不在任何主题里。');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    fireEvent.click(within(row('a')).getByRole('button', { name: '放进主题' }));
    expect(await screen.findByRole('dialog', { name: '放进主题' })).toHaveTextContent('「甲文章」只能放进一个主题');
  });
});

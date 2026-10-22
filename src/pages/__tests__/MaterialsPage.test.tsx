/**
 * MaterialsPage.test.tsx — 资料列表：一张表、搜索、排序、筛选（含未归类、保留条件）、所在主题面板、选中与浮条、删除资料。
 *
 * 索引用真的 buildWikiIndex 喂内存文件，放进主题 / 新建主题 / 删除走真实服务，磁盘命令与归属落库打桩。
 */
import type { ReactNode } from 'react';
import { cleanup as cleanupRender, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { parsePage } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import { useMaterialsViewStore } from '@/stores/materialsViewStore';
import { MaterialsPage } from '../MaterialsPage';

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
    onOpenTopicsHome: vi.fn(),
    onOpenBook: vi.fn(),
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
    { getState: () => ({ root: state.root, refreshTree: async () => {} }) },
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
  useMaterialsViewStore.setState({ query: '', formats: [], topics: [], sort: 'newest' });
  state.books = [
    book('a', '甲文章', 'article', day(1), { sourceUrl: 'https://www.alpha.com/x', firstOpenedAt: null }),
    book('b', '乙书', 'epub', day(2)),
    book('c', '丙报告', 'pdf', day(3), { sourceUrl: 'https://beta.org/r' }),
    book('d', '丁播客', 'transcript', day(4)),
  ];
  state.files = new Map(Object.entries({
    'questions/研究一.md': head('部分回答', ['b', 'c']),
    'questions/研究二.md': head('未解答'),
    // 正文引用不算归属
    'questions/研究三.md': `${head('已回答')}[[book:c]]`,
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

const renderPage = () => render(<MaterialsPage {...state.handlers} />);
const rowIds = () => [...document.querySelectorAll<HTMLElement>('[data-material-row]')].map(el => el.dataset.materialRow);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-material-row="${id}"]`)!;
const bookIdsOf = (rel: string) => parsePage(state.files.get(rel)!).meta.bookIds;
const topicTrigger = (id: string) => within(row(id)).getByRole('button', { name: /^所在主题：/ });
const filterBar = () => within(screen.getByRole('toolbar', { name: '筛选' }));

describe('一张表', () => {
  it('所有资料新→旧，没有分段与说明文字，表头有标题 / 所在主题 / 加入时间', () => {
    renderPage();
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a']);
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByText(/想归类时勾选后放进主题/)).not.toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '标题' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '所在主题' })).toBeInTheDocument();
    expect(topicTrigger('b')).toHaveAccessibleName('所在主题：研究一，点击更换');
    expect(topicTrigger('a')).toHaveAccessibleName('所在主题：未归类，点击更换');
    // 正文引用不算归属
    expect(topicTrigger('c')).toHaveAccessibleName('所在主题：研究一，点击更换');

    // 页头「‹ 资料」：‹ 回主题首页；Esc / ⌘[ 同样返回
    const nav = within(screen.getByRole('navigation', { name: '资料导航' }));
    expect(nav.getByRole('heading', { level: 1 })).toHaveTextContent('资料');
    fireEvent.click(nav.getByRole('button', { name: '返回主题' }));
    expect(state.handlers.onOpenTopicsHome).toHaveBeenCalledOnce();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.keyDown(window, { key: '[', metaKey: true });
    expect(state.handlers.onOpenTopicsHome).toHaveBeenCalledTimes(3);
  });

  it('行：未读蓝点、来源、日期；点标题与「阅读」都进整屏阅读', () => {
    renderPage();
    expect(within(row('a')).getByRole('img', { name: '未读' })).toBeInTheDocument();
    expect(within(row('b')).queryByRole('img', { name: '未读' })).not.toBeInTheDocument();
    expect(row('a')).toHaveTextContent('alpha.com');
    expect(row('b')).toHaveTextContent('EPUB');
    expect(row('a')).toHaveTextContent('9月1日');

    fireEvent.click(within(row('c')).getByRole('button', { name: '丙报告' }));
    expect(state.handlers.onOpenBook).toHaveBeenCalledWith('c');
    fireEvent.click(within(row('c')).getByRole('button', { name: '阅读' }));
    expect(state.handlers.onOpenBook).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '导入资料' }));
    expect(state.handlers.onImport).toHaveBeenCalledOnce();
  });
});

describe('搜索与排序', () => {
  it('搜索匹配标题或来源；没匹配上写「没有匹配的资料」', () => {
    renderPage();
    const search = screen.getByPlaceholderText('搜索标题或来源');
    fireEvent.change(search, { target: { value: 'ALPHA' } });
    expect(rowIds()).toEqual(['a']);
    fireEvent.change(search, { target: { value: '丁' } });
    expect(rowIds()).toEqual(['d']);
    fireEvent.change(search, { target: { value: '不存在' } });
    expect(rowIds()).toEqual([]);
    expect(screen.getByText('没有匹配的资料')).toBeInTheDocument();
  });

  it('点表头「加入时间」切到旧→新，再点切回', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /加入时间/ }));
    expect(rowIds()).toEqual(['a', 'b', 'c', 'd']);
    fireEvent.click(screen.getByRole('button', { name: /加入时间/ }));
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe('筛选', () => {
  it('点名字只看这一项，勾选框多选；按钮写出选了什么，清除筛选恢复', () => {
    renderPage();
    fireEvent.click(filterBar().getByRole('button', { name: '网页文章' }));
    expect(rowIds()).toEqual(['a']);
    expect(filterBar().getByText('格式：网页文章')).toBeInTheDocument();
    fireEvent.click(filterBar().getByRole('checkbox', { name: '多选：PDF' }));
    expect(rowIds()).toEqual(['c', 'a']);
    // 点名字 = 只看这一种，替换掉多选
    fireEvent.click(filterBar().getByRole('button', { name: 'EPUB 电子书' }));
    expect(rowIds()).toEqual(['b']);

    fireEvent.click(filterBar().getByRole('button', { name: '清除筛选' }));
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a']);
    expect(filterBar().queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument();
  });

  it('「未归类」是主题筛选的第一项，可以和主题多选；全都归类了写「资料都放进主题了」', async () => {
    renderPage();
    const labels = filterBar().getAllByRole('checkbox').map(box => box.getAttribute('aria-label'));
    // 主题组：未归类排第一，后面才是各个主题
    const topicLabels = labels.slice(labels.indexOf('多选：未归类'));
    expect(topicLabels).toEqual(['多选：未归类', '多选：研究二', '多选：研究三', '多选：研究一']);
    fireEvent.click(filterBar().getByRole('button', { name: /^未归类/ }));
    expect(rowIds()).toEqual(['d', 'a']);
    expect(filterBar().getByText('主题：未归类')).toBeInTheDocument();
    fireEvent.click(filterBar().getByRole('checkbox', { name: '多选：研究一' }));
    expect(rowIds()).toEqual(['d', 'c', 'b', 'a']);
    cleanupRender();

    state.files.set('questions/研究二.md', head('未解答', ['a', 'd']));
    await rebuild();
    useMaterialsViewStore.setState({ topics: ['__unclassified'] });
    renderPage();
    expect(screen.getByText('资料都放进主题了')).toBeInTheDocument();
  });

  it('离开页面再回来，搜索、筛选、排序都还在', () => {
    const { unmount } = renderPage();
    fireEvent.change(screen.getByPlaceholderText('搜索标题或来源'), { target: { value: '丙' } });
    fireEvent.click(filterBar().getByRole('button', { name: 'PDF' }));
    fireEvent.click(screen.getByRole('button', { name: /加入时间/ }));
    unmount();

    renderPage();
    expect(screen.getByPlaceholderText('搜索标题或来源')).toHaveValue('丙');
    expect(filterBar().getByText('格式：PDF')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /加入时间/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(rowIds()).toEqual(['c']);
  });
});

describe('所在主题面板', () => {
  it('点开列出全部主题，当前主题打勾；点别的主题就换过去（单一归属）', async () => {
    renderPage();
    fireEvent.click(topicTrigger('b'));
    expect(await screen.findByRole('menuitem', { name: /研究一/ })).toContainElement(screen.getByLabelText('当前主题'));
    fireEvent.click(screen.getByRole('menuitem', { name: '研究二' }));
    await waitFor(() => expect(bookIdsOf('questions/研究二.md')).toEqual(['b']));
    expect(bookIdsOf('questions/研究一.md')).toEqual(['c']);
    expect(state.toast).toHaveBeenCalledWith('已放进「研究二」，并从原主题移出', expect.anything());
  });

  it('输入新名字回车：新建主题并放进去，不要求简介', async () => {
    renderPage();
    fireEvent.click(topicTrigger('a'));
    const input = await screen.findByRole('textbox', { name: '搜索主题' });
    fireEvent.change(input, { target: { value: '新主题' } });
    expect(screen.getByRole('menuitem', { name: '新建主题「新主题」' })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(state.files.has('questions/新主题.md')).toBe(true));
    expect(bookIdsOf('questions/新主题.md')).toEqual(['a']);
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已新建主题「新主题」并放入', expect.anything()));
  });

  it('已在主题里的出「移出主题，回到未归类」；未归类的不出', async () => {
    renderPage();
    fireEvent.click(topicTrigger('a'));
    await screen.findByRole('textbox', { name: '搜索主题' });
    expect(screen.queryByRole('menuitem', { name: '移出主题，回到未归类' })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('textbox', { name: '搜索主题' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '搜索主题' })).not.toBeInTheDocument());

    fireEvent.click(topicTrigger('b'));
    fireEvent.click(await screen.findByRole('menuitem', { name: '移出主题，回到未归类' }));
    await waitFor(() => expect(bookIdsOf('questions/研究一.md')).toEqual(['c']));
    expect(state.toast).toHaveBeenCalledWith('已移出主题，资料回到了「未归类」', expect.anything());
  });

  it('「⋯」里的「放进主题…」打开这一行的主题面板', async () => {
    renderPage();
    fireEvent.click(within(row('a')).getByRole('button', { name: '更多操作：甲文章' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '放进主题…' }));
    expect(await screen.findByRole('textbox', { name: '搜索主题' })).toBeInTheDocument();
    expect(topicTrigger('a')).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('选中与浮条', () => {
  it('勾选出现浮条（不报数），× 取消选择；全选勾上当前列出的全部', () => {
    renderPage();
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：丁播客' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：甲文章' }));
    const bar = screen.getByRole('toolbar', { name: '批量操作' });
    expect(bar).not.toHaveTextContent(/\d|已选/);
    expect(row('d')).toHaveAttribute('data-selected', 'true');
    expect(within(bar).queryByText('新建主题并放入')).not.toBeInTheDocument();

    fireEvent.click(within(bar).getByRole('button', { name: '取消选择' }));
    expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: '全选' }));
    expect(screen.getAllByRole('checkbox', { name: /^选择：/ }).every(box => box.getAttribute('aria-checked') === 'true')).toBe(true);
  });

  it('放进主题…：同一个主题面板，选好后清空选择', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：丁播客' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：甲文章' }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: '批量操作' })).getByRole('button', { name: /放进主题/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '研究二' }));
    await waitFor(() => expect(bookIdsOf('questions/研究二.md')).toEqual(['d', 'a']));
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument());
  });

  it('批量删除：确认框不报数，确认后逐个删除并从主题摘掉', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：乙书' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：甲文章' }));
    fireEvent.click(within(screen.getByRole('toolbar', { name: '批量操作' })).getByRole('button', { name: '删除' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('删除选中的资料？');
    expect(dialog).not.toHaveTextContent(/\d/);

    fireEvent.click(within(dialog).getByRole('button', { name: '删除资料' }));
    await waitFor(() => expect(state.removeBook).toHaveBeenCalledTimes(2));
    expect(state.removeBook).toHaveBeenCalledWith('b');
    expect(state.removeBook).toHaveBeenCalledWith('a');
    expect(bookIdsOf('questions/研究一.md')).toEqual(['c']);
    expect(state.toast).toHaveBeenCalledWith('资料已删除');
  });
});

describe('删除资料', () => {
  it('「⋯ → 删除资料」：弹窗写所在主题，确认后从主题 book_ids 摘掉再删除', async () => {
    renderPage();
    fireEvent.click(within(row('c')).getByRole('button', { name: '更多操作：丙报告' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除资料' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('「丙报告」还在主题「研究一」里，删除后会从这个主题里一起消失。');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除资料' }));
    await waitFor(() => expect(state.removeBook).toHaveBeenCalledWith('c'));
    expect(bookIdsOf('questions/研究一.md')).toEqual(['b']);
    expect(state.toast).toHaveBeenCalledWith('资料已删除');
  });

  it('不在主题里写「不在任何主题里。」', async () => {
    renderPage();
    fireEvent.click(within(row('a')).getByRole('button', { name: '更多操作：甲文章' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除资料' }));
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('「甲文章」不在任何主题里。删除后无法恢复。');
  });
});

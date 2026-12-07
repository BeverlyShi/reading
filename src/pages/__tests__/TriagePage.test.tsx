/**
 * TriagePage.test.tsx — 待整理：只列还没放进主题的资料、搜索、格式筛选、排序、「放进主题」面板（选主题 / 回车新建）、多选浮条。
 *
 * 索引用真的 buildWikiIndex 喂内存文件，放进主题 / 新建主题 / 删除走真实服务，磁盘命令与归属落库打桩。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { parsePage } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import { TriagePage } from '../TriagePage';
import { __resetWikiLayoutV2Cache, setWikiLayoutV2Cached } from '@/services/wiki/wikiLayoutFlag';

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
    onOpenBook: vi.fn(),
  },
}));

vi.mock('sonner', () => ({ toast: state.toast }));
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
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

const renderPage = () => render(<TriagePage {...state.handlers} />);
const rowIds = () => [...document.querySelectorAll<HTMLElement>('[data-material-row]')].map(el => el.dataset.materialRow);
const row = (id: string) => document.querySelector<HTMLElement>(`[data-material-row="${id}"]`)!;
const bookIdsOf = (rel: string) => parsePage(state.files.get(rel)!).meta.bookIds;
const assign = (title: string) => screen.getByRole('button', { name: `把「${title}」放进主题` });

describe('主题即文件夹布局', () => {
  it('归属按原文所在文件夹：主题文件夹里的不列，待整理里的列；原文文件不见了（rel_path 为空）的标出来', async () => {
    setWikiLayoutV2Cached('/wiki', true);
    try {
      state.books = [
        book('a', '甲文章', 'article', day(1)),
        book('b', '乙书', 'epub', day(2), { relPath: '研究一/乙书.epub' }),
        book('d', '丁播客', 'transcript', day(4), { relPath: '待整理/丁播客.md' }),
      ];
      state.files = new Map([['研究一/主题.md', head('部分回答')]]);
      state.index = await buildWikiIndex({
        listTree: async () => [...state.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
        readFile: async rel => state.files.get(rel)!,
      }, { bookLocations: new Map([['b', '研究一/乙书.epub'], ['d', '待整理/丁播客.md']]) });
      renderPage();
      expect(rowIds()).toEqual(['d', 'a']);
      expect(within(row('a')).getByText('文件不见了')).toBeInTheDocument();
      expect(within(row('d')).queryByText('文件不见了')).not.toBeInTheDocument();
    } finally {
      __resetWikiLayoutV2Cache();
    }
  });
});

describe('列表', () => {
  it('只列还没放进主题的资料，新→旧；正文里引用不算放进主题', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('待整理');
    expect(rowIds()).toEqual(['d', 'a']);
    expect(screen.getByRole('columnheader', { name: '所在主题' })).toBeInTheDocument();
    expect(within(row('a')).getByTestId('material-topic')).toHaveTextContent('待整理');
    expect(screen.queryByRole('button', { name: '导入资料' })).not.toBeInTheDocument();
  });

  it('按格式筛选，「清除筛选」复原', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '格式' }));
    fireEvent.click(screen.getByRole('button', { name: '网页文章' }));
    expect(rowIds()).toEqual(['a']);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(rowIds()).toEqual(['d', 'a']);
  });

  it('点标题与「阅读」进整屏阅读；未读有蓝点', () => {
    renderPage();
    expect(within(row('a')).getByRole('img', { name: '未读' })).toBeInTheDocument();
    fireEvent.click(within(row('a')).getByTitle('甲文章'));
    fireEvent.click(within(row('d')).getByRole('button', { name: '阅读' }));
    expect(state.handlers.onOpenBook.mock.calls).toEqual([['a'], ['d']]);
  });

  it('搜索标题或来源；点「加入时间」切旧→新', () => {
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索标题或来源' }), { target: { value: 'alpha' } });
    expect(rowIds()).toEqual(['a']);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索标题或来源' }), { target: { value: '没有这篇' } });
    expect(screen.getByText('没有匹配的资料')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索标题或来源' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /加入时间/ }));
    expect(rowIds()).toEqual(['a', 'd']);
  });

  it('都放进主题了写「都整理好了」', () => {
    state.files.set('questions/研究二.md', head('未解答', ['a', 'd']));
    return rebuild().then(() => {
      renderPage();
      expect(rowIds()).toEqual([]);
      expect(screen.getByText('都整理好了，没有待整理的资料')).toBeInTheDocument();
    });
  });
});

describe('放进主题', () => {
  it('行尾「放进主题」列出全部主题，选一个就放进去，没有「移出主题」', async () => {
    renderPage();
    fireEvent.click(assign('甲文章'));
    expect(await screen.findByRole('textbox', { name: '搜索主题' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /移出主题/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '研究二' }));
    await waitFor(() => expect(bookIdsOf('questions/研究二.md')).toEqual(['a']));
    expect(state.toast).toHaveBeenCalledWith('已放进「研究二」', expect.anything());
  });

  it('输入新名字回车：新建主题并放进去', async () => {
    renderPage();
    fireEvent.click(assign('丁播客'));
    const input = await screen.findByRole('textbox', { name: '搜索主题' });
    fireEvent.change(input, { target: { value: '新主题' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(state.files.has('questions/新主题.md')).toBe(true));
    expect(bookIdsOf('questions/新主题.md')).toEqual(['d']);
  });

  it('多选后浮条「放进主题…」一次放进去并清空选择', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：丁播客' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '选择：甲文章' }));
    const bar = screen.getByRole('toolbar', { name: '批量操作' });
    expect(bar).not.toHaveTextContent(/\d/);
    fireEvent.click(within(bar).getByRole('button', { name: /放进主题/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '研究二' }));
    await waitFor(() => expect(bookIdsOf('questions/研究二.md')).toEqual(['d', 'a']));
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: '批量操作' })).not.toBeInTheDocument());
  });
});

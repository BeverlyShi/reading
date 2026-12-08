/**
 * QuestionsPage.test.tsx — 主题首页：状态筛选 / 排序 / 搜索、卡片菜单（固定、改状态、删除、原地重命名）、
 * 新建主题、页头、旧分组横幅与迁移、地图开关、多选（勾选 / 区间 / 批量改状态 / 批量删除）。
 * 2026-10-22 起首页只留文件夹布局、不再按状态分组（列表 / 看板 / 分组条退役）。
 *
 * 索引用真的 buildWikiIndex 喂内存文件（文档数、归属口径都走真实计算），磁盘命令与归属落库打桩，
 * 固定主题用真 store（它只是 localStorage 偏好）。
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { QuestionsPage } from '../QuestionsPage';

const state = vi.hoisted(() => ({
  root: '/test-wiki' as string | null,
  files: new Map<string, { text: string; mtimeMs: number }>(),
  index: null as unknown as WikiIndex,
  books: [] as Book[],
  loaded: true,
  topics: [] as Array<{ id: string; name: string; source: 'user' }>,
  refreshTree: vi.fn(async () => {}),
  refreshIndex: vi.fn(async () => {}),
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
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (s: unknown) => unknown) => select({ refreshTree: state.refreshTree }),
}));
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, reviewStates: new Map(), refresh: state.refreshIndex }),
  useWikiIndexStore: (select: (s: unknown) => unknown) => select({ indexedRoot: state.root }),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: Object.assign(
    (select: (s: unknown) => unknown) => select({ books: state.books, loaded: state.loaded }),
    { getState: () => ({ books: state.books }) },
  ),
}));
vi.mock('@/services/wiki/wikiService', () => state.wiki);
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));
vi.mock('@/services/bookService', () => ({ getAllTopics: async () => state.topics }));
vi.mock('@/components/wiki/WikiTabShared', () => ({
  useWikiTree: () => ({ root: state.root }),
  WikiRootPrompt: () => <div>选择知识库目录</div>,
}));
vi.mock('@/components/wiki/useRelationMap', () => ({
  useRelationMap: () => ({ graph: { nodes: [], edges: [] }, root: state.root, loading: false, error: null, canPrune: true }),
}));
vi.mock('@/components/wiki/KnowledgeMap', () => ({
  KnowledgeMap: ({ centerId, embedded, onOpenBook }: { centerId?: string; embedded?: boolean; onOpenBook: (id: string) => void }) => (
    <div data-testid="knowledge-map" data-center={centerId ?? ''} data-embedded={String(!!embedded)}>
      <button onClick={() => onOpenBook('b1')}>地图里的书</button>
    </div>
  ),
}));

const head = (status: string, bookIds: string[] = []) => `---\nstatus: ${status}\nbook_ids: [${bookIds.join(', ')}]\n---\n\n`;

const book = (id: string, format: Book['format'], createdAt: number, firstOpenedAt: number | null = 1): Book => ({
  id, filePath: `/${id}`, title: `资料${id}`, author: '', language: 'zh', format, createdAt, firstOpenedAt,
});

const handlers = {
  onOpenPage: vi.fn(),
  onOpenBook: vi.fn(),
};

const renderPage = () => render(<QuestionsPage {...handlers} />);
const grid = () => screen.getByRole('region', { name: '全部主题' });
const cards = () => [...grid().querySelectorAll<HTMLElement>('[data-topic-card]')].map(el => el.dataset.topicCard);
const card = (rel: string) => document.querySelector<HTMLElement>(`[data-topic-card="${rel}"]`)!;
/** 页头「状态」下拉：按钮名在筛着时带上所选状态（「按状态筛选：研究中」） */
const filterTrigger = () => screen.getByRole('button', { name: /^按状态筛选/ });
const openFilter = async () => {
  if (!screen.queryByRole('menu')) fireEvent.click(filterTrigger());
  return screen.findByRole('menu');
};
const closeFilter = async () => {
  if (screen.queryByRole('menu')) fireEvent.click(filterTrigger());
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};
/** 勾 / 取消勾一个状态（下拉可多选，勾完不关），再把菜单收起 */
const pickFilter = async (name: string) => {
  fireEvent.click(within(await openFilter()).getByRole('menuitemcheckbox', { name }));
  await closeFilter();
};
const clearFilter = async () => {
  fireEvent.click(within(await openFilter()).getByRole('menuitem', { name: '清除筛选' }));
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};
const renameInput = () => screen.getByRole('textbox', { name: '主题名称' });
/** 页头归属到 topic、正文也引用它的总结 */
const draft = (topic: string) => `---\nrelations:\n  parent:\n    - ${topic}\n---\n\n[[${topic}]]`;

const openMenu = async (title: string) => {
  fireEvent.click(screen.getByRole('button', { name: `主题操作：${title}` }));
  return await screen.findByRole('menu');
};

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  state.root = '/test-wiki';
  state.loaded = true;
  state.topics = [];
  state.files = new Map(Object.entries({
    'questions/研究一.md': { text: head('部分回答', ['b1', 'b2']), mtimeMs: 3 },
    'questions/研究二.md': { text: head('部分回答'), mtimeMs: 5 },
    'questions/待办.md': { text: head('未解答', ['b3']), mtimeMs: 4 },
    'questions/完成.md': { text: head('已回答'), mtimeMs: 2 },
    // 稿一页头归属研究一；稿二只在正文里引用两个主题，不属于任何主题（引用不算归属）
    '输出/稿一.md': { text: draft('研究一'), mtimeMs: 1 },
    '输出/稿二.md': { text: '[[研究一]] [[待办]]', mtimeMs: 1 },
  }));
  const tree = async () => [...state.files.entries()].map(([relPath, f]) => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: f.mtimeMs }));
  state.index = await buildWikiIndex({ listTree: tree, readFile: async rel => state.files.get(rel)!.text });
  state.books = [
    book('b1', 'article', 3, null), book('b2', 'epub', 2), book('b3', 'pdf', 2),
    book('b4', 'article', 9, null), book('b5', 'transcript', 5), book('b6', 'epub', 1), book('b7', 'pdf', 7),
  ];
  state.wiki.listTree.mockImplementation(tree);
  state.wiki.readFile.mockImplementation(async (_root: string, rel: string) => {
    const f = state.files.get(rel);
    if (!f) throw new Error(`not found ${rel}`);
    return f.text;
  });
  state.wiki.writeFile.mockImplementation(async (_root: string, rel: string, text: string) => { state.files.set(rel, { text, mtimeMs: 10 }); });
  state.wiki.createFile.mockImplementation(async (_root: string, rel: string, text: string) => {
    if (state.files.has(rel)) throw new Error('文件已存在');
    state.files.set(rel, { text, mtimeMs: 10 });
  });
  state.wiki.deleteFile.mockImplementation(async (_root: string, rel: string) => { state.files.delete(rel); });
  useTopicPinsStore.setState({ pins: { '/test-wiki': [] }, topicsOpen: false });
});

describe('状态筛选与排序', () => {
  it('默认全部：一个栅格按最近编辑倒序列出全部主题（含阶段完成），卡片标题前带状态圈，没有分组条、不报数', async () => {
    renderPage();
    // 原来页头下那一排分段筛选已去掉
    expect(document.querySelector('[role="group"][aria-label="按状态筛选"]')).toBeNull();
    expect(filterTrigger()).toHaveAccessibleName('按状态筛选');
    expect(filterTrigger()).toHaveTextContent(/^状态$/);
    const menu = await openFilter();
    const items = within(menu).getAllByRole('menuitemcheckbox');
    expect(items.map(b => b.textContent)).toEqual(['研究中', '待研究', '阶段完成']);
    expect(items.map(b => b.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
    expect(items[0].querySelector('[data-status-ring="部分回答"]')).not.toBeNull();
    expect(menu.textContent).not.toMatch(/\d/);
    await closeFilter();
    expect(document.querySelector('[data-topic-section]')).toBeNull();
    expect(cards()).toEqual(['questions/研究二.md', 'questions/待办.md', 'questions/研究一.md', 'questions/完成.md']);
    expect(card('questions/完成.md').querySelector('[data-status-ring="已回答"]')).not.toBeNull();
    expect(card('questions/待办.md').querySelector('[data-status-ring="未解答"]')).not.toBeNull();
  });

  it('勾某个状态只留该状态的主题、按钮带上所选状态、筛选落盘，重新打开页面还在；可多选，清除筛选回到全部', async () => {
    const first = renderPage();
    await pickFilter('研究中');
    expect(filterTrigger()).toHaveAccessibleName('按状态筛选：研究中');
    expect(filterTrigger()).toHaveTextContent('研究中');
    expect(cards()).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!)).toEqual({ statuses: ['部分回答'], sort: 'recent' });
    first.unmount();

    renderPage();
    expect(cards()).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    await pickFilter('阶段完成');
    expect(filterTrigger()).toHaveAccessibleName('按状态筛选：研究中、阶段完成');
    expect(cards()).toEqual(['questions/研究二.md', 'questions/研究一.md', 'questions/完成.md']);
    await clearFilter();
    expect(filterTrigger()).toHaveAccessibleName('按状态筛选');
    expect(cards()).toHaveLength(4);
  });

  it('三个状态全勾等于不筛：按钮回到默认、存成空', async () => {
    renderPage();
    await pickFilter('研究中');
    await pickFilter('待研究');
    await pickFilter('阶段完成');
    expect(filterTrigger()).toHaveAccessibleName('按状态筛选');
    expect(cards()).toHaveLength(4);
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!)).toEqual({ statuses: [], sort: 'recent' });
  });

  it('筛到空时提示「这个状态下还没有主题」', async () => {
    state.index = { ...state.index, byType: { ...state.index.byType, question: state.index.byType.question.filter(p => p.title !== '待办') } };
    renderPage();
    await pickFilter('待研究');
    expect(within(grid()).getByText('这个状态下还没有主题')).toBeInTheDocument();
  });

  it('搜索在当前筛选内按标题包含过滤，没有匹配时提示', async () => {
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题和资料' }), { target: { value: '研究' } });
    expect(cards()).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    await pickFilter('阶段完成');
    expect(within(grid()).getByText('没有匹配的主题')).toBeInTheDocument();
  });

  it('「排序」下拉：选名称按中文名称排、按钮名跟着变、落盘；当前项打钩', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '排序：最近编辑' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitemradio', { name: '最近编辑' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '名称' }));
    expect(cards()).toEqual(['questions/待办.md', 'questions/完成.md', 'questions/研究二.md', 'questions/研究一.md']);
    expect(screen.getByRole('button', { name: '排序：名称' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!)).toEqual({ statuses: [], sort: 'name' });
  });

  it('页头没有「显示」面板与布局切换（列表 / 看板已退役）', () => {
    renderPage();
    expect(screen.queryByRole('button', { name: /^显示/ })).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('卡片不写资料数与文档数，纸张露出资料；点文件夹打开主题，点标题进入改名', () => {
    renderPage();
    for (const rel of ['questions/研究一.md', 'questions/待办.md', 'questions/研究二.md']) {
      expect(card(rel)).not.toHaveTextContent(/份资料|篇文档|篇主题页/);
    }
    expect(card('questions/研究一.md').querySelectorAll('.topic-folder__paper--typed')).toHaveLength(2);
    expect(card('questions/研究二.md').querySelector('.topic-folder__paper--typed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重命名：研究一' }));
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
    expect(renameInput()).toHaveValue('研究一');
    expect(card('questions/研究一.md')).toHaveAttribute('draggable', 'false');
    fireEvent.keyDown(renameInput(), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: '主题名称' })).toBeNull();
    fireEvent.click(card('questions/研究一.md').querySelector('.topic-folder')!);
    expect(handlers.onOpenPage).toHaveBeenCalledWith('questions/研究一.md');
  });

  it('卡片可拖：dataTransfer 带主题 rel', () => {
    renderPage();
    const setData = vi.fn();
    fireEvent.dragStart(card('questions/研究一.md'), { dataTransfer: { setData, effectAllowed: '' } });
    expect(setData).toHaveBeenCalledWith('application/x-wenji-topic', 'questions/研究一.md');
  });
});

describe('卡片菜单', () => {
  it('固定到侧栏：进固定列表、展开侧栏子列表、副标题出图钉；再开菜单变成取消固定', async () => {
    renderPage();
    const menu = await openMenu('研究一');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '固定到侧栏' }));
    expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/研究一.md']);
    expect(useTopicPinsStore.getState().topicsOpen).toBe(true);
    expect(within(card('questions/研究一.md')).getByRole('img', { name: '已固定到侧栏' })).toBeInTheDocument();

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const again = await openMenu('研究一');
    fireEvent.click(within(again).getByRole('menuitem', { name: '从侧栏取消固定' }));
    expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual([]);
  });

  it('改状态：当前项打钩；改为阶段完成写页头、带撤销 toast', async () => {
    renderPage();
    const menu = await openMenu('研究一');
    expect(within(menu).getByRole('menuitemradio', { name: '研究中' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '阶段完成' }));

    await waitFor(() => expect(state.wiki.writeFile).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.stringContaining('status: 已回答')));
    expect(state.markUserEdit).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.any(String));
    expect(state.refreshIndex).toHaveBeenCalled();
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('「研究一」改为阶段完成', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) })));

    const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
    options.action.onClick();
    await waitFor(() => expect(state.files.get('questions/研究一.md')!.text).toContain('status: 部分回答'));
  });

  it('删除弹窗按归属本主题的文档与资料计数；确认后连文档一起删、摘掉固定、可撤销', async () => {
    useTopicPinsStore.setState({ pins: { '/test-wiki': ['questions/研究一.md'] } });
    renderPage();
    const menu = await openMenu('研究一');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除主题' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('删除主题「研究一」？')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('归属它的 1 个页面会一起删除。里面的 2 份资料不会删，只是不再属于这个主题，其中 2 份会放进「待整理」。');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除主题' }));
    await waitFor(() => expect(state.wiki.deleteFile).toHaveBeenCalledTimes(2));
    expect(state.wiki.deleteFile).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md');
    expect(state.wiki.deleteFile).toHaveBeenCalledWith('/test-wiki', '输出/稿一.md');
    expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual([]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(state.toast).toHaveBeenCalledWith('已删除主题「研究一」，资料都还在', expect.objectContaining({ action: expect.anything() }));

    const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
    options.action.onClick();
    await waitFor(() => expect(state.files.has('输出/稿一.md')).toBe(true));
    expect(state.files.get('questions/研究一.md')!.text).toBe(head('部分回答', ['b1', 'b2']));
    await waitFor(() => expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/研究一.md']));
  });

  it('没有文档也没有独占资料时省略对应半句', async () => {
    renderPage();
    const menu = await openMenu('研究二');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除主题' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('里面的 0 份资料不会删，只是不再属于这个主题。');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(state.wiki.deleteFile).not.toHaveBeenCalled();
  });

  it('重命名：标题原地变输入框、预填原标题，重名报错不提交；回车改名后改写链接并同步固定列表，不弹成功提示', async () => {
    useTopicPinsStore.setState({ pins: { '/test-wiki': ['questions/研究一.md'] } });
    renderPage();
    const menu = await openMenu('研究一');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '重命名' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const input = within(card('questions/研究一.md')).getByRole('textbox', { name: '主题名称' });
    expect(input).toHaveValue('研究一');
    // 菜单关闭不把焦点还给「⋯」：输入框保持聚焦
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(input).toHaveFocus();

    fireEvent.change(input, { target: { value: '研究二' } });
    expect(within(card('questions/研究一.md')).getByRole('alert')).toHaveTextContent('已有同名主题「研究二」');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(state.wiki.createFile).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '新名字' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '主题名称' })).toBeNull());
    expect(state.files.has('questions/研究一.md')).toBe(false);
    expect(state.files.has('questions/新名字.md')).toBe(true);
    expect(state.files.get('输出/稿二.md')!.text).toBe('[[新名字]] [[待办]]');
    expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/新名字.md']);
    expect(state.refreshTree).toHaveBeenCalled();
    expect(state.refreshIndex).toHaveBeenCalled();
    expect(state.toast.success).not.toHaveBeenCalled();
  });

  it('同时只改一个：开始改另一个主题，前一个收起；搜索时也收起', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '重命名：研究一' }));
    fireEvent.click(screen.getByRole('button', { name: '重命名：待办' }));
    expect(screen.getAllByRole('textbox', { name: '主题名称' })).toHaveLength(1);
    expect(renameInput()).toHaveValue('待办');
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题和资料' }), { target: { value: '待' } });
    expect(screen.queryByRole('textbox', { name: '主题名称' })).toBeNull();
  });
});

describe('新建主题', () => {
  it('顶部按钮默认待研究；创建后留在首页，toast 可撤销', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '新建主题' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).not.toHaveTextContent('用一个你想弄清楚的问题来命名。');
    expect(within(dialog).getByRole('radio', { name: '待研究' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('button', { name: '创建' })).toBeDisabled();

    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题名称' }), { target: { value: '系统思维' } });
    expect(within(dialog).getByRole('button', { name: '创建' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '怎么用系统的眼光看问题' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(state.wiki.createFile).toHaveBeenCalledWith('/test-wiki', 'questions/系统思维.md', expect.any(String)));
    await waitFor(() => expect(state.wiki.createFile).toHaveBeenCalledWith('/test-wiki', '主题介绍.md', expect.stringContaining('- [[系统思维]]（待研究）：怎么用系统的眼光看问题\n')));
    const document = JSON.parse(state.files.get('questions/系统思维.md')!.text);
    expect(document).toMatchObject({ format: 'reading-topic', version: 1, head: expect.stringContaining('status: 未解答\n') });
    expect(state.markUserEdit).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
    expect(state.toast).toHaveBeenCalledWith('已新建主题', expect.objectContaining({ action: expect.anything() }));

    const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
    options.action.onClick();
    await waitFor(() => expect(state.wiki.deleteFile).toHaveBeenCalledWith('/test-wiki', 'questions/系统思维.md'));
  });

  it('筛着某个状态时新建默认该状态；失败保留输入', async () => {
    state.wiki.createFile.mockRejectedValueOnce(new Error('文件已存在'));
    renderPage();
    await pickFilter('研究中');
    fireEvent.click(screen.getByRole('button', { name: '新建主题' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: '研究中' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题名称' }), { target: { value: '系统思维' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '简介' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith('文件已存在'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: '主题名称' })).toHaveValue('系统思维');
    expect(within(dialog).getByRole('textbox', { name: '主题简介' })).toHaveValue('简介');
    const content = (state.wiki.createFile.mock.calls[0] as unknown as [string, string, string])[2];
    expect(JSON.parse(content).head).toContain('status: 部分回答\n');
  });

  it('新建的主题不在当前筛选里：建好后清掉筛选、回到全部', async () => {
    renderPage();
    await pickFilter('阶段完成');
    fireEvent.click(screen.getByRole('button', { name: '新建主题' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: '待研究' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题名称' }), { target: { value: '系统思维' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '简介' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(filterTrigger()).toHaveAccessibleName('按状态筛选'));
  });
});

describe('原生主题（回归）', () => {
  it('只有页头块列表 book_ids 算资料，正文 wikiLink book: 只是引用：卡片纸张露出 1 份资料', async () => {
    state.files.set('questions/研究一.md', { text: head('部分回答'), mtimeMs: 3 });
    state.files.set('questions/待办.md', { text: head('未解答', ['b3']), mtimeMs: 4 });
    const rebuild = async () => {
      state.index = await buildWikiIndex({
        listTree: async () => [...state.files.entries()].map(([relPath, f]) => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: f.mtimeMs })),
        readFile: async rel => state.files.get(rel)!.text,
      });
    };

    state.files.set('questions/原生主题.md', {
      text: serializeNativeTopic({ format: 'reading-topic', version: 1, head: '---\nstatus: 未解答\nbook_ids:\n  - b1\n---\n', doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'wikiLink', attrs: { target: 'book:b2', bookId: 'b2', raw: '[[book:b2|x]]', alias: 'x' } }] }] } }),
      mtimeMs: 6,
    });
    await rebuild();
    renderPage();
    expect(card('questions/原生主题.md').querySelectorAll('.topic-folder__paper--typed')).toHaveLength(1);
  });
});

describe('页头', () => {
  it('页头不显示页名（只留读屏用的隐藏 h1）；没有跨主题的「资料」入口，资料托盘与导入已搬走', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: '主题' })).toHaveClass('sr-only');
    expect(screen.queryByRole('navigation', { name: '主题首页导航' })).toBeNull();
    expect(screen.queryByRole('button', { name: '资料' })).toBeNull();
    expect(screen.queryByRole('region', { name: '资料' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^未归类|^全部资料|导入资料/ })).toBeNull();
  });
});

describe('旧分组横幅', () => {
  beforeEach(() => {
    state.topics = [
      { id: 'g1', name: '投资', source: 'user' },
      { id: 'g2', name: '待办', source: 'user' },
      { id: 'g3', name: '空的', source: 'user' },
    ];
    state.books = state.books.map(b => ({ ...b, topicId: b.id === 'b4' || b.id === 'b5' ? 'g1' : b.id === 'b6' ? 'g2' : null }));
  });

  it('有非空旧分组且没打标记时显示；「以后再说」打标记收起，可撤销', async () => {
    renderPage();
    const banner = await screen.findByRole('region', { name: '旧分组' });
    expect(banner).toHaveTextContent('书库里还有合并前的旧分组，是之前的整理成果。可以把它们转成「待研究」主题，资料会一起放进去。');
    expect(banner).not.toHaveTextContent(/\d/);

    fireEvent.click(within(banner).getByRole('button', { name: '以后再说' }));
    expect(screen.queryByRole('region', { name: '旧分组' })).toBeNull();
    expect(JSON.parse(localStorage.getItem('wenji.legacyGroups')!)).toEqual({ '/test-wiki': 'dismissed' });
    const [message, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
    expect(message).toBe('横幅已收起');
    options.action.onClick();
    expect(await screen.findByRole('region', { name: '旧分组' })).toBeInTheDocument();
  });

  it('打过标记、或只有空分组时不显示；地图视图也不显示', async () => {
    localStorage.setItem('wenji.legacyGroups', JSON.stringify({ '/test-wiki': 'migrated' }));
    const first = renderPage();
    await waitFor(() => expect(grid()).toBeInTheDocument());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByRole('region', { name: '旧分组' })).toBeNull();
    first.unmount();

    localStorage.clear();
    state.books = state.books.map(b => ({ ...b, topicId: null }));
    renderPage();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByRole('region', { name: '旧分组' })).toBeNull();
  });

  it('迁移弹窗默认勾非空组；确认后建主题、跳过重名、打标记，toast 报未归类变化并可撤销', async () => {
    renderPage();
    fireEvent.click(within(await screen.findByRole('region', { name: '旧分组' })).getByRole('button', { name: '选择要转的分组' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: /投资/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('checkbox', { name: /待办/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('checkbox', { name: /空的/ })).toHaveAttribute('aria-checked', 'false');
    expect(within(dialog).getByRole('checkbox', { name: /空的/ })).toHaveTextContent('空分组');
    expect(within(dialog).getByRole('checkbox', { name: /投资/ })).not.toHaveTextContent(/\d/);
    expect(within(dialog).queryByText(/已选/)).toBeNull();

    fireEvent.click(within(dialog).getByRole('button', { name: '转成待研究主题' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(state.wiki.createFile).toHaveBeenCalledOnce();
    expect(state.wiki.createFile).toHaveBeenCalledWith('/test-wiki', 'questions/投资.md', expect.stringContaining('b4'));
    expect(JSON.parse(localStorage.getItem('wenji.legacyGroups')!)).toEqual({ '/test-wiki': 'migrated' });
    expect(state.toast).toHaveBeenCalledWith('已新建 1 个待研究主题，未归类从 4 份降到 2 份，1 个重名已跳过', expect.objectContaining({ action: expect.anything() }));
    expect(screen.queryByRole('region', { name: '旧分组' })).toBeNull();

    const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
    options.action.onClick();
    await waitFor(() => expect(state.wiki.deleteFile).toHaveBeenCalledWith('/test-wiki', 'questions/投资.md'));
    await waitFor(() => expect(localStorage.getItem('wenji.legacyGroups')).toBe('{}'));
  });
});

describe('地图视图', () => {
  it('切到地图：返回按钮代替地图开关、新建主题收起，搜索框、排序与状态筛选收起，嵌入无中心的整库地图，书点开进整屏阅读；切回文件夹', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    // 地图是整页：左上角换成返回，不再有新建主题
    expect(screen.queryByRole('button', { name: '地图' })).toBeNull();
    expect(screen.queryByRole('button', { name: '新建主题' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: '搜索主题和资料' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^排序/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^按状态筛选/ })).toBeNull();
    const map = screen.getByTestId('knowledge-map');
    expect(map).toHaveAttribute('data-center', '');
    expect(map).toHaveAttribute('data-embedded', 'true');
    expect(screen.queryByRole('region', { name: '全部主题' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '地图里的书' }));
    expect(handlers.onOpenBook).toHaveBeenCalledWith('b1');

    fireEvent.click(screen.getByRole('button', { name: '主题' }));
    expect(screen.queryByTestId('knowledge-map')).toBeNull();
    expect(screen.getByRole('button', { name: '地图' })).toHaveAttribute('aria-pressed', 'false');
    expect(grid()).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay') ?? '{}')).not.toHaveProperty('map');
  });

  it('没选 wiki 目录时主题区给引导', () => {
    state.root = null;
    renderPage();
    expect(screen.getByText('选择知识库目录')).toBeInTheDocument();
  });
});

describe('多选', () => {
  const checkbox = (name: string, scope: HTMLElement = document.body) => within(scope).getByRole('checkbox', { name });
  const bar = () => screen.queryByRole('toolbar', { name: '所选主题操作' });
  const isChecked = (name: string, scope?: HTMLElement) => checkbox(name, scope).getAttribute('aria-checked');
  const search = () => screen.getByRole('textbox', { name: '搜索主题和资料' });

  describe('文件夹', () => {
    it('卡片勾选框切换选中；有选中时点文件夹是切换不打开', () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究一'));
      expect(card('questions/研究一.md')).toHaveAttribute('data-selected', 'true');
      expect(bar()).not.toBeNull();
      fireEvent.click(card('questions/待办.md').querySelector('.topic-folder')!);
      expect(handlers.onOpenPage).not.toHaveBeenCalled();
      expect(isChecked('选择：待办')).toBe('true');
      fireEvent.click(checkbox('选择：研究一'));
      expect(card('questions/研究一.md')).not.toHaveAttribute('data-selected');
    });

    it('点勾选框选中、出现操作条（不报数）；有选中时点卡片是切换不打开，点标题不进改名', async () => {
      renderPage();
      expect(bar()).toBeNull();
      fireEvent.click(checkbox('选择：研究一'));
      expect(isChecked('选择：研究一')).toBe('true');
      expect(card('questions/研究一.md')).toHaveAttribute('data-selected', 'true');
      expect(bar()).not.toBeNull();
      expect(bar()!.textContent).not.toMatch(/\d/);
      expect(within(bar()!).getByRole('button', { name: '取消选择' })).toBeInTheDocument();

      fireEvent.click(card('questions/待办.md'));
      expect(handlers.onOpenPage).not.toHaveBeenCalled();
      expect(isChecked('选择：待办')).toBe('true');

      fireEvent.click(within(card('questions/研究二.md')).getByRole('button', { name: '重命名：研究二' }));
      expect(screen.queryByRole('textbox', { name: '主题名称' })).toBeNull();
      expect(isChecked('选择：研究二')).toBe('true');

      fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
      // 浮条有 200ms 退场，播完才卸
      await waitFor(() => expect(bar()).toBeNull());
      fireEvent.click(card('questions/待办.md').querySelector('.topic-folder')!);
      expect(handlers.onOpenPage).toHaveBeenCalledWith('questions/待办.md');
    });

    it('没有选中时 Cmd/Ctrl+点击卡片进入选择、不打开；Shift+点击按可见顺序选区间', () => {
      renderPage();
      fireEvent.click(card('questions/研究二.md'), { metaKey: true });
      expect(handlers.onOpenPage).not.toHaveBeenCalled();
      expect(isChecked('选择：研究二')).toBe('true');
      fireEvent.click(card('questions/研究一.md'), { shiftKey: true });
      expect(['研究二', '待办', '研究一'].map(t => isChecked(`选择：${t}`))).toEqual(['true', 'true', 'true']);
      expect(isChecked('选择：完成')).toBe('false');
      fireEvent.click(card('questions/待办.md'), { ctrlKey: true });
      expect(isChecked('选择：待办')).toBe('false');
      // 勾选框 Shift 点：从上次点的待办到完成
      fireEvent.click(checkbox('选择：完成'), { shiftKey: true });
      expect(['研究二', '待办', '研究一', '完成'].map(t => isChecked(`选择：${t}`))).toEqual(['true', 'true', 'true', 'true']);
    });

    it('Esc 清空选择（输入框里按不算）；切筛选、搜索都清空选择', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究一'));
      search().focus();
      fireEvent.keyDown(search(), { key: 'Escape' });
      expect(bar()).not.toBeNull();
      search().blur();
      fireEvent.keyDown(window, { key: 'Escape' });
      // 浮条有 200ms 退场，播完才卸
      await waitFor(() => expect(bar()).toBeNull());

      fireEvent.click(checkbox('选择：研究一'));
      await pickFilter('研究中');
      await waitFor(() => expect(bar()).toBeNull());
      expect(card('questions/研究一.md')).not.toHaveAttribute('data-selected');

      fireEvent.click(checkbox('选择：研究一'));

      fireEvent.change(search(), { target: { value: '研究' } });
      await waitFor(() => expect(bar()).toBeNull());
    });

    it('批量改状态：写每个文件、带撤销 toast，撤销写回原文；选择清空、操作条消失', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(checkbox('选择：待办'));
      fireEvent.click(within(bar()!).getByRole('button', { name: '阶段完成' }));

      await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已把所选主题改为阶段完成', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) })));
      expect(state.files.get('questions/研究二.md')!.text).toContain('status: 已回答');
      expect(state.files.get('questions/待办.md')!.text).toContain('status: 已回答');
      expect(state.markUserEdit).toHaveBeenCalledTimes(2);
      expect(state.refreshIndex).toHaveBeenCalledTimes(1);
      // 浮条有 200ms 退场，播完才卸
      await waitFor(() => expect(bar()).toBeNull());
      expect(isChecked('选择：研究二')).toBe('false');
      expect(isChecked('选择：待办')).toBe('false');

      const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
      options.action.onClick();
      await waitFor(() => expect(state.files.get('questions/待办.md')!.text).toBe(head('未解答', ['b3'])));
      expect(state.files.get('questions/研究二.md')!.text).toBe(head('部分回答'));
    });

    it('批量改状态跳过已是目标状态的；只剩一个时沿用单个文案', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(checkbox('选择：完成'));
      fireEvent.click(within(bar()!).getByRole('button', { name: '阶段完成' }));
      await waitFor(() => expect(state.toast).toHaveBeenCalledWith('「研究二」改为阶段完成', expect.anything()));
      expect(state.wiki.writeFile).toHaveBeenCalledTimes(1);
    });

    it('批量删除：弹窗「删除 N 个主题？」列出标题、汇总计数（只引用、不归属的文档不删不计）；确认后删文件、清空选择，撤销恢复文件与固定位置', async () => {
      useTopicPinsStore.setState({ pins: { '/test-wiki': ['questions/研究二.md', 'questions/研究一.md', 'questions/待办.md'] } });
      renderPage();
      fireEvent.click(checkbox('选择：研究一'));
      fireEvent.click(checkbox('选择：待办'));
      fireEvent.click(within(bar()!).getByRole('button', { name: '删除' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('删除 2 个主题？')).toBeInTheDocument();
      expect(within(within(dialog).getByRole('list', { name: '要删除的主题' })).getAllByRole('listitem').map(li => li.textContent)).toEqual(['研究一', '待办']);
      // 稿二只在正文里引用两者、不属于任何主题，不删不计
      expect(dialog).toHaveTextContent('归属它的 1 个页面会一起删除。里面的 3 份资料不会删，只是不再属于这些主题，其中 3 份会放进「待整理」。');

      fireEvent.click(within(dialog).getByRole('button', { name: '删除主题' }));
      await waitFor(() => expect(state.wiki.deleteFile).toHaveBeenCalledTimes(3));
      for (const rel of ['questions/研究一.md', '输出/稿一.md', 'questions/待办.md']) expect(state.files.has(rel)).toBe(false);
      expect(state.files.has('输出/稿二.md')).toBe(true);
      expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/研究二.md']);
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      // 浮条有 200ms 退场，播完才卸
      await waitFor(() => expect(bar()).toBeNull());
      expect(state.toast).toHaveBeenCalledWith('已删除 2 个主题，资料都还在', expect.objectContaining({ action: expect.anything() }));

      const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
      options.action.onClick();
      await waitFor(() => expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/研究二.md', 'questions/研究一.md', 'questions/待办.md']));
      expect(state.files.get('questions/研究一.md')!.text).toBe(head('部分回答', ['b1', 'b2']));
      expect(state.files.get('questions/待办.md')!.text).toBe(head('未解答', ['b3']));
      expect(state.files.get('输出/稿一.md')!.text).toBe(draft('研究一'));
    });

    it('批量删除计数：这批主题的资料全部放进「待整理」；弹窗取消后选择与操作条保留', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究一'));
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(within(bar()!).getByRole('button', { name: '删除' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('里面的 2 份资料不会删，只是不再属于这些主题，其中 2 份会放进「待整理」。');
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(state.wiki.deleteFile).not.toHaveBeenCalled();
      expect(bar()).not.toBeNull();
      expect(isChecked('选择：研究一')).toBe('true');
      expect(isChecked('选择：研究二')).toBe('true');
    });

    it('选择中所有卡片收起「⋯」、翻盖不随悬停掀开；取消选择后恢复', () => {
      renderPage();
      expect(screen.getByRole('button', { name: '主题操作：研究一' })).toBeInTheDocument();
      fireEvent.click(checkbox('选择：研究二'));
      expect(screen.queryByRole('button', { name: /^主题操作：/ })).toBeNull();
      expect(card('questions/研究一.md')).not.toHaveClass('topic-folder-trigger');
      fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
      expect(screen.getByRole('button', { name: '主题操作：研究一' })).toBeInTheDocument();
      expect(card('questions/研究一.md')).toHaveClass('topic-folder-trigger');
    });
  });
});

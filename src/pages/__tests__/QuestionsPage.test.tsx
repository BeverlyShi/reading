/**
 * QuestionsPage.test.tsx — 主题首页：状态分组 / 搜索 / 分组收起、卡片菜单（固定、改状态、删除、原地重命名）、
 * 新建主题、页头面包屑、旧分组横幅与迁移、地图开关、「显示」面板（布局 / 分组 / 排序 / 持久化）、
 * 列表布局（平铺不分组、点标题改名、点行打开）、看板布局（含拖拽改状态）、多选（勾选 / 区间 / 全选 / 批量改状态 / 批量删除 / 看板拖一组）。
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
  onOpenMaterials: vi.fn(),
};

const renderPage = () => render(<QuestionsPage {...handlers} />);
/** 一个状态组：文件夹布局与看板都是 region */
const section = (name: string) => screen.getByRole('region', { name });
const cardsIn = (name: string) => [...section(name).querySelectorAll<HTMLElement>('[data-topic-card]')].map(el => el.dataset.topicCard);
/** 分组条 / 列头的收起按钮（名字就是状态名） */
const bandToggle = (name: string) => within(section(name)).getByRole('button', { name });
/** 组标题里不报数：整条分组条没有数字 */
const bandHasCount = (name: string) => /\d/.test(bandToggle(name).parentElement!.textContent ?? '');
const card = (rel: string) => document.querySelector<HTMLElement>(`[data-topic-card="${rel}"]`)!;
const openDisplay = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^显示：/ }));
  return await screen.findByRole('dialog', { name: '显示选项' });
};
const pickInPanel = (panel: HTMLElement, group: string, option: string) =>
  fireEvent.click(within(within(panel).getByRole('group', { name: group })).getByRole('button', { name: option }));
const table = () => screen.getByRole('table', { name: '主题列表' });
const rowsIn = (scope: HTMLElement) => [...scope.querySelectorAll<HTMLElement>('[data-topic-card]')].map(el => el.dataset.topicCard);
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

describe('状态分组', () => {
  it('研究中 → 待研究 → 阶段完成，组内按编辑时间倒序；阶段完成默认收起，可展开，收起状态落盘', () => {
    renderPage();
    const groups = [...document.querySelectorAll<HTMLElement>('[data-topic-section]')].map(el => el.getAttribute('aria-label'));
    expect(groups).toEqual(['研究中', '待研究', '阶段完成']);
    expect(cardsIn('研究中')).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    expect(bandHasCount('研究中')).toBe(false);
    expect(bandToggle('研究中')).toHaveAttribute('aria-expanded', 'true');
    expect(bandToggle('研究中').querySelector('[data-status-ring="部分回答"]')).not.toBeNull();
    expect(cardsIn('待研究')).toEqual(['questions/待办.md']);

    expect(cardsIn('阶段完成')).toEqual([]);
    expect(bandHasCount('阶段完成')).toBe(false);
    expect(bandToggle('阶段完成')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(bandToggle('阶段完成'));
    expect(cardsIn('阶段完成')).toEqual(['questions/完成.md']);
    expect(bandToggle('阶段完成')).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(bandToggle('研究中'));
    expect(cardsIn('研究中')).toEqual([]);
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!).collapsed).toEqual({ 已回答: false, 部分回答: true });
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

  it('搜索按标题包含过滤、不分大小写，阶段完成自动展开，没有匹配时提示', () => {
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题' }), { target: { value: '完' } });
    expect(cardsIn('阶段完成')).toEqual(['questions/完成.md']);
    expect(within(section('研究中')).getByText('没有匹配的主题')).toBeInTheDocument();
  });

  it('空组显示「暂无」', () => {
    state.files.delete('questions/待办.md');
    state.index = { ...state.index, byType: { ...state.index.byType, question: state.index.byType.question.filter(p => p.title !== '待办') } };
    renderPage();
    expect(within(section('待研究')).getByText('暂无')).toBeInTheDocument();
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

  it('改状态：当前项打钩；改为阶段完成写页头、带撤销 toast、自动展开该组', async () => {
    renderPage();
    const menu = await openMenu('研究一');
    expect(within(menu).getByRole('menuitemradio', { name: '研究中' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '阶段完成' }));

    await waitFor(() => expect(state.wiki.writeFile).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.stringContaining('status: 已回答')));
    expect(state.markUserEdit).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.any(String));
    expect(state.refreshIndex).toHaveBeenCalled();
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('「研究一」改为阶段完成', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) })));
    expect(bandToggle('阶段完成')).toHaveAttribute('aria-expanded', 'true');
    expect(cardsIn('阶段完成')).toEqual(['questions/完成.md']);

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
    expect(dialog).toHaveTextContent('归属它的 1 篇总结、概念、实体会一起删除。里面的 2 份资料不会删，只是不再属于这个主题，其中 2 份会回到未归类。');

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
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题' }), { target: { value: '待' } });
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
    await waitFor(() => expect(state.wiki.createFile).toHaveBeenCalledWith('/test-wiki', '主题介绍.md', expect.stringContaining('- [[系统思维]]：怎么用系统的眼光看问题\n')));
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

  it('从组的「+」进来默认该组状态；失败保留输入', async () => {
    state.wiki.createFile.mockRejectedValueOnce(new Error('文件已存在'));
    renderPage();
    fireEvent.click(within(section('研究中')).getByRole('button', { name: '在「研究中」新建' }));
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
  it('面包屑只有「主题」（侧栏一级项）；右上角「资料」进资料表；资料托盘与导入已搬走', () => {
    renderPage();
    const crumbs = within(screen.getByRole('navigation', { name: '主题首页导航' }));
    expect(crumbs.getByRole('heading', { level: 1, name: '主题' })).toHaveClass('text-sm', 'font-semibold');
    expect(crumbs.queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '资料' }));
    expect(handlers.onOpenMaterials).toHaveBeenCalledOnce();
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
    await waitFor(() => expect(screen.getByRole('region', { name: '研究中' })).toBeInTheDocument());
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
  it('切到地图：搜索框收起、嵌入无中心的整库地图，书点开进整屏阅读；切回文件夹', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    expect(screen.getByRole('button', { name: '地图' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('textbox', { name: '搜索主题' })).toBeNull();
    const map = screen.getByTestId('knowledge-map');
    expect(map).toHaveAttribute('data-center', '');
    expect(map).toHaveAttribute('data-embedded', 'true');
    expect(screen.queryByRole('region', { name: '研究中' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '地图里的书' }));
    expect(handlers.onOpenBook).toHaveBeenCalledWith('b1', 'materials');

    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    expect(screen.queryByTestId('knowledge-map')).toBeNull();
    expect(screen.getByRole('button', { name: '地图' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('region', { name: '研究中' })).toBeInTheDocument();
  });

  it('地图里在「显示」面板点任一布局即退出地图；地图开关不落盘', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    const panel = await openDisplay();
    expect(within(panel).getByRole('button', { name: '文件夹' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(within(panel).getByRole('button', { name: '列表' }));
    expect(screen.queryByTestId('knowledge-map')).toBeNull();
    expect(screen.getByRole('table', { name: '主题列表' })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!)).not.toHaveProperty('map');
  });

  it('没选 wiki 目录时主题区给引导', () => {
    state.root = null;
    renderPage();
    expect(screen.getByText('选择知识库目录')).toBeInTheDocument();
  });
});

describe('「显示」面板', () => {
  it('页头：搜索｜显示｜地图｜新建，没有旧的分段切换；面板里布局三块、分组、排序、恢复默认', async () => {
    renderPage();
    expect(screen.getByRole('button', { name: '显示：文件夹' })).toBeInTheDocument();
    const panel = await openDisplay();
    expect(within(within(panel).getByRole('group', { name: '布局' })).getAllByRole('button').map(b => b.textContent)).toEqual(['文件夹', '列表', '看板']);
    expect(within(panel).getByRole('button', { name: '文件夹' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(within(panel).getByRole('group', { name: '分组' })).getByRole('button', { name: '按状态' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(within(panel).getByRole('group', { name: '排序' })).getByRole('button', { name: '最近编辑' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(panel).getByRole('button', { name: '恢复默认' })).toBeInTheDocument();
    expect(within(panel).queryByText(/显示阶段完成/)).toBeNull();
  });

  it('切到列表：面板不关、按钮名跟着变、偏好落盘；重新打开页面还是列表', async () => {
    const first = renderPage();
    const panel = await openDisplay();
    fireEvent.click(within(panel).getByRole('button', { name: '列表' }));
    expect(screen.getByRole('dialog', { name: '显示选项' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: '列表' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '显示：列表' })).toBeInTheDocument();
    expect(table()).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!)).toMatchObject({ layout: 'list' });
    first.unmount();

    renderPage();
    expect(table()).toBeInTheDocument();
  });

  it('排序按名称：组内按中文名称；恢复默认回到最近编辑、文件夹、按状态、阶段完成收起', async () => {
    renderPage();
    const panel = await openDisplay();
    pickInPanel(panel, '分组', '不分组');
    expect(rowsIn(section('全部主题'))).toEqual(['questions/研究二.md', 'questions/待办.md', 'questions/研究一.md', 'questions/完成.md']);
    pickInPanel(panel, '排序', '名称');
    expect(rowsIn(section('全部主题'))).toEqual(['questions/待办.md', 'questions/完成.md', 'questions/研究二.md', 'questions/研究一.md']);
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!)).toMatchObject({ group: 'none', sort: 'name' });

    fireEvent.click(within(panel).getByRole('button', { name: '恢复默认' }));
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!)).toEqual({ layout: 'folder', group: 'status', sort: 'recent', collapsed: { 已回答: true } });
    expect(cardsIn('研究中')).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    expect(cardsIn('阶段完成')).toEqual([]);
  });

  it('不分组的文件夹：一个栅格列全部主题，卡片标题前带状态圈，没有分组条', async () => {
    renderPage();
    pickInPanel(await openDisplay(), '分组', '不分组');
    expect(document.querySelector('[data-topic-section]')).toBeNull();
    expect(rowsIn(section('全部主题'))).toHaveLength(4);
    expect(card('questions/完成.md').querySelector('[data-status-ring="已回答"]')).not.toBeNull();
    expect(card('questions/待办.md').querySelector('[data-status-ring="未解答"]')).not.toBeNull();
  });
});

describe('列表布局', () => {
  beforeEach(() => {
    localStorage.setItem('wenji.topicsDisplay', JSON.stringify({ layout: 'list', group: 'status', sort: 'recent', collapsed: { 已回答: true } }));
  });

  it('三列表头，永远平铺不分组（偏好是按状态也一样）；行带固定图钉、状态胶囊与最近编辑', () => {
    useTopicPinsStore.setState({ pins: { '/test-wiki': ['questions/研究一.md'] } });
    renderPage();
    expect(within(table()).getAllByRole('columnheader').map(h => h.textContent)).toEqual(['', '主题名称', '状态', '最近编辑']);
    expect(within(table()).queryAllByRole('rowgroup')).toHaveLength(0);
    expect(document.querySelector('[data-topic-section]')).toBeNull();
    expect(rowsIn(table())).toEqual(['questions/研究二.md', 'questions/待办.md', 'questions/研究一.md', 'questions/完成.md']);

    const row = card('questions/研究一.md');
    expect(within(row).getAllByRole('cell')).toHaveLength(4);
    expect(within(row).getByRole('img', { name: '已固定到侧栏' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: '状态：研究一' })).toHaveTextContent('研究中');
  });

  it('点标题进入改名（不打开），回车后调用改名、改写链接', async () => {
    renderPage();
    const row = card('questions/研究一.md');
    fireEvent.click(within(row).getByRole('button', { name: '重命名：研究一' }));
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
    const input = within(row).getByRole('textbox', { name: '主题名称' });
    expect(input).toHaveValue('研究一');
    expect(within(row).queryByRole('button', { name: '打开：研究一' })).toBeNull();
    fireEvent.click(input);
    expect(handlers.onOpenPage).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '改过的' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(state.files.has('questions/改过的.md')).toBe(true));
    expect(state.files.has('questions/研究一.md')).toBe(false);
    expect(state.files.get('输出/稿一.md')!.text).toBe(draft('改过的'));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '主题名称' })).toBeNull());
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
  });

  it('点「打开 ↗」、名称格空白或「最近编辑」格打开主题；状态胶囊与「⋯」不打开', async () => {
    renderPage();
    const row = card('questions/研究一.md');
    fireEvent.click(within(row).getByRole('button', { name: '打开：研究一' }));
    expect(handlers.onOpenPage).toHaveBeenLastCalledWith('questions/研究一.md');
    const [, nameCell, , editedCell] = within(row).getAllByRole('cell');
    fireEvent.click(nameCell);
    fireEvent.click(editedCell);
    expect(handlers.onOpenPage).toHaveBeenCalledTimes(3);

    fireEvent.click(within(row).getByRole('button', { name: '状态：研究一' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: '研究中' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const menu = await openMenu('研究一');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '重命名' }));
    expect(handlers.onOpenPage).toHaveBeenCalledTimes(3);
    expect(within(row).getByRole('textbox', { name: '主题名称' })).toHaveValue('研究一');
  });

  it('表头点「主题名称」按名称排、与面板同步；点「最近编辑」切回', async () => {
    localStorage.setItem('wenji.topicsDisplay', JSON.stringify({ layout: 'list', group: 'none', sort: 'recent', collapsed: {} }));
    renderPage();
    expect(rowsIn(table())).toEqual(['questions/研究二.md', 'questions/待办.md', 'questions/研究一.md', 'questions/完成.md']);
    expect(within(table()).queryAllByRole('rowgroup')).toHaveLength(0);

    fireEvent.click(within(table()).getByRole('button', { name: '主题名称' }));
    expect(rowsIn(table())).toEqual(['questions/待办.md', 'questions/完成.md', 'questions/研究二.md', 'questions/研究一.md']);
    expect(within(table()).getAllByRole('columnheader')[1]).toHaveAttribute('aria-sort', 'ascending');
    const panel = await openDisplay();
    expect(within(within(panel).getByRole('group', { name: '排序' })).getByRole('button', { name: '名称' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(table()).getByRole('button', { name: '最近编辑' }));
    expect(rowsIn(table())[0]).toBe('questions/研究二.md');
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!).sort).toBe('recent');
  });

  it('状态筛选只在列表生效：去掉研究中对应行消失，切到文件夹不受影响，切回来筛选已清空；全筛掉给空态与「全部显示」', async () => {
    renderPage();
    const all = ['questions/研究二.md', 'questions/待办.md', 'questions/研究一.md', 'questions/完成.md'];
    fireEvent.click(within(table()).getByRole('button', { name: '状态' }));
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '研究中' }));
    expect(rowsIn(table())).toEqual(['questions/待办.md', 'questions/完成.md']);
    expect(within(table()).getByRole('button', { name: '状态' })).toHaveClass('text-primary');

    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '待研究' }));
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '阶段完成' }));
    expect(within(table()).getByText('没有符合筛选的主题')).toBeInTheDocument();
    fireEvent.click(within(table()).getByRole('button', { name: '全部显示' }));
    expect(rowsIn(table())).toEqual(all);
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '研究中' }));
    expect(rowsIn(table())).toHaveLength(2);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '全部显示' }));
    expect(rowsIn(table())).toEqual(all);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    fireEvent.click(within(table()).getByRole('button', { name: '状态' }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitemcheckbox', { name: '研究中' }));
    expect(rowsIn(table())).toHaveLength(2);
    fireEvent.click(within(await openDisplay()).getByRole('button', { name: '文件夹' }));
    expect(cardsIn('研究中')).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    fireEvent.click(screen.getByRole('button', { name: '列表' }));
    expect(rowsIn(table())).toEqual(all);
  });

  it('行内状态胶囊改状态：写页头、带撤销 toast，不打开主题', async () => {
    renderPage();
    fireEvent.click(within(card('questions/研究一.md')).getByRole('button', { name: '状态：研究一' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitemradio', { name: '研究中' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '阶段完成' }));
    await waitFor(() => expect(state.wiki.writeFile).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.stringContaining('status: 已回答')));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('「研究一」改为阶段完成', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) })));
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
  });

  it('行尾「⋯」与文件夹卡同一套菜单', async () => {
    renderPage();
    const menu = await openMenu('研究一');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '固定到侧栏' }));
    expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/研究一.md']);
  });

  it('搜索：按标题过滤行，没有命中时整表提示', () => {
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题' }), { target: { value: '完' } });
    expect(rowsIn(table())).toEqual(['questions/完成.md']);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题' }), { target: { value: '不存在' } });
    expect(within(table()).getByText('没有匹配的主题')).toBeInTheDocument();
  });

  it('列表下「分组」禁用并说明列表不分组，分组偏好不动，切回文件夹照旧按状态分组', async () => {
    renderPage();
    const panel = await openDisplay();
    for (const button of within(within(panel).getByRole('group', { name: '分组' })).getAllByRole('button')) expect(button).toBeDisabled();
    expect(within(panel).getByText('列表不分组')).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: '文件夹' }));
    expect(within(within(panel).getByRole('group', { name: '分组' })).getByRole('button', { name: '按状态' })).toBeEnabled();
    expect(within(panel).queryByText('列表不分组')).toBeNull();
    expect(cardsIn('研究中')).toEqual(['questions/研究二.md', 'questions/研究一.md']);
  });
});

describe('看板布局', () => {
  beforeEach(() => {
    localStorage.setItem('wenji.topicsDisplay', JSON.stringify({ layout: 'board', group: 'status', sort: 'recent', collapsed: { 已回答: true } }));
  });

  const columns = () => [...document.querySelectorAll<HTMLElement>('[data-board-column]')];
  const strip = (name: string) => screen.getByRole('button', { name: `展开「${name}」` });
  const dataTransfer = () => ({ setData: vi.fn(), getData: vi.fn(), effectAllowed: '', dropEffect: '', types: [] as string[] });
  /** 从卡片拖到目标上放下（dragStart → dragOver → drop → dragEnd） */
  const dragTo = (rel: string, target: HTMLElement) => {
    const dt = dataTransfer();
    fireEvent.dragStart(card(rel), { dataTransfer: dt });
    fireEvent.dragOver(target, { dataTransfer: dt });
    fireEvent.drop(target, { dataTransfer: dt });
    fireEvent.dragEnd(card(rel) ?? document.body, { dataTransfer: dt });
  };

  it('三列 待研究 → 研究中 → 阶段完成，阶段完成默认是收起的竖条；点开展开并落盘，收起与文件夹布局共用', async () => {
    renderPage();
    expect(screen.getByRole('button', { name: '显示：看板' })).toBeInTheDocument();
    expect(columns().map(el => el.dataset.boardColumn)).toEqual(['未解答', '部分回答', '已回答']);
    expect(cardsIn('待研究')).toEqual(['questions/待办.md']);
    expect(cardsIn('研究中')).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    expect(screen.queryByRole('region', { name: '阶段完成' })).toBeNull();
    expect(strip('阶段完成')).toHaveAttribute('aria-expanded', 'false');
    expect(card('questions/完成.md')).toBeNull();

    fireEvent.click(strip('阶段完成'));
    expect(cardsIn('阶段完成')).toEqual(['questions/完成.md']);
    expect(bandToggle('阶段完成')).toHaveAttribute('aria-expanded', 'true');
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!).collapsed).toEqual({ 已回答: false });

    fireEvent.click(bandToggle('研究中'));
    expect(screen.queryByRole('region', { name: '研究中' })).toBeNull();
    expect(strip('研究中')).toHaveAttribute('aria-expanded', 'false');
    expect(columns().map(el => el.dataset.boardColumn)).toEqual(['未解答', '部分回答', '已回答']);

    fireEvent.click(within(await openDisplay()).getByRole('button', { name: '文件夹' }));
    expect(bandToggle('研究中')).toHaveAttribute('aria-expanded', 'false');
    expect(bandToggle('阶段完成')).toHaveAttribute('aria-expanded', 'true');
  });

  it('列头与竖条都不报数；空列显示「拖到这里」', () => {
    state.index = { ...state.index, byType: { ...state.index.byType, question: state.index.byType.question.filter(p => p.title !== '待办') } };
    renderPage();
    for (const column of columns()) {
      const head = column.tagName === 'BUTTON' ? column : column.firstElementChild!;
      expect(head.textContent).not.toMatch(/\d/);
    }
    expect(within(section('待研究')).getByText('拖到这里')).toBeInTheDocument();
  });

  it('卡片：固定图钉、资料类型色块按格式去重，点击或回车打开主题', () => {
    useTopicPinsStore.setState({ pins: { '/test-wiki': ['questions/研究一.md'] } });
    renderPage();
    const one = card('questions/研究一.md');
    expect(within(one).getByRole('img', { name: '已固定到侧栏' })).toBeInTheDocument();
    expect(one.querySelectorAll('svg.lucide-globe, svg.lucide-book')).toHaveLength(2);
    expect(card('questions/研究二.md').querySelector('svg.lucide-globe, svg.lucide-book, svg.lucide-file, svg.lucide-play')).toBeNull();
    expect(one).not.toHaveTextContent(/份资料|篇文档/);

    expect(within(one).queryByRole('button', { name: '打开：研究一' })).toBeNull();
    fireEvent.click(one);
    expect(handlers.onOpenPage).toHaveBeenCalledWith('questions/研究一.md');

    // 键盘：卡片本身可聚焦，Enter / 空格打开；焦点在内部按钮上时不由卡片处理
    handlers.onOpenPage.mockClear();
    const todo = card('questions/待办.md');
    expect(todo).toHaveAttribute('tabindex', '0');
    expect(todo).toHaveAttribute('aria-label', '待办');
    fireEvent.keyDown(within(todo).getByRole('button', { name: '重命名：待办' }), { key: 'Enter' });
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
    fireEvent.keyDown(todo, { key: 'Enter' });
    expect(handlers.onOpenPage).toHaveBeenCalledWith('questions/待办.md');
    handlers.onOpenPage.mockClear();
    fireEvent.keyDown(todo, { key: ' ' });
    expect(handlers.onOpenPage).toHaveBeenCalledWith('questions/待办.md');
  });

  it('卡片点标题进入改名：不打开、不可拖，回车改名', async () => {
    renderPage();
    const one = card('questions/研究一.md');
    fireEvent.click(within(one).getByRole('button', { name: '重命名：研究一' }));
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
    expect(one).toHaveAttribute('draggable', 'false');
    fireEvent.click(one);
    expect(handlers.onOpenPage).not.toHaveBeenCalled();
    const input = within(one).getByRole('textbox', { name: '主题名称' });
    fireEvent.change(input, { target: { value: '看板改名' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(state.files.has('questions/看板改名.md')).toBe(true));
  });

  it('看板下「分组」禁用并说明按状态分列，排序照常可选', async () => {
    renderPage();
    const panel = await openDisplay();
    expect(within(panel).getByRole('button', { name: '看板' })).toHaveAttribute('aria-pressed', 'true');
    for (const button of within(within(panel).getByRole('group', { name: '分组' })).getAllByRole('button')) expect(button).toBeDisabled();
    expect(within(panel).getByText('看板按状态分列')).toBeInTheDocument();
    pickInPanel(panel, '排序', '名称');
    expect(JSON.parse(localStorage.getItem('wenji.topicsDisplay')!).sort).toBe('name');

    fireEvent.click(within(panel).getByRole('button', { name: '文件夹' }));
    expect(within(within(panel).getByRole('group', { name: '分组' })).getByRole('button', { name: '不分组' })).toBeEnabled();
    expect(within(panel).queryByText('看板按状态分列')).toBeNull();
  });

  it('搜索过滤卡片，收起的列搜索时展开', () => {
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题' }), { target: { value: '完' } });
    expect(cardsIn('阶段完成')).toEqual(['questions/完成.md']);
    expect(cardsIn('研究中')).toEqual([]);
    expect(cardsIn('待研究')).toEqual([]);
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题' }), { target: { value: '研究一' } });
    expect(cardsIn('研究中')).toEqual(['questions/研究一.md']);
  });

  it('拖卡片到另一列：拖动中卡片变淡、目标列高亮，放下写页头、带撤销 toast', async () => {
    renderPage();
    const dt = dataTransfer();
    fireEvent.dragStart(card('questions/研究一.md'), { dataTransfer: dt });
    expect(dt.setData).toHaveBeenCalledWith('application/x-wenji-topic', 'questions/研究一.md');
    expect(card('questions/研究一.md')).toHaveClass('opacity-35');
    fireEvent.dragOver(section('待研究'), { dataTransfer: dt });
    expect(section('待研究')).toHaveClass('bg-primary/5');
    fireEvent.dragOver(section('研究中'), { dataTransfer: dt });
    expect(section('研究中')).not.toHaveClass('bg-primary/5');
    fireEvent.dragOver(section('待研究'), { dataTransfer: dt });
    fireEvent.drop(section('待研究'), { dataTransfer: dt });
    expect(section('待研究')).not.toHaveClass('bg-primary/5');

    await waitFor(() => expect(state.wiki.writeFile).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.stringContaining('status: 未解答')));
    await waitFor(() => expect(state.toast).toHaveBeenCalledWith('「研究一」改为待研究', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) })));
    fireEvent.dragEnd(card('questions/研究一.md'), { dataTransfer: dt });
    expect(card('questions/研究一.md')).not.toHaveClass('opacity-35');
  });

  it('拖到同一列不写盘', async () => {
    renderPage();
    dragTo('questions/研究一.md', section('研究中'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(state.wiki.writeFile).not.toHaveBeenCalled();
    expect(state.toast).not.toHaveBeenCalled();
  });

  it('拖到收起的竖条也能改状态，改完该列自动展开', async () => {
    renderPage();
    dragTo('questions/待办.md', strip('阶段完成'));
    await waitFor(() => expect(state.wiki.writeFile).toHaveBeenCalledWith('/test-wiki', 'questions/待办.md', expect.stringContaining('status: 已回答')));
    await waitFor(() => expect(screen.getByRole('region', { name: '阶段完成' })).toBeInTheDocument());
  });

  it('卡片「⋯」菜单可改状态', async () => {
    renderPage();
    const menu = await openMenu('研究一');
    expect(within(menu).getByRole('menuitemradio', { name: '研究中' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '阶段完成' }));
    await waitFor(() => expect(state.wiki.writeFile).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.stringContaining('status: 已回答')));
  });

  it('列头「+」在该状态新建', async () => {
    renderPage();
    fireEvent.click(within(section('研究中')).getByRole('button', { name: '在「研究中」新建' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: '研究中' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('多选', () => {
  const checkbox = (name: string, scope: HTMLElement = document.body) => within(scope).getByRole('checkbox', { name });
  const bar = () => screen.queryByRole('toolbar', { name: '所选主题操作' });
  const isChecked = (name: string, scope?: HTMLElement) => checkbox(name, scope).getAttribute('aria-checked');
  const search = () => screen.getByRole('textbox', { name: '搜索主题' });

  describe('列表', () => {
    beforeEach(() => {
      localStorage.setItem('wenji.topicsDisplay', JSON.stringify({ layout: 'list', group: 'status', sort: 'recent', collapsed: {} }));
    });

    it('点勾选框选中、出现操作条（不报数）；有选中时点行是切换不打开，点标题不进改名、点状态格不弹下拉', async () => {
      renderPage();
      expect(bar()).toBeNull();
      fireEvent.click(checkbox('选择：研究一'));
      expect(isChecked('选择：研究一')).toBe('true');
      expect(card('questions/研究一.md')).toHaveAttribute('aria-selected', 'true');
      expect(bar()).not.toBeNull();
      expect(bar()!.textContent).not.toMatch(/\d/);
      expect(within(bar()!).getByRole('button', { name: '取消选择' })).toBeInTheDocument();

      fireEvent.click(card('questions/待办.md'));
      expect(handlers.onOpenPage).not.toHaveBeenCalled();
      expect(isChecked('选择：待办')).toBe('true');

      fireEvent.click(within(card('questions/研究二.md')).getByRole('button', { name: '重命名：研究二' }));
      expect(screen.queryByRole('textbox', { name: '主题名称' })).toBeNull();
      expect(isChecked('选择：研究二')).toBe('true');

      fireEvent.click(within(card('questions/研究二.md')).getByRole('button', { name: '状态：研究二' }));
      expect(screen.queryByRole('menu')).toBeNull();
      expect(isChecked('选择：研究二')).toBe('false');

      fireEvent.click(within(bar()!).getByRole('button', { name: '取消选择' }));
      expect(bar()).toBeNull();
      fireEvent.click(card('questions/待办.md'));
      expect(handlers.onOpenPage).toHaveBeenCalledWith('questions/待办.md');
    });

    it('没有选中时 Cmd/Ctrl+点击行进入选择、不打开；Shift+点击按可见顺序选区间', () => {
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

    it('表头全选作用于可见行：部分选中为半选，全选后再点全取消', () => {
      renderPage();
      expect(isChecked('全选')).toBe('false');
      fireEvent.click(checkbox('选择：研究一'));
      expect(isChecked('全选')).toBe('mixed');
      fireEvent.click(checkbox('全选'));
      expect(isChecked('全选')).toBe('true');
      expect(rowsIn(table()).every(rel => card(rel!).getAttribute('aria-selected') === 'true')).toBe(true);
      fireEvent.click(checkbox('全选'));
      expect(isChecked('全选')).toBe('false');
      expect(bar()).toBeNull();
    });

    it('Esc 清空选择（输入框里按不算）；搜索清空选择；切布局保留选择', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究一'));
      search().focus();
      fireEvent.keyDown(search(), { key: 'Escape' });
      expect(bar()).not.toBeNull();
      search().blur();
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(bar()).toBeNull();

      fireEvent.click(checkbox('选择：研究一'));
      fireEvent.click(within(await openDisplay()).getByRole('button', { name: '看板' }));
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '显示选项' })).toBeNull());
      expect(card('questions/研究一.md')).toHaveAttribute('data-selected', 'true');
      expect(bar()).not.toBeNull();

      fireEvent.change(search(), { target: { value: '研究' } });
      expect(bar()).toBeNull();
    });

    it('批量改状态：写每个文件、带撤销 toast，撤销写回原文；选择清空、操作条消失', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(checkbox('选择：待办'));
      fireEvent.click(within(bar()!).getByRole('button', { name: '改状态' }));
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '阶段完成' }));

      await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已把所选主题改为阶段完成', expect.objectContaining({ action: expect.objectContaining({ label: '撤销' }) })));
      expect(state.files.get('questions/研究二.md')!.text).toContain('status: 已回答');
      expect(state.files.get('questions/待办.md')!.text).toContain('status: 已回答');
      expect(state.markUserEdit).toHaveBeenCalledTimes(2);
      expect(state.refreshIndex).toHaveBeenCalledTimes(1);
      expect(bar()).toBeNull();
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
      fireEvent.click(within(bar()!).getByRole('button', { name: '改状态' }));
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: '阶段完成' }));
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
      expect(dialog).toHaveTextContent('归属它的 1 篇总结、概念、实体会一起删除。里面的 3 份资料不会删，只是不再属于这些主题，其中 3 份会回到未归类。');

      fireEvent.click(within(dialog).getByRole('button', { name: '删除主题' }));
      await waitFor(() => expect(state.wiki.deleteFile).toHaveBeenCalledTimes(3));
      for (const rel of ['questions/研究一.md', '输出/稿一.md', 'questions/待办.md']) expect(state.files.has(rel)).toBe(false);
      expect(state.files.has('输出/稿二.md')).toBe(true);
      expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/研究二.md']);
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(bar()).toBeNull();
      expect(state.toast).toHaveBeenCalledWith('已删除 2 个主题，资料都还在', expect.objectContaining({ action: expect.anything() }));

      const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
      options.action.onClick();
      await waitFor(() => expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/研究二.md', 'questions/研究一.md', 'questions/待办.md']));
      expect(state.files.get('questions/研究一.md')!.text).toBe(head('部分回答', ['b1', 'b2']));
      expect(state.files.get('questions/待办.md')!.text).toBe(head('未解答', ['b3']));
      expect(state.files.get('输出/稿一.md')!.text).toBe(draft('研究一'));
    });

    it('批量删除计数：这批主题的资料全部回到未归类；弹窗取消后选择与操作条保留', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究一'));
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(within(bar()!).getByRole('button', { name: '删除' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog).toHaveTextContent('里面的 2 份资料不会删，只是不再属于这些主题，其中 2 份会回到未归类。');
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(state.wiki.deleteFile).not.toHaveBeenCalled();
      expect(bar()).not.toBeNull();
      expect(isChecked('选择：研究一')).toBe('true');
      expect(isChecked('选择：研究二')).toBe('true');
    });

    it('有选中时「⋯ → 删除主题」仍是单个文案', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究二'));
      const menu = await openMenu('研究一');
      fireEvent.click(within(menu).getByRole('menuitem', { name: '删除主题' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('删除主题「研究一」？')).toBeInTheDocument();
      expect(within(dialog).queryByRole('list')).toBeNull();
    });
  });

  describe('看板', () => {
    beforeEach(() => {
      localStorage.setItem('wenji.topicsDisplay', JSON.stringify({ layout: 'board', group: 'status', sort: 'recent', collapsed: { 已回答: true } }));
    });
    const dataTransfer = () => ({ setData: vi.fn(), getData: vi.fn(), effectAllowed: '', dropEffect: '', types: [] as string[] });

    it('拖一张已选中的卡片 = 拖全部选中项：一起变淡，放到另一列把状态不同的都改过去；放下后选择清空', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(card('questions/待办.md'));
      expect(handlers.onOpenPage).not.toHaveBeenCalled();
      expect(card('questions/待办.md')).toHaveAttribute('data-selected', 'true');

      const dt = dataTransfer();
      fireEvent.dragStart(card('questions/研究二.md'), { dataTransfer: dt });
      expect(dt.setData).toHaveBeenCalledWith('application/x-wenji-topic', 'questions/研究二.md');
      expect(card('questions/研究二.md')).toHaveClass('opacity-35');
      expect(card('questions/待办.md')).toHaveClass('opacity-35');
      expect(card('questions/研究一.md')).not.toHaveClass('opacity-35');
      // 待研究列：集合里研究二状态不同，可放
      fireEvent.dragOver(section('待研究'), { dataTransfer: dt });
      expect(section('待研究')).toHaveClass('bg-primary/5');
      fireEvent.drop(section('待研究'), { dataTransfer: dt });
      fireEvent.dragEnd(card('questions/研究二.md'), { dataTransfer: dt });

      await waitFor(() => expect(state.toast).toHaveBeenCalledWith('「研究二」改为待研究', expect.anything()));
      expect(state.wiki.writeFile).toHaveBeenCalledTimes(1);
      expect(state.files.get('questions/研究二.md')!.text).toContain('status: 未解答');
      expect(bar()).toBeNull();
      expect(card('questions/研究二.md')).not.toHaveAttribute('data-selected', 'true');
      expect(card('questions/待办.md')).not.toHaveAttribute('data-selected', 'true');

      state.toast.mockClear();
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(card('questions/待办.md'));
      const dt2 = dataTransfer();
      fireEvent.dragStart(card('questions/待办.md'), { dataTransfer: dt2 });
      fireEvent.dragOver(screen.getByRole('button', { name: '展开「阶段完成」' }), { dataTransfer: dt2 });
      fireEvent.drop(screen.getByRole('button', { name: '展开「阶段完成」' }), { dataTransfer: dt2 });
      await waitFor(() => expect(state.toast).toHaveBeenCalledWith('已把所选主题改为阶段完成', expect.anything()));
      expect(state.files.get('questions/待办.md')!.text).toContain('status: 已回答');
      expect(state.files.get('questions/研究二.md')!.text).toContain('status: 已回答');
      expect(bar()).toBeNull();
    });

    it('只选中一张并拖它到另一列：状态改了、选择清空、操作条消失', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究一'));
      const dt = dataTransfer();
      fireEvent.dragStart(card('questions/研究一.md'), { dataTransfer: dt });
      fireEvent.dragOver(section('待研究'), { dataTransfer: dt });
      fireEvent.drop(section('待研究'), { dataTransfer: dt });
      await waitFor(() => expect(state.toast).toHaveBeenCalledWith('「研究一」改为待研究', expect.anything()));
      expect(state.files.get('questions/研究一.md')!.text).toContain('status: 未解答');
      expect(bar()).toBeNull();
      expect(card('questions/研究一.md')).not.toHaveAttribute('data-selected', 'true');
    });

    it('拖未选中的卡片只拖它自己，选择不变', async () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究二'));
      const dt = dataTransfer();
      fireEvent.dragStart(card('questions/研究一.md'), { dataTransfer: dt });
      expect(card('questions/研究二.md')).not.toHaveClass('opacity-35');
      fireEvent.dragOver(section('待研究'), { dataTransfer: dt });
      fireEvent.drop(section('待研究'), { dataTransfer: dt });
      await waitFor(() => expect(state.wiki.writeFile).toHaveBeenCalledWith('/test-wiki', 'questions/研究一.md', expect.stringContaining('status: 未解答')));
      expect(state.wiki.writeFile).toHaveBeenCalledTimes(1);
      expect(isChecked('选择：研究二')).toBe('true');
    });

    it('展开的列头有组勾选框（在「+」左边），收起的竖条没有', () => {
      renderPage();
      expect(checkbox('选择本组', section('研究中')).nextElementSibling)
        .toBe(within(section('研究中')).getByRole('button', { name: '在「研究中」新建' }));
      fireEvent.click(checkbox('选择本组', section('研究中')));
      expect(isChecked('选择：研究二')).toBe('true');
      expect(isChecked('选择：研究一')).toBe('true');
      expect(within(screen.getByRole('button', { name: '展开「阶段完成」' })).queryByRole('checkbox')).toBeNull();
    });
  });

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

    it('分组条组勾选：全选本组 / 部分为半选 / 再点全取消；收起的组没有组勾选框', () => {
      renderPage();
      const group = section('研究中');
      expect(checkbox('选择本组', group).nextElementSibling)
        .toBe(within(group).getByRole('button', { name: '在「研究中」新建' }));
      fireEvent.click(checkbox('选择：研究一'));
      expect(isChecked('选择本组', group)).toBe('mixed');
      fireEvent.click(checkbox('选择本组', group));
      expect(isChecked('选择本组', group)).toBe('true');
      expect(isChecked('选择：研究二')).toBe('true');
      fireEvent.click(checkbox('选择本组', group));
      expect(isChecked('选择本组', group)).toBe('false');
      expect(bar()).toBeNull();
      expect(within(section('阶段完成')).queryByRole('checkbox')).toBeNull();
    });

    it('Shift 区间按渲染顺序、跨组，不含收起的组', () => {
      renderPage();
      fireEvent.click(checkbox('选择：研究二'));
      fireEvent.click(card('questions/待办.md'), { shiftKey: true });
      expect(['研究二', '研究一', '待办'].map(t => isChecked(`选择：${t}`))).toEqual(['true', 'true', 'true']);
    });
  });
});

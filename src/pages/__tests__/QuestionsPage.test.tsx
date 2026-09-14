/**
 * QuestionsPage.test.tsx — 主题首页：状态分组 / 搜索 / 阶段完成折叠、卡片菜单（固定、改状态、删除、重命名）、
 * 新建主题、资料托盘、旧分组横幅与迁移、地图视图切换。
 *
 * 索引用真的 buildWikiIndex 喂内存文件（产出数、归属口径都走真实计算），磁盘命令与归属落库打桩，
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
vi.mock('@/components/wiki/ReviewAnnotation', () => ({ ReviewBanner: () => null }));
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
  onOpenMaterials: vi.fn(),
  onOpenBookSpace: vi.fn(),
  onImport: vi.fn(),
};

const renderPage = () => render(<QuestionsPage {...handlers} />);
const section = (name: string) => screen.getByRole('region', { name });
const cardsIn = (name: string) => [...section(name).querySelectorAll<HTMLElement>('[data-topic-card]')].map(el => el.dataset.topicCard);
const groupCount = (name: string) => section(name).querySelector('h3 + span')!.textContent;
const card = (rel: string) => document.querySelector<HTMLElement>(`[data-topic-card="${rel}"]`)!;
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
    'questions/待办.md': { text: head('未解答', ['b2', 'b3']), mtimeMs: 4 },
    'questions/完成.md': { text: head('已回答'), mtimeMs: 2 },
    '输出/稿一.md': { text: '[[研究一]]', mtimeMs: 1 },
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
  it('研究中 → 待研究 → 阶段完成，组内按编辑时间倒序；阶段完成默认收起，可展开', () => {
    renderPage();
    const groups = [...document.querySelectorAll<HTMLElement>('[data-topic-section]')].map(el => el.getAttribute('aria-label'));
    expect(groups).toEqual(['研究中', '待研究', '阶段完成']);
    expect(cardsIn('研究中')).toEqual(['questions/研究二.md', 'questions/研究一.md']);
    expect(groupCount('研究中')).toBe('2');
    expect(cardsIn('待研究')).toEqual(['questions/待办.md']);

    expect(cardsIn('阶段完成')).toEqual([]);
    expect(groupCount('阶段完成')).toBe('1');
    fireEvent.click(within(section('阶段完成')).getByRole('button', { name: '展开' }));
    expect(cardsIn('阶段完成')).toEqual(['questions/完成.md']);
    expect(within(section('阶段完成')).getByRole('button', { name: '收起' })).toBeInTheDocument();
  });

  it('翻盖写资料数与产出数，没有产出时不写后半截；点标题打开主题', () => {
    renderPage();
    expect(card('questions/研究一.md')).toHaveTextContent('2 份资料 · 2 篇产出');
    expect(card('questions/待办.md')).toHaveTextContent('2 份资料 · 1 篇产出');
    expect(card('questions/研究二.md')).toHaveTextContent(/0 份资料研究二/);
    expect(card('questions/研究二.md')).not.toHaveTextContent('篇产出');
    fireEvent.click(screen.getByRole('button', { name: '研究一' }));
    expect(handlers.onOpenPage).toHaveBeenCalledWith('questions/研究一.md');
  });

  it('搜索按标题包含过滤、不分大小写，阶段完成自动展开，没有匹配时提示', () => {
    renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索主题' }), { target: { value: '完' } });
    expect(cardsIn('阶段完成')).toEqual(['questions/完成.md']);
    expect(within(section('研究中')).getByText('没有匹配的主题')).toBeInTheDocument();
    expect(groupCount('研究中')).toBe('0');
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
    expect(within(section('阶段完成')).getByRole('button', { name: '收起' })).toBeInTheDocument();

    const [, options] = state.toast.mock.calls[0] as unknown as [string, { action: { onClick: () => void } }];
    options.action.onClick();
    await waitFor(() => expect(state.files.get('questions/研究一.md')!.text).toContain('status: 部分回答'));
  });

  it('删除弹窗按只链到本主题的产出与只属于本主题的资料计数；确认后连产出一起删、摘掉固定、可撤销', async () => {
    useTopicPinsStore.setState({ pins: { '/test-wiki': ['questions/研究一.md'] } });
    renderPage();
    const menu = await openMenu('研究一');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除主题' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('删除主题「研究一」？')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('研究笔记和 1 篇产出会一起删除。里面的 2 份资料不会删，只是不再属于这个主题，其中 1 份会回到未归类。');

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

  it('没有产出也没有独占资料时省略对应半句', async () => {
    renderPage();
    const menu = await openMenu('研究二');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除主题' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('研究笔记会一起删除。里面的 0 份资料不会删，只是不再属于这个主题。');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(state.wiki.deleteFile).not.toHaveBeenCalled();
  });

  it('重命名：预填原标题，重名报错不关窗；改成新名后改写链接并同步固定列表', async () => {
    useTopicPinsStore.setState({ pins: { '/test-wiki': ['questions/研究一.md'] } });
    renderPage();
    const menu = await openMenu('研究一');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '重命名' }));
    const dialog = await screen.findByRole('dialog');
    const input = within(dialog).getByRole('textbox');
    expect(input).toHaveValue('研究一');

    fireEvent.change(input, { target: { value: '研究二' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '重命名' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('已有同名主题「研究二」');
    expect(state.wiki.createFile).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '新名字' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '重命名' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(state.files.has('questions/研究一.md')).toBe(false);
    expect(state.files.has('questions/新名字.md')).toBe(true);
    expect(state.files.get('输出/稿二.md')!.text).toBe('[[新名字]] [[待办]]');
    expect(useTopicPinsStore.getState().pins['/test-wiki']).toEqual(['questions/新名字.md']);
    expect(state.refreshTree).toHaveBeenCalled();
    expect(state.refreshIndex).toHaveBeenCalled();
  });
});

describe('新建主题', () => {
  it('顶部按钮默认待研究；创建后留在首页，toast 可撤销', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '新建主题' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('用一个你想弄清楚的问题来命名。')).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: '待研究' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('button', { name: '创建' })).toBeDisabled();

    fireEvent.change(within(dialog).getByPlaceholderText('比如：harness 层是智能的一部分还是临时脚手架'), { target: { value: '系统思维' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(state.wiki.createFile).toHaveBeenCalledWith('/test-wiki', 'questions/系统思维.md', expect.any(String)));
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
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: '系统思维' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith('文件已存在'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox')).toHaveValue('系统思维');
    const content = (state.wiki.createFile.mock.calls[0] as unknown as [string, string, string])[2];
    expect(JSON.parse(content).head).toContain('status: 部分回答\n');
  });
});

describe('原生主题（回归）', () => {
  it('页头块列表 book_ids 与正文 wikiLink book: 目标都算资料：卡片 2 份资料，未归类同步减 2', async () => {
    // b1、b2 先不属于任何主题：未归类 = b1 b2 b4 b5 b6 b7（6 份，其中 b1 b4 未读）
    state.files.set('questions/研究一.md', { text: head('部分回答'), mtimeMs: 3 });
    state.files.set('questions/待办.md', { text: head('未解答', ['b3']), mtimeMs: 4 });
    const rebuild = async () => {
      state.index = await buildWikiIndex({
        listTree: async () => [...state.files.entries()].map(([relPath, f]) => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: f.mtimeMs })),
        readFile: async rel => state.files.get(rel)!.text,
      });
    };
    await rebuild();
    const before = renderPage();
    expect(screen.getByRole('button', { name: /^未归类/ })).toHaveTextContent(/^未归类62 份新到/);
    before.unmount();

    state.files.set('questions/原生主题.md', {
      text: serializeNativeTopic({ format: 'reading-topic', version: 1, head: '---\nstatus: 未解答\nbook_ids:\n  - b1\n---\n', doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'wikiLink', attrs: { target: 'book:b2', bookId: 'b2', raw: '[[book:b2|x]]', alias: 'x' } }] }] } }),
      mtimeMs: 6,
    });
    await rebuild();
    renderPage();
    expect(card('questions/原生主题.md')).toHaveTextContent('2 份资料');
    // 6 → 4：b1（页头）与 b2（正文引用）都离开未归类，未读只剩 b4
    expect(screen.getByRole('button', { name: /^未归类/ })).toHaveTextContent(/^未归类41 份新到/);
  });
});

describe('资料托盘', () => {
  it('未归类：计数、新到数、最近 3 份；点头部进列表、点行进资料页', () => {
    renderPage();
    const header = screen.getByRole('button', { name: /^未归类/ });
    expect(header).toHaveTextContent('未归类41 份新到还没放进任何主题的资料，读完再决定放哪去整理');
    const rows = ['资料b4', '资料b7', '资料b5'].map(title => screen.getByRole('button', { name: new RegExp(title) }));
    expect(rows[0]).toHaveTextContent(/1月1日$/);
    expect(within(rows[0]).getByRole('img', { name: '未读' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /资料b6/ })).toBeNull();

    fireEvent.click(header);
    expect(handlers.onOpenMaterials).toHaveBeenCalledWith('unclassified');
    fireEvent.click(rows[1]);
    expect(handlers.onOpenBookSpace).toHaveBeenCalledWith('b7', 'unclassified');
  });

  it('全部资料：总数与按格式计数（transcript 归音视频）；点击进全部资料；导入走全局导入', () => {
    state.books = state.books.filter(b => b.format !== 'pdf');
    renderPage();
    expect(screen.getByRole('button', { name: /^全部资料/ })).toHaveTextContent('全部资料5');
    const formatRows = [...screen.getAllByRole('button', { name: /份$/ })].map(el => el.textContent);
    expect(formatRows).toEqual(['网页文章2 份', 'EPUB 书籍2 份', '音视频1 份']);
    fireEvent.click(screen.getByRole('button', { name: /^音视频/ }));
    expect(handlers.onOpenMaterials).toHaveBeenCalledWith('all');
    fireEvent.click(screen.getByRole('button', { name: '导入资料' }));
    expect(handlers.onImport).toHaveBeenCalledOnce();
  });

  it('全放进主题时显示「都放进主题了」；书库还没加载完一次时不报数', () => {
    state.books = state.books.slice(0, 3);
    const { unmount } = renderPage();
    expect(screen.getByText('都放进主题了')).toBeInTheDocument();
    unmount();

    state.loaded = false;
    renderPage();
    expect(screen.getByRole('button', { name: /^未归类/ })).toHaveTextContent(/^未归类还没放进/);
    expect(screen.getByRole('button', { name: /^全部资料/ })).toHaveTextContent(/^全部资料按加入时间排/);
    expect(screen.queryByText('都放进主题了')).toBeNull();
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
    expect(banner).toHaveTextContent('书库里还有 3 个旧分组（3 份资料），是合并前的整理成果。可以把它们转成「待研究」主题，资料会一起放进去。');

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
    expect(within(dialog).getByText('已选 2 个')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: '转成 2 个待研究主题' }));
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
  it('切到地图：搜索框收起、嵌入无中心的整库地图，书点开进资料页；切回文件夹', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    expect(screen.getByRole('button', { name: '地图' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('textbox', { name: '搜索主题' })).toBeNull();
    const map = screen.getByTestId('knowledge-map');
    expect(map).toHaveAttribute('data-center', '');
    expect(map).toHaveAttribute('data-embedded', 'true');
    expect(screen.queryByRole('region', { name: '研究中' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '地图里的书' }));
    expect(handlers.onOpenBookSpace).toHaveBeenCalledWith('b1', 'all');

    fireEvent.click(screen.getByRole('button', { name: '文件夹' }));
    expect(screen.queryByTestId('knowledge-map')).toBeNull();
    expect(screen.getByRole('region', { name: '研究中' })).toBeInTheDocument();
  });

  it('没选 wiki 目录时主题区给引导，资料托盘照常', () => {
    state.root = null;
    renderPage();
    expect(screen.getByText('选择知识库目录')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^未归类/ })).toBeInTheDocument();
  });
});

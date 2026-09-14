/**
 * BookSpacePage.test.tsx — 资料页：面包屑、所在主题行、左栏分组与共享人数、原文（当页读 / 转写稿卡片）、删除资料，
 * 以及沿用下来的选中页记忆、flush 保护与加载 / 错误态。
 *
 * 索引用真的 buildWikiIndex 喂内存文件（归属、知识页、共享人数都走真实计算），正文文档打桩。
 */
import { useImperativeHandle, useState, type Ref } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, emptyWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import type { Book } from '@/types/book';
import { BookSpacePage } from '../BookSpacePage';
import type { WikiPageNavigation } from '../WikiPage';

const state = vi.hoisted(() => ({
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  index: null as unknown as WikiIndex,
  loading: false,
  error: null as string | null,
  books: [] as Book[],
  flush: vi.fn(async () => true),
  loadRoot: vi.fn(async () => {}),
  refreshTree: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
  removeBook: vi.fn(async () => {}),
  setBooksTopics: vi.fn(async () => []),
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
  createSummaryPage: vi.fn(),
  createKnowledgePage: vi.fn(),
  linkKnowledgeToBook: vi.fn(),
  unlinkKnowledgeFromBook: vi.fn(),
  deleteFile: vi.fn(async (_root: string, _rel: string) => { state.calls.push('deleteFile'); }),
  discardWikiWrites: vi.fn(async (_root: string, _rel: string) => { state.calls.push('discardWikiWrites'); }),
  calls: [] as string[],
  handlers: {
    onBack: vi.fn(),
    onOpenTopicsHome: vi.fn(),
    onOpenMaterials: vi.fn(),
    onOpenBook: vi.fn(),
    onOpenPage: vi.fn(),
    onOpenBookSpace: vi.fn(),
    onDeleted: vi.fn(),
  },
}));
vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (value: unknown) => unknown) => select({ books: state.books, loading: false, error: null, removeBook: state.removeBook }),
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, loading: state.loading }),
  useWikiIndexStore: Object.assign((select: (value: typeof state) => unknown) => select(state), { getState: () => state }),
}));
vi.mock('@/services/topics/setBooksTopics', () => ({ setBooksTopics: state.setBooksTopics, revertBooksTopics: vi.fn() }));
vi.mock('@/services/topics/createKnowledge', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/topics/createKnowledge')>()),
  createSummaryPage: state.createSummaryPage,
  createKnowledgePage: state.createKnowledgePage,
  linkKnowledgeToBook: state.linkKnowledgeToBook,
  unlinkKnowledgeFromBook: state.unlinkKnowledgeFromBook,
}));
vi.mock('@/services/wiki/wikiService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  deleteFile: state.deleteFile,
}));
vi.mock('@/components/wiki/useWikiAutoSave', () => ({ discardWikiWrites: state.discardWikiWrites }));
// 原文里当页读的是嵌入阅读器：外壳（EmbeddedBookReader）走真的，阅读器本身整个桩掉
vi.mock('@/pages/ReaderPage', () => ({
  ReaderPage: ({ bookId, embedded }: { bookId: string; embedded?: { onOpenFullScreen: () => void } }) => (
    <div data-testid="embedded-reader" data-book={bookId}>
      <button onClick={embedded?.onOpenFullScreen}>整屏阅读</button>
    </div>
  ),
}));
vi.mock('@/components/wiki/WikiDocCard', () => ({
  WikiDocCard: ({ rel, navigationRef, onOpenPeek, onOpenBook, onOpenOriginal, onOpenMaterial, startEditing, onStartedEditing }: {
    rel: string;
    startEditing?: boolean;
    onStartedEditing?: () => void;
    navigationRef?: Ref<WikiPageNavigation>;
    onOpenPeek: (rel: string) => void;
    onOpenBook: (id: string) => void;
    onOpenOriginal: (id: string) => void;
    onOpenMaterial: (id: string) => void;
  }) => {
    useImperativeHandle(navigationRef, () => ({ flush: state.flush }), []);
    return (
      <div data-testid="wiki-document" data-start-editing={String(!!startEditing)}>
        {rel}
        <button onClick={onStartedEditing}>消费打开即编辑</button>
        <button onClick={() => onOpenPeek('questions/关联主题.md')}>打开关联页</button>
        <button onClick={() => onOpenPeek('concepts/共享概念.md')}>打开本书概念</button>
        <button onClick={() => onOpenBook('a')}>阅读关联原文</button>
        <button onClick={() => onOpenOriginal('a')}>看原文</button>
        <button onClick={() => onOpenMaterial('b')}>打开另一份资料</button>
      </div>
    );
  },
}));

const files: Record<string, string> = {
  'sources/来源一.md': '---\nbook_id: a\n---\n[[共享概念]] [[共享实体]]',
  'sources/来源二.md': '---\nbook_id: a\n---\n[[共享概念]]',
  'sources/另一本来源.md': '---\nbook_id: b\n---\n[[共享概念]] [[共享实体]]',
  'concepts/共享概念.md': '[[二跳概念]]',
  'concepts/反向概念.md': '[[来源二]]',
  'concepts/二跳概念.md': '正文',
  'entities/共享实体.md': '正文',
  'questions/研究甲.md': '---\nstatus: 部分回答\nbook_ids: [a]\n---\n\n',
  'questions/研究乙.md': '---\nstatus: 未解答\nbook_ids: [b]\n---\n\n正文 [[共享概念]]',
};

const book = (id: string, title: string, format: Book['format'], extra: Partial<Book> = {}): Book => ({
  id, filePath: `/${id}`, title, author: '作者', language: 'zh', format, createdAt: new Date(2026, 8, 5).getTime(), firstOpenedAt: 1, ...extra,
});

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  state.calls = [];
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  state.flush.mockResolvedValue(true);
  state.books = [
    book('a', '第一本书', 'epub', { aiSummary: '这是一段摘要' }),
    book('b', '第二本书', 'pdf'),
    book('empty', '空资料', 'article', { sourceUrl: 'https://www.example.com/post' }),
    book('media', '待转写', 'transcript', { transcriptReady: false, sourceUrl: 'https://www.example.com/talk' }),
  ];
  state.index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  });
});

function Space({ bookId = 'a', from }: { bookId?: string; from?: 'unclassified' | 'all' }) {
  const [selectedRel, select] = useState<string | null>();
  return <BookSpacePage bookId={bookId} from={from} selectedRel={selectedRel} onSelectPage={select} {...state.handlers} />;
}

const crumbs = () => within(screen.getByRole('navigation', { name: '资料导航' }));
const tree = () => within(screen.getByRole('complementary', { name: '资料目录' }));

describe('资料页头部', () => {
  it('面包屑「主题 › 全部资料 › 标题」，跳转前先等正文保存', async () => {
    render(<Space />);
    expect(crumbs().getByText('第一本书')).toHaveAttribute('aria-current', 'page');

    let resolve!: (value: boolean) => void;
    state.flush.mockImplementationOnce(() => new Promise<boolean>(r => { resolve = r; }));
    fireEvent.click(crumbs().getByRole('button', { name: '全部资料' }));
    expect(state.handlers.onOpenMaterials).not.toHaveBeenCalled();
    await act(async () => resolve(true));
    expect(state.handlers.onOpenMaterials).toHaveBeenCalledWith('all');

    fireEvent.click(crumbs().getByRole('button', { name: '主题' }));
    await waitFor(() => expect(state.handlers.onOpenTopicsHome).toHaveBeenCalledOnce());
  });

  it('中间一段缺省按是否属于主题判断，from 优先', () => {
    const view = render(<Space bookId="empty" />);
    expect(crumbs().getByRole('button', { name: '未归类' })).toBeInTheDocument();
    view.unmount();
    render(<Space bookId="a" from="unclassified" />);
    expect(crumbs().getByRole('button', { name: '未归类' })).toBeInTheDocument();
  });

  it('阅读先存正文再进阅读器；⋯ 菜单里没有「打开资料页」', async () => {
    render(<Space />);
    fireEvent.click(screen.getByRole('button', { name: '阅读' }));
    await waitFor(() => expect(state.handlers.onOpenBook).toHaveBeenCalledWith('a'));
    expect(state.flush).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '更多操作：第一本书' }));
    expect(await screen.findByRole('menuitem', { name: '放进主题…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '复制 ID' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: '打开资料页' })).not.toBeInTheDocument();
  });
});

describe('所在主题行', () => {
  it('主题 chip 打开主题；放进主题打开弹窗', async () => {
    render(<Space />);
    const where = within(screen.getByRole('group', { name: '所在主题' }));
    fireEvent.click(where.getByRole('button', { name: '研究甲' }));
    await waitFor(() => expect(state.handlers.onOpenPage).toHaveBeenCalledWith('questions/研究甲.md'));
    expect(where.queryByRole('button', { name: '研究乙' })).not.toBeInTheDocument();

    fireEvent.click(where.getByRole('button', { name: '放进主题' }));
    expect(await screen.findByRole('dialog', { name: '放进主题' })).toBeInTheDocument();
    expect(screen.getByText(/「第一本书」可以同时放进多个主题/)).toBeInTheDocument();
  });

  it('没有主题时显示「未归类」chip', () => {
    render(<Space bookId="empty" />);
    const where = within(screen.getByRole('group', { name: '所在主题' }));
    expect(where.getByText('未归类')).toBeInTheDocument();
    expect(where.getAllByRole('button').map(button => button.textContent)).toEqual(['放进主题']);
  });
});

describe('左栏', () => {
  it('原文 / 内容总结 / 概念 / 实体，组标题带计数，被多个主题使用的条目带共享人数', async () => {
    render(<Space />);
    expect(tree().getByRole('button', { name: '原文' })).toBeInTheDocument();
    expect(tree().getByRole('button', { name: '内容总结 · 来源一' })).toHaveAttribute('aria-current', 'page');
    expect(tree().getByRole('button', { name: '内容总结 · 来源二' })).toBeInTheDocument();

    const concepts = tree().getByRole('group', { name: '概念' });
    expect(concepts.firstElementChild).toHaveTextContent('概念2');
    expect(within(concepts).getAllByRole('button', { name: /^(?!新建)/ }).map(button => button.textContent)).toEqual(['共享概念2', '反向概念']);
    expect(within(concepts).getByRole('button', { name: '新建概念' })).toHaveAttribute('title', '新建概念');
    expect(within(concepts).getByTitle('2 个主题在用这页')).toBeInTheDocument();

    const entities = tree().getByRole('group', { name: '实体' });
    expect(entities.firstElementChild).toHaveTextContent('实体1');
    expect(within(entities).getAllByRole('button', { name: /^(?!新建)/ }).map(button => button.textContent)).toEqual(['共享实体2']);

    fireEvent.click(within(concepts).getByRole('button', { name: /^共享概念/ }));
    await waitFor(() => expect(screen.getByTestId('wiki-document')).toHaveTextContent('concepts/共享概念.md'));
  });

  it('没有来源页：内容总结写「未收录」、行尾「写一篇」可点，两组都是暂无', () => {
    render(<Space bookId="empty" />);
    const row = tree().getByRole('button', { name: /^内容总结 · 未收录/ });
    expect(row).toBeEnabled();
    expect(row).toHaveTextContent('写一篇');
    expect(within(tree().getByRole('group', { name: '概念' })).getByText('暂无')).toBeInTheDocument();
    expect(within(tree().getByRole('group', { name: '实体' })).getByText('暂无')).toBeInTheDocument();
  });

  it('跨书复用同一概念实体，仅汇总直接关系', () => {
    const a = collectBookKnowledge(state.index, 'a');
    const b = collectBookKnowledge(state.index, 'b');
    expect(a[0].pages.map(page => page.rel)).toEqual(['sources/来源一.md', 'sources/来源二.md']);
    expect(a[1].pages.map(page => page.title).sort()).toEqual(['共享概念', '反向概念']);
    expect(a[1].pages.find(page => page.title === '共享概念')).toBe(b[1].pages[0]);
    expect(a[2].pages[0]).toBe(b[2].pages[0]);
  });
});

describe('原文', () => {
  it('article / pdf / epub 直接当页读：挂嵌入阅读器，不出原文卡片，「整屏阅读」照进阅读器', async () => {
    render(<Space bookId="empty" />);
    const reader = screen.getByRole('article', { name: '原文' });
    expect(reader).toHaveAttribute('data-embedded-reader');
    expect(reader).not.toHaveAttribute('data-doc-card');
    expect(within(reader).getByTestId('embedded-reader')).toHaveAttribute('data-book', 'empty');
    fireEvent.click(within(reader).getByRole('button', { name: '整屏阅读' }));
    expect(state.handlers.onOpenBook).toHaveBeenCalledWith('empty');
    expect(screen.queryByTestId('wiki-document')).not.toBeInTheDocument();
  });

  it('转写稿仍是原文卡片：信息条写来源 · 格式 · 加入日期，整屏阅读进阅读器；没有摘要写缺省文案', () => {
    render(<Space bookId="media" />);
    const card = within(screen.getByRole('article', { name: '原文' }));
    expect(card.getByText('待转写')).toBeInTheDocument();
    expect(card.getByText('example.com · 音视频 · 9月5日加入')).toBeInTheDocument();
    expect(card.getByText('点「整屏阅读」打开原文')).toBeInTheDocument();
    fireEvent.click(card.getByRole('button', { name: '整屏阅读' }));
    expect(state.handlers.onOpenBook).toHaveBeenCalledWith('media');
    expect(screen.queryByTestId('embedded-reader')).not.toBeInTheDocument();
  });

  it('转写稿的原文卡片显示资料摘要', async () => {
    state.books = state.books.map(item => (item.id === 'media' ? { ...item, aiSummary: '这是一段摘要' } : item));
    render(<Space bookId="media" />);
    fireEvent.click(tree().getByRole('button', { name: '原文' }));
    expect(await screen.findByText('这是一段摘要')).toBeInTheDocument();
  });
});

describe('右侧文档卡片', () => {
  it('内容总结 / 概念 / 实体走文档卡片：外层白底留白、卡片最大宽 760，不嵌标签条与关系图', () => {
    render(<Space />);
    const card = screen.getByTestId('wiki-document');
    expect(card).toHaveTextContent('sources/来源一.md');
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByText('局部关系图')).not.toBeInTheDocument();
  });

  it('转写稿的原文也是同一张卡片：带名字的 article，最大宽 760', () => {
    render(<Space bookId="media" />);
    const article = screen.getByRole('article', { name: '原文' });
    expect(article).toHaveAttribute('data-doc-card');
    expect(article.parentElement?.className).toContain('max-w-[760px]');
  });

  it('卡片里点到本资料自己的知识页就在左栏切换；「看原文」切到原文项；别的页面照常跳转', async () => {
    render(<Space />);
    fireEvent.click(screen.getByRole('button', { name: '打开本书概念' }));
    await waitFor(() => expect(screen.getByTestId('wiki-document')).toHaveTextContent('concepts/共享概念.md'));
    expect(tree().getByRole('button', { name: /^共享概念/ })).toHaveAttribute('aria-current', 'page');
    expect(state.handlers.onOpenPage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '打开关联页' }));
    await waitFor(() => expect(state.handlers.onOpenPage).toHaveBeenCalledWith('questions/关联主题.md'));

    fireEvent.click(screen.getByRole('button', { name: '看原文' }));
    expect(await screen.findByRole('article', { name: '原文' })).toBeInTheDocument();
  });

  it('页尾资料 chip 指向另一份资料时打开它的资料页', async () => {
    render(<Space />);
    fireEvent.click(screen.getByRole('button', { name: '打开另一份资料' }));
    await waitFor(() => expect(state.handlers.onOpenBookSpace).toHaveBeenCalledWith('b'));
  });
});

describe('删除资料', () => {
  it('弹窗写明还在几个主题里，确认后先摘 book_ids 再删资料，回资料列表', async () => {
    render(<Space />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作：第一本书' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除资料' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('「第一本书」还在 1 个主题里：研究甲。删除后会从这些主题里一起消失。只想让它离开某个主题，到那个主题里点「移出」就行。');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除资料' }));
    await waitFor(() => expect(state.handlers.onDeleted).toHaveBeenCalledOnce());
    expect(state.setBooksTopics).toHaveBeenCalledWith('/wiki', ['a'], [], ['questions/研究甲.md']);
    expect(state.removeBook).toHaveBeenCalledWith('a');
    expect(state.setBooksTopics.mock.invocationCallOrder[0]).toBeLessThan(state.removeBook.mock.invocationCallOrder[0]);
    expect(state.toast).toHaveBeenCalledWith('资料已删除');
  });

  it('不在主题里：写「不在任何主题里。」，不动主题文件', async () => {
    render(<Space bookId="empty" />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作：空资料' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除资料' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('「空资料」不在任何主题里。');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除资料' }));
    await waitFor(() => expect(state.removeBook).toHaveBeenCalledWith('empty'));
    expect(state.setBooksTopics).not.toHaveBeenCalled();
  });
});

describe('选中页与保存保护', () => {
  it('默认首个来源，切目录复用唯一文档，索引刷新不卸载正在编辑的页面', async () => {
    const view = render(<Space />);
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源一.md');
    fireEvent.click(tree().getByRole('button', { name: '内容总结 · 来源二' }));
    await waitFor(() => expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源二.md'));
    const doc = screen.getByTestId('wiki-document');
    state.loading = true;
    view.rerender(<Space />);
    expect(screen.getByTestId('wiki-document')).toBe(doc);
    expect(screen.getAllByTestId('wiki-document')).toHaveLength(1);
  });

  it('切页与离开先保存，失败保留原文档；重试成功可切至原文', async () => {
    render(<Space />);
    state.flush.mockResolvedValue(false);
    fireEvent.click(tree().getByRole('button', { name: /^共享概念/ }));
    await waitFor(() => expect(state.flush).toHaveBeenCalledOnce());
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源一.md');
    fireEvent.click(crumbs().getByRole('button', { name: '全部资料' }));
    await waitFor(() => expect(state.flush).toHaveBeenCalledTimes(2));
    expect(state.handlers.onOpenMaterials).not.toHaveBeenCalled();
    state.flush.mockResolvedValue(true);
    fireEvent.click(tree().getByRole('button', { name: '原文' }));
    expect(await screen.findByRole('article', { name: '原文' })).toBeInTheDocument();
    expect(screen.queryByTestId('wiki-document')).not.toBeInTheDocument();
  });

  it('未设置目录、旧索引、错误和部分读取失败区别于真实空态', () => {
    state.indexedRoot = '/old';
    const view = render(<Space />);
    expect(screen.getByText('正在加载相关知识…')).toBeInTheDocument();
    expect(screen.queryByText('暂无')).not.toBeInTheDocument();
    expect(screen.queryByTestId('wiki-document')).not.toBeInTheDocument();
    state.error = '失败';
    view.rerender(<Space />);
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(state.refresh).toHaveBeenCalledOnce();
    state.root = null;
    view.rerender(<Space />);
    expect(screen.getByText('尚未设置知识库目录，仍可阅读原文。')).toBeInTheDocument();
    state.root = state.indexedRoot = '/wiki';
    state.error = null;
    state.index = { ...emptyWikiIndex(), readFailures: ['sources/无法读取.md'] };
    view.rerender(<Space />);
    expect(screen.getByText('部分知识页读取失败，列表可能不完整。')).toBeInTheDocument();
  });

  it('未知资料可返回；保存未结束就卸载时不触发迟到导航', async () => {
    const view = render(<Space bookId="missing" />);
    expect(screen.getByText('这份资料已不存在。')).toBeInTheDocument();
    view.rerender(<Space key="a" />);
    let resolve!: (value: boolean) => void;
    state.flush.mockImplementationOnce(() => new Promise<boolean>(r => { resolve = r; }));
    fireEvent.click(crumbs().getByRole('button', { name: '全部资料' }));
    view.unmount();
    await act(async () => resolve(true));
    expect(state.handlers.onOpenMaterials).not.toHaveBeenCalled();
  });
});

describe('在资料下自建页面', () => {
  /** 刷新时把新文件并进索引（真实归属规则：内容总结靠 book_id，概念靠页头 book_ids） */
  const refreshWith = (extra: Record<string, string>) => state.refresh.mockImplementationOnce(async () => {
    const all = { ...files, ...extra };
    state.index = await buildWikiIndex({
      listTree: async () => Object.keys(all).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
      readFile: async rel => all[rel],
    });
  });

  it('知识库没就绪时组标题「＋」禁用、灰行不可点', () => {
    state.indexedRoot = '/old';
    render(<Space bookId="empty" />);
    expect(tree().getByRole('button', { name: '新建概念' })).toBeDisabled();
    expect(tree().getByRole('button', { name: '内容总结' })).toBeDisabled();
  });

  it('组标题「＋」打开起名弹窗', async () => {
    render(<Space />);
    fireEvent.click(within(tree().getByRole('group', { name: '实体' })).getByRole('button', { name: '新建实体' }));
    const dialog = await screen.findByRole('dialog', { name: '新建实体' });
    expect(dialog).toHaveTextContent('挂到「第一本书」下。');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('灰行新建内容总结：先存正文，带书名落盘，刷新后选中新页并打开即编辑', async () => {
    state.createSummaryPage.mockResolvedValueOnce('sources/空资料.md');
    refreshWith({ 'sources/空资料.md': '---\nbook_id: empty\n---\n\n' });
    render(<Space bookId="empty" />);
    await act(async () => { fireEvent.click(tree().getByRole('button', { name: /^内容总结 · 未收录/ })); });
    expect(state.createSummaryPage).toHaveBeenCalledWith('/wiki', {
      bookId: 'empty', bookTitle: '空资料', takenTitles: expect.arrayContaining(['来源一', '共享概念']),
    });
    expect(state.refresh).toHaveBeenCalled();
    const card = await screen.findByTestId('wiki-document');
    expect(card).toHaveTextContent('sources/空资料.md');
    expect(card).toHaveAttribute('data-start-editing', 'true');
    expect(tree().getByRole('button', { name: '内容总结' })).toHaveAttribute('aria-current', 'page');
    expect(state.toast).toHaveBeenLastCalledWith('已新建内容总结「空资料」', expect.anything());
  });

  it('新建概念：卡片收到 startEditing，消费后擦掉；撤销回到新建前选中的页，作废保存再删文件', async () => {
    state.createKnowledgePage.mockResolvedValueOnce('concepts/全新概念.md');
    refreshWith({ 'concepts/全新概念.md': '---\nbook_ids:\n  - a\n---\n\n' });
    render(<Space />);
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源一.md');
    fireEvent.click(tree().getByRole('button', { name: '新建概念' }));
    const dialog = await screen.findByRole('dialog', { name: '新建概念' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '概念名' }), { target: { value: '全新概念' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '新建' })); });

    expect(state.flush).toHaveBeenCalled();
    expect(state.createKnowledgePage).toHaveBeenCalledWith('/wiki', { kind: 'concept', name: '全新概念', bookId: 'a' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const card = screen.getByTestId('wiki-document');
    expect(card).toHaveTextContent('concepts/全新概念.md');
    expect(card).toHaveAttribute('data-start-editing', 'true');
    expect(within(tree().getByRole('group', { name: '概念' })).getByRole('button', { name: '全新概念' })).toHaveAttribute('data-tree-rel', 'concepts/全新概念.md');
    expect(state.toast).toHaveBeenLastCalledWith('已新建概念「全新概念」，挂在这份资料下', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: '消费打开即编辑' }));
    expect(screen.getByTestId('wiki-document')).toHaveAttribute('data-start-editing', 'false');

    const undo = (state.toast.mock.lastCall?.[1] as { action: { onClick: () => void } }).action.onClick;
    await act(async () => { undo(); });
    expect(screen.getByTestId('wiki-document')).toHaveTextContent('sources/来源一.md');
    await waitFor(() => expect(state.deleteFile).toHaveBeenCalledWith('/wiki', 'concepts/全新概念.md'));
    expect(state.discardWikiWrites).toHaveBeenCalledWith('/wiki', 'concepts/全新概念.md');
    expect(state.calls).toEqual(['discardWikiWrites', 'deleteFile']);
  });

  it('新建失败时弹窗不关；保存失败就不建', async () => {
    state.createKnowledgePage.mockRejectedValueOnce(new Error('文件已存在'));
    render(<Space />);
    fireEvent.click(tree().getByRole('button', { name: '新建概念' }));
    const dialog = await screen.findByRole('dialog', { name: '新建概念' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '概念名' }), { target: { value: '全新概念' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '新建' })); });
    expect(state.toast.error).toHaveBeenCalledWith('文件已存在');
    expect(screen.getByRole('dialog', { name: '新建概念' })).toBeInTheDocument();

    state.flush.mockResolvedValueOnce(false);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '新建' })); });
    expect(state.createKnowledgePage).toHaveBeenCalledOnce();
  });
});

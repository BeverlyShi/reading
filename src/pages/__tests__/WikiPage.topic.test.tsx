import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import type { TopicMaterials } from '@/services/wiki/topicMaterials';
import type { Book } from '@/types/book';
import type { OpenPeek } from '@/components/wiki/peekContext';
import type { TopicWorkspace } from '@/components/wiki/topicWorkspace';
import type { TopicMeta } from '@/components/wiki/WikiReadingView';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { WikiPage as WikiPageView } from '../WikiPage';

const state = vi.hoisted(() => {
  const page: WikiPage = {
    rel: 'questions/主题.md', type: 'question', title: '主题', status: '未解答', createdAt: null,
    mtimeMs: null, mergedFrom: [], topic: null, bookId: null, bookIds: ['existing'],
    summary: '', outLinks: [], danglingLinks: [], linkNames: [], parseWarnings: [],
  };
  const index: WikiIndex = {
    byRel: new Map(), byType: { question: [], excerpt: [], concept: [], entity: [], output: [] },
    backlinks: new Map(), bookIdToExcerpts: new Map(),
    warnings: [], readFailures: [],
  };
  index.byRel.set(page.rel, page);
  index.byType.question.push(page);
  return {
    page,
    index,
    root: '/wiki',
    doc: {
      content: '正文', draft: '正文', fullText: '正文', loading: false, error: null as string | null,
      document: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '原生正文' }] }] },
      setDocument: vi.fn(),
      materials: { folders: [], placements: {} } as TopicMaterials, setMaterials: vi.fn(),
      editorKey: 0, review: {} as { state?: string }, saveState: 'saved', unsaved: false,
      adoptSavedContent: vi.fn((text: string) => { state.calls.push('adoptSavedContent'); state.doc.fullText = text; }),
      setDraft: vi.fn(), setBookIds: vi.fn(), setStatus: vi.fn(), rebuildEditor: vi.fn(), setSuggesting: vi.fn(),
      flush: vi.fn(async () => true), pageType: 'question',
    },
    setDirty: vi.fn(),
    editorProps: vi.fn(),
    readingProps: vi.fn(), materialsProps: vi.fn(), homeCardsProps: vi.fn(), focusedRel: null as string | null,
    onImportConsumed: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(),
    toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), dismiss: vi.fn(), info: vi.fn() }),
    books: [] as Book[],
    calls: [] as string[],
    refreshTree: vi.fn(async () => { state.calls.push('refreshTree'); }),
    refreshIndex: vi.fn(async () => { state.calls.push('refreshIndex'); }),
    createTopicOutput: vi.fn(async () => '输出/未命名文档.md'),
    renameOutput: vi.fn(async (_root: string, _index: unknown, _rel: string, title: string) => {
      state.calls.push('renameOutput');
      return `输出/${title}.md`;
    }),
    createKnowledgePage: vi.fn(async (_root: string, { name }: { name: string }) => `concepts/${name}.md`),
    deleteFile: vi.fn(async () => { state.calls.push('deleteFile'); }),
    discardWikiWrites: vi.fn(async () => { state.calls.push('discardWikiWrites'); }),
    resumeWikiWrites: vi.fn(() => { state.calls.push('resumeWikiWrites'); }),
    migrateTopicNote: vi.fn(async (): Promise<{ outputRel: string | null; topic: string } | null> => {
      state.calls.push('migrateTopicNote');
      return { outputRel: '输出/研究笔记.md', topic: noNoteText() };
    }),
    workspace: {
      openPeek: vi.fn(), openNote: vi.fn(), closeTabs: vi.fn(), closeRel: vi.fn(), renameRel: vi.fn(),
      activeRel: null, mapOpen: false, toggleMap: vi.fn(), mapInline: false, outlineOpen: false, toggleOutline: vi.fn(),
      mapGraph: { nodes: [], edges: [] },
    } as unknown as TopicWorkspace & Record<'openPeek' | 'openNote' | 'closeTabs' | 'closeRel' | 'renameRel' | 'toggleMap' | 'toggleOutline', ReturnType<typeof vi.fn>>,
  };
});

/** 迁过正文之后的主题全文 / 还带着存量正文的主题全文 */
function noNoteText() {
  return serializeNativeTopic({
    ...migrateTopicMarkdown('---\nbook_ids: [existing]\n---\n\n'), doc: { type: 'doc', content: [{ type: 'paragraph' }] }, noResearchNote: true,
  });
}
function withNoteText() {
  return serializeNativeTopic(migrateTopicMarkdown('---\nbook_ids: [existing]\n---\n\n存量正文'));
}

const wikiStore = vi.hoisted(() => Object.assign(
  (selector?: (value: { root: string; setDirty: typeof state.setDirty; refreshTree: typeof state.refreshTree }) => unknown) => {
    const current = { root: state.root, setDirty: state.setDirty, refreshTree: state.refreshTree };
    return selector ? selector(current) : current;
  },
  { getState: () => ({ root: state.root, tree: [], refreshTree: state.refreshTree }) },
));

const loadBooks = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/stores/bookStore', () => ({ useBookStore: (select: (value: { books: Book[]; loadBooks: typeof loadBooks }) => unknown) => select({ books: state.books, loadBooks }) }));
vi.mock('@/services/topics/createOutput', async () => ({
  ...await vi.importActual<typeof import('@/services/topics/createOutput')>('@/services/topics/createOutput'),
  createTopicOutput: state.createTopicOutput,
}));
vi.mock('@/services/topics/renameOutput', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/topics/renameOutput')>(),
  renameOutput: state.renameOutput,
}));
vi.mock('@/services/topics/createKnowledge', async () => ({
  ...(({ cleanPageTitle, isReservedPageName }) => ({ cleanPageTitle, isReservedPageName }))(
    await vi.importActual<typeof import('@/services/topics/createKnowledge')>('@/services/topics/createKnowledge'),
  ),
  KNOWLEDGE_LABEL: { concept: '概念', entity: '实体' },
  treeFileTitles: () => [],
  createKnowledgePage: state.createKnowledgePage,
}));
vi.mock('@/services/wiki/wikiService', () => ({ deleteFile: state.deleteFile }));
vi.mock('@/components/wiki/useWikiAutoSave', () => ({ discardWikiWrites: state.discardWikiWrites, resumeWikiWrites: state.resumeWikiWrites }));
vi.mock('@/services/topics/migrateTopicNote', () => ({ migrateTopicNote: state.migrateTopicNote }));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: wikiStore }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndex: () => ({ index: state.index, refresh: state.refreshIndex }) }));
vi.mock('@/components/materials/DeleteMaterialDialog', () => ({ DeleteMaterialDialog: () => null }));
vi.mock('@/components/wiki/useWikiDocument', () => ({
  SAVE_LABEL: { saved: '已保存', pending: '未保存', saving: '保存中', error: '保存失败' },
  useWikiDocument: () => state.doc,
}));
vi.mock('@/components/wiki/peekContext', () => ({ useOpenPeekOrNavigate: (fallback: (rel: string) => void) => fallback }));
vi.mock('@/components/wiki/WikiEditor', () => ({ WikiEditor: (props: unknown) => { state.editorProps(props); return null; } }));
vi.mock('@/components/wiki/WikiReadingView', () => ({
  WikiReadingView: (props: {
    head?: (workspace: TopicWorkspace) => React.ReactNode;
    left?: (openPage: OpenPeek, focusedRel: string | null, workspace: TopicWorkspace) => React.ReactNode;
    editor?: React.ReactNode;
    index?: WikiIndex;
    rel: string;
    onOpenBook: (bookId: string) => void;
  }) => {
    state.readingProps(props);
    return (
      <div>
        {props.head?.(state.workspace)}
        {props.left?.(state.onOpenPage, state.focusedRel, state.workspace)}
        {props.editor}
        <button onClick={() => props.onOpenBook('book-1')}>打开原文</button>
      </div>
    );
  },
}));
vi.mock('@/components/wiki/TopicMapDrawer', () => ({
  TopicMapList: (props: {
    onRemoveBook?: (bookId: string) => void;
    onAddExisting?: () => void;
    newPage?: {
      onNewSummary: () => void;
      onNewKnowledge: (kind: 'concept' | 'entity', name: string) => void;
      onOpenExisting: (rel: string) => void;
    };
  }) => {
    state.materialsProps(props);
    return (
      <>
        <button onClick={() => props.newPage?.onNewSummary()}>新建总结</button>
        <button onClick={() => props.onRemoveBook?.('existing')}>移出资料</button>
        <button onClick={() => props.newPage?.onNewKnowledge('concept', '上下文工程')}>新建概念</button>
        <button onClick={() => props.newPage?.onOpenExisting('concepts/已有概念.md')}>打开已有概念</button>
        <button onClick={() => props.onAddExisting?.()}>添加资料</button>
      </>
    );
  },
}));

vi.mock('@/components/wiki/TopicHomeCards', () => ({
  TopicHomeCards: (props: {
    freshIds?: Set<string>;
    onViewAll: (category: string) => void;
    newPage?: { onNewSummary: () => void };
  }) => {
    state.homeCardsProps(props);
    return (
      <>
        <button onClick={() => props.newPage?.onNewSummary()}>新建总结</button>
        <button onClick={() => props.onViewAll('photos')}>查看全部照片集</button>
      </>
    );
  },
}));

const props = (overrides: Partial<React.ComponentProps<typeof WikiPageView>> = {}) => ({
  rel: state.page.rel,
  onBack: vi.fn(),
  onOpenPage: state.onOpenPage,
  onOpenBook: state.onOpenBook,
  onImportConsumed: state.onImportConsumed,
  ...overrides,
});

function importEvent(id = 7) {
  return { id, root: state.root, rel: state.page.rel, ids: ['new-book'] };
}

beforeEach(() => {
  state.root = '/wiki';
  state.doc.loading = false;
  state.doc.error = null;
  state.doc.setDocument.mockReset();
  state.doc.materials = { folders: [], placements: {} };
  state.doc.setMaterials.mockReset();
  state.editorProps.mockReset();
  state.readingProps.mockReset();
  state.materialsProps.mockReset();
  state.homeCardsProps.mockReset();
  state.focusedRel = null;
  state.doc.fullText = noNoteText();
  state.doc.flush = vi.fn(async () => true);
  state.doc.setBookIds.mockReset();
  state.onImportConsumed.mockReset();
  state.onOpenPage.mockReset();
  state.onOpenBook.mockReset();
  state.toast.mockReset();
  state.toast.error.mockReset();
  state.toast.success.mockReset();
  state.toast.dismiss.mockReset();
  state.toast.info.mockReset();
  state.renameOutput.mockClear();
  state.doc.setStatus.mockReset();
  state.books = [];
  state.calls = [];
  state.createTopicOutput.mockClear();
  state.deleteFile.mockClear();
  state.discardWikiWrites.mockClear();
  state.resumeWikiWrites.mockClear();
  state.migrateTopicNote.mockClear();
  state.doc.adoptSavedContent.mockClear();
  state.doc.review = {};
  state.createKnowledgePage.mockClear();
  for (const fn of ['openPeek', 'openNote', 'closeTabs', 'closeRel', 'renameRel', 'toggleMap', 'toggleOutline'] as const) state.workspace[fn].mockReset();
  state.workspace.mapInline = false;
  localStorage.clear();
  useTopicPinsStore.setState({ pins: {}, topicsOpen: false });
});

/** toast 的「撤销」 */
function undoOf(call: unknown[] | undefined) {
  return (call?.[1] as { action: { onClick: () => void } }).action.onClick;
}

describe('WikiPage · 主题导入与导航竞态', () => {
  it('直接进入主题也会加载资料库供引用菜单使用', () => {
    render(<WikiPageView {...props()} />);
    expect(loadBooks).toHaveBeenCalled();
  });

  it('导入同时关联主题并归入发起文件夹，重复渲染不重复消费', () => {
    state.doc.materials = { folders: [{ id: 'folder', name: '报告', parentId: null }], placements: {} };
    const event = { ...importEvent(), folderId: 'folder' };
    const view = render(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.doc.setBookIds).toHaveBeenCalledWith(['existing', 'new-book']);
    expect(state.doc.setMaterials).toHaveBeenCalledWith({ ...state.doc.materials, placements: { 'book:new-book': 'folder' } });
    view.rerender(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.doc.setMaterials).toHaveBeenCalledTimes(1);
  });

  it('导入目标已删除时回根；有待审查改动也照常消费', () => {
    state.doc.review = { state: 'dirty' };
    const event = { ...importEvent(), folderId: 'deleted' };
    render(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.doc.setMaterials).toHaveBeenCalledWith({ folders: [], placements: { 'book:new-book': null } });
    expect(state.onImportConsumed).toHaveBeenCalledOnce();
  });

  it('地图抽屉列表与关系图共用未保存草稿索引，撤销关联立即更新', () => {
    const view = render(<WikiPageView {...props()} />);
    state.doc.fullText = serializeNativeTopic(migrateTopicMarkdown('---\nbook_ids: [new-book]\n---\n\n[[输出/文章.md]]'));
    view.rerender(<WikiPageView {...props()} />);
    const materials = state.materialsProps.mock.lastCall?.[0];
    expect(materials.topic.bookIds).toEqual(['new-book']);
    // 列表拿的是外壳交出来的地图那张图（外壳由同一份草稿索引算出）
    expect(materials.graph).toBe(state.workspace.mapGraph);
    expect(materials.topic.linkNames).toEqual(['输出/文章.md']);
    expect(state.doc.flush).not.toHaveBeenCalled();
    expect(state.index.byRel.get(state.page.rel)?.bookIds).toEqual(['existing']);
    state.doc.fullText = '正文';
    view.rerender(<WikiPageView {...props()} />);
    expect(state.materialsProps.mock.lastCall?.[0].topic.linkNames).toEqual([]);
  });

  it('把阅读外壳的当前预览 rel 透传给地图抽屉列表', () => {
    state.focusedRel = '输出/current.md';
    render(<WikiPageView {...props()} />);
    expect(state.materialsProps.mock.lastCall?.[0].focusedRel).toBe('输出/current.md');

    state.focusedRel = null;
    const view = render(<WikiPageView {...props()} />);
    expect(state.materialsProps.mock.lastCall?.[0].focusedRel).toBeNull();
    view.unmount();
  });

  it('还没迁过的存量主题：迁完之前正文照旧是原生编辑器，头部不再出目录开关', () => {
    state.doc.fullText = withNoteText();
    // 迁移挂在半路，停在「还没迁过」这一帧
    state.migrateTopicNote.mockReturnValueOnce(new Promise(() => {}));
    render(<WikiPageView {...props()} />);
    const editorProps = state.editorProps.mock.lastCall?.[0];
    expect(editorProps.document).toBe(state.doc.document);
    expect(editorProps.onDocumentChange).toBe(state.doc.setDocument);
    expect(screen.queryByTitle('改源码')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '目录' })).not.toBeInTheDocument();
  });

  it('有待审查改动也不锁页：存量主题照常挂原生编辑器', () => {
    state.doc.review = { state: 'dirty' };
    state.doc.fullText = withNoteText();
    state.migrateTopicNote.mockReturnValueOnce(new Promise(() => {}));
    render(<WikiPageView {...props()} />);
    expect(state.editorProps.mock.lastCall?.[0].onDocumentChange).toBe(state.doc.setDocument);
  });

  it('主题详情连同读取阶段都不渲染独立顶栏', () => {
    state.doc.loading = true;
    const view = render(<WikiPageView {...props({ rel: 'questions/not-indexed.md' })} />);
    expect(screen.queryByTitle('返回')).not.toBeInTheDocument();
    expect(screen.queryByTitle('改源码')).not.toBeInTheDocument();
    expect(screen.queryByText('已保存')).not.toBeInTheDocument();
    state.doc.loading = false;
    view.rerender(<WikiPageView {...props()} />);
    expect(screen.queryByTitle('返回')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '打开原文' })).toBeInTheDocument();
  });

  it('其他 wiki 页面保留顶栏和返回操作', () => {
    const onBack = vi.fn();
    render(<WikiPageView {...props({ rel: 'concepts/example.md', onBack })} />);
    expect(screen.getByText('concepts/example.md')).toBeInTheDocument();
    expect(screen.getByTitle('改源码')).toBeInTheDocument();
    expect(screen.getByText('已保存')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('返回'));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('首页「‹ 主题」：保存成功后跳转主题列表而非历史返回', async () => {
    state.workspace.mapInline = true;
    let finishSave!: (ok: boolean) => void;
    state.doc.flush = vi.fn(() => new Promise<boolean>(resolve => { finishSave = resolve; }));
    const onOpenTopicsRoot = vi.fn();
    const onBack = vi.fn();
    render(<WikiPageView {...props({ onOpenTopicsRoot, onBack })} />);

    fireEvent.click(screen.getByRole('button', { name: '主题' }));
    expect(onOpenTopicsRoot).not.toHaveBeenCalled();
    await act(async () => { finishSave(true); });
    expect(onOpenTopicsRoot).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('「‹ 主题」返回时保存失败则留在当前主题', async () => {
    state.workspace.mapInline = true;
    state.doc.flush = vi.fn(async () => false);
    const onOpenTopicsRoot = vi.fn();
    render(<WikiPageView {...props({ onOpenTopicsRoot })} />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '主题' })); });
    expect(onOpenTopicsRoot).not.toHaveBeenCalled();
    expect(state.toast.error).toHaveBeenCalledWith('正文保存失败，请重试后返回主题首页');
  });

  it('读取中或读取失败不消费导入事件，读取成功后只消费一次', () => {
    state.doc.loading = true;
    const event = importEvent();
    const view = render(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.doc.setBookIds).not.toHaveBeenCalled();
    expect(state.onImportConsumed).not.toHaveBeenCalled();

    state.doc.loading = false;
    view.rerender(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.doc.setBookIds).toHaveBeenCalledWith(['existing', 'new-book']);
    expect(state.onImportConsumed).toHaveBeenCalledWith(7);
    expect(state.onImportConsumed).toHaveBeenCalledTimes(1);

    view.rerender(<WikiPageView {...props({ importEvent: undefined })} />);
    view.rerender(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.onImportConsumed).toHaveBeenCalledTimes(1);
  });

  it('读取错误时不消费导入事件，恢复成功后才消费', () => {
    state.doc.error = '读取失败';
    const event = importEvent(8);
    const view = render(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.doc.setBookIds).not.toHaveBeenCalled();
    expect(state.onImportConsumed).not.toHaveBeenCalled();

    state.doc.error = null;
    view.rerender(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.onImportConsumed).toHaveBeenCalledWith(8);
  });

  it('flush 失败时不打开原文', async () => {
    state.doc.flush = vi.fn(async () => false);
    render(<WikiPageView {...props()} />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    expect(state.onOpenBook).not.toHaveBeenCalled();
    expect(state.toast.error).toHaveBeenCalledWith('正文保存失败，请重试后阅读原文');
  });

  it('StrictMode 下 flush 成功仍能打开原文，来处记的是这个主题', async () => {
    state.doc.flush = vi.fn(async () => true);
    render(<StrictMode><WikiPageView {...props()} /></StrictMode>);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    expect(state.onOpenBook).toHaveBeenCalledWith('book-1', { from: { topic: 'questions/主题.md' } });
  });

  it('不是主题页（概念页）打开原文不记来处', async () => {
    state.doc.flush = vi.fn(async () => true);
    render(<WikiPageView {...props({ rel: 'concepts/example.md' })} />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    expect(state.onOpenBook).toHaveBeenCalledWith('book-1', undefined);
  });

  it('卸载或 root 变化时 flush 迟到不打开原文', async () => {
    let resolveFlush!: (ok: boolean) => void;
    state.doc.flush = vi.fn(() => new Promise<boolean>(resolve => { resolveFlush = resolve; }));
    const view = render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    view.unmount();
    await act(async () => { resolveFlush(true); });
    expect(state.onOpenBook).not.toHaveBeenCalled();

    let resolveChangedRootFlush!: (ok: boolean) => void;
    state.doc.flush = vi.fn(() => new Promise<boolean>(resolve => { resolveChangedRootFlush = resolve; }));
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    state.root = '/wiki-changed';
    await act(async () => { resolveChangedRootFlush(true); });
    expect(state.onOpenBook).not.toHaveBeenCalled();
  });
});

describe('WikiPage · 主题工作区头部与页头', () => {
  const meta = () => state.readingProps.mock.lastCall?.[0].topicMeta as TopicMeta;

  it('开着标签时最上面那一行不出（标签条顶上来）；首页只有「‹ 主题」，没有「⋯」与「地图」', () => {
    const view = render(<WikiPageView {...props()} />);
    expect(screen.queryByRole('button', { name: '主题' })).toBeNull();
    view.unmount();
    state.workspace.mapInline = true;
    render(<WikiPageView {...props()} />);
    expect(screen.getByRole('button', { name: '主题' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /主题操作/ })).toBeNull();
    expect(screen.queryByRole('button', { name: '地图' })).toBeNull();
  });

  it('页头改状态：写进打开中的文档页头，toast 可撤销', () => {
    render(<WikiPageView {...props()} />);
    act(() => { meta().onSetStatus('部分回答'); });
    expect(state.doc.setStatus).toHaveBeenCalledWith('部分回答');
    expect(state.toast).toHaveBeenCalledWith('「主题」改为研究中', expect.anything());
    undoOf(state.toast.mock.lastCall)();
    expect(state.doc.setStatus).toHaveBeenLastCalledWith('未解答');
  });

  it('页头固定到侧边栏：点了固定，再点取消', () => {
    render(<WikiPageView {...props()} />);
    expect(meta().pinned).toBe(false);
    act(() => { meta().onTogglePin(); });
    expect(useTopicPinsStore.getState().pins[state.root]).toEqual([state.page.rel]);
    expect(meta().pinned).toBe(true);
    act(() => { meta().onTogglePin(); });
    expect(useTopicPinsStore.getState().pins[state.root]).toEqual([]);
  });
});

describe('WikiPage · 主题工作区资料', () => {
  it('从本主题移出：清 book_ids 与 placements、关相关标签，回到未归类；撤销放回原文件夹', () => {
    state.doc.materials = { folders: [{ id: 'folder', name: '报告', parentId: null }], placements: { 'book:existing': 'folder' } };
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '移出资料' }));
    expect(state.doc.setBookIds).toHaveBeenLastCalledWith([]);
    expect(state.doc.setMaterials).toHaveBeenLastCalledWith({ folders: state.doc.materials.folders, placements: {} });
    const match = state.workspace.closeTabs.mock.lastCall?.[0] as (rel: string) => boolean;
    expect(match('book:existing')).toBe(true);
    expect(match('book:other')).toBe(false);
    expect(state.toast).toHaveBeenLastCalledWith(expect.stringContaining('放进了「待整理」'), expect.anything());

    undoOf(state.toast.mock.lastCall)();
    expect(state.doc.setBookIds).toHaveBeenLastCalledWith(['existing']);
    expect(state.doc.setMaterials).toHaveBeenLastCalledWith({ ...state.doc.materials, placements: { 'book:existing': 'folder' } });
  });

  it('资料还在其他主题里时，toast 说明资料还在', () => {
    const other = { ...state.page, rel: 'questions/其他.md', title: '其他', bookIds: ['existing'] };
    state.index.byRel.set(other.rel, other);
    state.index.byType.question.push(other);
    try {
      render(<WikiPageView {...props()} />);
      fireEvent.click(screen.getByRole('button', { name: '移出资料' }));
      expect(state.toast).toHaveBeenLastCalledWith(expect.stringContaining('放进了「待整理」'), expect.anything());
    } finally {
      state.index.byRel.delete(other.rel);
      state.index.byType.question.pop();
    }
  });

  it('添加资料弹窗：勾选后追加进 book_ids，toast 可撤销', async () => {
    state.books = [
      { id: 'existing', filePath: '/e', title: '已有资料', author: '', language: 'zh', format: 'epub', createdAt: 1 },
      { id: 'fresh', filePath: '/f', title: '新资料', author: '', language: 'zh', format: 'article', createdAt: 1 },
    ];
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '添加资料' }));
    const dialog = await screen.findByRole('dialog', { name: '添加资料到「主题」' });
    expect(within(dialog).queryByRole('checkbox', { name: '已有资料' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: '新资料' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '添加' }));
    expect(state.doc.setBookIds).toHaveBeenLastCalledWith(['existing', 'fresh']);
    expect(state.toast).toHaveBeenLastCalledWith('已添加 1 份资料', expect.anything());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    undoOf(state.toast.mock.lastCall)();
    expect(state.doc.setBookIds).toHaveBeenLastCalledWith(['existing']);
  });

  it('新建文档：落盘后先刷新树与索引再开标签；撤销关标签、先作废欠着的保存再删文件', async () => {
    state.workspace.openPeek.mockImplementation(() => { state.calls.push('openPeek'); });
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '新建总结' })[0]); });
    expect(state.createTopicOutput).toHaveBeenCalledWith(state.root, '主题', expect.any(Array));
    expect(state.calls).toEqual(['refreshTree', 'refreshIndex', 'openPeek']);
    expect(state.workspace.openPeek).toHaveBeenCalledWith('输出/未命名文档.md', { focusTitle: true });
    expect(state.toast).toHaveBeenLastCalledWith('已新建总结', expect.anything());

    await act(async () => { undoOf(state.toast.mock.lastCall)(); });
    const match = state.workspace.closeTabs.mock.lastCall?.[0] as (rel: string) => boolean;
    expect(match('输出/未命名文档.md')).toBe(true);
    await waitFor(() => expect(state.deleteFile).toHaveBeenCalledWith(state.root, '输出/未命名文档.md'));
    expect(state.discardWikiWrites).toHaveBeenCalledWith(state.root, '输出/未命名文档.md');
    expect(state.calls.indexOf('discardWikiWrites')).toBeGreaterThan(-1);
    expect(state.calls.indexOf('discardWikiWrites')).toBeLessThan(state.calls.indexOf('deleteFile'));
  });
});

describe('WikiPage · 文档改名', () => {
  const OUTPUT = '输出/稿一.md';
  type RenameOutput = (rel: string, input: string, flush: () => Promise<boolean>) => Promise<string | null>;
  const renameFrom = () => (state.readingProps.mock.lastCall?.[0] as { onRenameOutput?: RenameOutput }).onRenameOutput!;
  const page = (rel: string, type: WikiPage['type'], title: string): WikiPage => ({ ...state.page, rel, type, title, bookIds: [], linkNames: [] });
  let cleanup: () => void = () => {};

  function seed(...pages: WikiPage[]) {
    for (const item of pages) {
      state.index.byRel.set(item.rel, item);
      state.index.byType[item.type].push(item);
    }
    cleanup = () => {
      for (const item of pages) {
        state.index.byRel.delete(item.rel);
        state.index.byType[item.type] = state.index.byType[item.type].filter(other => other !== item);
      }
    };
  }

  const cardFlush = vi.fn(async () => { state.calls.push('flush'); return true; });

  beforeEach(() => {
    cardFlush.mockClear();
    state.workspace.renameRel.mockImplementation(() => { state.calls.push('renameRel'); });
  });
  afterEach(() => {
    cleanup();
    cleanup = () => {};
  });

  it('能改：flush → 作废保存 → 建新删旧 → 标签换 rel → 刷新；标题先清洗；成功不弹 toast、新建撤销 toast 被关掉', async () => {
    seed(page(OUTPUT, 'output', '稿一'));
    state.createTopicOutput.mockResolvedValueOnce(OUTPUT);
    state.toast.mockReturnValueOnce('created-toast');
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '新建总结' })[0]); });
    state.calls = [];
    state.toast.mockClear();

    let next: string | null = null;
    await act(async () => { next = await renameFrom()(OUTPUT, ' 新/稿 ', cardFlush); });
    expect(next).toBe('输出/新 稿.md');
    expect(state.calls).toEqual(['flush', 'discardWikiWrites', 'renameOutput', 'renameRel', 'refreshTree', 'refreshIndex']);
    expect(state.discardWikiWrites).toHaveBeenCalledWith(state.root, OUTPUT);
    expect(state.renameOutput).toHaveBeenCalledWith(state.root, state.index, OUTPUT, '新 稿');
    expect(state.workspace.renameRel).toHaveBeenCalledWith(OUTPUT, '输出/新 稿.md');
    expect(state.toast.dismiss).toHaveBeenCalledWith('created-toast');
    expect(state.toast).not.toHaveBeenCalled();
    expect(state.toast.success).not.toHaveBeenCalled();
    expect(state.toast.error).not.toHaveBeenCalled();
  });

  it('没变、清空后取回的正是自己的名字：什么都不做，返回原 rel', async () => {
    seed(page(OUTPUT, 'output', '稿一'), page('输出/未命名文档.md', 'output', '未命名文档'));
    render(<WikiPageView {...props()} />);
    expect(await renameFrom()(OUTPUT, '  稿一\n', cardFlush)).toBe(OUTPUT);
    expect(await renameFrom()('输出/未命名文档.md', '   ', cardFlush)).toBe('输出/未命名文档.md');
    expect(cardFlush).not.toHaveBeenCalled();
    expect(state.renameOutput).not.toHaveBeenCalled();
  });

  it('清空：改成「未命名总结」，被别的文档占了就加序号', async () => {
    seed(page(OUTPUT, 'output', '稿一'), page('输出/未命名总结.md', 'output', '未命名总结'));
    render(<WikiPageView {...props()} />);
    await act(async () => { await renameFrom()(OUTPUT, '', cardFlush); });
    expect(state.renameOutput).toHaveBeenCalledWith(state.root, state.index, OUTPUT, '未命名总结 2');
  });

  it('与其他类型页面同名（不分大小写）：toast.error 并返回 null，不 flush、不作废保存、不动盘', async () => {
    seed(page(OUTPUT, 'output', '稿一'), page('concepts/Harness.md', 'concept', 'Harness'));
    render(<WikiPageView {...props()} />);
    expect(await renameFrom()(OUTPUT, 'harness', cardFlush)).toBeNull();
    expect(state.toast.error).toHaveBeenCalledWith('已有同名页面「Harness」，没有改名');
    expect(cardFlush).not.toHaveBeenCalled();
    expect(state.discardWikiWrites).not.toHaveBeenCalled();
    expect(state.renameOutput).not.toHaveBeenCalled();
    expect(state.deleteFile).not.toHaveBeenCalled();
    expect(state.workspace.renameRel).not.toHaveBeenCalled();
  });

  it('只改大小写：toast.info「暂不支持只改大小写」并返回 null，不动盘', async () => {
    seed(page('输出/Draft.md', 'output', 'Draft'));
    render(<WikiPageView {...props()} />);
    expect(await renameFrom()('输出/Draft.md', 'draft', cardFlush)).toBeNull();
    expect(state.toast.info).toHaveBeenCalledWith('暂不支持只改大小写');
    expect(cardFlush).not.toHaveBeenCalled();
    expect(state.discardWikiWrites).not.toHaveBeenCalled();
    expect(state.renameOutput).not.toHaveBeenCalled();
  });

  it('失败：toast.error「改名失败：…」并返回 null，不换标签 rel；正文存不上时不往下走', async () => {
    seed(page(OUTPUT, 'output', '稿一'));
    render(<WikiPageView {...props()} />);
    state.renameOutput.mockRejectedValueOnce(new Error('磁盘满了'));
    expect(await renameFrom()(OUTPUT, '新稿', cardFlush)).toBeNull();
    expect(state.toast.error).toHaveBeenCalledWith('改名失败：磁盘满了');
    expect(state.workspace.renameRel).not.toHaveBeenCalled();

    state.discardWikiWrites.mockClear();
    const failedFlush = vi.fn(async () => false);
    expect(await renameFrom()(OUTPUT, '新稿', failedFlush)).toBeNull();
    expect(state.toast.error).toHaveBeenLastCalledWith('改名失败：正文保存失败，请重试');
    expect(state.discardWikiWrites).not.toHaveBeenCalled();
  });
});

describe('WikiPage · 存量主题的正文迁移', () => {
  /** 还没迁过的存量主题：正文在、信封没有标记 */
  const legacy = () => { state.doc.fullText = withNoteText(); };

  it('打开就迁：作废保存 → 转成文档 → 换基线 → 恢复保存 → 刷新 → toast 报去了工作台', async () => {
    legacy();
    render(<WikiPageView {...props()} />);
    await waitFor(() => expect(state.migrateTopicNote).toHaveBeenCalledOnce());
    expect(state.migrateTopicNote).toHaveBeenCalledWith(state.root, state.page.rel, state.page.title, expect.arrayContaining([state.page.rel]));
    await waitFor(() => expect(state.calls).toEqual(
      ['discardWikiWrites', 'migrateTopicNote', 'adoptSavedContent', 'resumeWikiWrites', 'refreshTree', 'refreshIndex'],
    ));
    expect(state.doc.adoptSavedContent).toHaveBeenCalledWith(noNoteText());
    expect(state.toast).toHaveBeenCalledWith('已把研究笔记转成总结「研究笔记」，在工作台里');
  });

  it('正文本来就是空的：只打标记，不报转成了文档', async () => {
    legacy();
    state.migrateTopicNote.mockResolvedValueOnce({ outputRel: null, topic: noNoteText() });
    render(<WikiPageView {...props()} />);
    await waitFor(() => expect(state.doc.adoptSavedContent).toHaveBeenCalledWith(noNoteText()));
    expect(state.toast).not.toHaveBeenCalled();
  });

  it('已经迁过的主题：不碰盘、头部没有目录、不挂编辑器', () => {
    render(<WikiPageView {...props()} />);
    expect(state.migrateTopicNote).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '目录' })).not.toBeInTheDocument();
    expect(state.editorProps).not.toHaveBeenCalled();
  });

  it('有待审查改动也照常迁', async () => {
    legacy();
    state.doc.review = { state: 'dirty' };
    render(<WikiPageView {...props()} />);
    await waitFor(() => expect(state.migrateTopicNote).toHaveBeenCalledOnce());
    expect(state.discardWikiWrites).toHaveBeenCalled();
  });

  it('迁失败：toast.error 带原因，恢复保存，同一次会话不再重试', async () => {
    legacy();
    state.migrateTopicNote.mockRejectedValueOnce(new Error('磁盘满了'));
    render(<WikiPageView {...props()} />);
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith('磁盘满了'));
    expect(state.calls).toEqual(['discardWikiWrites', 'resumeWikiWrites']);
    expect(state.doc.adoptSavedContent).not.toHaveBeenCalled();
    expect(state.migrateTopicNote).toHaveBeenCalledOnce();
  });
});

describe('WikiPage · 主题概览', () => {
  it('首页列表组名行的「新建总结」走新建文档那条链路', async () => {
    render(<WikiPageView {...props()} />);
    const buttons = screen.getAllByRole('button', { name: '新建总结' });
    await act(async () => { fireEvent.click(buttons[buttons.length - 1]); });
    expect(state.createTopicOutput).toHaveBeenCalledWith(state.root, state.page.title, expect.anything());
    expect(state.workspace.openPeek).toHaveBeenCalledWith('输出/未命名文档.md', { focusTitle: true });
  });

  it('首页铺着地图（mapInline）：页头不出「地图」按钮，地图下方换成分类卡、不出清单', () => {
    state.workspace.mapInline = true;
    render(<WikiPageView {...props()} />);
    expect(screen.queryByRole('button', { name: '地图' })).not.toBeInTheDocument();
    expect(state.materialsProps).not.toHaveBeenCalled();
    expect(state.homeCardsProps.mock.lastCall?.[0]).toMatchObject({ newPage: expect.objectContaining({ onNewSummary: expect.any(Function), index: expect.anything() }) });
  });

  it('首页分类卡的「查看全部」交给工作区开资料标签', () => {
    state.workspace.mapInline = true;
    const openMaterials = vi.fn();
    (state.workspace as { openMaterials?: unknown }).openMaterials = openMaterials;
    try {
      render(<WikiPageView {...props()} />);
      fireEvent.click(screen.getByRole('button', { name: '查看全部照片集' }));
      expect(openMaterials).toHaveBeenCalledWith('photos');
    } finally {
      delete (state.workspace as { openMaterials?: unknown }).openMaterials;
    }
  });

  it('导入事件：导入的全部原文都进 freshIds（不只照片集）', () => {
    state.workspace.mapInline = true;
    render(<WikiPageView {...props({ importEvent: { id: 31, root: state.root, rel: state.page.rel, ids: ['new-book', 'new-album'] } })} />);
    expect([...(state.homeCardsProps.mock.lastCall?.[0].freshIds ?? [])]).toEqual(['new-book', 'new-album']);
  });

  it('标题原地改名：页头可改；名字没变什么都不做；有待审查改动也照样可改', async () => {
    render(<WikiPageView {...props()} />);
    const meta = state.readingProps.mock.lastCall?.[0].topicMeta as TopicMeta;
    expect(meta.editable).toBe(true);
    await act(async () => { await meta.onRename!(state.page.title); });
    expect(state.toast.error).not.toHaveBeenCalled();
    expect(state.toast.success).not.toHaveBeenCalled();

    state.doc.review = { state: 'dirty' };
    render(<WikiPageView {...props()} />);
    expect((state.readingProps.mock.lastCall?.[0].topicMeta as TopicMeta).editable).toBe(true);
  });
});

describe('WikiPage · 在主题下新建概念 / 实体', () => {
  beforeEach(() => {
    state.workspace.openPeek.mockImplementation(() => { state.calls.push('openPeek'); });
  });

  it('新建概念：建在本主题下（不带资料）、打开即编辑；撤销删文件', async () => {
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '新建概念' })); });
    expect(state.createKnowledgePage).toHaveBeenCalledWith(state.root, { kind: 'concept', name: '上下文工程', topicTitle: '主题' });
    expect(state.workspace.openPeek).toHaveBeenCalledWith('concepts/上下文工程.md', { editing: true });
    expect(state.toast).toHaveBeenLastCalledWith('已新建概念「上下文工程」', expect.anything());

    await act(async () => { undoOf(state.toast.mock.lastCall)(); });
    await waitFor(() => expect(state.deleteFile).toHaveBeenCalledWith(state.root, 'concepts/上下文工程.md'));
  });

  it('新建失败：toast.error，不开标签', async () => {
    state.createKnowledgePage.mockRejectedValueOnce(new Error('文件已存在'));
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '新建概念' })); });
    expect(state.toast.error).toHaveBeenCalledWith('文件已存在');
    expect(state.workspace.openPeek).not.toHaveBeenCalled();
  });

  it('名字已是同类页：打开那一页，不写盘', () => {
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '打开已有概念' }));
    expect(state.workspace.openPeek).toHaveBeenCalledWith('concepts/已有概念.md');
    expect(state.createKnowledgePage).not.toHaveBeenCalled();
  });

});

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiRelations } from '@/services/wiki/frontmatter';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import type { TopicMaterials } from '@/services/wiki/topicMaterials';
import type { Book } from '@/types/book';
import type { OpenPeek } from '@/components/wiki/peekContext';
import type { TopicWorkspace } from '@/components/wiki/topicWorkspace';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { WikiPage as WikiPageView } from '../WikiPage';

const state = vi.hoisted(() => {
  const relations: WikiRelations = { parent: [], children: [], related: [], dependsOn: [], conflictsWith: [] };
  const page: WikiPage = {
    rel: 'questions/主题.md', type: 'question', title: '主题', status: '未解答', createdAt: null,
    mtimeMs: null, mergedFrom: [], relations, bookId: null, bookIds: ['existing'],
    summary: '', outLinks: [], danglingLinks: [], linkNames: [], parseWarnings: [],
  };
  const index: WikiIndex = {
    byRel: new Map(), byType: { question: [], source: [], excerpt: [], concept: [], entity: [], output: [] },
    backlinks: new Map(), bookIdToSource: new Map(), bookIdToSources: new Map(), bookIdToExcerpts: new Map(),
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
      editorKey: 0, editable: true, review: {} as { state?: string }, saveState: 'saved', unsaved: false,
      adoptSavedContent: vi.fn((text: string) => { state.calls.push('adoptSavedContent'); state.doc.fullText = text; }),
      setDraft: vi.fn(), setBookIds: vi.fn(), setStatus: vi.fn(), rebuildEditor: vi.fn(), setSuggesting: vi.fn(),
      flush: vi.fn(async () => true), pageType: 'question',
    },
    setDirty: vi.fn(),
    editorProps: vi.fn(),
    readingProps: vi.fn(), materialsProps: vi.fn(), focusedRel: null as string | null,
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
    createSummaryPage: vi.fn(async () => 'sources/第一本书.md'),
    createKnowledgePage: vi.fn(async (_root: string, { name }: { name: string }) => `concepts/${name}.md`),
    linkKnowledgeToBook: vi.fn(async () => true),
    unlinkKnowledgeFromBook: vi.fn(async () => true),
    dialogProps: vi.fn(),
    deleteFile: vi.fn(async () => { state.calls.push('deleteFile'); }),
    discardWikiWrites: vi.fn(async () => { state.calls.push('discardWikiWrites'); }),
    resumeWikiWrites: vi.fn(() => { state.calls.push('resumeWikiWrites'); }),
    migrateTopicNote: vi.fn(async (): Promise<{ outputRel: string | null; topic: string } | null> => {
      state.calls.push('migrateTopicNote');
      return { outputRel: '输出/研究笔记.md', topic: noNoteText() };
    }),
    workspace: {
      openPeek: vi.fn(), openNote: vi.fn(), closeTabs: vi.fn(), closeRel: vi.fn(), renameRel: vi.fn(), revealMaterials: vi.fn(),
      activeRel: null, outlineOpen: false, toggleOutline: vi.fn(),
    } as unknown as TopicWorkspace & Record<'openPeek' | 'openNote' | 'closeTabs' | 'closeRel' | 'renameRel' | 'revealMaterials' | 'toggleOutline', ReturnType<typeof vi.fn>>,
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
  createSummaryPage: state.createSummaryPage,
  createKnowledgePage: state.createKnowledgePage,
  linkKnowledgeToBook: state.linkKnowledgeToBook,
  unlinkKnowledgeFromBook: state.unlinkKnowledgeFromBook,
}));
vi.mock('@/components/topics/NewKnowledgeDialog', () => ({
  NewKnowledgeDialog: (props: {
    target: { kind: string; bookId: string; bookTitle: string } | null;
    busy?: boolean;
    onCreate: (name: string) => void;
    onAttach: (rel: string) => void;
    onOpen: (rel: string) => void;
  }) => {
    state.dialogProps(props);
    return props.target ? (
      <div role="dialog">
        <button onClick={() => props.onCreate('上下文工程')}>弹窗新建</button>
        <button onClick={() => props.onAttach('concepts/已有概念.md')}>弹窗挂过来</button>
        <button onClick={() => props.onOpen('concepts/已挂概念.md')}>弹窗打开</button>
      </div>
    ) : null;
  },
}));
vi.mock('@/services/wiki/wikiService', () => ({ deleteFile: state.deleteFile }));
vi.mock('@/components/wiki/useWikiAutoSave', () => ({ discardWikiWrites: state.discardWikiWrites, resumeWikiWrites: state.resumeWikiWrites }));
vi.mock('@/services/topics/migrateTopicNote', () => ({ migrateTopicNote: state.migrateTopicNote }));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: wikiStore }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndex: () => ({ index: state.index, refresh: state.refreshIndex }) }));
vi.mock('@/services/wiki/pageView', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/wiki/pageView')>(),
  buildNameIndex: () => new Map(),
}));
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
    noteEmpty?: React.ReactNode;
    index?: WikiIndex;
    rel: string;
    onOpenBook: (bookId: string) => void;
  }) => {
    state.readingProps(props);
    return (
      <div>
        {props.head?.(state.workspace)}
        {props.left?.(state.onOpenPage, state.focusedRel, state.workspace)}
        {props.index?.byRel.get(props.rel)?.noResearchNote && props.noteEmpty}
        {props.editor}
        <button onClick={() => props.onOpenBook('book-1')}>打开原文</button>
      </div>
    );
  },
}));
vi.mock('@/components/wiki/TopicMaterialsRail', () => ({
  TopicMaterialsRail: (props: {
    onRemoveBook?: (bookId: string) => void;
    onNewSummary?: (bookId: string) => void;
    onNewKnowledge?: (kind: 'concept' | 'entity', bookId: string) => void;
    onDeleteOutput?: (output: { rel: string; title: string }) => void;
    onRenameOutput?: (output: { rel: string; title: string }) => void;
    onAddExisting?: () => void;
  }) => {
    state.materialsProps(props);
    return (
      <>
        <button onClick={() => props.onRemoveBook?.('existing')}>移出资料</button>
        <button onClick={() => props.onNewSummary?.('existing')}>写内容总结</button>
        <button onClick={() => props.onNewKnowledge?.('concept', 'existing')}>新建概念</button>
        <button onClick={() => props.onDeleteOutput?.({ rel: '输出/稿一.md', title: '稿一' })}>删除文档</button>
        <button onClick={() => props.onRenameOutput?.({ rel: '输出/稿一.md', title: '稿一' })}>重命名文档</button>
        <button onClick={() => props.onAddExisting?.()}>添加资料</button>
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
  state.doc.editable = true;
  state.doc.setDocument.mockReset();
  state.doc.materials = { folders: [], placements: {} };
  state.doc.setMaterials.mockReset();
  state.editorProps.mockReset();
  state.readingProps.mockReset();
  state.materialsProps.mockReset();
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
  state.createSummaryPage.mockClear();
  state.createKnowledgePage.mockClear();
  state.linkKnowledgeToBook.mockReset();
  state.linkKnowledgeToBook.mockResolvedValue(true);
  state.unlinkKnowledgeFromBook.mockClear();
  state.dialogProps.mockReset();
  for (const fn of ['openPeek', 'openNote', 'closeTabs', 'closeRel', 'renameRel', 'revealMaterials', 'toggleOutline'] as const) state.workspace[fn].mockReset();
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

  it('导入目标已删除时回根，审查锁定时暂不消费', () => {
    state.doc.editable = false;
    const event = { ...importEvent(), folderId: 'deleted' };
    const view = render(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.onImportConsumed).not.toHaveBeenCalled();
    state.doc.editable = true;
    view.rerender(<WikiPageView {...props({ importEvent: event })} />);
    expect(state.doc.setMaterials).toHaveBeenCalledWith({ folders: [], placements: { 'book:new-book': null } });
    expect(state.onImportConsumed).toHaveBeenCalledOnce();
  });

  it('资料栏与关系视图共用未保存草稿索引，撤销关联立即更新', () => {
    const view = render(<WikiPageView {...props()} />);
    state.doc.fullText = serializeNativeTopic(migrateTopicMarkdown('---\nbook_ids: [new-book]\n---\n\n[[sources/文章.md]]'));
    view.rerender(<WikiPageView {...props()} />);
    const materials = state.materialsProps.mock.lastCall?.[0];
    expect(materials.page.bookIds).toEqual(['new-book']);
    expect(materials.bookIds).toEqual(['new-book']);
    expect(materials.page.linkNames).toEqual(['sources/文章.md']);
    expect(state.readingProps.mock.lastCall?.[0].index).toBe(materials.index);
    expect(state.doc.flush).not.toHaveBeenCalled();
    expect(state.index.byRel.get(state.page.rel)?.bookIds).toEqual(['existing']);
    state.doc.fullText = '正文';
    view.rerender(<WikiPageView {...props()} />);
    expect(state.materialsProps.mock.lastCall?.[0].page.linkNames).toEqual([]);
  });

  it('把阅读外壳的当前预览 rel 透传给主题资料栏', () => {
    state.focusedRel = 'sources/current.md';
    render(<WikiPageView {...props()} />);
    expect(state.materialsProps.mock.lastCall?.[0].focusedRel).toBe('sources/current.md');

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

  it('审阅锁定时不开放原生编辑器', () => {
    state.doc.editable = false;
    render(<WikiPageView {...props()} />);
    expect(state.editorProps).not.toHaveBeenCalled();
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

  it('面包屑显示当前主题，保存成功后跳转主题列表而非历史返回', async () => {
    let finishSave!: (ok: boolean) => void;
    state.doc.flush = vi.fn(() => new Promise<boolean>(resolve => { finishSave = resolve; }));
    const onOpenTopicsRoot = vi.fn();
    const onBack = vi.fn();
    render(<WikiPageView {...props({ onOpenTopicsRoot, onBack })} />);

    const crumbs = within(screen.getByRole('navigation', { name: '主题导航' }));
    expect(crumbs.getByRole('heading', { level: 1, name: state.page.title })).toBeInTheDocument();
    expect(crumbs.getByRole('button', { name: '切换总结：还没有总结' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '主题' }));
    expect(onOpenTopicsRoot).not.toHaveBeenCalled();
    await act(async () => { finishSave(true); });
    expect(onOpenTopicsRoot).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('面包屑返回时保存失败则留在当前主题', async () => {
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

describe('WikiPage · 主题工作区头部', () => {
  it('状态胶囊显示当前状态；改状态写进打开中的文档页头，toast 可撤销', async () => {
    render(<WikiPageView {...props()} />);
    const pill = screen.getByRole('button', { name: '研究状态：待研究' });
    expect(pill).toHaveClass('rounded-full');
    expect(pill.querySelector('[data-status-dot="未解答"]')).not.toBeNull();
    fireEvent.click(pill);
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveTextContent('研究状态');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '研究中' }));
    expect(state.doc.setStatus).toHaveBeenCalledWith('部分回答');
    expect(state.toast).toHaveBeenCalledWith('「主题」改为研究中', expect.anything());
    undoOf(state.toast.mock.lastCall)();
    expect(state.doc.setStatus).toHaveBeenLastCalledWith('未解答');
  });

  it('「⋯」：固定到侧栏 / 取消固定、重命名主题、删除主题；停在概览时没有删除总结', async () => {
    render(<WikiPageView {...props()} />);
    expect(screen.queryByRole('button', { name: '目录' })).not.toBeInTheDocument();
    // 页头不再有添加资料：只剩资料栏里那一个
    expect(screen.getAllByRole('button', { name: '添加资料' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /固定到侧栏/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '地图' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '主题操作：主题' }));
    let menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['固定到侧栏', '重命名主题', '删除主题']);
    expect(within(menu).queryByRole('menuitemradio')).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '固定到侧栏' }));
    expect(useTopicPinsStore.getState().pins[state.root]).toEqual([state.page.rel]);

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '主题操作：主题' }));
    menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '从侧栏取消固定' }));
    expect(useTopicPinsStore.getState().pins[state.root]).toEqual([]);
  });
});

describe('WikiPage · 页头总结切换', () => {
  const output = (rel: string, title: string, mtimeMs: number): WikiPage => ({
    ...state.page, rel, type: 'output', title, mtimeMs, bookIds: [], linkNames: ['主题'],
    relations: { ...state.page.relations, parent: ['主题'] },
  });
  const OLD = output('输出/旧稿.md', '旧稿', new Date(2026, 8, 3).getTime());
  const NEW = output('输出/新稿.md', '新稿', new Date(2026, 9, 5).getTime());
  let cleanup: () => void = () => {};

  beforeEach(() => {
    for (const item of [OLD, NEW]) {
      state.index.byRel.set(item.rel, item);
      state.index.byType.output.push(item);
    }
    state.index.backlinks.set(state.page.rel, [OLD.rel, NEW.rel]);
    cleanup = () => {
      for (const item of [OLD, NEW]) state.index.byRel.delete(item.rel);
      state.index.byType.output = [];
      state.index.backlinks.delete(state.page.rel);
    };
  });
  afterEach(() => {
    cleanup();
    (state.workspace as { activeRel: string | null }).activeRel = null;
  });

  it('停在概览：第三段是最近一篇（不加粗）；下拉列全部总结（最近在前、带日期），选中走 openPeek', async () => {
    render(<WikiPageView {...props()} />);
    const trigger = screen.getByRole('button', { name: '切换总结：新稿' });
    expect(trigger.querySelector('[data-current-output]')).toBeNull();
    fireEvent.click(trigger);
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveTextContent('主题的总结');
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['新稿10月5日', '旧稿9月3日', '新建总结']);
    expect(menu.querySelector('[data-selected]')).toBeNull();
    fireEvent.click(items[1]);
    expect(state.workspace.openPeek).toHaveBeenCalledWith(OLD.rel);
  });

  it('焦点在本主题某篇总结上：第三段是它（加粗）、菜单里打勾；「⋯」多出删除这篇总结，走确认框', async () => {
    (state.workspace as { activeRel: string | null }).activeRel = OLD.rel;
    render(<WikiPageView {...props()} />);
    const trigger = screen.getByRole('button', { name: '切换总结：旧稿' });
    expect(trigger.querySelector('[data-current-output]')).toHaveClass('font-semibold');
    fireEvent.click(trigger);
    const menu = await screen.findByRole('menu');
    expect(menu.querySelector('[data-selected]')).toHaveTextContent('旧稿');
    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: '主题操作：主题' }));
    const more = await screen.findByRole('menu');
    expect(within(more).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['固定到侧栏', '重命名主题', '删除这篇总结', '删除主题']);
    fireEvent.click(within(more).getByRole('menuitem', { name: '删除这篇总结' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('删除总结「旧稿」？')).toBeInTheDocument();
  });

  it('焦点在别的标签（原文等）：第三段退回最近一篇', () => {
    (state.workspace as { activeRel: string | null }).activeRel = 'book:existing';
    render(<WikiPageView {...props()} />);
    expect(screen.getByRole('button', { name: '切换总结：新稿' }).querySelector('[data-current-output]')).toBeNull();
  });

  it('下拉末尾「新建总结」走新建链路', async () => {
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '切换总结：新稿' }));
    const menu = await screen.findByRole('menu');
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '新建总结' })); });
    expect(state.createTopicOutput).toHaveBeenCalledWith(state.root, '主题', expect.any(Array));
    expect(state.workspace.openPeek).toHaveBeenCalledWith('输出/未命名文档.md', { focusTitle: true });
  });

  it('没有总结：第三段写「还没有总结」，菜单里只有新建总结', async () => {
    cleanup();
    cleanup = () => {};
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '切换总结：还没有总结' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['新建总结']);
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
    expect(state.toast).toHaveBeenLastCalledWith('已移出本主题，资料回到了「未归类」', expect.anything());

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
      expect(state.toast).toHaveBeenLastCalledWith('已移出本主题，资料还在其他主题和「全部资料」里', expect.anything());
    } finally {
      state.index.byRel.delete(other.rel);
      state.index.byType.question.pop();
    }
  });

  it('添加资料弹窗：勾选后追加进 book_ids，toast 可撤销，左栏切回资料', async () => {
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
    expect(state.workspace.revealMaterials).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    undoOf(state.toast.mock.lastCall)();
    expect(state.doc.setBookIds).toHaveBeenLastCalledWith(['existing']);
  });

  it('新建文档：落盘后先刷新树与索引再开标签、左栏切回资料；撤销关标签、先作废欠着的保存再删文件', async () => {
    state.workspace.openPeek.mockImplementation(() => { state.calls.push('openPeek'); });
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '新建总结' })[0]); });
    expect(state.createTopicOutput).toHaveBeenCalledWith(state.root, '主题', expect.any(Array));
    expect(state.calls).toEqual(['refreshTree', 'refreshIndex', 'openPeek']);
    expect(state.workspace.openPeek).toHaveBeenCalledWith('输出/未命名文档.md', { focusTitle: true });
    expect(state.workspace.revealMaterials).toHaveBeenCalled();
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

describe('WikiPage · 删除文档', () => {
  const OUTPUT = '输出/稿一.md';

  /** 往索引里临时塞页，返回清理函数 */
  function seedPages(pages: WikiPage[]) {
    for (const page of pages) {
      state.index.byRel.set(page.rel, page);
      state.index.byType[page.type].push(page);
    }
    return () => {
      for (const page of pages) {
        state.index.byRel.delete(page.rel);
        state.index.byType[page.type] = state.index.byType[page.type].filter(item => item !== page);
      }
    };
  }

  async function confirmInDialog() {
    fireEvent.click(screen.getByRole('button', { name: '删除文档' }));
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
  }

  it('确认框：别的页面链到它时说链接会失效（去重、不含自己）；没有反链时不说', async () => {
    const output: WikiPage = { ...state.page, rel: OUTPUT, type: 'output', title: '稿一', bookIds: [], linkNames: ['主题', '稿一'] };
    const referrer: WikiPage = { ...state.page, rel: 'concepts/引用者.md', type: 'concept', title: '引用者', bookIds: [], linkNames: ['稿一', '稿一'] };
    const cleanup = seedPages([output, referrer]);
    try {
      const view = render(<WikiPageView {...props()} />);
      fireEvent.click(screen.getByRole('button', { name: '删除文档' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(within(dialog).getByText('删除总结「稿一」？')).toBeInTheDocument();
      expect(dialog).toHaveTextContent('删除后无法在应用里恢复。有 1 个页面链接到它，删除后这些链接会失效。');
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      view.unmount();
    } finally {
      cleanup();
    }

    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '删除文档' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('删除后无法在应用里恢复。');
    expect(dialog).not.toHaveTextContent('链接到它');
  });

  it('确认删除：先作废欠着的保存再删文件，随后关标签、刷新，toast 不带撤销', async () => {
    state.workspace.closeRel.mockImplementation(() => { state.calls.push('closeRel'); });
    render(<WikiPageView {...props()} />);
    await confirmInDialog();
    await waitFor(() => expect(state.toast.success).toHaveBeenCalledWith('已删除「稿一」'));
    expect(state.calls).toEqual(['discardWikiWrites', 'deleteFile', 'closeRel', 'refreshTree', 'refreshIndex']);
    expect(state.discardWikiWrites).toHaveBeenCalledWith(state.root, OUTPUT);
    expect(state.deleteFile).toHaveBeenCalledWith(state.root, OUTPUT);
    expect(state.workspace.closeRel).toHaveBeenCalledWith(OUTPUT);
    expect(state.toast).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('删的是刚新建的文档：还开着的新建撤销 toast 一并关掉；toast 已自己关掉就不再关', async () => {
    state.createTopicOutput.mockResolvedValueOnce(OUTPUT);
    state.toast.mockReturnValueOnce('created-toast');
    const view = render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '新建总结' })[0]); });
    await confirmInDialog();
    await waitFor(() => expect(state.toast.dismiss).toHaveBeenCalledWith('created-toast'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    view.unmount();

    state.toast.dismiss.mockReset();
    state.createTopicOutput.mockResolvedValueOnce(OUTPUT);
    state.toast.mockReturnValueOnce('closed-toast');
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: '新建总结' })[0]); });
    (state.toast.mock.lastCall?.[1] as { onAutoClose: () => void }).onAutoClose();
    await confirmInDialog();
    await waitFor(() => expect(state.toast.success).toHaveBeenCalledTimes(2));
    expect(state.toast.dismiss).not.toHaveBeenCalled();
  });

  it('删除失败：toast.error 带原因、关掉确认框，不关标签；照删除主题失败那样刷新树与索引', async () => {
    state.deleteFile.mockRejectedValueOnce(new Error('磁盘满了'));
    render(<WikiPageView {...props()} />);
    await confirmInDialog();
    await waitFor(() => expect(state.toast.error).toHaveBeenCalledWith('磁盘满了'));
    await waitFor(() => expect(state.calls).toEqual(['discardWikiWrites', 'refreshTree', 'refreshIndex']));
    expect(state.workspace.closeRel).not.toHaveBeenCalled();
    expect(state.toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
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

  it('工作台「⋯ → 重命名」：开或切到这篇的标签，带聚焦标题意图', () => {
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '重命名文档' }));
    expect(state.workspace.openPeek).toHaveBeenCalledWith(OUTPUT, { focusTitle: true });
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
    expect(state.toast).toHaveBeenCalledWith('已把研究笔记转成主题总结「研究笔记」，在工作台里');
  });

  it('正文本来就是空的：只打标记，不报转成了文档', async () => {
    legacy();
    state.migrateTopicNote.mockResolvedValueOnce({ outputRel: null, topic: noNoteText() });
    render(<WikiPageView {...props()} />);
    await waitFor(() => expect(state.doc.adoptSavedContent).toHaveBeenCalledWith(noNoteText()));
    expect(state.toast).not.toHaveBeenCalled();
  });

  it('已经迁过的主题：不碰盘，主区直接是空状态、头部没有目录、不挂编辑器', () => {
    render(<WikiPageView {...props()} />);
    expect(state.migrateTopicNote).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '目录' })).not.toBeInTheDocument();
    expect(state.editorProps).not.toHaveBeenCalled();
    expect(screen.getByText('这个主题还没有总结')).toBeInTheDocument();
  });

  it('有待审查改动（只读）时不迁，正文照老样子渲染', async () => {
    legacy();
    state.doc.editable = false;
    render(<WikiPageView {...props()} />);
    await act(async () => {});
    expect(state.migrateTopicNote).not.toHaveBeenCalled();
    expect(state.discardWikiWrites).not.toHaveBeenCalled();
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
  it('空状态的「新建文档」走新建文档那条链路', async () => {
    render(<WikiPageView {...props()} />);
    const buttons = screen.getAllByRole('button', { name: '新建总结' });
    await act(async () => { fireEvent.click(buttons[buttons.length - 1]); });
    expect(state.createTopicOutput).toHaveBeenCalledWith(state.root, state.page.title, expect.anything());
    expect(state.workspace.openPeek).toHaveBeenCalledWith('输出/未命名文档.md', { focusTitle: true });
  });

  it('标题点着改名：可写时给 onRenameTopic，点了弹重命名框；只读时不给', async () => {
    render(<WikiPageView {...props()} />);
    const rename = state.readingProps.mock.lastCall?.[0].onRenameTopic;
    expect(rename).toBeTypeOf('function');
    await act(async () => { rename(); });
    expect(await screen.findByRole('dialog')).toHaveTextContent('重命名主题');

    state.doc.editable = false;
    render(<WikiPageView {...props()} />);
    expect(state.readingProps.mock.lastCall?.[0].onRenameTopic).toBeUndefined();
  });
});

describe('WikiPage · 在资料下自建页面', () => {
  const existingBook = { id: 'existing', filePath: '/existing', title: '第一本书', author: '', language: 'zh', format: 'epub', createdAt: 1 } as Book;
  const dialogTarget = () => state.dialogProps.mock.lastCall?.[0].target;

  beforeEach(() => {
    state.books = [existingBook];
    state.workspace.openPeek.mockImplementation(() => { state.calls.push('openPeek'); });
  });

  it('写内容总结：带书名与全库标题落盘，刷新后可编辑打开、左栏切回资料；撤销关标签、作废保存再删文件', async () => {
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '写内容总结' })); });
    expect(state.createSummaryPage).toHaveBeenCalledWith(state.root, {
      bookId: 'existing', bookTitle: '第一本书', takenTitles: expect.arrayContaining(['主题']),
    });
    expect(state.calls).toEqual(['refreshTree', 'refreshIndex', 'openPeek']);
    expect(state.workspace.openPeek).toHaveBeenCalledWith('sources/第一本书.md', { editing: true });
    expect(state.workspace.revealMaterials).toHaveBeenCalled();
    expect(state.toast).toHaveBeenLastCalledWith('已新建内容总结「第一本书」', expect.anything());

    await act(async () => { undoOf(state.toast.mock.lastCall)(); });
    const match = state.workspace.closeTabs.mock.lastCall?.[0] as (rel: string) => boolean;
    expect(match('sources/第一本书.md')).toBe(true);
    await waitFor(() => expect(state.deleteFile).toHaveBeenCalledWith(state.root, 'sources/第一本书.md'));
    expect(state.calls.indexOf('discardWikiWrites')).toBeLessThan(state.calls.indexOf('deleteFile'));
  });

  it('写内容总结失败：toast.error 带错误信息，不开标签', async () => {
    state.createSummaryPage.mockRejectedValueOnce(new Error('磁盘满了'));
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '写内容总结' })); });
    expect(state.toast.error).toHaveBeenCalledWith('磁盘满了');
    expect(state.workspace.openPeek).not.toHaveBeenCalled();
  });

  it('新建概念：弹窗带资料，新建后关弹窗、打开即编辑；撤销删文件', async () => {
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '新建概念' }));
    expect(dialogTarget()).toEqual({ kind: 'concept', bookId: 'existing', bookTitle: '第一本书' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '弹窗新建' })); });
    expect(state.createKnowledgePage).toHaveBeenCalledWith(state.root, { kind: 'concept', name: '上下文工程', bookId: 'existing' });
    expect(state.workspace.openPeek).toHaveBeenCalledWith('concepts/上下文工程.md', { editing: true });
    expect(state.workspace.revealMaterials).toHaveBeenCalled();
    expect(dialogTarget()).toBeNull();
    expect(state.toast).toHaveBeenLastCalledWith('已新建概念「上下文工程」，挂在这份资料下', expect.anything());

    await act(async () => { undoOf(state.toast.mock.lastCall)(); });
    await waitFor(() => expect(state.deleteFile).toHaveBeenCalledWith(state.root, 'concepts/上下文工程.md'));
  });

  it('新建失败：toast.error，弹窗不关、busy 复位', async () => {
    state.createKnowledgePage.mockRejectedValueOnce(new Error('文件已存在'));
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '新建概念' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '弹窗新建' })); });
    expect(state.toast.error).toHaveBeenCalledWith('文件已存在');
    expect(dialogTarget()).not.toBeNull();
    expect(state.dialogProps.mock.lastCall?.[0].busy).toBe(false);
    expect(state.workspace.openPeek).not.toHaveBeenCalled();
  });

  it('挂过来：写页头后打开（不进编辑态），toast 撤销摘下；没真写盘就不出 toast', async () => {
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '新建概念' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '弹窗挂过来' })); });
    expect(state.linkKnowledgeToBook).toHaveBeenCalledWith(state.root, 'concepts/已有概念.md', 'existing');
    expect(state.workspace.openPeek).toHaveBeenCalledWith('concepts/已有概念.md');
    expect(dialogTarget()).toBeNull();
    expect(state.toast).toHaveBeenLastCalledWith('已把概念「已有概念」挂到这份资料下', expect.anything());
    await act(async () => { undoOf(state.toast.mock.lastCall)(); });
    await waitFor(() => expect(state.unlinkKnowledgeFromBook).toHaveBeenCalledWith(state.root, 'concepts/已有概念.md', 'existing'));

    state.toast.mockReset();
    state.linkKnowledgeToBook.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: '新建概念' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '弹窗挂过来' })); });
    expect(state.toast).not.toHaveBeenCalled();
  });

  it('已挂在这份资料下：关弹窗并打开', () => {
    render(<WikiPageView {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: '新建概念' }));
    fireEvent.click(screen.getByRole('button', { name: '弹窗打开' }));
    expect(dialogTarget()).toBeNull();
    expect(state.workspace.openPeek).toHaveBeenCalledWith('concepts/已挂概念.md');
  });
});

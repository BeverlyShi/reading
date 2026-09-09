import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiRelations } from '@/services/wiki/frontmatter';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import type { TopicMaterials } from '@/services/wiki/topicMaterials';
import { WikiPage as WikiPageView } from '../WikiPage';

const state = vi.hoisted(() => {
  const relations: WikiRelations = { parent: [], children: [], related: [], dependsOn: [], conflictsWith: [] };
  const page: WikiPage = {
    rel: 'questions/topic.md', type: 'question', title: '主题', status: '未解答', createdAt: null,
    mtimeMs: null, mergedFrom: [], relations, bookId: null, bookIds: ['existing'],
    summary: '', outLinks: [], danglingLinks: [], linkNames: [], parseWarnings: [],
  };
  const index: WikiIndex = {
    byRel: new Map(), byType: { question: [], source: [], concept: [], entity: [], output: [] },
    backlinks: new Map(), bookIdToSource: new Map(), bookIdToSources: new Map(), warnings: [], readFailures: [],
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
      editorKey: 0, editable: true, review: {}, saveState: 'saved', unsaved: false,
      setDraft: vi.fn(), setBookIds: vi.fn(), rebuildEditor: vi.fn(), setSuggesting: vi.fn(),
      flush: vi.fn(async () => true), pageType: 'question',
    },
    setDirty: vi.fn(),
    editorProps: vi.fn(),
    readingProps: vi.fn(), materialsProps: vi.fn(), focusedRel: null as string | null,
    onImportConsumed: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(),
    toast: Object.assign(vi.fn(), { error: vi.fn() }),
  };
});

const wikiStore = vi.hoisted(() => Object.assign(
  (selector?: (value: { root: string; setDirty: typeof state.setDirty }) => unknown) => {
    const current = { root: state.root, setDirty: state.setDirty };
    return selector ? selector(current) : current;
  },
  { getState: () => ({ root: state.root }) },
));

const loadBooks = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/stores/bookStore', () => ({ useBookStore: (select: (state: { books: never[]; loadBooks: typeof loadBooks }) => unknown) => select({ books: [], loadBooks }) }));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: wikiStore }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndex: () => ({ index: state.index }) }));
vi.mock('@/services/wiki/pageView', () => ({ buildNameIndex: () => new Map() }));
vi.mock('@/components/wiki/useWikiDocument', () => ({
  SAVE_LABEL: { saved: '已保存', pending: '未保存', saving: '保存中', error: '保存失败' },
  useWikiDocument: () => state.doc,
}));
vi.mock('@/components/wiki/peekContext', () => ({ useOpenPeekOrNavigate: (fallback: (rel: string) => void) => fallback }));
vi.mock('@/components/wiki/WikiEditor', () => ({ WikiEditor: (props: unknown) => { state.editorProps(props); return null; } }));
vi.mock('@/components/wiki/WikiReadingView', () => ({
  WikiReadingView: (props: { left?: (openPage: (rel: string) => void, focusedRel?: string | null) => React.ReactNode; breadcrumb?: React.ReactNode; editor?: React.ReactNode }) => {
    state.readingProps(props);
    return <div>{props.breadcrumb}{props.left?.(state.onOpenPage, state.focusedRel)}{props.editor}</div>;
  },
}));
vi.mock('@/components/wiki/TopicMaterialsRail', () => ({
  TopicMaterialsRail: (props: {
    onOpenBook: (bookId: string) => void;
  }) => {
    state.materialsProps(props);
    return <div><button onClick={() => props.onOpenBook('book-1')}>打开原文</button></div>;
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
  state.doc.fullText = serializeNativeTopic(migrateTopicMarkdown('---\nbook_ids: [existing]\n---\n\n正文'));
  state.doc.flush = vi.fn(async () => true);
  state.doc.setBookIds.mockReset();
  state.onImportConsumed.mockReset();
  state.onOpenPage.mockReset();
  state.onOpenBook.mockReset();
  state.toast.error.mockReset();
});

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

  it('在恢复后的主题布局中直接编辑原生文档', () => {
    render(<WikiPageView {...props()} />);
    const editorProps = state.editorProps.mock.lastCall?.[0];
    expect(editorProps.document).toBe(state.doc.document);
    expect(editorProps.onDocumentChange).toBe(state.doc.setDocument);
    expect(screen.queryByTitle('改源码')).not.toBeInTheDocument();
  });

  it('审阅锁定时不开放原生编辑器', () => {
    state.doc.editable = false;
    render(<WikiPageView {...props()} />);
    expect(state.editorProps).not.toHaveBeenCalled();
  });

  it('主题详情连同读取阶段都不渲染独立顶栏', () => {
    state.doc.loading = true;
    const view = render(<WikiPageView {...props({ rel: 'questions/not-indexed.md' })} />);
    expect(view.container.querySelector('[data-tauri-drag-region]')).toBeNull();
    expect(screen.queryByTitle('返回')).not.toBeInTheDocument();
    expect(screen.queryByText('已保存')).not.toBeInTheDocument();
    state.doc.loading = false;
    view.rerender(<WikiPageView {...props()} />);
    expect(view.container.querySelector('[data-tauri-drag-region]')).toBeNull();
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

    expect(screen.getByRole('navigation', { name: '主题导航' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: state.page.title })).toHaveAttribute('aria-current', 'page');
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
    expect(state.toast.error).toHaveBeenCalledWith('正文保存失败，请重试后返回主题');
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

  it('StrictMode 下 flush 成功仍能打开原文', async () => {
    state.doc.flush = vi.fn(async () => true);
    render(<StrictMode><WikiPageView {...props()} /></StrictMode>);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    expect(state.onOpenBook).toHaveBeenCalledWith('book-1');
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

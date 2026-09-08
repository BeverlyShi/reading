import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WikiRelations } from '@/services/wiki/frontmatter';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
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
    editor: vi.fn(),
    doc: {
      content: '正文', draft: '正文', fullText: '正文', loading: false, error: null as string | null,
      document: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '正文' }] }] },
      setDocument: vi.fn(),
      editorKey: 0, editable: true, review: {}, saveState: 'saved', unsaved: false,
      setDraft: vi.fn(), setBookIds: vi.fn(), rebuildEditor: vi.fn(), setSuggesting: vi.fn(),
      flush: vi.fn(async () => true), pageType: 'question',
    },
    setDirty: vi.fn(),
    onImportConsumed: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), onCreateOutput: vi.fn(async () => {}),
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

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/wikiStore', () => ({ useWikiStore: wikiStore }));
vi.mock('@/stores/wikiIndexStore', () => ({ useWikiIndex: () => ({ index: state.index }) }));
vi.mock('@/services/wiki/pageView', () => ({ buildNameIndex: () => new Map() }));
vi.mock('@/components/wiki/useWikiDocument', () => ({
  SAVE_LABEL: { saved: '已保存', pending: '未保存', saving: '保存中', error: '保存失败' },
  useWikiDocument: () => state.doc,
}));
vi.mock('@/components/wiki/peekContext', () => ({ useOpenPeekOrNavigate: (fallback: (rel: string) => void) => fallback }));
vi.mock('@/components/wiki/WikiEditor', () => ({
  WikiEditor: (props: { document?: unknown; onDocumentChange?: (document: unknown) => void }) => {
    state.editor(props);
    return <button onClick={() => props.onDocumentChange?.({
      type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '用户编辑后的正文' }] }],
    })}>编辑主题正文</button>;
  },
}));
vi.mock('@/components/wiki/WikiReadingView', () => ({
  WikiReadingView: ({ left, breadcrumb, editor }: { left?: (openPage: (rel: string) => void) => React.ReactNode; breadcrumb?: React.ReactNode; editor?: React.ReactNode }) => (
    <div>{breadcrumb}{left?.(state.onOpenPage)}{editor}</div>
  ),
}));
vi.mock('@/components/wiki/TopicMaterialsRail', () => ({
  TopicMaterialsRail: ({ onOpenBook, onCreateOutput }: {
    onOpenBook: (bookId: string) => void;
    onCreateOutput?: () => void;
  }) => (
    <div>
      <button onClick={() => onOpenBook('book-1')}>打开原文</button>
      <button onClick={() => onCreateOutput?.()}>生成输出</button>
    </div>
  ),
}));

const props = (overrides: Partial<React.ComponentProps<typeof WikiPageView>> = {}) => ({
  rel: state.page.rel,
  onBack: vi.fn(),
  onOpenPage: state.onOpenPage,
  onOpenBook: state.onOpenBook,
  onImportConsumed: state.onImportConsumed,
  onCreateOutput: state.onCreateOutput,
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
  state.doc.setDraft.mockReset();
  state.editor.mockReset();
  state.doc.flush = vi.fn(async () => true);
  state.doc.setBookIds.mockReset();
  state.onImportConsumed.mockReset();
  state.onOpenPage.mockReset();
  state.onOpenBook.mockReset();
  state.onCreateOutput.mockReset();
  state.toast.error.mockReset();
});

describe('WikiPage · 主题导入与导航竞态', () => {
  it('主题直接编辑原生文档并隐藏源码入口', () => {
    render(<WikiPageView {...props()} />);

    expect(screen.queryByTitle('改源码')).toBeNull();
    expect(state.editor).toHaveBeenCalledWith(expect.objectContaining({ document: state.doc.document }));
    fireEvent.click(screen.getByRole('button', { name: '编辑主题正文' }));
    expect(state.doc.setDocument).toHaveBeenCalledWith({
      type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '用户编辑后的正文' }] }],
    });
    expect(state.doc.setDraft).not.toHaveBeenCalled();
  });

  it('审阅锁定期间不开放主题编辑器', () => {
    state.doc.editable = false;
    render(<WikiPageView {...props()} />);

    expect(screen.queryByRole('button', { name: '编辑主题正文' })).toBeNull();
    expect(screen.queryByTitle('改源码')).toBeNull();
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

  it('flush 失败时不打开原文或创建输出', async () => {
    state.doc.flush = vi.fn(async () => false);
    render(<WikiPageView {...props()} />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成输出' })); });
    expect(state.onOpenBook).not.toHaveBeenCalled();
    expect(state.onCreateOutput).not.toHaveBeenCalled();
    expect(state.toast.error).toHaveBeenCalledWith('正文保存失败，请重试后阅读原文');
    expect(state.toast.error).toHaveBeenCalledWith('正文保存失败，请重试后生成输出');
  });

  it('StrictMode 下 flush 成功仍能打开原文并生成输出', async () => {
    state.doc.flush = vi.fn(async () => true);
    render(<StrictMode><WikiPageView {...props()} /></StrictMode>);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    expect(state.onOpenBook).toHaveBeenCalledWith('book-1');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成输出' })); });
    expect(state.onCreateOutput).toHaveBeenCalledWith(state.root, state.page.rel, state.doc.fullText);
  });

  it('创建输出完成后才跳转到返回的输出 rel', async () => {
    const onCreateOutput = vi.fn(async () => '输出/主题草稿.md');
    render(<WikiPageView {...props({ onCreateOutput })} />);

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成输出' })); });
    expect(onCreateOutput).toHaveBeenCalledWith(state.root, state.page.rel, state.doc.fullText);
    expect(state.onOpenPage).toHaveBeenCalledWith('输出/主题草稿.md');
  });

  it('创建输出等待期间卸载或 root 变化后不迟到导航', async () => {
    let resolveCreate!: (rel: string) => void;
    const onCreateOutput = vi.fn(() => new Promise<string>(resolve => { resolveCreate = resolve; }));
    const view = render(<WikiPageView {...props({ onCreateOutput })} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成输出' })); });
    expect(onCreateOutput).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => { resolveCreate('输出/卸载后不应打开.md'); });
    expect(state.onOpenPage).not.toHaveBeenCalled();

    let resolveAfterRootChange!: (rel: string) => void;
    const onCreateAfterRootChange = vi.fn(() => new Promise<string>(resolve => { resolveAfterRootChange = resolve; }));
    render(<WikiPageView {...props({ onCreateOutput: onCreateAfterRootChange })} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成输出' })); });
    expect(onCreateAfterRootChange).toHaveBeenCalledTimes(1);
    state.root = '/wiki-changed';
    await act(async () => { resolveAfterRootChange('输出/root变化后不应打开.md'); });
    expect(state.onOpenPage).not.toHaveBeenCalled();
  });

  it('卸载时 flush 迟到不导航，root 变化时 flush 迟到不创建输出', async () => {
    let resolveFlush!: (ok: boolean) => void;
    state.doc.flush = vi.fn(() => new Promise<boolean>(resolve => { resolveFlush = resolve; }));
    const view = render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开原文' })); });
    view.unmount();
    await act(async () => { resolveFlush(true); });
    expect(state.onOpenBook).not.toHaveBeenCalled();

    let resolveOutputFlush!: (ok: boolean) => void;
    state.doc.flush = vi.fn(() => new Promise<boolean>(resolve => { resolveOutputFlush = resolve; }));
    render(<WikiPageView {...props()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成输出' })); });
    state.root = '/wiki-changed';
    await act(async () => { resolveOutputFlush(true); });
    expect(state.onCreateOutput).not.toHaveBeenCalled();
  });
});

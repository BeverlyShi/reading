import { useState, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EditorView } from '@tiptap/pm/view';
import type { TopicMeta } from '@/components/wiki/WikiReadingView';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

import type { WikiAttribution } from '@/services/wiki/pageAttribution';
import { buildWikiIndex, emptyWikiIndex, updateWikiIndexPage, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import { useWikiStore } from '@/stores/wikiStore';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';

const toast = vi.hoisted(() => vi.fn());
vi.mock('sonner', async importOriginal => {
  const actual = await importOriginal<typeof import('sonner')>();
  return { ...actual, toast: Object.assign(toast, { error: vi.fn(), success: vi.fn() }) };
});

// 索引与归属由测试直接喂，不走 store（store 会去碰 Tauri 命令）
const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  attribution: new Map() as WikiAttribution,
  setReviewState: vi.fn(),
  mapIndex: vi.fn(),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({
    index: state.index,
    loading: false,
    warnings: [],
    attribution: state.attribution,
    reviewStates: new Map(),
    refresh: vi.fn(),
  }),
  useWikiIndexStore: (selector: (s: { setReviewState: unknown; reviewStates: Map<string, unknown> }) => unknown) =>
    selector({ setReviewState: state.setReviewState, reviewStates: new Map() }),
}));

// 阅读/审查用例不启动地图的布局 worker 与 DOM 测量；地图交互由专属用例覆盖。
// 图数据拥有固定根目录，审查仍由下面各用例的 wikiStore.root 独立开关。
// 原文标签里的嵌入阅读器连着 pdfjs（jsdom 里没有 DOMMatrix）；这些用例不开原文，桩成空壳
vi.mock('@/pages/ReaderPage', () => ({ ReaderPage: () => null }));

vi.mock('@/components/wiki/useRelationMap', () => ({
  useRelationMap: (index: WikiIndex) => {
    state.mapIndex(index);
    return { root: '/wiki', graph: { nodes: [], edges: [] }, loading: false, error: null, canPrune: true };
  },
}));
vi.mock('@/components/wiki/KnowledgeMap', async () => {
  const { createPortal } = await import('react-dom');
  return {
    KnowledgeMap: ({ container }: { container?: HTMLElement | null }) => container
      ? createPortal(<div>局部关系图</div>, container)
      : null,
  };
});

// 审查的 DB 与写盘全部拦下来：这几条断言的就是「谁被调了、谁没被调」
const review = vi.hoisted(() => ({
  getReviewRow: vi.fn(),
  saveSnapshot: vi.fn(),
  markReviewed: vi.fn(),
  writeFile: vi.fn(),
  markUserEdit: vi.fn(),
}));
vi.mock('@/services/wiki/reviewEngine', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/reviewEngine')>()),
  getReviewRow: review.getReviewRow,
  saveSnapshot: review.saveSnapshot,
  markReviewed: review.markReviewed,
}));
vi.mock('@/services/wiki/wikiService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  writeFile: review.writeFile,
}));
// 书名走 DB（Tauri），测试里桩掉
const books = vi.hoisted(() => ({ getBookDigests: vi.fn() }));
vi.mock('@/services/bookService', () => ({ getBookDigests: books.getBookDigests }));
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit: review.markUserEdit,
}));

const { WikiReadingView } = await import('@/components/wiki/WikiReadingView');
const { usePageReview } = await import('@/components/wiki/usePageReview');

/**
 * 与 WikiPage 同构的外壳：审查态在外层持有再传进来（保存要和审查快照在同一次渲染里一起变，
 * 理由见 WikiPage 文件头）。这些用例断言的仍是审查流程本身，只是驱动点跟着生产代码挪了。
 */
function Harness({ rel, content, onOpenPage, onOpenBook, onContentChange, index, head, noteEmpty, noteFooter, topicMeta }: {
  rel: string;
  index?: WikiIndex;
  head?: () => ReactNode;
  content: string;
  onOpenPage: (rel: string) => void;
  onOpenBook?: (bookId: string) => void;
  onContentChange?: (next: string) => void;
  noteEmpty?: ReactNode;
  noteFooter?: ReactNode;
  topicMeta?: TopicMeta;
}) {
  const [text, setText] = useState(content);
  const review = usePageReview(rel, text, state.index.byRel.get(rel)?.type, next => {
    setText(next);
    onContentChange?.(next);
  });
  return (
    <WikiReadingView
      rel={rel}
      index={index}
      content={text}
      onOpenPage={onOpenPage}
      onOpenBook={onOpenBook ?? (() => {})}
      review={review}
      head={head}
      noteEmpty={noteEmpty}
      noteFooter={noteFooter}
      topicMeta={topicMeta}
    />
  );
}

function memoryPorts(files: Record<string, string>, mtimes: Record<string, number> = {}): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false, mtimeMs: mtimes[rel] ?? null,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const FILES: Record<string, string> = {
  'questions/利率如何影响估值.md': [
    '---',
    'status: 部分回答',
    'created_at: 2026-08-03',
    'merged_from:',
    '  - 利率与估值',
    'relations:',
    '  related:',
    '    - 折现率',
    '  conflicts_with:',
    '    - 估值只看盈利',
    '---',
    '',
    '正文提到 [[折现率]] 与 [[压根没有的页]]。',
  ].join('\n'),
  'questions/估值只看盈利.md': '---\nstatus: 未解答\n---\n\n无。\n',
  'concepts/折现率.md': '---\ncreated_at: 2026-06-06\n---\n\n概念正文。\n',
  'entities/利率与估值.md': '---\n---\n\n实体正文。\n',
  'excerpts/某本书.md': '---\nbook_id: bk-1\n---\n\n来源正文。\n',
};

/** 模拟「用户自己存盘」：内容换成新版本，同时按生产代码的做法推一次审查快照 */
function UserSaveHarness({ rel, initial, saved }: { rel: string; initial: string; saved: string }) {
  const [text, setText] = useState(initial);
  const review = usePageReview(rel, text, state.index.byRel.get(rel)?.type);
  return (
    <div>
      <button onClick={() => { setText(saved); review.noteUserSave(saved); }}>模拟存盘</button>
      <WikiReadingView rel={rel} content={text} onOpenPage={vi.fn()} onOpenBook={vi.fn()} review={review} />
    </div>
  );
}

describe('WikiReadingView', () => {
  beforeEach(async () => {
    state.index = await buildWikiIndex(memoryPorts(FILES));
    state.attribution = new Map();
    vi.clearAllMocks();
    // 默认没有 root：审查整块不启动，原有的版面用例不受影响
    useWikiStore.setState({ root: null });
    review.getReviewRow.mockResolvedValue(null);
    review.saveSnapshot.mockResolvedValue(undefined);
    review.markReviewed.mockResolvedValue(undefined);
    review.writeFile.mockResolvedValue(undefined);
    review.markUserEdit.mockResolvedValue(undefined);
    books.getBookDigests.mockResolvedValue([{ id: 'bk-1', title: '某本书原文', topicId: null }]);
  });

  const open = (rel: string) => {
    const onOpenPage = vi.fn();
    const onOpenBook = vi.fn();
    const { container } = render(
      <Harness rel={rel} content={FILES[rel]} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />,
    );
    return { onOpenPage, onOpenBook, container };
  };

  it('关系图接收主题草稿索引，未提供时仍使用持久索引', () => {
    const rel = 'questions/利率如何影响估值.md';
    const projected = updateWikiIndexPage(state.index, rel, `${FILES[rel]}\n[[excerpts/某本书.md]]`, null);
    const view = render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} index={projected} />);
    expect(state.mapIndex.mock.lastCall?.[0]).toBe(projected);
    view.rerender(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} />);
    expect(state.mapIndex.mock.lastCall?.[0]).toBe(state.index);
  });

  it('问题页：页头出标题/创建时间/合并自，不显示学习状态，侧栏保留相关概念', () => {
    const { onOpenPage } = open('questions/利率如何影响估值.md');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('利率如何影响估值');
    expect(screen.getByText('8月3日创建')).toBeTruthy();
    expect(screen.getByText(/合并自/)).toBeTruthy();
    expect(screen.queryByText('研究中')).not.toBeInTheDocument();
    expect(screen.getByText('相关概念')).toBeTruthy();
    expect(screen.getByText('局部关系图')).toBeTruthy();
    // 同名的还有正文里那条链接，这里点右栏的 chip
    fireEvent.click(screen.getAllByTitle('concepts/折现率.md').find(el => el.tagName === 'BUTTON')!);
    expect(onOpenPage).toHaveBeenCalledWith('concepts/折现率.md');
  });

  it('页头不再映出正文第一段：问题页与主题页的页头都没有摘要，正文照常渲染', async () => {
    const rel = 'questions/利率如何影响估值.md';
    const firstParagraph = '正文提到 折现率 与 压根没有的页。';
    expect(state.index.byRel.get(rel)?.summary).toBe(firstParagraph);

    const view = open(rel);
    expect(screen.queryByText(firstParagraph)).not.toBeInTheDocument();
    view.container.remove();

    render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} head={() => <span>主题头部</span>} />);
    // 主题页头（TopicNoteHeader）的元信息行在（状态），摘要不在
    expect(await screen.findByText('研究中')).toBeInTheDocument();
    expect(screen.queryByText(firstParagraph)).not.toBeInTheDocument();
    expect(screen.getAllByText(/正文提到/).length).toBeGreaterThan(0);
  });

  it('主题概览：页头照旧（主题名、状态，不报资料数），正文位置整块换成空状态，不出正文与审查条', async () => {
    const rel = 'questions/没有笔记的主题.md';
    const text = serializeNativeTopic({
      ...migrateTopicMarkdown('---\nstatus: 部分回答\n---\n\n'), doc: { type: 'doc', content: [{ type: 'paragraph' }] }, noResearchNote: true,
    });
    state.index = await buildWikiIndex(memoryPorts({ ...FILES, [rel]: text }));
    expect(state.index.byRel.get(rel)?.noResearchNote).toBe(true);
    render(
      <Harness rel={rel} content={text} onOpenPage={vi.fn()} head={() => <span>主题头部</span>} noteEmpty={<p>空状态占位</p>} />,
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('没有笔记的主题');
    expect(screen.getByText('研究中')).toBeInTheDocument();
    expect(screen.queryByText(/份资料|篇主题页/)).toBeNull();
    expect(screen.getByText('空状态占位')).toBeInTheDocument();
    expect(document.querySelector('[data-slot=wiki-editor]')).toBeNull();
  });

  it('主题概览：已有文档就列出来（页头不报篇数），点一条打开，底部留新建入口', async () => {
    const rel = 'questions/有文档的主题.md';
    const text = serializeNativeTopic({
      ...migrateTopicMarkdown('---\nstatus: 未解答\n---\n\n'), doc: { type: 'doc', content: [{ type: 'paragraph' }] }, noResearchNote: true,
    });
    const outputRel = '输出/稿一.md';
    state.index = await buildWikiIndex(memoryPorts({
      ...FILES,
      [rel]: text,
      [outputRel]: '---\nrelations:\n  parent:\n    - 有文档的主题\n---\n\n写给 [[有文档的主题]] 的稿子。\n',
    }));
    const onOpenPage = vi.fn();
    render(
      <Harness
        rel={rel}
        content={text}
        onOpenPage={onOpenPage}
        head={() => <span>主题头部</span>}
        noteEmpty={<p>空状态占位</p>}
        noteFooter={<button>新建总结</button>}
      />,
    );
    expect(screen.queryByText(/篇主题页/)).toBeNull();
    expect(screen.getByRole('button', { name: /稿一/ })).toBeInTheDocument();
    expect(screen.queryByText('空状态占位')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建总结' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /稿一/ }));
    expect(onOpenPage).toHaveBeenCalledWith(outputRel);
  });

  it('主题页头：点标题原地改名（Enter 提交、Esc 取消），状态可点着换，未固定时出「固定到侧边栏」；只读时都不可点', async () => {
    const rel = 'questions/利率如何影响估值.md';
    const meta = { editable: true, pinned: false, onRename: vi.fn(async () => {}), onSetStatus: vi.fn(), onTogglePin: vi.fn() };
    const view = render(
      <Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} head={() => <span>主题头部</span>} topicMeta={meta} />,
    );
    const title = await screen.findByRole('button', { name: '利率如何影响估值' });
    expect(title).toHaveAttribute('title', '点击重命名');
    fireEvent.click(title);
    const input = screen.getByRole('textbox', { name: '主题名' });
    fireEvent.change(input, { target: { value: '利率与估值' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(meta.onRename).toHaveBeenCalledWith('利率与估值');
    expect(screen.queryByRole('textbox', { name: '主题名' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '利率如何影响估值' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: '主题名' }), { key: 'Escape' });
    expect(meta.onRename).toHaveBeenCalledOnce();

    expect(screen.getByRole('button', { name: /^研究状态：/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '固定到侧边栏' }));
    expect(meta.onTogglePin).toHaveBeenCalledOnce();
    view.container.remove();

    render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} head={() => <span>主题头部</span>} topicMeta={{ ...meta, editable: false, pinned: true }} />);
    expect(screen.queryByRole('button', { name: '利率如何影响估值' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^研究状态：/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: '已固定到侧边栏，点击取消固定' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('frontmatter 不泄露到正文', () => {
    open('questions/利率如何影响估值.md');
    expect(screen.queryByText(/created_at/)).toBeNull();
    expect(screen.queryByText(/conflicts_with/)).toBeNull();
  });

  it('页头 conflicts_with 已退役：哪怕老页头还写着，也不再出矛盾提示条', () => {
    open('questions/利率如何影响估值.md');
    expect(screen.queryByText(/未裁决冲突/)).toBeNull();
  });

  it('正文里的 [[名]]：解析到的可点，悬空的不可点', async () => {
    // 只读正文也由编辑器出（复制才带得出出处），链接是 NodeView 画的可点 span，不再是 <a>
    const { onOpenPage, container } = open('questions/利率如何影响估值.md');
    const body = within(container.querySelector('.tiptap') as HTMLElement);
    // 链接是链接蓝；悬停提示是「类型 · 页名」的小黑条，不再挂写文件路径的原生 title
    const link = await body.findByText('折现率');
    expect(link).toHaveClass('text-link');
    expect(link).not.toHaveAttribute('title');
    fireEvent.click(link);
    // 链接点击顺带传 ⌘/Ctrl（后台开标签）与 ⇧（开到右侧分栏）状态，普通点击两个都是 false
    expect(onOpenPage).toHaveBeenCalledWith('concepts/折现率.md', { background: false, beside: false });
    expect(body.getByText('压根没有的页').title).toBe('这个页面还不存在');
  });

  it('链接上按住拖动是划选文字，不当点击跳转', async () => {
    const { onOpenPage, container } = open('questions/利率如何影响估值.md');
    const link = await within(container.querySelector('.tiptap') as HTMLElement).findByText('折现率');
    // 按下不能被拦成「什么都不做」以外的事；拖出几像素再松手，紧随的 click 不跳转
    fireEvent.mouseDown(link, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 10, clientY: 11 });
    fireEvent.mouseUp(document, { button: 0, clientX: 10, clientY: 11 });
    fireEvent.click(link, { clientX: 10, clientY: 11 });
    expect(onOpenPage).toHaveBeenCalledTimes(1);
    onOpenPage.mockClear();

    const posAtCoords = vi.spyOn(EditorView.prototype, 'posAtCoords').mockReturnValue(null);
    fireEvent.mouseDown(link, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 60, clientY: 10 });
    fireEvent.mouseUp(document, { button: 0, clientX: 60, clientY: 10 });
    fireEvent.click(link, { clientX: 60, clientY: 10 });
    expect(posAtCoords).toHaveBeenCalled();
    expect(onOpenPage).not.toHaveBeenCalled();
    posAtCoords.mockRestore();
  });

  it('摘录页：出类型标识，关系图落在右栏且不带视图切换', async () => {
    const { container } = open('excerpts/某本书.md');
    expect(screen.getByText('摘录')).toBeTruthy();
    // 与问题页同形态：关系图在右栏 aside 里，不再挂在正文之后
    const aside = container.querySelector('aside')!;
    expect(aside.textContent).toContain('局部关系图');
    expect(aside.className).toContain('lg:w-[400px]');
    // 非问题页单视图：没有「问题/素材」切换
    expect(screen.queryByText('素材')).toBeNull();
  });

  it('右栏编辑者行：三态各出各的文案与头像', () => {
    const rel = 'questions/利率如何影响估值.md';
    state.attribution = new Map([[rel, { user: false, ai: true }]]);
    const { unmount } = render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    expect(screen.getByText('AI 编辑')).toBeTruthy();
    expect(screen.getByTitle('AI 编辑')).toBeTruthy();
    unmount();

    state.attribution = new Map([[rel, { user: true, ai: false }]]);
    const second = render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    expect(screen.getByText('你编辑过')).toBeTruthy();
    second.unmount();

    state.attribution = new Map([[rel, { user: true, ai: true }]]);
    render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    expect(screen.getByText('你与 AI 都编辑过')).toBeTruthy();
    expect(screen.getByTitle('你编辑过')).toBeTruthy();
    expect(screen.getByTitle('AI 编辑')).toBeTruthy();
  });

  it('没有归属记录的页面：编辑者行整条不出', () => {
    open('questions/利率如何影响估值.md');
    expect(screen.queryByText(/编辑/)).toBeNull();
  });

  it('页头时间：有 mtime 报更新日，没有才退回创建日', async () => {
    const rel = 'questions/利率如何影响估值.md';
    state.index = await buildWikiIndex(memoryPorts(FILES, { [rel]: new Date(2026, 7, 28, 10, 0).getTime() }));
    render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    expect(screen.getByText('8月28日更新')).toBeTruthy();
    expect(screen.queryByText('8月3日创建')).toBeNull();
  });

  // ── 审查态（批 4b）──────────────────────────────────────────────────────

  describe('审查', () => {
    const REL = 'questions/估值只看盈利.md';
    const CURRENT = FILES[REL];
    const SNAPSHOT = '---\nstatus: 未解答\n---\n\n旧答案。\n';

    const openWithRow = async (row: unknown, rel = REL, content = CURRENT) => {
      useWikiStore.setState({ root: '/wiki' });
      review.getReviewRow.mockResolvedValue(row);
      const onContentChange = vi.fn();
      render(<Harness rel={rel} content={content} onOpenPage={vi.fn()} onOpenBook={vi.fn()} onContentChange={onContentChange} />);
      return { onContentChange };
    };

    it('有未审查改动：批注块默认展开，原来/现在与两枚按钮都在', async () => {
      await openWithRow({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: true });
      expect(await screen.findByText('AI 改写')).toBeTruthy();
      expect(screen.getByText('旧答案。')).toBeTruthy();
      expect(screen.getAllByText('无。').length).toBeGreaterThan(0); // 批注里的「现在」+ 正文那一块
      expect(screen.getByRole('button', { name: '保留' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '撤销' })).toBeTruthy();
      expect(screen.getByText('有 AI 改动待确认')).toBeTruthy();
      expect(screen.queryByText(/还剩|\d+ 条/)).toBeNull();
    });

    it('✓ 保留：只落快照，磁盘文件一个字不动', async () => {
      await openWithRow({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: true });
      fireEvent.click(await screen.findByRole('button', { name: '保留' }));
      await waitFor(() => expect(review.saveSnapshot).toHaveBeenCalledWith('/wiki', REL, CURRENT));
      expect(review.writeFile).not.toHaveBeenCalled();
      expect(review.markUserEdit).not.toHaveBeenCalled();
    });

    it('✗ 撤销：回滚全文写盘并推指纹，新全文交回外层', async () => {
      const { onContentChange } = await openWithRow({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: true });
      fireEvent.click(await screen.findByRole('button', { name: '撤销' }));
      await waitFor(() => expect(onContentChange).toHaveBeenCalledWith(SNAPSHOT));
      expect(review.writeFile).toHaveBeenCalledWith('/wiki', REL, SNAPSHOT);
      expect(review.markUserEdit).toHaveBeenCalledWith('/wiki', REL, SNAPSHOT);
    });

    it('条目处理完自动转已审查：批注消失，全程没有整页「标记已审查」按钮', async () => {
      await openWithRow({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: true });
      expect(screen.queryByText(/标记已审查/)).toBeNull();
      fireEvent.click(await screen.findByRole('button', { name: '保留' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: '保留' })).toBeNull());
      expect(screen.queryByText('AI 改写')).toBeNull();
      expect(screen.queryByText(/AI 改动待确认/)).toBeNull();
      expect(screen.queryByText(/标记已审查/)).toBeNull();
    });

    it('只改页头（归属、状态）不审：不出提示条也不出批注', async () => {
      await openWithRow({ rel: REL, reviewSnapshot: '---\nstatus: 部分回答\n---\n\n无。\n', reviewedAt: 1, editedByUser: true });
      await waitFor(() => expect(review.getReviewRow).toHaveBeenCalled());
      expect(await screen.findAllByText('无。')).toBeTruthy();
      expect(screen.queryByText(/AI 改动待确认/)).toBeNull();
      expect(screen.queryByRole('button', { name: '保留' })).toBeNull();
    });

    it('用户没写过的页（AI 新建）：外部改了正文也不审', async () => {
      await openWithRow({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: false });
      await waitFor(() => expect(review.getReviewRow).toHaveBeenCalled());
      expect(screen.queryByText(/AI 改动待确认/)).toBeNull();
      expect(screen.queryByRole('button', { name: '保留' })).toBeNull();
    });

    it('库里没有这一页：整块静默，没有「从未审查」那一说', async () => {
      await openWithRow(null);
      await waitFor(() => expect(review.getReviewRow).toHaveBeenCalled());
      expect(screen.queryByText(/从未审查/)).toBeNull();
      expect(screen.queryByText(/AI 改动待确认/)).toBeNull();
    });

    it('全部保留：快照对齐到当前全文，提示条与批注一起消失', async () => {
      await openWithRow({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: true });
      fireEvent.click(await screen.findByText('全部接受'));
      await waitFor(() => expect(review.markReviewed).toHaveBeenCalledWith('/wiki', REL, CURRENT));
      await waitFor(() => expect(screen.queryByText(/AI 改动待确认/)).toBeNull());
      expect(screen.queryByRole('button', { name: '保留' })).toBeNull();
      expect(review.writeFile).not.toHaveBeenCalled();
    });

    it('用户自己存盘不进审查流：快照跟着推进，不冒批注', async () => {
      // 已经审查过（有快照）的页面，用户自己改一段再存
      useWikiStore.setState({ root: '/wiki' });
      review.getReviewRow.mockResolvedValue({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: true });
      const saved = SNAPSHOT.replace('无。', '无。用户自己加的一句');
      render(<UserSaveHarness rel={REL} initial={SNAPSHOT} saved={saved} />);

      await waitFor(() => expect(review.getReviewRow).toHaveBeenCalled());
      fireEvent.click(screen.getByText('模拟存盘'));

      // 快照被推到刚存的这一版
      await waitFor(() => expect(review.saveSnapshot).toHaveBeenCalledWith('/wiki', REL, saved));
      // 自己写的字不该被列成待审查条目
      expect(screen.queryByText(/AI 改动待确认/)).toBeNull();
      expect(screen.queryByRole('button', { name: '保留' })).toBeNull();
    });

    it('待审查时用户接着写并保存 = 全部保留：快照推到新全文，状态回 clean', async () => {
      useWikiStore.setState({ root: '/wiki' });
      review.getReviewRow.mockResolvedValue({ rel: REL, reviewSnapshot: SNAPSHOT, reviewedAt: 1, editedByUser: true });
      const saved = CURRENT.replace('无。', '无。用户接着写的');
      render(<UserSaveHarness rel={REL} initial={CURRENT} saved={saved} />);

      expect(await screen.findByText('有 AI 改动待确认')).toBeTruthy();
      fireEvent.click(screen.getByText('模拟存盘'));

      await waitFor(() => expect(review.saveSnapshot).toHaveBeenCalledWith('/wiki', REL, saved));
      await waitFor(() => expect(screen.queryByText(/AI 改动待确认/)).toBeNull());
      expect(screen.queryByRole('button', { name: '保留' })).toBeNull();
    });

    it('用户没写过的页（库里没行）：用户存盘也推快照，从此按用户写过的页算', async () => {
      useWikiStore.setState({ root: '/wiki' });
      review.getReviewRow.mockResolvedValue(null);
      const saved = SNAPSHOT.replace('无。', '无。改了一点');
      render(<UserSaveHarness rel={REL} initial={SNAPSHOT} saved={saved} />);

      await waitFor(() => expect(review.getReviewRow).toHaveBeenCalled());
      fireEvent.click(screen.getByText('模拟存盘'));

      await waitFor(() => expect(review.saveSnapshot).toHaveBeenCalledWith('/wiki', REL, saved));
      expect(screen.queryByText(/AI 改动待确认/)).toBeNull();
    });

    it('摘录页不进审查：一个审查元素都不出，连审查行都不读', async () => {
      const rel = 'excerpts/某本书.md';
      await openWithRow({ rel, reviewSnapshot: '---\nbook_id: bk-1\n---\n\n旧的来源正文。\n' }, rel, FILES[rel]);
      expect(await screen.findByText('摘录')).toBeTruthy();
      expect(screen.queryByText(/AI 改动待确认/)).toBeNull();
      expect(screen.queryByText('已审查')).toBeNull();
      expect(screen.queryByRole('button', { name: '保留' })).toBeNull();
      expect(review.getReviewRow).not.toHaveBeenCalled();
    });

    it('概念页用户写过、外部改了正文：同样出提示条与批注', async () => {
      const rel = 'concepts/折现率.md';
      await openWithRow({ rel, reviewSnapshot: '---\ncreated_at: 2026-06-06\n---\n\n旧的概念正文。\n', reviewedAt: 1, editedByUser: true }, rel, FILES[rel]);
      expect(await screen.findByText('有 AI 改动待确认')).toBeTruthy();
      expect(screen.getByRole('button', { name: '保留' })).toBeTruthy();
    });
  });

  describe('被输出引用', () => {
    /** 概念页被 N 篇输出正文链到：索引现建一份，别的用例不受影响 */
    const withOutputs = async (count: number) => {
      const files: Record<string, string> = { ...FILES };
      for (let i = 1; i <= count; i++) {
        files[`输出/文章${i}.md`] = `正文引了 [[折现率]]。\n`;
      }
      state.index = await buildWikiIndex(memoryPorts(files));
    };

    it('概念页页头写「被页面引用」（不报篇数），展开能看到篇名并跳过去', async () => {
      await withOutputs(2);
      const rel = 'concepts/折现率.md';
      const onOpenPage = vi.fn();
      render(<Harness rel={rel} content={FILES[rel]} onOpenPage={onOpenPage} />);
      fireEvent.click(screen.getByText('被页面引用'));
      fireEvent.click(screen.getByTitle('输出/文章1.md'));
      expect(onOpenPage).toHaveBeenCalledWith('输出/文章1.md');
    });

    it('没有输出引用的概念页：整行不出', () => {
      open('concepts/折现率.md');
      expect(screen.queryByText(/篇主题页引用/)).toBeNull();
    });

    it('摘录页同样出这一行（各类页面一视同仁）', async () => {
      state.index = await buildWikiIndex(memoryPorts({
        ...FILES,
        '输出/文章1.md': '正文引了 [[某本书]]。\n',
      }));
      const rel = 'excerpts/某本书.md';
      render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} />);
      expect(screen.getByText('被页面引用')).toBeTruthy();
    });

    it('问题页右栏也出这一行', async () => {
      state.index = await buildWikiIndex(memoryPorts({
        ...FILES,
        '输出/文章1.md': '正文引了 [[利率如何影响估值]]。\n',
      }));
      const rel = 'questions/利率如何影响估值.md';
      render(<Harness rel={rel} content={FILES[rel]} onOpenPage={vi.fn()} />);
      expect(screen.getByText('被页面引用')).toBeTruthy();
    });
  });

  describe('共享页（独立打开的概念 / 实体页）', () => {
    function SharedHarness({ rel, onFlush }: { rel: string; onFlush?: () => Promise<boolean> }) {
      const review = usePageReview(rel, FILES[rel], state.index.byRel.get(rel)?.type);
      return (
        <WikiReadingView
          rel={rel}
          content={FILES[rel]}
          onOpenPage={vi.fn()}
          onOpenBook={vi.fn()}
          onFlush={onFlush}
          review={review}
          editor={<div data-testid="live-editor" />}
        />
      );
    }

    it('概念页顶部出共享横幅：在用的主题 chip（不报人数）；默认只读，点「编辑」才挂编辑器，「完成」先存再退出', async () => {
      const onFlush = vi.fn(async () => true);
      render(<SharedHarness rel="concepts/折现率.md" onFlush={onFlush} />);
      const banner = screen.getByRole('group', { name: '共享页' });
      expect(banner).toHaveTextContent('目前只有这个主题在用：');
      expect(within(banner).getByRole('button', { name: '利率如何影响估值' })).toBeInTheDocument();
      expect(screen.queryByTestId('live-editor')).toBeNull();

      fireEvent.click(within(banner).getByRole('button', { name: '编辑' }));
      expect(banner).toHaveAttribute('data-editing', 'true');
      expect(banner).toHaveTextContent('正在编辑 · 目前只有这个主题在用：');
      expect(screen.getByTestId('live-editor')).toBeTruthy();

      fireEvent.click(within(banner).getByRole('button', { name: '完成' }));
      await waitFor(() => expect(screen.queryByTestId('live-editor')).toBeNull());
      expect(onFlush).toHaveBeenCalledOnce();
      expect(toast).toHaveBeenCalledWith('已保存');
    });

    it('多个主题在用时「完成」写「已保存，N 个主题里看到的都是新版本」', async () => {
      state.index = await buildWikiIndex(memoryPorts({ ...FILES, 'questions/另一个主题.md': '---\nstatus: 未解答\n---\n\n也提到 [[折现率]]。\n' }));
      render(<SharedHarness rel="concepts/折现率.md" onFlush={vi.fn(async () => true)} />);
      const banner = screen.getByRole('group', { name: '共享页' });
      fireEvent.click(within(banner).getByRole('button', { name: '编辑' }));
      fireEvent.click(within(banner).getByRole('button', { name: '完成' }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith('已保存，2 个主题里看到的都是新版本'));
    });

    it('没有主题在用的实体页写「还没有主题在用」；摘录页不出横幅', () => {
      const view = render(<SharedHarness rel="entities/利率与估值.md" />);
      expect(screen.getByRole('group', { name: '共享页' })).toHaveTextContent('还没有主题在用');
      view.unmount();
      render(<SharedHarness rel="excerpts/某本书.md" />);
      expect(screen.queryByRole('group', { name: '共享页' })).toBeNull();
      expect(screen.getByTestId('live-editor')).toBeTruthy();
    });
  });

  it('索引之外的页（CLAUDE.md）退回纯正文', () => {
    state.index = emptyWikiIndex();
    const onOpenPage = vi.fn();
    render(<Harness rel="CLAUDE.md" content={'---\nx: 1\n---\n\n# 规范正文\n'} onOpenPage={onOpenPage} onOpenBook={vi.fn()} />);
    expect(screen.getByText('规范正文')).toBeTruthy();
    expect(screen.queryByText(/x: 1/)).toBeNull();
  });
});

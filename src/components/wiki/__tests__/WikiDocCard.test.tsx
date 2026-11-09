/**
 * WikiDocCard.test.tsx — 文档卡片：卡片头（标题 / chip）、概念实体页的共享横幅三种人数文案、
 * 编辑态切换与只读控制、页尾「出现在这些资料里」、文档页「来自主题」chip（正文链接 / 页头 relations.parent 都算）。
 *
 * 索引用真的 buildWikiIndex（共享人数走真实口径），文档读写与编辑器打桩：编辑器只报自己是不是只读。
 */
import { StrictMode, useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildNameIndex } from '@/services/wiki/pageView';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { WikiDocCard } from '../WikiDocCard';

const state = vi.hoisted(() => ({
  books: [] as Book[],
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
  doc: {
    content: '---\n---\n\n正文',
    draft: '正文',
    document: undefined,
    setDocument: vi.fn(),
    setDraft: vi.fn(),
    setSuggesting: vi.fn(),
    loading: false,
    error: null as string | null,
    editorKey: 0,
    review: { state: 'clean' as 'clean' | 'dirty', changes: [], busy: false, accept: vi.fn(), revert: vi.fn(), acceptAll: vi.fn() },
    saveState: 'saved',
    flush: vi.fn(async () => true),
  },
}));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (value: { books: Book[] }) => unknown) => select({ books: state.books }),
}));
vi.mock('../useWikiDocument', () => ({
  SAVE_LABEL: { saved: '已保存', pending: '未保存', saving: '保存中', error: '保存失败' },
  useWikiDocument: () => state.doc,
}));
vi.mock('../WikiEditor', () => ({
  WikiEditor: ({ readOnly, focusEnd, onFocusedEnd }: { readOnly?: boolean; focusEnd?: boolean; onFocusedEnd?: () => void }) => (
    <div data-testid="wiki-editor" data-readonly={String(!!readOnly)} data-focus-end={String(!!focusEnd)}>
      {focusEnd && <button onClick={onFocusedEnd}>已聚焦</button>}
    </div>
  ),
}));

const files: Record<string, string> = {
  'questions/研究甲.md': '---\nstatus: 部分回答\nbook_ids: [b1]\n---\n\n',
  'questions/研究乙.md': '---\nstatus: 未解答\nbook_ids: [b1]\n---\n\n[[共享概念]] [[某个人]]',
  'questions/研究丙是一个名字很长很长的主题.md': '---\nstatus: 未解答\n---\n\n[[独享概念]]',
  'excerpts/来源.md': '---\nbook_id: b1\n---\n\n划下的一段',
  '输出/读书笔记.md': '[[book:b1]]\n\n[[共享概念]] [[某个人]]',
  'concepts/共享概念.md': '---\nrelations:\n  parent: [研究甲]\n---\n\n正文',
  'concepts/独享概念.md': '正文',
  'concepts/无人概念.md': '正文',
  'entities/某个人.md': '---\nrelations:\n  parent: [研究甲]\n---\n\n正文',
  '输出/稿子.md': '---\nrelations:\n  parent:\n    - 研究甲\n---\n\n[[研究甲]]\n\n',
  '输出/页头稿.md': '---\nrelations:\n  parent:\n    - 研究乙\n---\n\n',
};

let index: WikiIndex;
beforeEach(async () => {
  vi.clearAllMocks();
  state.doc.review = { ...state.doc.review, state: 'clean' };
  state.doc.flush = vi.fn(async () => true);
  state.books = [{ id: 'b1', filePath: '/b1', title: '第一本书', author: '', language: 'zh', format: 'epub', createdAt: 1 }];
  index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  });
});

function renderCard(rel: string, overrides: Partial<React.ComponentProps<typeof WikiDocCard>> = {}) {
  const props = {
    rel,
    page: index.byRel.get(rel),
    index,
    names: buildNameIndex(index),
    onOpenPeek: vi.fn(),
    onOpenOriginal: vi.fn(),
    onOpenTopic: vi.fn(),
    onOpenMaterial: vi.fn(),
    ...overrides,
  };
  const view = render(<WikiDocCard {...props} />);
  return { props, view };
}

const banner = () => screen.getByRole('group', { name: '共享页' });
const editor = () => screen.getByTestId('wiki-editor');

describe('共享横幅', () => {
  it('多个主题在用：「共享页 · 在用的主题：」+ 主题 chip（不报人数），点 chip 打开主题', () => {
    const { props } = renderCard('concepts/共享概念.md');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('概念 · 共享概念');
    expect(banner()).toHaveTextContent('共享页 · 在用的主题：研究甲研究乙编辑');
    expect(banner()).not.toHaveTextContent(/\d/);
    fireEvent.click(within(banner()).getByRole('button', { name: '研究乙' }));
    expect(props.onOpenTopic).toHaveBeenCalledWith('questions/研究乙.md');
  });

  it('一个主题在用写「目前只有这个主题在用」，chip 最多 12 字；没有主题在用写「还没有主题在用」', () => {
    const { view } = renderCard('concepts/独享概念.md');
    expect(banner()).toHaveTextContent('目前只有这个主题在用：');
    expect(within(banner()).getByRole('button', { name: '研究丙是一个名字很长很长…' })).toHaveAttribute('title', '研究丙是一个名字很长很长的主题');
    view.unmount();

    renderCard('concepts/无人概念.md');
    expect(banner()).toHaveTextContent('还没有主题在用');
    expect(within(banner()).getAllByRole('button').map(button => button.textContent)).toEqual(['编辑']);
  });

  it('默认只读；「编辑」进警示态、编辑器可写；「完成」先存再退出并提示', async () => {
    renderCard('entities/某个人.md');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('实体 · 某个人');
    expect(editor()).toHaveAttribute('data-readonly', 'true');

    fireEvent.click(within(banner()).getByRole('button', { name: '编辑' }));
    expect(banner()).toHaveAttribute('data-editing', 'true');
    expect(banner()).toHaveTextContent('正在编辑共享页，改动会同步到这些主题：');
    expect(editor()).toHaveAttribute('data-readonly', 'false');

    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: '完成' })); });
    expect(state.doc.flush).toHaveBeenCalledOnce();
    expect(state.toast).toHaveBeenCalledWith('已保存，2 个主题里看到的都是新版本');
    expect(banner()).not.toHaveAttribute('data-editing');
    expect(editor()).toHaveAttribute('data-readonly', 'true');
  });

  it('编辑态文案分一个主题、没有主题；「完成」只写「已保存」', async () => {
    const { view } = renderCard('concepts/独享概念.md');
    fireEvent.click(within(banner()).getByRole('button', { name: '编辑' }));
    expect(banner()).toHaveTextContent('正在编辑 · 目前只有这个主题在用：');
    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: '完成' })); });
    expect(state.toast).toHaveBeenCalledWith('已保存');
    view.unmount();

    renderCard('concepts/无人概念.md');
    fireEvent.click(within(banner()).getByRole('button', { name: '编辑' }));
    expect(banner()).toHaveTextContent('正在编辑 · 还没有主题在用这页');
    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: '完成' })); });
    expect(state.toast).toHaveBeenLastCalledWith('已保存');
  });

  it('保存失败不退出编辑态；切到别的标签就回到只读', async () => {
    state.doc.flush = vi.fn(async () => false);
    const { props, view } = renderCard('concepts/共享概念.md');
    fireEvent.click(within(banner()).getByRole('button', { name: '编辑' }));
    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: '完成' })); });
    expect(state.toast.error).toHaveBeenCalled();
    expect(editor()).toHaveAttribute('data-readonly', 'false');

    view.rerender(<WikiDocCard {...props} active={false} />);
    await waitFor(() => expect(editor()).toHaveAttribute('data-readonly', 'true'));
    expect(state.doc.flush).toHaveBeenCalledTimes(2);
  });

  it('有待审查改动也不锁页：点了编辑照常开放编辑器', () => {
    state.doc.review = { ...state.doc.review, state: 'dirty' };
    renderCard('concepts/共享概念.md');
    fireEvent.click(within(banner()).getByRole('button', { name: '编辑' }));
    expect(editor()).toHaveAttribute('data-readonly', 'false');
  });

  it('页尾「出现在这些资料里」列出资料 chip，点了交给调用方', () => {
    const { props } = renderCard('concepts/共享概念.md');
    const backlinks = screen.getByRole('group', { name: '出现在这些资料里' });
    fireEvent.click(within(backlinks).getByRole('button', { name: '第一本书' }));
    expect(props.onOpenMaterial).toHaveBeenCalledWith('b1');
  });
});

describe('卡片头', () => {
  it('摘录页：标题带书名，chip 写「看原文」、不写文件路径；不出共享横幅；非只读时可写', () => {
    const { props } = renderCard('excerpts/来源.md');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('摘录 · 第一本书');
    expect(screen.queryByText('excerpts/来源.md')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '共享页' })).not.toBeInTheDocument();
    expect(editor()).toHaveAttribute('data-readonly', 'false');
    fireEvent.click(screen.getByRole('button', { name: '看原文' }));
    expect(props.onOpenOriginal).toHaveBeenCalledWith('b1');
  });

  it('只读标签不挂可写编辑器', () => {
    renderCard('excerpts/来源.md', { readOnly: true });
    expect(editor()).toHaveAttribute('data-readonly', 'true');
  });

  it('总结：不出品牌色 chip，一行淡色元信息只写「x月x日更新」，不写类型和保存状态；给了 fromTopic 且挂在它下面出「来自主题」', () => {
    const onOpen = vi.fn();
    const { view } = renderCard('输出/稿子.md', { fromTopic: { rel: 'questions/研究甲.md', title: '研究甲', onOpen } });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('稿子');
    const meta = view.container.querySelector('[data-output-meta]');
    expect(meta).toHaveTextContent(/^(\d+月\d+日更新)?$/);
    expect(meta).not.toHaveTextContent(/页面|已保存|保存中|未保存|保存失败/);
    expect(view.container.querySelector('.bg-primary\\/10')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '来自主题：研究甲' }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('总结保存失败：元信息后面追加红字「保存失败」', () => {
    state.doc.saveState = 'error';
    try {
      const { view } = renderCard('输出/稿子.md');
      expect(within(view.container.querySelector('[data-output-meta]') as HTMLElement).getByText(/保存失败/)).toHaveClass('text-destructive');
    } finally {
      state.doc.saveState = 'saved';
    }
  });

  it('其他类型的页面同用这一行元信息：平时不出保存状态，保存失败才出红字', () => {
    for (const saveState of ['saved', 'saving', 'pending'] as const) {
      state.doc.saveState = saveState;
      const { view } = renderCard('excerpts/来源.md');
      const meta = view.container.querySelector('[data-output-meta]') as HTMLElement;
      expect(meta).toBeInTheDocument();
      expect(meta).not.toHaveTextContent(/已保存|保存中|未保存|保存失败/);
      view.unmount();
    }
    state.doc.saveState = 'error';
    try {
      const { view } = renderCard('excerpts/来源.md');
      expect(within(view.container.querySelector('[data-output-meta]') as HTMLElement).getByText(/保存失败/)).toHaveClass('text-destructive');
    } finally {
      state.doc.saveState = 'saved';
    }
  });

  it('不给 fromTopic（主题工作区里）：不出「来自主题」', () => {
    renderCard('输出/稿子.md');
    expect(screen.queryByRole('button', { name: /来自主题/ })).not.toBeInTheDocument();
  });

  it('文档只在页头 relations.parent 写了主题，一样出来源 chip', () => {
    renderCard('输出/页头稿.md', { fromTopic: { rel: 'questions/研究乙.md', title: '研究乙', onOpen: vi.fn() } });
    expect(screen.getByRole('button', { name: '来自主题：研究乙' })).toBeInTheDocument();
  });

  it('文档没挂在当前主题下时不出来源 chip', () => {
    renderCard('输出/稿子.md', { fromTopic: { rel: 'questions/研究乙.md', title: '研究乙', onOpen: vi.fn() } });
    expect(screen.queryByRole('button', { name: /来自主题/ })).not.toBeInTheDocument();
  });
});

describe('打开即编辑（startEditing）', () => {
  it('共享页带意图挂上就进编辑态并回调一次；意图擦掉后仍在编辑；换页回到只读', () => {
    const onStartedEditing = vi.fn();
    const { props, view } = renderCard('concepts/共享概念.md', { startEditing: true, onStartedEditing });
    expect(banner()).toHaveAttribute('data-editing', 'true');
    expect(editor()).toHaveAttribute('data-readonly', 'false');
    expect(onStartedEditing).toHaveBeenCalledOnce();

    view.rerender(<WikiDocCard {...props} startEditing={false} />);
    expect(banner()).toHaveAttribute('data-editing', 'true');
    expect(onStartedEditing).toHaveBeenCalledOnce();

    view.rerender(<WikiDocCard {...props} rel="entities/某个人.md" page={index.byRel.get('entities/某个人.md')} startEditing={false} />);
    expect(banner()).not.toHaveAttribute('data-editing');
    expect(editor()).toHaveAttribute('data-readonly', 'true');
  });

  it('StrictMode 双调用下照样进编辑态，调用方擦掉意图后不再触发', () => {
    const cleared = vi.fn();
    function Host() {
      const [intent, setIntent] = useState(true);
      return (
        <WikiDocCard
          rel="concepts/共享概念.md"
          page={index.byRel.get('concepts/共享概念.md')}
          index={index}
          names={buildNameIndex(index)}
          onOpenPeek={vi.fn()}
          onOpenTopic={vi.fn()}
          onOpenMaterial={vi.fn()}
          startEditing={intent}
          onStartedEditing={() => { cleared(); setIntent(false); }}
        />
      );
    }
    render(<StrictMode><Host /></StrictMode>);
    expect(banner()).toHaveAttribute('data-editing', 'true');
    expect(editor()).toHaveAttribute('data-readonly', 'false');
    const calls = cleared.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    fireEvent.click(within(banner()).getByRole('button', { name: '研究甲' }));
    expect(cleared).toHaveBeenCalledTimes(calls);
    expect(banner()).toHaveAttribute('data-editing', 'true');
  });

  it('页面还不在索引里时先不消费，进了索引再生效；非共享页只擦意图不进编辑态', () => {
    const onStartedEditing = vi.fn();
    const { props, view } = renderCard('concepts/共享概念.md', { page: undefined, startEditing: true, onStartedEditing });
    expect(onStartedEditing).not.toHaveBeenCalled();
    view.rerender(<WikiDocCard {...props} page={index.byRel.get('concepts/共享概念.md')} />);
    expect(banner()).toHaveAttribute('data-editing', 'true');
    expect(onStartedEditing).toHaveBeenCalledOnce();
    view.unmount();

    const onSource = vi.fn();
    renderCard('excerpts/来源.md', { startEditing: true, onStartedEditing: onSource, readOnly: true });
    expect(onSource).toHaveBeenCalledOnce();
    expect(editor()).toHaveAttribute('data-readonly', 'true');
  });
});

describe('打开即编辑的光标', () => {
  it('消费意图时让可写编辑器聚焦到末尾，聚焦一次就清掉；平时打开不抢焦点', () => {
    const { view, props } = renderCard('concepts/共享概念.md', { startEditing: true, onStartedEditing: vi.fn() });
    expect(editor()).toHaveAttribute('data-focus-end', 'true');
    fireEvent.click(screen.getByRole('button', { name: '已聚焦' }));
    expect(editor()).toHaveAttribute('data-focus-end', 'false');
    view.rerender(<WikiDocCard {...props} startEditing={false} rel="entities/某个人.md" page={index.byRel.get('entities/某个人.md')} />);
    expect(editor()).toHaveAttribute('data-focus-end', 'false');
    view.unmount();

    renderCard('excerpts/来源.md', { startEditing: true, onStartedEditing: vi.fn() });
    expect(editor()).toHaveAttribute('data-readonly', 'false');
    expect(editor()).toHaveAttribute('data-focus-end', 'true');
  });

  it('没有意图的页面不聚焦', () => {
    renderCard('excerpts/来源.md');
    expect(editor()).toHaveAttribute('data-focus-end', 'false');
  });
});

describe('文档标题改名', () => {
  const OUTPUT = '输出/稿子.md';
  const titleBox = () => screen.getByRole('textbox', { name: '页面标题' }) as HTMLInputElement;

  /** 可以手动放行的改名回调 */
  function deferredRename() {
    let resolve!: (rel: string | null) => void;
    const fn = vi.fn(() => new Promise<string | null>(r => { resolve = r; }));
    return { fn, resolve: (rel: string | null) => resolve(rel) };
  }

  it('没给回调的文档、其他类型的页面仍是只读标题', () => {
    const { view } = renderCard(OUTPUT);
    expect(screen.queryByRole('textbox', { name: '页面标题' })).not.toBeInTheDocument();
    view.unmount();
    renderCard('excerpts/来源.md', { onRenameOutput: vi.fn() });
    expect(screen.queryByRole('textbox', { name: '页面标题' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('摘录 · 第一本书');
  });

  it('文档标题是输入框：占位符「未命名页面」；回车只提交一次（紧跟的失焦不再提交），执行中禁用', async () => {
    const rename = deferredRename();
    renderCard(OUTPUT, { onRenameOutput: rename.fn });
    expect(titleBox()).toHaveValue('稿子');
    expect(titleBox()).toHaveAttribute('placeholder', '未命名页面');
    fireEvent.change(titleBox(), { target: { value: '新稿' } });
    fireEvent.keyDown(titleBox(), { key: 'Enter' });
    fireEvent.blur(titleBox());
    expect(rename.fn).toHaveBeenCalledOnce();
    expect(rename.fn).toHaveBeenCalledWith(OUTPUT, '新稿', state.doc.flush);
    expect(titleBox()).toBeDisabled();
    await act(async () => { rename.resolve(OUTPUT); });
    expect(titleBox()).not.toBeDisabled();
    fireEvent.blur(titleBox());
    expect(rename.fn).toHaveBeenCalledOnce();
  });

  it('输入法组字中的回车不提交（isComposing 与 WebKit 的 keyCode 229）', () => {
    const onRenameOutput = vi.fn(async () => OUTPUT);
    renderCard(OUTPUT, { onRenameOutput });
    fireEvent.change(titleBox(), { target: { value: 'xin' } });
    fireEvent.keyDown(titleBox(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(titleBox(), { key: 'Enter', keyCode: 229 });
    expect(onRenameOutput).not.toHaveBeenCalled();
    expect(titleBox()).toHaveValue('xin');
  });

  it('Esc 还原为当前标题并失焦，不提交', () => {
    const onRenameOutput = vi.fn(async () => OUTPUT);
    renderCard(OUTPUT, { onRenameOutput });
    titleBox().focus();
    fireEvent.change(titleBox(), { target: { value: '改一半' } });
    fireEvent.keyDown(titleBox(), { key: 'Escape' });
    expect(titleBox()).toHaveValue('稿子');
    expect(document.activeElement).not.toBe(titleBox());
    expect(onRenameOutput).not.toHaveBeenCalled();
  });

  it('失焦提交不挪焦点；被拒或失败时还原为当前标题', async () => {
    const onRenameOutput = vi.fn(async () => null);
    renderCard(OUTPUT, { onRenameOutput });
    fireEvent.change(titleBox(), { target: { value: '研究甲' } });
    await act(async () => { fireEvent.blur(titleBox()); });
    expect(onRenameOutput).toHaveBeenCalledWith(OUTPUT, '研究甲', state.doc.flush);
    expect(titleBox()).toHaveValue('稿子');
    expect(editor()).toHaveAttribute('data-focus-end', 'false');

    onRenameOutput.mockRejectedValueOnce(new Error('炸了'));
    fireEvent.change(titleBox(), { target: { value: '再试' } });
    await act(async () => { fireEvent.keyDown(titleBox(), { key: 'Enter' }); });
    expect(titleBox()).toHaveValue('稿子');
    expect(editor()).toHaveAttribute('data-focus-end', 'false');
  });

  it('回车改名成功：换上新 rel、编辑器重挂之后光标进正文末尾（新 rel 先到或后到都行）', async () => {
    const renamed = { ...index.byRel.get(OUTPUT)!, rel: '输出/新稿.md', title: '新稿' };

    // 回调先返回，新 rel 后换上来
    const late = deferredRename();
    const first = renderCard(OUTPUT, { onRenameOutput: late.fn });
    fireEvent.change(titleBox(), { target: { value: '新稿' } });
    fireEvent.keyDown(titleBox(), { key: 'Enter' });
    await act(async () => { late.resolve('输出/新稿.md'); });
    expect(editor()).toHaveAttribute('data-focus-end', 'false');
    first.view.rerender(<WikiDocCard {...first.props} onRenameOutput={late.fn} rel={renamed.rel} page={renamed} />);
    expect(titleBox()).toHaveValue('新稿');
    expect(editor()).toHaveAttribute('data-focus-end', 'true');
    first.view.unmount();

    // 新 rel 先换上来（改名编排里标签先换 rel 再刷新），回调后返回
    const early = deferredRename();
    const second = renderCard(OUTPUT, { onRenameOutput: early.fn });
    fireEvent.change(titleBox(), { target: { value: '新稿' } });
    fireEvent.keyDown(titleBox(), { key: 'Enter' });
    second.view.rerender(<WikiDocCard {...second.props} onRenameOutput={early.fn} rel={renamed.rel} page={renamed} />);
    await act(async () => { early.resolve('输出/新稿.md'); });
    expect(titleBox()).toHaveValue('新稿');
    expect(editor()).toHaveAttribute('data-focus-end', 'true');
  });

  it('没改过就回车：不调回调，光标直接进正文', () => {
    const onRenameOutput = vi.fn(async () => OUTPUT);
    renderCard(OUTPUT, { onRenameOutput });
    fireEvent.keyDown(titleBox(), { key: 'Enter' });
    expect(onRenameOutput).not.toHaveBeenCalled();
    expect(editor()).toHaveAttribute('data-focus-end', 'true');
  });

  it('focusTitle 意图：聚焦标题框并全选，回调擦掉意图；光标不进正文', () => {
    const onStartedEditing = vi.fn();
    renderCard(OUTPUT, { onRenameOutput: vi.fn(), focusTitle: true, onStartedEditing });
    expect(document.activeElement).toBe(titleBox());
    expect(titleBox().selectionStart).toBe(0);
    expect(titleBox().selectionEnd).toBe('稿子'.length);
    expect(onStartedEditing).toHaveBeenCalledOnce();
    expect(editor()).toHaveAttribute('data-focus-end', 'false');
  });
});

describe('文档标题 · 改名途中与只读', () => {
  const OUTPUT = '输出/稿子.md';
  const titleBox = () => screen.getByRole('textbox', { name: '页面标题' }) as HTMLInputElement;

  it('改名途中标签先换到新 rel、索引还没刷新：沿用改名前的页面与框里的名字，不出「库中没有这个页面」', async () => {
    let resolve!: (rel: string | null) => void;
    const onRenameOutput = vi.fn(() => new Promise<string | null>(r => { resolve = r; }));
    const { props, view } = renderCard(OUTPUT, { onRenameOutput });
    fireEvent.change(titleBox(), { target: { value: '新稿' } });
    fireEvent.keyDown(titleBox(), { key: 'Enter' });
    view.rerender(<WikiDocCard {...props} onRenameOutput={onRenameOutput} rel="输出/新稿.md" page={undefined} />);
    expect(screen.queryByText('库中没有这个页面')).not.toBeInTheDocument();
    expect(titleBox()).toHaveValue('新稿');
    expect(titleBox()).toBeDisabled();
    // 改名结束后仍不在索引里，才是真的缺页
    await act(async () => { resolve('输出/新稿.md'); });
    expect(screen.getByText('库中没有这个页面')).toBeInTheDocument();
  });

  it('只读标签、加载中：标题框只读，改了、回车、失焦都不调改名', () => {
    const onRenameOutput = vi.fn(async () => OUTPUT);
    const attempt = () => {
      expect(titleBox()).toHaveAttribute('readonly');
      fireEvent.change(titleBox(), { target: { value: '想改' } });
      fireEvent.keyDown(titleBox(), { key: 'Enter' });
      fireEvent.blur(titleBox());
      expect(titleBox()).toHaveValue('稿子');
    };

    const readOnly = renderCard(OUTPUT, { onRenameOutput, readOnly: true });
    attempt();
    readOnly.view.unmount();

    state.doc.loading = true;
    try {
      const loading = renderCard(OUTPUT, { onRenameOutput });
      attempt();
      loading.view.unmount();
    } finally {
      state.doc.loading = false;
    }
    expect(onRenameOutput).not.toHaveBeenCalled();
  });

  it('有待审查改动时标题照常能改', () => {
    state.doc.review = { ...state.doc.review, state: 'dirty' };
    const onRenameOutput = vi.fn(async () => OUTPUT);
    renderCard(OUTPUT, { onRenameOutput });
    expect(titleBox()).not.toHaveAttribute('readonly');
    fireEvent.change(titleBox(), { target: { value: '新稿' } });
    fireEvent.keyDown(titleBox(), { key: 'Enter' });
    expect(onRenameOutput).toHaveBeenCalledOnce();
  });

  it('可写时照常能改', () => {
    const onRenameOutput = vi.fn(async () => OUTPUT);
    renderCard(OUTPUT, { onRenameOutput });
    expect(titleBox()).not.toHaveAttribute('readonly');
    fireEvent.change(titleBox(), { target: { value: '新稿' } });
    fireEvent.keyDown(titleBox(), { key: 'Enter' });
    expect(onRenameOutput).toHaveBeenCalledOnce();
  });
});

describe('总结的目录', () => {
  it('给了 outline：总结左边并排目录，「收起目录」交给调用方；收起态是展开条', () => {
    const onToggle = vi.fn();
    const { view, props } = renderCard('输出/稿子.md', { outline: { open: true, onToggle } });
    const outline = screen.getByRole('navigation', { name: '文档目录' });
    const card = screen.getByTestId('wiki-editor').closest('[data-doc-card]')!;
    expect(outline.closest('aside')?.parentElement).toBe(card.parentElement?.parentElement);
    expect(outline.closest('aside')!.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '收起目录' }));
    expect(onToggle).toHaveBeenCalledOnce();
    view.rerender(<WikiDocCard {...props} outline={{ open: false, onToggle }} />);
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开目录' }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it('其他类型的页面不出目录；不给 outline 的总结也不出', () => {
    renderCard('concepts/共享概念.md', { outline: { open: true, onToggle: vi.fn() } });
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
    renderCard('输出/页头稿.md');
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
  });
});

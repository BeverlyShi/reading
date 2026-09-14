/**
 * WikiDocCard.test.tsx — 文档卡片：卡片头（标题 / chip）、概念实体页的共享横幅三种人数文案、
 * 编辑态切换与只读控制、页尾「出现在这些资料里」、产出页「来自主题」chip。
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
    editable: true,
    review: { state: 'clean', changes: [], busy: false, accept: vi.fn(), revert: vi.fn(), markSeen: vi.fn() },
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
  'questions/研究乙.md': '---\nstatus: 未解答\nbook_ids: [b1]\n---\n\n',
  'questions/研究丙是一个名字很长很长的主题.md': '---\nstatus: 未解答\n---\n\n[[独享概念]]',
  'sources/来源.md': '---\nbook_id: b1\n---\n\n[[共享概念]] [[某个人]]',
  'concepts/共享概念.md': '正文',
  'concepts/独享概念.md': '正文',
  'concepts/无人概念.md': '正文',
  'entities/某个人.md': '正文',
  '输出/稿子.md': '[[研究甲]]\n\n',
};

let index: WikiIndex;
beforeEach(async () => {
  vi.clearAllMocks();
  state.doc.editable = true;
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
  it('多个主题在用：「共享页 · N 个主题在用：」+ 主题 chip，点 chip 打开主题', () => {
    const { props } = renderCard('concepts/共享概念.md');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('概念 · 共享概念');
    expect(banner()).toHaveTextContent('共享页 · 2 个主题在用：研究甲研究乙编辑');
    fireEvent.click(within(banner()).getByRole('button', { name: '研究乙' }));
    expect(props.onOpenTopic).toHaveBeenCalledWith('questions/研究乙.md');
  });

  it('一个主题在用写「目前只有 1 个主题在用」，chip 最多 12 字；没有主题在用写「还没有主题在用」', () => {
    const { view } = renderCard('concepts/独享概念.md');
    expect(banner()).toHaveTextContent('目前只有 1 个主题在用：');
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
    expect(banner()).toHaveTextContent('正在编辑共享页，改动会同步到这 2 个主题：');
    expect(editor()).toHaveAttribute('data-readonly', 'false');

    await act(async () => { fireEvent.click(within(banner()).getByRole('button', { name: '完成' })); });
    expect(state.doc.flush).toHaveBeenCalledOnce();
    expect(state.toast).toHaveBeenCalledWith('已保存，2 个主题里看到的都是新版本');
    expect(banner()).not.toHaveAttribute('data-editing');
    expect(editor()).toHaveAttribute('data-readonly', 'true');
  });

  it('编辑态文案按人数：1 个主题、没有主题；「完成」只写「已保存」', async () => {
    const { view } = renderCard('concepts/独享概念.md');
    fireEvent.click(within(banner()).getByRole('button', { name: '编辑' }));
    expect(banner()).toHaveTextContent('正在编辑 · 目前只有 1 个主题在用：');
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

  it('审查锁定时点了编辑也不开放编辑器', () => {
    state.doc.editable = false;
    renderCard('concepts/共享概念.md');
    fireEvent.click(within(banner()).getByRole('button', { name: '编辑' }));
    expect(editor()).toHaveAttribute('data-readonly', 'true');
  });

  it('页尾「出现在这些资料里」列出资料 chip，点了交给调用方', () => {
    const { props } = renderCard('concepts/共享概念.md');
    const backlinks = screen.getByRole('group', { name: '出现在这些资料里' });
    fireEvent.click(within(backlinks).getByRole('button', { name: '第一本书' }));
    expect(props.onOpenMaterial).toHaveBeenCalledWith('b1');
  });
});

describe('卡片头', () => {
  it('内容总结：标题带书名，chip 写文件路径与「看原文」；不出共享横幅；非只读时可写', () => {
    const { props } = renderCard('sources/来源.md');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('内容总结 · 第一本书');
    expect(screen.getByText('sources/来源.md')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: '共享页' })).not.toBeInTheDocument();
    expect(editor()).toHaveAttribute('data-readonly', 'false');
    fireEvent.click(screen.getByRole('button', { name: '看原文' }));
    expect(props.onOpenOriginal).toHaveBeenCalledWith('b1');
  });

  it('内容总结只读标签不挂可写编辑器', () => {
    renderCard('sources/来源.md', { readOnly: true });
    expect(editor()).toHaveAttribute('data-readonly', 'true');
  });

  it('产出：「产出」chip 与「来自主题」chip，点了回研究笔记', () => {
    const onOpen = vi.fn();
    renderCard('输出/稿子.md', { fromTopic: { rel: 'questions/研究甲.md', title: '研究甲', onOpen } });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('稿子');
    expect(screen.getByText('产出')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '来自主题：研究甲' }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('产出没链到当前主题时不出来源 chip', () => {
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
    renderCard('sources/来源.md', { startEditing: true, onStartedEditing: onSource, readOnly: true });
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

    renderCard('sources/来源.md', { startEditing: true, onStartedEditing: vi.fn() });
    expect(editor()).toHaveAttribute('data-readonly', 'false');
    expect(editor()).toHaveAttribute('data-focus-end', 'true');
  });

  it('没有意图的页面不聚焦', () => {
    renderCard('sources/来源.md');
    expect(editor()).toHaveAttribute('data-focus-end', 'false');
  });
});

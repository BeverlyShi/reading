/**
 * 阅读器三栏（宽屏）：左栏「相关知识」+ 阅读区标签页。
 * 老版面（窄屏退回的正文 + 右侧相关知识栏）的用例仍在 FullScreenReaderPage.test.tsx。
 */

import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import { FullScreenReaderPage } from '../FullScreenReaderPage';

const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  error: null as string | null,
  loading: false,
  wide: true,
  openPage: vi.fn(),
  mountReader: vi.fn(),
  unmountReader: vi.fn(),
}));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: unknown) => unknown) => selector({ books: [
    { id: 'a', format: 'epub', title: '一本书' },
  ] }),
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (selector: (value: unknown) => unknown) => selector({ root: state.root }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, loading: state.loading }),
  useWikiIndexStore: (selector: (value: unknown) => unknown) => selector(state),
}));
vi.mock('@/pages/ReaderPage', () => ({
  ReaderPage: ({ bookId }: { bookId: string }) => {
    useEffect(() => {
      state.mountReader(bookId);
      return () => state.unmountReader(bookId);
    }, [bookId]);
    return <div data-testid="reader">原文 {bookId}</div>;
  },
}));
vi.mock('@/pages/TranscriptReaderPage', () => ({
  TranscriptReaderPage: () => <div>音视频原文</div>,
}));
// 标签里那一页的内容不是这只外壳的事（自带一整套读改存审），只看它被挂上了哪一页
vi.mock('@/components/wiki/PeekColumn', () => ({
  PeekColumn: ({ rel, readOnly }: { rel: string; readOnly?: boolean }) => (
    <div data-testid="peek" data-peek={rel} data-readonly={String(!!readOnly)}>{rel}</div>
  ),
}));

const files = {
  'sources/笔记一.md': '---\nbook_id: a\nrelations:\n  related: [共享概念]\n---\n来源正文',
  'sources/笔记二.md': '---\nbook_id: a\n---\n正文',
  'concepts/共享概念.md': '概念正文',
  'excerpts/某段摘录.md': '---\nbook_id: a\n---\n摘的一段',
};

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  state.root = '/wiki';
  state.indexedRoot = '/wiki';
  state.error = null;
  state.loading = false;
  state.wide = true;
  useAppTopBarStore.setState({ immersive: false });
  state.index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel as keyof typeof files],
  });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: state.wide, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});

function reader(bookId = 'a') {
  return <FullScreenReaderPage bookId={bookId} onBack={() => {}} onOpenPage={state.openPage} />;
}

/** 左栏默认收起，用例要点列表就先展开 */
function expandSide() {
  fireEvent.click(screen.getByRole('button', { name: '展开相关知识' }));
}

describe('阅读器三栏 · 宽屏', () => {
  it('左栏默认收起，收展状态记进 localStorage', () => {
    const view = render(reader());
    expect(screen.getByRole('button', { name: '展开相关知识' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '打开：笔记一' })).not.toBeInTheDocument();

    expandSide();
    expect(screen.getByRole('button', { name: '打开：笔记一' })).toBeInTheDocument();
    expect(localStorage.getItem('readerSideCollapsed')).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: '收起相关知识' }));
    expect(localStorage.getItem('readerSideCollapsed')).toBe('true');
    // 记的是全局一个值：重开一本书照样按它来
    view.unmount();
    localStorage.setItem('readerSideCollapsed', 'false');
    render(reader());
    expect(screen.getByRole('button', { name: '收起相关知识' })).toBeInTheDocument();
  });

  it('点知识页开成新标签并激活，同一条不重复开', () => {
    render(reader());
    expandSide();
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['一本书', '笔记一']);
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('peek')).toHaveTextContent('sources/笔记一.md');
    // 开着的那条在左栏高亮
    expect(screen.getByRole('button', { name: '打开：笔记一' })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: '打开：笔记二' }));
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('摘录页在阅读区直接可写，内容总结仍是只读预览', () => {
    render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：某段摘录' }));
    expect(document.querySelector('[data-peek="excerpts/某段摘录.md"]')).toHaveAttribute('data-readonly', 'false');

    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(document.querySelector('[data-peek="sources/笔记一.md"]')).toHaveAttribute('data-readonly', 'true');
  });

  it('知识页标签能关，正文标签关不掉且始终挂载', () => {
    render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    const original = screen.getByTestId('reader');
    // 切到知识页只是把正文藏起来
    expect(original.parentElement).toHaveAttribute('hidden');

    expect(screen.queryByRole('button', { name: '关闭 一本书' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭 笔记一' }));
    expect(screen.getAllByRole('tab')).toHaveLength(1);
    expect(screen.getByTestId('reader')).toBe(original);
    expect(state.mountReader).toHaveBeenCalledTimes(1);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('沉浸阅读收走左栏与标签条并强制显示正文，退出回到原来的标签', () => {
    render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    const original = screen.getByTestId('reader');

    act(() => useAppTopBarStore.getState().setImmersive(true));
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: '相关知识' })).not.toBeInTheDocument();
    expect(original.parentElement).not.toHaveAttribute('hidden');

    act(() => useAppTopBarStore.getState().setImmersive(false));
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
    expect(original.parentElement).toHaveAttribute('hidden');
    expect(screen.getByTestId('reader')).toBe(original);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('标签布局落在 readerTabs:<书>，重开还在，不碰主题页那套键', async () => {
    const view = render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    await waitFor(() => expect(localStorage.getItem('readerTabs:a')).toContain('sources/笔记一.md'));
    expect(Object.keys(localStorage).filter(key => key.startsWith('pageTabs:'))).toEqual([]);

    view.unmount();
    render(reader());
    await waitFor(() => expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['一本书', '笔记一']));
  });

  it('窄屏退回老版面：不出标签条，右侧仍是相关知识栏', () => {
    state.wide = false;
    render(reader());
    expect(screen.getByTestId('reader')).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    // 老版面那一栏贴在右边（新左栏是 border-r）
    expect(screen.getByRole('complementary', { name: '相关知识' })).toHaveClass('border-l');
  });
});


describe('阅读器三栏 · 拖拽与分栏', () => {
  let geometry: ReturnType<typeof vi.spyOn> | null = null;
  afterEach(() => {
    geometry?.mockRestore();
    geometry = null;
  });

  /**
   * 命中判定读的是 getBoundingClientRect，jsdom 一律给 0，快照就全是空的。
   * 照主题页那套造一套确定几何：内容区 1000×600，各栏标签条平分宽度、高 36，标签一律 100 宽。
   */
  function stubGeometry() {
    const make = (left: number, right: number, top: number, bottom: number) => ({
      left, right, top, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}),
    } as DOMRect);
    geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.tabDropzone !== undefined) return make(0, 1000, 0, 600);
      const strip = this.dataset.tabStrip !== undefined ? this : this.closest<HTMLElement>('[data-tab-strip]');
      if (!strip) return make(0, 0, 0, 0);
      const strips = [...document.querySelectorAll<HTMLElement>('[data-tab-strip]')];
      const paneWidth = 1000 / strips.length;
      const paneLeft = strips.indexOf(strip) * paneWidth;
      if (this === strip) return make(paneLeft, paneLeft + paneWidth, 0, 36);
      const position = [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')].indexOf(this);
      if (position === -1) return make(0, 0, 0, 0);
      return make(paneLeft + position * 100, paneLeft + position * 100 + 100, 0, 36);
    }) as unknown as ReturnType<typeof vi.spyOn>;
  }

  /** 按下某个标签中点，把指针拖到 (x, y)；不松手，投放线还挂着 */
  function dragTo(tabName: RegExp | string, x: number, y: number) {
    const tab = screen.getByRole('tab', { name: tabName });
    const box = tab.getBoundingClientRect();
    fireEvent.pointerDown(tab, { button: 0, clientX: box.left + box.width / 2, clientY: 18 });
    fireEvent.pointerMove(window, { clientX: x, clientY: y });
  }

  /** 阅读区各栏，按它们在 DOM 里的先后（投放高亮那层不算） */
  function paneEls(): HTMLElement[] {
    const zone = document.querySelector('[data-tab-dropzone]')!;
    return [...zone.children].filter(el => !el.hasAttribute('data-drop-edge')) as HTMLElement[];
  }

  /** 各栏标签文字，按 DOM 里的栏顺序 */
  function tabsByPane(): string[][] {
    return paneEls().map(pane => [...pane.querySelectorAll<HTMLElement>('[data-tab-id]')].map(tab => tab.textContent ?? ''));
  }

  function renderWithTabs() {
    const view = render(reader());
    expandSide();
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记二' }));
    return view;
  }

  it('拖到右缘出投放线，松手分成两栏，正文留在它原来那一栏', () => {
    renderWithTabs();
    stubGeometry();
    const original = screen.getByTestId('reader');
    const originalPane = paneEls()[0];

    dragTo(/笔记二/, 950, 300);
    expect(document.querySelector('[data-drop-edge="right"]')).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 950, clientY: 300 });

    expect(tabsByPane()).toEqual([['一本书', '笔记一'], ['笔记二']]);
    // 正文那一栏没动过：还是同一个 DOM 节点、还是第一格，视觉上也在左边
    expect(paneEls()[0]).toBe(originalPane);
    expect(screen.getByTestId('reader')).toBe(original);
    expect(paneEls().map(pane => pane.style.order)).toEqual(['0', '1']);
    expect(state.mountReader).toHaveBeenCalledTimes(1);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('拖到左缘：新栏视觉上在最左，但正文那一栏在 DOM 里没挪位（iframe 不能被搬家）', () => {
    renderWithTabs();
    stubGeometry();
    const original = screen.getByTestId('reader');
    const originalPane = paneEls()[0];

    dragTo(/笔记二/, 40, 300);
    expect(document.querySelector('[data-drop-edge="left"]')).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 40, clientY: 300 });

    // DOM 顺序：正文那一栏恒在第一格；左右只由 CSS order 表达
    expect(tabsByPane()).toEqual([['一本书', '笔记一'], ['笔记二']]);
    expect(paneEls()[0]).toBe(originalPane);
    expect(paneEls().map(pane => pane.style.order)).toEqual(['1', '0']);
    // 这一批最该守住的回归点：正文那棵子树没被重建
    expect(screen.getByTestId('reader')).toBe(original);
    expect(state.mountReader).toHaveBeenCalledTimes(1);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('正文那一栏不给「关闭此栏」，关另一栏收回单栏', () => {
    renderWithTabs();
    stubGeometry();
    const original = screen.getByTestId('reader');
    dragTo(/笔记二/, 950, 300);
    fireEvent.pointerUp(window, { clientX: 950, clientY: 300 });

    const [mainPaneEl, otherPaneEl] = paneEls();
    expect(within(mainPaneEl).queryByRole('button', { name: '关闭此栏' })).toBeNull();
    const closePane = within(otherPaneEl).getByRole('button', { name: '关闭此栏' });

    fireEvent.click(closePane);
    // 关掉的那一栏整栏关掉（它的标签进最近关闭栈，⌘⇧T 能捞回来），正文那栏原样不动
    expect(tabsByPane()).toEqual([['一本书', '笔记一']]);
    expect(screen.queryByRole('button', { name: '关闭此栏' })).toBeNull();
    expect(screen.getByTestId('reader')).toBe(original);
    expect(state.unmountReader).not.toHaveBeenCalled();
  });

  it('标签能拖着换位置，正文标签拖不动', () => {
    renderWithTabs();
    stubGeometry();
    // 笔记一（第 2 格）拖过 笔记二（第 3 格）的中点
    dragTo(/笔记一/, 260, 18);
    fireEvent.pointerUp(window, { clientX: 260, clientY: 18 });
    expect(tabsByPane()).toEqual([['一本书', '笔记二', '笔记一']]);

    // 正文标签不绑拖拽起手：按下拖走什么也不会发生
    dragTo(/一本书/, 950, 300);
    expect(document.querySelector('[data-drop-edge]')).toBeNull();
    fireEvent.pointerUp(window, { clientX: 950, clientY: 300 });
    expect(tabsByPane()).toEqual([['一本书', '笔记二', '笔记一']]);
  });

  it('分栏形状跟着标签一起存盘，重开还是两栏', async () => {
    const view = renderWithTabs();
    stubGeometry();
    dragTo(/笔记二/, 950, 300);
    fireEvent.pointerUp(window, { clientX: 950, clientY: 300 });
    await waitFor(() => expect(JSON.parse(localStorage.getItem('readerTabs:a')!).panes).toHaveLength(2));

    view.unmount();
    render(reader());
    await waitFor(() => expect(tabsByPane()).toEqual([['一本书', '笔记一'], ['笔记二']]));
  });
});

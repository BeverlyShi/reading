/**
 * 阅读器三栏（宽屏）：左栏「相关知识」+ 阅读区标签页，以及资料页并进来的那几件（批 A）——
 * 顶栏动作区、左栏自建入口、可写的知识页标签、离开前 flush。
 * 老版面（窄屏退回的正文 + 右侧相关知识栏）的用例仍在 FullScreenReaderPage.test.tsx。
 */

import { createRef, useEffect, useImperativeHandle } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import type { WikiPageNavigation } from '../WikiPage';
import { FullScreenReaderPage } from '../FullScreenReaderPage';

const state = vi.hoisted(() => ({
  index: null as unknown as WikiIndex,
  root: '/wiki' as string | null,
  indexedRoot: '/wiki' as string | null,
  error: null as string | null,
  loading: false,
  wide: true,
  openPage: vi.fn(),
  openBook: vi.fn(),
  mountReader: vi.fn(),
  unmountReader: vi.fn(),
  loadRoot: vi.fn(async () => {}),
  refreshTree: vi.fn(async () => {}),
  refresh: vi.fn(async () => {}),
  createSummaryPage: vi.fn(async () => 'sources/另一本.md'),
  /** 卡片的 flush 结果：测「存不下就拦住」时改成 false */
  docFlush: vi.fn(async () => true),
  located: vi.fn(),
}));

vi.mock('@/stores/bookStore', () => {
  const books = [
    { id: 'a', format: 'epub', title: '一本书' },
    { id: 'b', format: 'pdf', title: '另一本' },
  ];
  const store = (selector: (value: unknown) => unknown) => selector({ books });
  store.getState = () => ({ books, removeBook: vi.fn() });
  return { useBookStore: store };
});
vi.mock('@/stores/wikiStore', () => {
  const store = (selector: (value: unknown) => unknown) => selector({ root: state.root, tree: [], loadRoot: state.loadRoot, refreshTree: state.refreshTree });
  store.getState = () => ({ root: state.root, tree: [], refreshTree: state.refreshTree });
  return { useWikiStore: store };
});
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndex: () => ({ index: state.index, loading: state.loading }),
  useWikiIndexStore: (selector: (value: unknown) => unknown) => selector({ ...state, refresh: state.refresh }),
}));
vi.mock('@/services/topics/createKnowledge', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/services/topics/createKnowledge')>(),
  createSummaryPage: (...args: unknown[]) => state.createSummaryPage(...(args as [])),
}));
vi.mock('@/pages/ReaderPage', () => ({
  ReaderPage: ({ bookId, locate }: { bookId: string; locate?: string }) => {
    useEffect(() => {
      state.mountReader(bookId);
      return () => state.unmountReader(bookId);
    }, [bookId]);
    return <div data-testid="reader" data-locate={locate ?? ''}>原文 {bookId}</div>;
  },
}));
vi.mock('@/pages/TranscriptReaderPage', () => ({
  TranscriptReaderPage: () => <div>音视频原文</div>,
}));
// 标签里那一页的内容不是这只外壳的事（自带一整套读改存审），只看它被挂上了哪一页、只读不只读、
// 要不要直接进编辑态，以及外壳离开前会不会挨个 flush
vi.mock('@/components/wiki/WikiDocCard', () => ({
  WikiDocCard: ({ rel, readOnly, startEditing, navigationRef, onOpenBook }: {
    rel: string;
    readOnly?: boolean;
    startEditing?: boolean;
    navigationRef?: React.Ref<WikiPageNavigation>;
    onOpenBook?: (bookId: string, opts?: { position?: string }) => void;
  }) => {
    useImperativeHandle(navigationRef, () => ({ flush: state.docFlush }), []);
    return (
      <div data-testid="doc" data-read-only={String(!!readOnly)} data-editing={String(!!startEditing)}>
        {rel}
        <button onClick={() => onOpenBook?.('b', { position: 'para:2' })}>点书角标</button>
      </div>
    );
  },
}));

const files = {
  'sources/笔记一.md': '---\nbook_id: a\nrelations:\n  related: [共享概念]\n---\n来源正文',
  'sources/笔记二.md': '---\nbook_id: a\n---\n正文',
  'concepts/共享概念.md': '概念正文',
  'excerpts/某段摘录.md': '---\nbook_id: a\n---\n摘的一段',
  // 三个主题都收了第一本书：顶栏只显示前两个，第三个折进「…」
  'questions/主题甲.md': '---\nbook_ids:\n  - a\nstatus: exploring\n---\n甲',
  'questions/主题乙.md': '---\nbook_ids:\n  - a\nstatus: exploring\n---\n乙',
  'questions/主题丙.md': '---\nbook_ids:\n  - a\nstatus: exploring\n---\n丙',
};

let slot: HTMLDivElement;

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  state.root = '/wiki';
  state.indexedRoot = '/wiki';
  state.error = null;
  state.loading = false;
  state.wide = true;
  slot = document.createElement('div');
  document.body.appendChild(slot);
  useAppTopBarStore.setState({ immersive: false, actionsSlot: slot });
  state.docFlush.mockImplementation(async () => true);
  state.createSummaryPage.mockImplementation(async () => 'sources/另一本.md');
  state.index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel as keyof typeof files],
  });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: state.wide, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});

function reader(bookId = 'a', navigationRef?: React.Ref<WikiPageNavigation>, locate?: string) {
  return (
    <FullScreenReaderPage
      bookId={bookId}
      navigationRef={navigationRef}
      onBack={() => {}}
      onOpenPage={state.openPage}
      onOpenBook={state.openBook}
      onDeleted={() => {}}
      locate={locate}
      onLocated={state.located}
    />
  );
}

/** 左栏现在默认展开；个别用例要从收起态开始就先点一下收起 */
function collapseSide() {
  fireEvent.click(screen.getByRole('button', { name: '收起相关知识' }));
}

describe('阅读器三栏 · 宽屏', () => {
  it('左栏默认展开（它接了资料页左栏的角色），收展状态记进 localStorage', () => {
    const view = render(reader());
    expect(screen.getByRole('button', { name: '打开：笔记一' })).toBeInTheDocument();

    collapseSide();
    expect(localStorage.getItem('readerSideCollapsed')).toBe('true');
    expect(screen.queryByRole('button', { name: '打开：笔记一' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '展开相关知识' }));
    expect(localStorage.getItem('readerSideCollapsed')).toBe('false');
    // 记的是全局一个值：重开一本书照样按它来
    view.unmount();
    localStorage.setItem('readerSideCollapsed', 'true');
    render(reader());
    expect(screen.getByRole('button', { name: '展开相关知识' })).toBeInTheDocument();
  });

  it('点知识页开成新标签并激活，同一条不重复开', () => {
    render(reader());
    expect(screen.getAllByRole('tab')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['一本书', '笔记一']);
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('doc')).toHaveTextContent('sources/笔记一.md');
    // 开着的那条在左栏高亮
    expect(screen.getByRole('button', { name: '打开：笔记一' })).toHaveAttribute('aria-current', 'page');

    fireEvent.click(screen.getByRole('button', { name: '打开：笔记二' }));
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('左栏点开摘录页：开出来的标签直接可写', () => {
    render(reader());
    fireEvent.click(screen.getByRole('button', { name: '打开：某段摘录' }));
    const doc = screen.getByTestId('doc');
    expect(doc).toHaveTextContent('excerpts/某段摘录.md');
    expect(doc).toHaveAttribute('data-read-only', 'false');
  });

  it('知识页标签能关，正文标签关不掉且始终挂载', () => {
    render(reader());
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
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    await waitFor(() => expect(localStorage.getItem('readerTabs:a')).toContain('sources/笔记一.md'));
    expect(Object.keys(localStorage).filter(key => key.startsWith('pageTabs:'))).toEqual([]);

    view.unmount();
    render(reader());
    await waitFor(() => expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['一本书', '笔记一']));
  });

  it('知识页标签里点书角标：位置原样交给外壳', async () => {
    render(reader());
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    fireEvent.click(within(screen.getByTestId('doc')).getByRole('button', { name: '点书角标' }));
    await waitFor(() => expect(state.openBook).toHaveBeenCalledWith('b', { position: 'para:2' }));
  });

  it('外壳递来待跳转位置：交给阅读器并切回正文标签，阅读器不重挂', () => {
    const view = render(reader());
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'true');

    view.rerender(reader('a', undefined, 'para:3'));
    expect(screen.getByTestId('reader')).toHaveAttribute('data-locate', 'para:3');
    expect(screen.getByRole('tab', { name: /笔记一/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true');
    // 只是换了个位置：EPUB / PDF 那棵子树不该重来一遍
    expect(state.mountReader).toHaveBeenCalledTimes(1);
  });

  it('上次停在知识页标签：带位置进来，标签恢复完仍把焦点交回正文', async () => {
    // 先留下一套「活动标签是摘录页」的现场（写盘有 300ms 节流）
    const first = render(reader());
    fireEvent.click(screen.getByRole('button', { name: '打开：某段摘录' }));
    await waitFor(() => expect(localStorage.getItem('readerTabs:a')).toContain('某段摘录'));
    first.unmount();

    render(reader('a', undefined, 'para:3'));
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
    // 恢复把摘录页重新激活过，待跳转位置要把正文再切回来
    expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /某段摘录/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('reader')).toHaveAttribute('data-locate', 'para:3');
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


describe('阅读器三栏 · 资料页并进来的能力（批 A）', () => {
  it('顶栏动作区：所在主题最多两个 chip + 「…」（不报数）、放进主题、「···」里有阅读设置', () => {
    render(reader());
    const actions = within(slot);
    // 三个主题只显示两个，多出来的折成「…」，不写数字
    const group = actions.getByRole('group', { name: '所在主题' });
    expect(within(group).getAllByTitle(/^主题/)).toHaveLength(2);
    expect(within(group).getByRole('button', { name: '…' })).toHaveAttribute('title', '查看全部所在主题');
    expect(group).not.toHaveTextContent(/\+\d/);
    expect(actions.getByRole('button', { name: '放进主题' })).toBeInTheDocument();

    fireEvent.click(actions.getByRole('button', { name: /更多操作/ }));
    expect(screen.getByRole('menuitem', { name: '阅读设置' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '放进主题…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '删除资料' })).toBeInTheDocument();
    // 资料页退役前那一项本批不接，阅读里不出
    expect(screen.queryByRole('menuitem', { name: '打开资料页' })).toBeNull();
  });

  it('点主题 chip 跳主题页（先存正文）；没有主题时显示「未归类」，PDF 不出「阅读设置」', async () => {
    render(reader());
    const chip = within(within(slot).getByRole('group', { name: '所在主题' })).getAllByTitle(/^主题/)[0];
    fireEvent.click(chip);
    await waitFor(() => expect(state.openPage).toHaveBeenCalledWith(`questions/${chip.textContent}.md`));

    render(reader('b'));
    const actions = within(slot);
    expect(actions.getAllByText('未归类')).not.toHaveLength(0);
    fireEvent.click(actions.getAllByRole('button', { name: /更多操作/ })[1]);
    expect(screen.queryByRole('menuitem', { name: '阅读设置' })).toBeNull();
  });

  it('左栏「写一篇」建出内容总结，开成可写、直接进编辑态的标签', async () => {
    render(reader('b'));
    fireEvent.click(screen.getByRole('button', { name: /内容总结 · 未收录/ }));
    await waitFor(() => expect(state.createSummaryPage).toHaveBeenCalledOnce());

    const doc = await screen.findByTestId('doc');
    expect(doc).toHaveTextContent('sources/另一本.md');
    expect(doc).toHaveAttribute('data-editing', 'true');
    expect(doc).toHaveAttribute('data-read-only', 'false');
  });

  it('左栏点知识页开出来的标签可写（不再是只读预览）', () => {
    render(reader());
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));
    expect(screen.getByTestId('doc')).toHaveAttribute('data-read-only', 'false');
  });

  it('离开前逐张 flush；任一张存不下就拦住不走', async () => {
    const navigation = createRef<WikiPageNavigation>();
    render(reader('a', navigation));
    fireEvent.click(screen.getByRole('button', { name: '打开：笔记一' }));

    await expect(navigation.current!.flush()).resolves.toBe(true);
    expect(state.docFlush).toHaveBeenCalledOnce();

    state.docFlush.mockImplementation(async () => false);
    await expect(navigation.current!.flush()).resolves.toBe(false);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMemo, useState } from 'react';
import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/platform', () => ({ convertFileSrc: (path: string) => path, pathForFile: (file: File) => `/d/${file.name}` }));
vi.mock('@/services/sources/fileAccess', () => ({ imageThumb: vi.fn(async () => '') }));

const importState = vi.hoisted(() => ({
  items: [] as Array<Record<string, unknown>>,
  flashBookId: null as string | null,
  remove: vi.fn(),
  retry: vi.fn(),
}));
vi.mock('@/stores/treeImportStore', () => ({
  useTreeImportStore: (select: (state: typeof importState) => unknown) => select(importState),
}));

import { TopicFileTree, type TopicFileTreeProps } from '../TopicFileTree';
import { sortTopicTree, type TopicTreeNode, type TreeOrder } from '../topicTreeModel';

const page = (name: string, dir = 't'): TopicTreeNode => ({ kind: 'page', rel: `${dir}/${name}.md`, name, pageType: 'output' });
const NODES: TopicTreeNode[] = [
  { kind: 'folder', rel: 't/报告', name: '报告', children: [] },
  page('甲'), page('乙'), page('丙'),
];

function setup(overrides: Partial<TopicFileTreeProps> = {}) {
  const handlers = {
    onOpen: vi.fn(), onMove: vi.fn(), onDeleteMany: vi.fn(), onDropFiles: vi.fn(),
  };
  render(
    <TopicFileTree
      topicDir="t" title="主题" status={'未解答'} nodes={NODES} activeRel={null} // i18n-exception: 页头 status 的落盘值
      onGoHome={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onAsk={vi.fn()} onNewSummary={vi.fn()}
      onNewFolder={vi.fn(async () => null)} onImport={vi.fn()}
      {...handlers}
      {...overrides}
    />,
  );
  return handlers;
}

const rowOf = (name: string) => screen.getByRole('button', { name }).closest('[role="treeitem"]') as HTMLElement;
const selectedRows = () => screen.getAllByRole('treeitem').filter(row => row.getAttribute('aria-selected') === 'true').map(row => row.textContent);

function fileTransfer(name: string) {
  const file = new File(['x'], name);
  return { types: ['Files'], files: [file], items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) }], dropEffect: '' };
}

beforeEach(() => {
  importState.items = [];
  importState.flashBookId = null;
  localStorage.clear();
});

describe('TopicFileTree 多选', () => {
  it('单击打开；Cmd / Shift 单击只选不打开', () => {
    const { onOpen } = setup();
    fireEvent.click(screen.getByRole('button', { name: '甲' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '丙' }), { metaKey: true });
    expect(selectedRows()).toEqual(expect.arrayContaining(['甲', '丙']));
    fireEvent.click(screen.getByRole('button', { name: '乙' }), { shiftKey: true });
    expect(selectedRows()).toEqual(['甲', '乙', '丙']);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('Esc 取消多选，只读树不能多选', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: '甲' }), { metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '乙' }), { metaKey: true });
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Escape' });
    expect(selectedRows()).toEqual([]);
  });

  it('拖选中的一行整组进文件夹；拖没选中的只拖它', async () => {
    const onMove = vi.fn(async () => null);
    setup({ onMove });
    fireEvent.click(screen.getByRole('button', { name: '甲' }), { metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '乙' }), { metaKey: true });
    const dataTransfer = { types: ['text/plain'], setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' };
    fireEvent.dragStart(rowOf('乙'), { dataTransfer });
    expect(dataTransfer.setDragImage).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.drop(rowOf('报告'), { dataTransfer }); });
    // 等动画播完才真的挪
    expect(onMove).not.toHaveBeenCalled();
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    expect(onMove.mock.calls[0]).toEqual([expect.arrayContaining([NODES[1], NODES[2]]), 't/报告']);

    fireEvent.dragStart(rowOf('丙'), { dataTransfer });
    await act(async () => { fireEvent.drop(rowOf('报告'), { dataTransfer }); });
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(2));
    expect(onMove.mock.calls[1]).toEqual([[NODES[3]], 't/报告']);
  });
});

describe('TopicFileTree 松手先变样', () => {
  const dataTransfer = { types: ['text/plain'], setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' };

  it('拖到文件夹：后台还没挪完，行已经在文件夹下面了；失败就回原位', async () => {
    let finish!: (value: string[] | null) => void;
    const onMove = vi.fn(() => new Promise<string[] | null>(resolve => { finish = resolve; }));
    const nodes: TopicTreeNode[] = [{ kind: 'folder', rel: 't/报告', name: '报告', children: [] }, page('甲')];
    setup({ onMove, nodes });
    fireEvent.dragStart(rowOf('甲'), { dataTransfer });
    await act(async () => { fireEvent.drop(rowOf('报告'), { dataTransfer }); });
    expect(document.querySelector('[data-tree-rel="t/报告/甲.md"]')).not.toBeNull();
    await waitFor(() => expect(onMove).toHaveBeenCalled());
    await act(async () => { finish(null); });
    // 退场动画播完才从文档里拿掉
    await waitFor(() => expect(document.querySelector('[data-tree-rel="t/报告/甲.md"]')).toBeNull());
    expect(document.querySelector('[data-tree-rel="t/甲.md"]')).not.toBeNull();
  });

  it('批量删除：确认后交给外层', async () => {
    const onDeleteMany = vi.fn(async () => true);
    setup({ onDeleteMany });
    fireEvent.click(screen.getByRole('button', { name: '甲' }), { metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '乙' }), { metaKey: true });
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'Backspace', metaKey: true });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '删除' })); });
    expect(document.querySelector('[data-tree-rel="t/甲.md"]')?.closest('[data-tree-rel]')?.getAttribute('aria-busy') ?? null).toBeNull();
    await waitFor(() => expect(onDeleteMany).toHaveBeenCalled());
    expect(onDeleteMany.mock.calls[0]).toEqual([[NODES[1], NODES[2]]]);
  });
});

describe('TopicFileTree 拖入导入', () => {
  it('拖到文件夹上出落点提示，松手交给导入；拖到文件上落进它所在的文件夹', () => {
    const { onDropFiles } = setup();
    const dataTransfer = fileTransfer('新.pdf');
    fireEvent.dragOver(rowOf('报告'), { dataTransfer });
    expect(screen.getByRole('status')).toHaveTextContent('松手导入到「报告」');
    fireEvent.drop(rowOf('报告'), { dataTransfer });
    expect(onDropFiles).toHaveBeenLastCalledWith([{ path: '/d/新.pdf', name: '新.pdf', size: 1, isDir: false }], 't/报告');
    fireEvent.drop(rowOf('甲'), { dataTransfer });
    expect(onDropFiles).toHaveBeenLastCalledWith(expect.anything(), 't');
  });

  it('占位行点了不打开、拖不动；失败的能重试和移除', () => {
    importState.items = [{ id: 'x', dir: 't', name: '坏', format: 'pdf', size: 1, status: 'failed', error: '读不出' }];
    const { onOpen } = setup();
    fireEvent.click(screen.getByRole('button', { name: /坏/ }));
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /坏/ }).closest('[role="treeitem"]')).toHaveAttribute('draggable', 'false');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(importState.retry).toHaveBeenCalledWith('x');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(importState.remove).toHaveBeenCalledWith('x');
  });

  it('只读树不接受拖入', () => {
    const { onDropFiles } = setup({ readOnly: true });
    fireEvent.drop(rowOf('报告'), { dataTransfer: fileTransfer('新.pdf') });
    expect(onDropFiles).not.toHaveBeenCalled();
  });
});

describe('TopicFileTree 首页入口与改名', () => {
  it('首页不占标签：停在首页时顶上的主题名标成当前页，点它回首页', () => {
    const onGoHome = vi.fn();
    const { unmount } = render(
      <TopicFileTree
        topicDir="t" title="主题" status={'未解答'} nodes={NODES} activeRel={null} homeActive // i18n-exception: 页头 status 的落盘值
        onGoHome={onGoHome} onOpen={vi.fn()} onMove={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onAsk={vi.fn()} onNewSummary={vi.fn()}
        onNewFolder={vi.fn(async () => null)} onImport={vi.fn()}
      />,
    );
    const home = screen.getByTitle('回到主题首页');
    expect(home.getAttribute('aria-current')).toBe('page');
    fireEvent.click(home);
    expect(onGoHome).toHaveBeenCalledTimes(1);
    unmount();
    setup();
    expect(screen.getByTitle('回到主题首页').getAttribute('aria-current')).toBeNull();
  });

  it('树外发起的改名还在落盘时，那一行先显示新名字', () => {
    setup({ pendingOps: [{ kind: 'rename', from: 't/甲.md', to: 't/丁.md', name: '丁', node: NODES[1] }] });
    expect(screen.queryByRole('button', { name: '甲' })).toBeNull();
    expect(rowOf('丁').getAttribute('data-tree-rel')).toBe('t/丁.md');
  });
});

describe('TopicFileTree 资料的菜单', () => {
  const book = (extra: Partial<Extract<TopicTreeNode, { kind: 'book' }>> = {}): TopicTreeNode => ({
    kind: 'book', rel: 't/书.pdf', name: '书', bookId: 'b1', format: 'pdf', unseen: false, fileRel: 't/书.pdf', ...extra,
  });
  const menuOf = async (node: TopicTreeNode) => {
    setup({ nodes: [node], onOpenBeside: vi.fn(), canRename: () => true });
    expect(screen.queryByRole('img', { name: '原文只读' })).toBeNull();
    // 右键菜单：新建 + 这一行的全部操作（「⋯」只留重命名和删除）
    fireEvent.contextMenu(screen.getByRole('button', { name: '书' }));
    return (await screen.findAllByRole('menuitem')).map(item => item.textContent);
  };

  it('不再有锁；只在本主题：重命名、问助手、删除，没有「在旁边打开」', async () => {
    const items = await menuOf(book());
    expect(items).toContain('重命名');
    expect(items).toContain('删除');
    expect(items).not.toContain('从本主题移除');
    expect(items.some(text => text?.includes('旁边'))).toBe(false);
  });

  it('别的主题也在用、或本主题只是引用：叫「从本主题移除」', async () => {
    expect(await menuOf(book({ shared: true }))).toContain('从本主题移除');
  });

  it('替身行同样是「从本主题移除」', async () => {
    expect(await menuOf(book({ reference: true, rel: 't/书 引用.md', fileRel: 'B/书.pdf' }))).toContain('从本主题移除');
  });
});

describe('TopicFileTree 新建与落点', () => {
  const items = async () => (await screen.findAllByRole('menuitem')).map(item => item.textContent);

  it('行尾「⋯」只有重命名和删除', async () => {
    setup({ canRename: () => true, onOpenBeside: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: '甲 的更多操作' }));
    expect(await items()).toEqual(['重命名', '删除']);
  });

  it('右键空白处只有新建，落在根目录', async () => {
    setup();
    fireEvent.contextMenu(screen.getByRole('tree'));
    expect(await items()).toEqual(['新建页面', '新建文件夹', '导入文件…']);
    expect(screen.getByText('放在主题根目录')).toBeInTheDocument();
  });

  it('文件夹行上的「+」：建在这个文件夹里', async () => {
    const onNewSummary = vi.fn();
    setup({ onNewSummary });
    fireEvent.click(screen.getByRole('button', { name: '在「报告」里新建' }));
    expect(await screen.findByText('放在「报告」里')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: '新建页面' }));
    expect(onNewSummary).toHaveBeenCalledWith('t/报告', expect.any(Function));
  });

  it('新建文件夹先原地起名：重名就地提示不落盘，Esc 当没发生，回车才建', async () => {
    const onNewFolder = vi.fn(async (dir: string, name: string) => `${dir}/${name}`);
    setup({ onNewFolder });
    const start = async () => {
      fireEvent.click(screen.getByRole('button', { name: '新建' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: '新建文件夹' }));
      return screen.findByRole('textbox', { name: '新建文件夹' });
    };
    let input = await start();
    expect(input).toHaveValue('新建文件夹');
    fireEvent.keyDown(input, { key: 'Escape' });
    // 退场走 AnimatePresence，等它摘掉
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '新建文件夹' })).toBeNull());
    expect(onNewFolder).not.toHaveBeenCalled();

    input = await start();
    fireEvent.change(input, { target: { value: '报告' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveTextContent('这里已经有「报告」了');
    expect(onNewFolder).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '笔记' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(onNewFolder).toHaveBeenCalledWith('t', '笔记');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '新建文件夹' })).toBeNull());
  });

  it('多选后右键「用所选新建文件夹」：起完名字，所选挪进去', async () => {
    const onNewFolder = vi.fn(async (dir: string, name: string) => `${dir}/${name}`);
    const onMove = vi.fn(async () => null);
    setup({ onNewFolder, onMove });
    fireEvent.click(screen.getByRole('button', { name: '甲' }), { metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '乙' }), { metaKey: true });
    fireEvent.contextMenu(screen.getByRole('button', { name: '乙' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '用所选新建文件夹' }));
    const input = await screen.findByRole('textbox', { name: '新建文件夹' });
    fireEvent.change(input, { target: { value: '草稿' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    expect(onNewFolder).toHaveBeenCalledWith('t', '草稿');
    await waitFor(() => expect(onMove).toHaveBeenCalled(), { timeout: 2000 });
    const [moved, dir] = onMove.mock.calls[0] as unknown as [TopicTreeNode[], string];
    expect(dir).toBe('t/草稿');
    expect(moved.map(node => node.name)).toEqual(['甲', '乙']);
  });
});

describe('TopicFileTree 名字悬停提示', () => {
  const hover = (name: string) => fireEvent.pointerEnter(screen.getByRole('button', { name }), { pointerType: 'mouse', buttons: 0 });

  it('名字被截断时，停一会儿弹出全名；名字完整的不弹', async () => {
    vi.useFakeTimers();
    try {
      setup({ nodes: [page('一个特别特别长的页面标题'), page('短')] });
      const long = screen.getByRole('button', { name: '一个特别特别长的页面标题' }).querySelector('[data-tree-name]') as HTMLElement;
      Object.defineProperty(long, 'scrollWidth', { configurable: true, value: 300 });
      Object.defineProperty(long, 'clientWidth', { configurable: true, value: 120 });

      hover('短');
      await act(async () => { vi.advanceTimersByTime(600); });
      expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();

      fireEvent.pointerLeave(screen.getByRole('button', { name: '短' }));
      hover('一个特别特别长的页面标题');
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
      await act(async () => { vi.advanceTimersByTime(400); });
      expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toContain('一个特别特别长的页面标题');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('TopicFileTree 混排与拖动排序', () => {
  const dataTransfer = { types: ['text/plain'], setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' };
  const folderNode = (rel: string, children: TopicTreeNode[] = []): TopicTreeNode => ({ kind: 'folder', rel, name: rel.split('/').pop()!, children });
  const clone = (nodes: readonly TopicTreeNode[]): TopicTreeNode[] => nodes.map(node => (node.kind === 'folder' ? { ...node, children: clone(node.children) } : node));
  const BASE: TopicTreeNode[] = [
    folderNode('t/01 a', [page('x1', 't/01 a'), page('x2', 't/01 a')]),
    page('02 c'),
    folderNode('t/10 b'),
    page('学习指南'),
  ];

  /** 外层：记着顺序、按它把树排好（WikiPage 的样子） */
  function Harness(props: Partial<TopicFileTreeProps> & { onOrder?: (dir: string, names: string[]) => void }) {
    const [order, setOrder] = useState<TreeOrder>(new Map());
    const nodes = useMemo(() => sortTopicTree('t', clone(props.nodes ?? BASE), order), [order, props.nodes]);
    return (
      <TopicFileTree
        topicDir="t" title="主题" status={'未解答'} activeRel={null} // i18n-exception: 页头 status 的落盘值
        onGoHome={vi.fn()} onOpen={vi.fn()} onMove={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} onAsk={vi.fn()} onNewSummary={vi.fn()}
        onNewFolder={vi.fn(async () => null)} onImport={vi.fn()}
        {...props}
        nodes={nodes}
        order={order}
        onOrderChange={(dir, names) => { props.onOrder?.(dir, names); setOrder(prev => new Map(prev).set(dir, names)); }}
      />
    );
  }

  const visible = () => screen.getAllByRole('treeitem').map(row => row.querySelector('[data-tree-name]')?.textContent);
  /** jsdom 量不出行高：给行一个 28px 高的框，好按停的高度分落点 */
  const sized = (row: HTMLElement) => {
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 28, left: 0, width: 200, bottom: 28, right: 200, x: 0, y: 0, toJSON: () => ({}) });
    return row;
  };
  const dragAt = (kind: 'dragOver' | 'drop', row: HTMLElement, clientY: number) => {
    const event = createEvent[kind](row, { dataTransfer });
    Object.defineProperty(event, 'clientY', { value: clientY });
    fireEvent(row, event);
  };

  it('文件夹和页面混在一起按名字自然排序', () => {
    render(<Harness />);
    expect(visible()).toEqual(['01 a', '02 c', '10 b', '学习指南']);
  });

  it('拖到两项之间：插入处出横线，松手后顺序被记住', async () => {
    const onOrder = vi.fn();
    const onMove = vi.fn();
    render(<Harness onOrder={onOrder} onMove={onMove} />);
    fireEvent.dragStart(rowOf('学习指南'), { dataTransfer });
    // 停在「01 a」的上沿：插到它前面
    dragAt('dragOver', sized(rowOf('01 a')), 3);
    expect(screen.getByTestId('tree-insert-line')).toBeInTheDocument();
    await act(async () => { dragAt('drop', rowOf('01 a'), 3); });
    expect(screen.queryByTestId('tree-insert-line')).toBeNull();
    expect(onOrder).toHaveBeenLastCalledWith('t', ['学习指南.md', '01 a', '02 c.md', '10 b']);
    expect(visible()).toEqual(['学习指南', '01 a', '02 c', '10 b']);
    // 同一层换位置不挪盘
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('文件行下半 = 插到它后面；多选一起拖保持原来的相对顺序', async () => {
    const onOrder = vi.fn();
    render(<Harness onOrder={onOrder} />);
    fireEvent.click(screen.getByRole('button', { name: '学习指南' }), { metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: '01 a' }), { metaKey: true });
    fireEvent.dragStart(rowOf('学习指南'), { dataTransfer });
    await act(async () => { dragAt('drop', sized(rowOf('02 c')), 20); });
    expect(onOrder).toHaveBeenLastCalledWith('t', ['02 c.md', '01 a', '学习指南.md', '10 b']);
  });

  it('落在文件夹行中间算挪进去（放到最后），上下边缘算插到前后', async () => {
    const onMove = vi.fn(async () => null);
    const onOrder = vi.fn();
    render(<Harness onMove={onMove} onOrder={onOrder} />);
    fireEvent.dragStart(rowOf('学习指南'), { dataTransfer });
    dragAt('dragOver', sized(rowOf('10 b')), 14);
    // 中间：文件夹垫蓝底，不画横线
    expect(screen.queryByTestId('tree-insert-line')).toBeNull();
    expect(rowOf('10 b').className).toContain('bg-link/10');
    await act(async () => { dragAt('drop', rowOf('10 b'), 14); });
    expect(onOrder).toHaveBeenLastCalledWith('t/10 b', ['学习指南.md']);
    await waitFor(() => expect(onMove).toHaveBeenCalledTimes(1));
    expect(onMove.mock.calls[0]).toEqual([[expect.objectContaining({ rel: 't/学习指南.md' })], 't/10 b']);
  });

  it('跨层插到别的文件夹里的某个位置：按插入处理，名字按落盘后的算', async () => {
    const onMove = vi.fn(async () => null);
    const onOrder = vi.fn();
    localStorage.setItem('wenji.topicTreeOpen:t', JSON.stringify(['t/01 a']));
    render(<Harness onMove={onMove} onOrder={onOrder} />);
    fireEvent.dragStart(rowOf('学习指南'), { dataTransfer });
    // 「x2」的上半：插到「x1」「x2」之间
    await act(async () => { dragAt('drop', sized(rowOf('x2')), 5); });
    expect(onOrder).toHaveBeenLastCalledWith('t/01 a', ['x1.md', '学习指南.md', 'x2.md']);
    await waitFor(() => expect(onMove).toHaveBeenCalledWith([expect.objectContaining({ rel: 't/学习指南.md' })], 't/01 a'));
  });

  it('文件夹不能插进自己里面', () => {
    const onOrder = vi.fn();
    localStorage.setItem('wenji.topicTreeOpen:t', JSON.stringify(['t/01 a']));
    render(<Harness onOrder={onOrder} />);
    fireEvent.dragStart(rowOf('01 a'), { dataTransfer });
    dragAt('dragOver', sized(rowOf('x2')), 5);
    expect(screen.queryByTestId('tree-insert-line')).toBeNull();
    dragAt('drop', rowOf('x2'), 5);
    expect(onOrder).not.toHaveBeenCalled();
  });

  it('改名前先把这一层现在的顺序记下，改名后位置不变', () => {
    const onOrder = vi.fn();
    const onRename = vi.fn();
    render(<Harness onOrder={onOrder} onRename={onRename} canRename={() => true} />);
    fireEvent.contextMenu(screen.getByRole('button', { name: '学习指南' }));
    return screen.findByRole('menuitem', { name: '重命名' }).then(item => {
      fireEvent.click(item);
      const input = screen.getByRole('textbox', { name: '学习指南' });
      fireEvent.change(input, { target: { value: '总览' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onOrder).toHaveBeenCalledWith('t', ['01 a', '02 c.md', '10 b', '学习指南.md']);
      expect(onRename).toHaveBeenCalledWith(expect.objectContaining({ rel: 't/学习指南.md' }), '总览');
      expect(onOrder.mock.invocationCallOrder[0]).toBeLessThan(onRename.mock.invocationCallOrder[0]);
    });
  });

  it('新建页面、新建文件夹记在落点文件夹的最后，起名那一行也在最后', async () => {
    const onOrder = vi.fn();
    const onNewSummary = vi.fn((dir: string, onPlanned?: (rel: string) => void) => { onPlanned?.(`${dir}/未命名页面.md`); });
    // 落盘一直没回来：树里先挂着的那一行就是新文件夹
    const onNewFolder = vi.fn(() => new Promise<string | null>(() => {}));
    render(<Harness onOrder={onOrder} onNewSummary={onNewSummary} onNewFolder={onNewFolder} />);

    fireEvent.click(screen.getByRole('button', { name: '新建' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '新建页面' }));
    expect(onOrder).toHaveBeenLastCalledWith('t', ['01 a', '02 c.md', '10 b', '学习指南.md', '未命名页面.md']);

    fireEvent.click(screen.getByRole('button', { name: '新建' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '新建文件夹' }));
    const input = await screen.findByRole('textbox', { name: '新建文件夹' });
    const rows = [...document.querySelectorAll('[data-tree-rel]')].map(el => el.getAttribute('data-tree-rel'));
    expect(rows[rows.length - 1]).toMatch(/new-folder$/);
    fireEvent.change(input, { target: { value: '00 先读' } });
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }); });
    // 这里的外层没把新页面挂进树，所以这一层只有原来四项 + 新文件夹
    expect(onOrder).toHaveBeenLastCalledWith('t', ['01 a', '02 c.md', '10 b', '学习指南.md', '00 先读']);
    // 名字排在最前也不被自动排过去
    await waitFor(() => expect(visible().slice(-1)).toEqual(['00 先读']));
  });
});

describe('TopicFileTree 虚拟列表', () => {
  const many = Array.from({ length: 600 }, (_, i) => page(`页${String(i).padStart(3, '0')}`));

  it('只挂视野附近的行，按下标绝对定位（步长 29）', () => {
    setup({ nodes: many });
    const rows = screen.getAllByRole('treeitem');
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.length).toBeLessThan(100);
    const third = rowOf('页002').parentElement as HTMLElement;
    expect(third.style.position).toBe('absolute');
    expect(third.style.top).toBe('58px');
  });

  it('打开的文件在视野外：滚到那一行并挂上它', () => {
    setup({ nodes: many, activeRel: 't/页500.md' });
    const tree = screen.getByRole('tree');
    expect(tree.scrollTop).toBeGreaterThan(500 * 29 - 2000);
    act(() => { fireEvent.scroll(tree); });
    expect(rowOf('页500').getAttribute('aria-selected')).toBe('true');
  });
});

/**
 * CluePanel.test — 输出页线索面板 · 星图
 *
 * 盯的是「点哪里图怎么变」：内圈换支线、外圈换回忆卡、下钻与面包屑、跟随光标与手动点击谁说了算。
 * 坐标口径由 cluePanelGraph 的测试守，这里只认结构与交互。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// 读盘走 Rust，测试里换成内存桩；wiki 根同样喂桩值
const readFile = vi.hoisted(() => vi.fn(async () => ''));
vi.mock('@/services/wiki/wikiService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readFile,
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (sel: (s: { root: string | null }) => unknown) => sel({ root: '/wiki' }),
}));
vi.mock('sonner', () => ({ toast: vi.fn() }));

// jsdom 没有 ResizeObserver，浮层定位与面板量宽都要它
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const { CluePanel } = await import('@/components/wiki/CluePanel');
const { buildWikiIndex } = await import('@/services/wiki/wikiIndex');
type WikiIndex = import('@/services/wiki/wikiIndex').WikiIndex;
type WikiIndexPorts = import('@/services/wiki/wikiIndex').WikiIndexPorts;
type WikiEntry = import('@/services/wiki/wikiService').WikiEntry;

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;

const OUT = '输出/文章.md';
const CORE = 'concepts/核心概念.md';
const SIDE = 'concepts/配角概念.md';
const CONFLICT = 'concepts/对立概念.md';

const FILES: Record<string, string> = {
  [OUT]: '开头引用 [[核心概念]] 与 [[配角概念]]。',
  [CORE]: page([
    'relations:',
    '  conflicts_with:',
    '    - 对立概念',
    '  related:',
    '    - 邻近概念',
    '    - 配角概念',
  ].join('\n'), '核心概念的第一段解释。'),
  [SIDE]: page('', '配角概念的第一段解释。'),
  [CONFLICT]: page([
    'relations:',
    '  related:',
    '    - 远方概念',
  ].join('\n')),
  'concepts/邻近概念.md': page(''),
  'concepts/远方概念.md': page(''),
};

async function renderPanel(files: Record<string, string> = FILES, cursorRels?: string[], out = OUT) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(files));
  const onOpenPage = vi.fn();
  const onCite = vi.fn();
  const onBrowse = vi.fn();
  const onOpenMap = vi.fn();
  const panel = (rels?: string[]) => (
    <CluePanel
      outputRel={out}
      index={index}
      onOpenPage={onOpenPage}
      onCite={onCite}
      onBrowse={onBrowse}
      cursorRels={rels}
      onOpenMap={onOpenMap}
    />
  );
  const view = render(panel(cursorRels));
  // 光标挪到别的段落：重渲染换一套 cursorRels
  const moveCursor = (rels: string[]) => view.rerender(panel(rels));
  return { onOpenPage, onCite, onBrowse, onOpenMap, moveCursor };
}

/** 图上的某个节点；ring 不给就不挑圈（同一页可能内外圈各有一个） */
const node = (rel: string, ring?: 0 | 1 | 2) =>
  document.querySelector(
    `[data-clue-node="${rel}"]${ring === undefined ? '' : `[data-clue-ring="${ring}"]`}`,
  ) as HTMLElement | null;

const recallText = () => screen.getByTestId('clue-recall').textContent ?? '';
const crumbs = () => [...document.querySelectorAll('[data-clue-crumb]')] as HTMLElement[];

describe('CluePanel', () => {
  it('空星图也保留地图入口，点击不会打开知识页', async () => {
    const { onOpenMap, onOpenPage } = await renderPanel({ [OUT]: '还没有引用。' });
    fireEvent.click(screen.getByRole('button', { name: '打开知识库地图' }));
    expect(onOpenMap).toHaveBeenCalledOnce();
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it('星图钻取后仍使用同一地图入口，不把面包屑圆心传成入口页面', async () => {
    const { onOpenMap } = await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '以它为中心' }));
    fireEvent.click(screen.getByRole('button', { name: '打开知识库地图' }));
    expect(onOpenMap.mock.calls).toHaveLength(1);
    expect(onOpenMap).not.toHaveBeenCalledWith(CORE);
  });

  it('一页都还没引用：出空态与「浏览知识库」', async () => {
    const { onBrowse } = await renderPanel({ [OUT]: '还什么都没写。' });
    expect(screen.getByText(/这里会浮现与它相关的线索/)).toBeTruthy();
    fireEvent.click(screen.getByText('浏览知识库'));
    expect(onBrowse).toHaveBeenCalled();
  });

  it('圆心是本篇，内圈是已引用的那两页，回忆卡先讲第一页', async () => {
    await renderPanel();
    expect(node(OUT, 0)!.textContent).toContain('文章');
    expect(node(CORE, 1)).toBeTruthy();
    expect(node(SIDE, 1)).toBeTruthy();
    expect(recallText()).toContain('核心概念');
    expect(recallText()).toContain('已引用');
  });

  it('关系 chip 说人话，不露磁盘键名', async () => {
    await renderPanel();
    expect(recallText()).toContain('冲突 · 对立概念');
    expect(recallText()).toContain('相关 · 邻近概念');
    expect(document.body.textContent).not.toContain('conflicts_with');
    expect(document.body.textContent).not.toContain('depends_on');
  });

  it('点内圈节点：外圈换成它的邻居', async () => {
    await renderPanel();
    // 初始 active 是第一页，外圈是核心概念的邻居
    expect(node(CONFLICT, 2)).toBeTruthy();
    fireEvent.click(node(SIDE, 1)!);
    expect(node(CONFLICT, 2)).toBeNull();
    // 配角概念只和核心概念相关，一跳外就剩它
    expect(node(CORE, 2)).toBeTruthy();
    expect(recallText()).toContain('配角概念');
  });

  it('点外圈节点：回忆卡换成它，标着「未引用」', async () => {
    await renderPanel();
    fireEvent.click(node(CONFLICT, 2)!);
    expect(recallText()).toContain('对立概念');
    expect(recallText()).toContain('未引用');
  });

  it('「引用进正文」把那一页交给正文', async () => {
    const { onCite } = await renderPanel();
    fireEvent.click(node(CONFLICT, 2)!);
    fireEvent.click(screen.getByText('引用进正文'));
    expect(onCite).toHaveBeenCalledWith(expect.objectContaining({ title: '对立概念' }));
  });

  it('「打开页面」开预览栏', async () => {
    const { onOpenPage } = await renderPanel();
    fireEvent.click(screen.getByText('打开页面'));
    expect(onOpenPage).toHaveBeenCalledWith(CORE);
  });

  it('「以它为中心」下钻一级，面包屑点回去就退回本篇', async () => {
    await renderPanel();
    fireEvent.click(node(CONFLICT, 2)!);
    fireEvent.click(screen.getByText('以它为中心'));
    expect(crumbs()).toHaveLength(2);
    expect(node(CONFLICT, 0)).toBeTruthy();
    // 下钻之后内圈是它的邻居
    expect(node('concepts/远方概念.md', 1)).toBeTruthy();

    fireEvent.click(crumbs()[0]);
    expect(crumbs()).toHaveLength(1);
    expect(node(OUT, 0)).toBeTruthy();
    expect(recallText()).toContain('文章');
  });

  it('跟随光标：光标所在段落引用了谁就选中谁', async () => {
    const { moveCursor } = await renderPanel(FILES, [SIDE]);
    expect(recallText()).toContain('配角概念');
    moveCursor([CORE]);
    expect(recallText()).toContain('核心概念');
    // 挪到没有引用的段落：保持不动，不清空
    moveCursor([]);
    expect(recallText()).toContain('核心概念');
  });

  it('关掉跟随：光标再挪也不接管', async () => {
    const { moveCursor } = await renderPanel(FILES, [SIDE]);
    fireEvent.click(screen.getByRole('button', { name: /跟随光标/ }));
    moveCursor([CORE]);
    expect(recallText()).toContain('配角概念');
  });

  it('带出处引过的页：回忆卡把那一段原话读出来', async () => {
    // 缓存按 rel 记，换一篇输出才不会吃到别的用例读过的空内容
    const OUT2 = '输出/带出处.md';
    const files: Record<string, string> = {
      ...FILES,
      [OUT2]: '开头引用 [[核心概念#^k3f9a2]] 与 [[配角概念]]。',
      [CORE]: page('', '核心概念的第一段解释。\n\n被引的就是这一段。 ^k3f9a2'),
    };
    readFile.mockImplementation(async (...args: unknown[]) => files[args[1] as string] ?? '');
    await renderPanel(files, undefined, OUT2);
    await waitFor(() => expect(recallText()).toContain('被引的就是这一段。'));
    readFile.mockImplementation(async () => '');
  });

  it('点过之后光标没挪窝：手动选中说了算', async () => {
    const { moveCursor } = await renderPanel(FILES, [CORE]);
    fireEvent.click(node(SIDE, 1)!);
    expect(recallText()).toContain('配角概念');
    moveCursor([CORE]);
    expect(recallText()).toContain('配角概念');
    // 光标真挪了窝才重新接管
    moveCursor([]);
    moveCursor([CORE]);
    expect(recallText()).toContain('核心概念');
  });
});

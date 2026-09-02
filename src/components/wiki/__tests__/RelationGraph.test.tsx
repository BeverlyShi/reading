import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

import { RelationGraph } from '@/components/wiki/RelationGraph';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

// 书名查询走 DB（Tauri），测试里桩掉：bk-1 在书库，bk-gone 已被删
const books = vi.hoisted(() => ({ getBookDigests: vi.fn() }));
vi.mock('@/services/bookService', () => ({ getBookDigests: books.getBookDigests }));

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;

const CENTER = 'questions/中心问题.md';

const FILES: Record<string, string> = {
  [CENTER]: page([
    'status: 部分回答',
    'relations:',
    '  parent:',
    '    - 上级问题',
    '  related:',
    '    - 平行问题',
  ].join('\n'), '正文引了 [[某本书]]、[[失踪的书]] 与 [[概念A]]。'),
  'questions/上级问题.md': page(''),
  'questions/平行问题.md': page(''),
  'sources/某本书.md': page('book_id: bk-1'),
  'sources/失踪的书.md': page('book_id: bk-gone'),
  'concepts/概念A.md': page(''),
};

async function renderGraph(files: Record<string, string> = FILES, rel = CENTER) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(files));
  const onOpenPage = vi.fn();
  const onOpenBook = vi.fn();
  const view = render(
    <RelationGraph page={index.byRel.get(rel)!} index={index} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />,
  );
  return { onOpenPage, onOpenBook, container: view.container };
}

/** 节点外壳（挂淡化 class 的那层） */
const shell = (title: string) => screen.getAllByText(title)[0].closest('[data-node]') as HTMLElement;

/** 同一页在图上的所有节点外壳（紧凑卡 + 放大浮层各一份） */
const shells = (rel: string) => [...document.querySelectorAll(`[data-node="${rel}"]`)] as HTMLElement[];

const tooltips = () => screen.queryAllByTestId('graph-tooltip').map(el => el.textContent);

describe('RelationGraph', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    books.getBookDigests.mockResolvedValue([{ id: 'bk-1', title: '某本书原文', topicId: null }]);
  });

  it('放射状：中心 + 邻居环绕，没有入链/出链分区', async () => {
    await renderGraph();
    expect(screen.getByText('局部关系图')).toBeTruthy();
    expect(screen.queryByText('入链')).toBeNull();
    expect(screen.queryByText('出链')).toBeNull();
    expect(screen.getByText('中心问题')).toBeTruthy();
    expect(screen.getByText('上级问题')).toBeTruthy();
    expect(screen.getByText('平行问题')).toBeTruthy();
    expect(screen.getAllByTestId('relation-graph-edges').length).toBeGreaterThan(0);
  });

  it('两侧邻居合成一份：同一页只出一个节点，留更强的那种关系', async () => {
    // 上级问题既是本页的 parent（入链侧），又被本页正文链到（出链侧）
    const files = {
      ...FILES,
      [CENTER]: page('relations:\n  parent:\n    - 上级问题', '正文也引了 [[上级问题]]。'),
    };
    await renderGraph(files);
    expect(screen.getAllByText('上级问题').length).toBe(1);
    expect(shells('questions/上级问题.md').length).toBe(1);
  });

  it('点节点跳转', async () => {
    const { onOpenPage } = await renderGraph();
    fireEvent.click(screen.getByText('上级问题'));
    expect(onOpenPage).toHaveBeenCalledWith('questions/上级问题.md');
  });

  it('问题页两个视图：默认只出问题邻居，切到素材才出来源与概念', async () => {
    await renderGraph();
    expect(screen.getByText('上级问题')).toBeTruthy();
    expect(screen.getByText('平行问题')).toBeTruthy();
    expect(screen.queryByText('概念A')).toBeNull();
    expect(screen.queryByText('某本书')).toBeNull();

    fireEvent.click(screen.getByText('素材'));
    expect(screen.getByText('概念A')).toBeTruthy();
    expect(screen.getByText('某本书')).toBeTruthy();
    expect(screen.queryByText('上级问题')).toBeNull();
  });

  it('非问题页：单视图不过滤，没有切换控件', async () => {
    await renderGraph(FILES, 'concepts/概念A.md');
    expect(screen.queryByText('素材')).toBeNull();
    expect(screen.getByText('中心问题')).toBeTruthy();
  });

  it('hover 邻居：其余节点淡化，线上浮出关系文字', async () => {
    await renderGraph();
    const hovered = shell('平行问题');
    fireEvent.mouseEnter(hovered);
    expect(hovered.className).not.toContain('opacity-25');
    expect(shell('上级问题').className).toContain('opacity-25');
    expect(screen.getByText('related')).toBeTruthy();

    fireEvent.mouseLeave(hovered);
    expect(shell('上级问题').className).not.toContain('opacity-25');
    expect(screen.queryByText('related')).toBeNull();
  });

  it('hover 正文链接的邻居：只淡化与出标题卡，线上不浮关系文字', async () => {
    await renderGraph();
    fireEvent.click(screen.getByText('素材'));
    const hovered = shell('概念A');
    fireEvent.mouseEnter(hovered);
    expect(shell('某本书').className).toContain('opacity-25');
    expect(tooltips()).toEqual(['概念A']);
    expect(screen.queryByText('正文链接')).toBeNull();
  });

  it('hover 节点：浮出完整标题的 tooltip，移开即收', async () => {
    await renderGraph();
    expect(tooltips()).toEqual([]);

    const hovered = shell('平行问题');
    fireEvent.mouseEnter(hovered);
    expect(tooltips()).toEqual(['平行问题']);

    fireEvent.mouseLeave(hovered);
    expect(tooltips()).toEqual([]);
  });

  it('hover 中心节点：只出标题卡，邻居不淡化', async () => {
    await renderGraph();
    const center = screen.getByText('中心问题').parentElement as HTMLElement;
    fireEvent.mouseEnter(center);
    expect(tooltips()).toEqual(['中心问题']);
    expect(shell('上级问题').className).not.toContain('opacity-25');

    fireEvent.mouseLeave(center);
    expect(tooltips()).toEqual([]);
  });

  it('来源节点下挂原文 chip：点它开书，不跳来源页', async () => {
    const { onOpenPage, onOpenBook } = await renderGraph();
    expect(books.getBookDigests).toHaveBeenCalledWith(expect.arrayContaining(['bk-1', 'bk-gone']));
    fireEvent.click(screen.getByText('素材'));
    const chip = await screen.findByText('某本书原文');
    fireEvent.click(chip);
    expect(onOpenBook).toHaveBeenCalledWith('bk-1');
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it('书已不在书库：chip 出灰态，不可点', async () => {
    const { onOpenBook } = await renderGraph();
    fireEvent.click(screen.getByText('素材'));
    const chip = await screen.findByText('原文（已不在书库）');
    expect(chip.closest('button')).toBeNull();
    fireEvent.click(chip);
    expect(onOpenBook).not.toHaveBeenCalled();
  });

  it('来源页做中心时自己也带原文 chip', async () => {
    const { onOpenBook } = await renderGraph(FILES, 'sources/某本书.md');
    fireEvent.click(await screen.findByText('某本书原文'));
    expect(onOpenBook).toHaveBeenCalledWith('bk-1');
  });

  it('没有 book_id 的页面不查书库', async () => {
    await renderGraph(FILES, 'concepts/概念A.md');
    expect(screen.getByText('中心问题')).toBeTruthy();
    expect(books.getBookDigests).not.toHaveBeenCalled();
  });

  it('超上限才出「还有 N 个」，点开是列表', async () => {
    const files: Record<string, string> = { [CENTER]: page('') };
    for (let i = 0; i < 14; i++) {
      files[`questions/引用${String(i).padStart(2, '0')}.md`] = page('', '链到 [[中心问题]]。');
    }
    const { onOpenPage } = await renderGraph(files);
    fireEvent.click(screen.getByText('还有 2 个 · 展开为列表'));
    fireEvent.click(screen.getByTitle('questions/引用13.md'));
    expect(onOpenPage).toHaveBeenCalledWith('questions/引用13.md');
  });

  it('不超上限时不出「还有 N 个」', async () => {
    await renderGraph();
    expect(screen.queryByText(/还有 \d+ 个/)).toBeNull();
  });

  it('零邻居出空态', async () => {
    await renderGraph({ [CENTER]: page(''), 'questions/别人.md': page('') });
    expect(screen.getByText('暂无关联页面')).toBeTruthy();
  });

  it('放大版：出图例，Esc 可关', async () => {
    await renderGraph();
    fireEvent.click(screen.getByLabelText('放大关系图'));
    // 「问题」视图下没有来源节点，图例的「原文」不会与 chip 占位文案撞
    expect(screen.getByText(/以「中心问题」为中心的一跳邻域/)).toBeTruthy();
    expect(screen.getByText('父子')).toBeTruthy();
    expect(screen.getByText('conflicts_with')).toBeTruthy();
    expect(screen.getByText('实体')).toBeTruthy();
    expect(screen.getByText('原文')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText(/以「中心问题」为中心的一跳邻域/)).toBeNull();
  });

  it('放大版跟随当前视图：切素材后浮层里也是素材邻居', async () => {
    await renderGraph();
    fireEvent.click(screen.getByText('素材'));
    fireEvent.click(screen.getByLabelText('放大关系图'));
    // 卡片与浮层各一份
    expect(screen.getAllByText('概念A').length).toBe(2);
    expect(screen.queryByText('上级问题')).toBeNull();
  });

  it('放大版点节点：跳转并关闭浮层', async () => {
    const { onOpenPage } = await renderGraph();
    fireEvent.click(screen.getByLabelText('放大关系图'));
    const nodes = shells('questions/上级问题.md');
    fireEvent.click(nodes[nodes.length - 1].querySelector('button')!);
    expect(onOpenPage).toHaveBeenCalledWith('questions/上级问题.md');
    expect(screen.queryByText(/以「中心问题」为中心的一跳邻域/)).toBeNull();
  });

  describe('输出页', () => {
    const OUTPUT_FILES = { ...FILES, '输出/一篇文章.md': '正文引了 [[概念A]] 与 [[中心问题]]。\n' };

    it('输出节点是方角，连它的边走主色虚线', async () => {
      const { container } = await renderGraph(OUTPUT_FILES, 'concepts/概念A.md');
      const node = shell('一篇文章').querySelector('button')!;
      expect(node.className).toContain('rounded-[4px]');
      // 两个邻居里只有输出那条边换线型，另一条（中心问题）仍是正文链接的灰线
      const edges = [...container.querySelectorAll('[data-testid="relation-graph-edges"] path')] as SVGPathElement[];
      const primary = edges.filter(e => e.style.stroke === 'var(--primary)');
      expect(primary).toHaveLength(1);
      expect(primary[0].style.strokeDasharray).toBe('2 3');
    });

    it('问题页两个视图里都出得来', async () => {
      await renderGraph(OUTPUT_FILES);
      // 默认停在「问题」视图，「我把这个问题写进哪篇了」在这里就得看见
      expect(screen.getByText('一篇文章')).toBeTruthy();
      fireEvent.click(screen.getByText('素材'));
      expect(screen.getByText('一篇文章')).toBeTruthy();
    });

    it('图例多一条「被输出引用」', async () => {
      await renderGraph(OUTPUT_FILES);
      fireEvent.click(screen.getByLabelText('放大关系图'));
      expect(screen.getByText('被输出引用')).toBeTruthy();
      expect(screen.getByText('输出')).toBeTruthy();
    });
  });

  it('放大版点原文 chip：开书并关闭浮层', async () => {
    const { onOpenBook, onOpenPage } = await renderGraph();
    fireEvent.click(screen.getByText('素材'));
    fireEvent.click(screen.getByLabelText('放大关系图'));
    const chips = await screen.findAllByText('某本书原文');
    fireEvent.click(chips[chips.length - 1]);
    expect(onOpenBook).toHaveBeenCalledWith('bk-1');
    expect(onOpenPage).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/以「中心问题」为中心的一跳邻域/)).toBeNull());
  });
});

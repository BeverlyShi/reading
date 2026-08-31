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
  render(
    <RelationGraph page={index.byRel.get(rel)!} index={index} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />,
  );
  return { onOpenPage, onOpenBook };
}

describe('RelationGraph', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    books.getBookDigests.mockResolvedValue([{ id: 'bk-1', title: '某本书原文', topicId: null }]);
  });

  it('紧凑版：出入链分区各出标签与节点，连线层存在', async () => {
    await renderGraph();
    expect(screen.getByText('局部关系图')).toBeTruthy();
    expect(screen.getByText('入链')).toBeTruthy();
    expect(screen.getByText('出链')).toBeTruthy();
    expect(screen.getByText('中心问题')).toBeTruthy();
    expect(screen.getByText('上级问题')).toBeTruthy();
    expect(screen.getByText('平行问题')).toBeTruthy();
    expect(screen.getAllByTestId('relation-graph-edges').length).toBeGreaterThan(0);
  });

  it('点节点跳转', async () => {
    const { onOpenPage } = await renderGraph();
    fireEvent.click(screen.getByText('上级问题'));
    expect(onOpenPage).toHaveBeenCalledWith('questions/上级问题.md');
  });

  it('问题页不分视角：没有切换控件，概念与来源邻居同图可见', async () => {
    await renderGraph();
    expect(screen.queryByText('文章')).toBeNull();
    expect(screen.getByText('概念A')).toBeTruthy();
    expect(screen.getByText('某本书')).toBeTruthy();
    expect(screen.getByText('上级问题')).toBeTruthy();
  });

  it('来源节点下挂原文 chip：点它开书，不跳来源页', async () => {
    const { onOpenPage, onOpenBook } = await renderGraph();
    expect(books.getBookDigests).toHaveBeenCalledWith(expect.arrayContaining(['bk-1', 'bk-gone']));
    const chip = await screen.findByText('某本书原文');
    fireEvent.click(chip);
    expect(onOpenBook).toHaveBeenCalledWith('bk-1');
    expect(onOpenPage).not.toHaveBeenCalled();
  });

  it('书已不在书库：chip 出灰态，不可点', async () => {
    const { onOpenBook } = await renderGraph();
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

  it('超 12 个才出「还有 N 个」，点开是列表', async () => {
    const files: Record<string, string> = { [CENTER]: page('') };
    for (let i = 0; i < 14; i++) {
      files[`questions/引用${String(i).padStart(2, '0')}.md`] = page('', '链到 [[中心问题]]。');
    }
    const { onOpenPage } = await renderGraph(files);
    const more = screen.getByText('还有 2 个 · 展开为列表');
    fireEvent.click(more);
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

  it('放大版：三列 + 图例，Esc 可关', async () => {
    await renderGraph();
    // 先等书名落位：chip 的占位文案与图例的「原文」同字，同时在场会撞
    await screen.findByText('某本书原文');
    fireEvent.click(screen.getByLabelText('放大关系图'));
    // 三列的列标签 + 图例（5 种线型 + 4 类节点色 + 原文）
    expect(screen.getAllByText('入链').length).toBe(2);
    expect(screen.getByText('父子')).toBeTruthy();
    expect(screen.getByText('conflicts_with')).toBeTruthy();
    expect(screen.getByText('实体')).toBeTruthy();
    expect(screen.getByText('原文')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText(/以「中心问题」为中心的一跳邻域/)).toBeNull();
  });

  it('放大版点节点：跳转并关闭浮层', async () => {
    const { onOpenPage } = await renderGraph();
    fireEvent.click(screen.getByLabelText('放大关系图'));
    fireEvent.click(screen.getByTitle('questions/上级问题.md · 父子'));
    expect(onOpenPage).toHaveBeenCalledWith('questions/上级问题.md');
    expect(screen.queryByText(/以「中心问题」为中心的一跳邻域/)).toBeNull();
  });

  it('放大版点原文 chip：开书并关闭浮层', async () => {
    const { onOpenBook, onOpenPage } = await renderGraph();
    fireEvent.click(screen.getByLabelText('放大关系图'));
    const chips = await screen.findAllByText('某本书原文');
    fireEvent.click(chips[chips.length - 1]);
    expect(onOpenBook).toHaveBeenCalledWith('bk-1');
    expect(onOpenPage).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText(/以「中心问题」为中心的一跳邻域/)).toBeNull());
  });
});

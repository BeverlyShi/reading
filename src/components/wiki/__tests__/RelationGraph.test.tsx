import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { RelationGraph } from '@/components/wiki/RelationGraph';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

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
  ].join('\n'), '正文引了 [[某本书]] 与 [[概念A]]。'),
  'questions/上级问题.md': page(''),
  'questions/平行问题.md': page(''),
  'sources/某本书.md': page(''),
  'concepts/概念A.md': page(''),
};

async function renderGraph(files: Record<string, string> = FILES, rel = CENTER) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(files));
  const onOpenPage = vi.fn();
  render(<RelationGraph page={index.byRel.get(rel)!} index={index} onOpenPage={onOpenPage} />);
  return { onOpenPage };
}

describe('RelationGraph', () => {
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

  it('切到文章视角：只剩来源、入链区收起、标签改支撑来源', async () => {
    await renderGraph();
    // 问题视角下概念与来源都不上图
    expect(screen.queryByText('某本书')).toBeNull();
    fireEvent.click(screen.getByText('文章'));
    expect(screen.getByText('某本书')).toBeTruthy();
    expect(screen.queryByText('上级问题')).toBeNull();
    expect(screen.queryByText('入链')).toBeNull();
    expect(screen.getByText('支撑来源')).toBeTruthy();
    // 概念页不属于两种视角中的任何一种
    expect(screen.queryByText('概念A')).toBeNull();
  });

  it('非问题页不出视角切换，画全部类型邻居', async () => {
    await renderGraph(FILES, 'concepts/概念A.md');
    expect(screen.queryByText('文章')).toBeNull();
    expect(screen.getByText('中心问题')).toBeTruthy();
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
    fireEvent.click(screen.getByLabelText('放大关系图'));
    // 三列的列标签 + 图例（5 种线型 + 4 类节点色）
    expect(screen.getAllByText('入链').length).toBe(2);
    expect(screen.getByText('父子')).toBeTruthy();
    expect(screen.getByText('conflicts_with')).toBeTruthy();
    expect(screen.getByText('实体')).toBeTruthy();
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
});

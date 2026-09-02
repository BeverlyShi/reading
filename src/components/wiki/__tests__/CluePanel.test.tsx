import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { CluePanel } from '@/components/wiki/CluePanel';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;

const OUT = '输出/文章.md';
const SIDE = 'concepts/配角概念.md';

const FILES: Record<string, string> = {
  [OUT]: '开头引用 [[核心概念]] 与 [[配角概念]]。',
  'concepts/核心概念.md': page([
    'relations:',
    '  conflicts_with:',
    '    - 对立概念',
    '  related:',
    '    - 邻近概念',
  ].join('\n'), '核心概念的第一段解释。'),
  [SIDE]: page('', '配角概念的第一段解释。'),
  'concepts/对立概念.md': page([
    'relations:',
    '  related:',
    '    - 远方概念',
  ].join('\n')),
  'concepts/邻近概念.md': page(''),
  'concepts/远方概念.md': page(''),
};

async function renderPanel(files: Record<string, string> = FILES, cursorRels?: string[]) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(files));
  const onOpenPage = vi.fn();
  const onCite = vi.fn();
  const onBrowse = vi.fn();
  const panel = (rels?: string[]) => (
    <CluePanel
      outputRel={OUT}
      index={index}
      onOpenPage={onOpenPage}
      onCite={onCite}
      onBrowse={onBrowse}
      cursorRels={rels}
    />
  );
  const view = render(panel(cursorRels));
  // 光标挪到别的段落：重渲染换一套 cursorRels
  const moveCursor = (rels: string[]) => view.rerender(panel(rels));
  return { onOpenPage, onCite, onBrowse, moveCursor };
}

/** 图上的某个节点（按钮本身） */
const node = (rel: string) =>
  document.querySelector(`[data-clue-node="${rel}"] button`) as HTMLElement | null;

describe('CluePanel', () => {
  it('一页都还没引用：出空态与「浏览知识库」', async () => {
    const { onBrowse } = await renderPanel({ [OUT]: '还什么都没写。' });
    expect(screen.getByText(/这里会浮现与它相关的线索/)).toBeTruthy();
    fireEvent.click(screen.getByText('浏览知识库'));
    expect(onBrowse).toHaveBeenCalled();
  });

  it('有引用时聚焦第一页，列表出它的邻居与摘要', async () => {
    await renderPanel();
    expect(screen.getByText('已引用 2')).toBeTruthy();
    expect(screen.getByText('核心概念 的关联')).toBeTruthy();
    expect(screen.getByText('conflicts_with')).toBeTruthy();
    // 图上一个、列表里一个
    expect(screen.getAllByText('对立概念')).toHaveLength(2);
  });

  it('输出文档自己不出现在线索里', async () => {
    await renderPanel();
    // 这篇输出引用了核心概念，反过来它也是核心概念的邻居，但线索里不该看见自己
    expect(screen.queryByText('文章')).toBeNull();
  });

  it('点已引用那一排的小点：换焦点', async () => {
    await renderPanel();
    fireEvent.click(screen.getByTitle('配角概念'));
    expect(screen.getByText('配角概念 的关联')).toBeTruthy();
  });

  it('点候选节点：往右再长一跳', async () => {
    await renderPanel();
    expect(node('concepts/远方概念.md')).toBeNull();
    fireEvent.click(node('concepts/对立概念.md')!);
    expect(node('concepts/远方概念.md')).toBeTruthy();
    // 再点一次收回去
    fireEvent.click(node('concepts/对立概念.md')!);
    expect(node('concepts/远方概念.md')).toBeNull();
  });

  it('光标停在哪一段，焦点就跟到哪一页', async () => {
    await renderPanel(FILES, [SIDE]);
    expect(screen.getByText('配角概念 的关联')).toBeTruthy();
  });

  it('点过之后光标没挪窝：手动焦点说了算', async () => {
    await renderPanel(FILES, ['concepts/核心概念.md']);
    fireEvent.click(screen.getByTitle('配角概念'));
    expect(screen.getByText('配角概念 的关联')).toBeTruthy();
  });

  it('光标挪到别的段落：无引用的保持不动，有引用的重新接管', async () => {
    const { moveCursor } = await renderPanel(FILES, ['concepts/核心概念.md']);
    fireEvent.click(screen.getByTitle('配角概念'));
    moveCursor([]);
    expect(screen.getByText('配角概念 的关联')).toBeTruthy();
    moveCursor(['concepts/核心概念.md']);
    expect(screen.getByText('核心概念 的关联')).toBeTruthy();
  });

  it('列表里的「引用」把那一页交给正文', async () => {
    const { onCite } = await renderPanel();
    fireEvent.click(screen.getByLabelText('引用 对立概念'));
    expect(onCite).toHaveBeenCalledWith(expect.objectContaining({ title: '对立概念' }));
  });

  it('节点悬停浮出「引用」「打开」', async () => {
    const { onCite, onOpenPage } = await renderPanel();
    const box = document.querySelector('[data-clue-node="concepts/邻近概念.md"]') as HTMLElement;
    fireEvent.mouseEnter(box);
    fireEvent.click(screen.getByLabelText('引用'));
    fireEvent.click(screen.getByLabelText('打开'));
    expect(onCite).toHaveBeenCalledWith(expect.objectContaining({ title: '邻近概念' }));
    expect(onOpenPage).toHaveBeenCalledWith('concepts/邻近概念.md');
  });
});

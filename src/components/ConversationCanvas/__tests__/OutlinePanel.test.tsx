/** OutlinePanel 只读目录：结构编辑统一留在画布岛与卡片。 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useCanvasStore } from '@/stores/canvasStore';
import type { CanvasCluster, CanvasIsland, CanvasMaterial } from '@/services/canvasService';

const loadMaterialsByClusters = vi.fn<(ids: string[]) => Promise<CanvasMaterial[]>>();
vi.mock('@/services/canvas/materials', () => ({
  loadMaterialsByClusters: (ids: string[]) => loadMaterialsByClusters(ids),
}));

const { OutlinePanel } = await import('../OutlinePanel');

let seq = 0;
const island = (id: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: null, projectId: 'topic', title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, orderIndex: 1000, createdAt: seq++, ...over,
});
const cluster = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: null, projectId: 'topic', sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});

function seed(over: { islands?: CanvasIsland[]; clusters?: CanvasCluster[]; topic?: boolean } = {}) {
  useCanvasStore.setState({
    islands: over.islands ?? [],
    clusters: over.clusters ?? [],
    nodes: [],
    edges: [],
    scope: over.topic === false ? { kind: 'book', id: 'book' } : { kind: 'project', id: 'topic' },
    activeClusterId: null,
    pendingFocusClusterId: null,
    changeMarkClusterIds: new Set(),
    latestOutlineChange: null,
    detailClusterId: null,
  });
}

beforeEach(() => {
  seq = 0;
  loadMaterialsByClusters.mockReset();
  loadMaterialsByClusters.mockResolvedValue([]);
});

describe('OutlinePanel · 轻量目录', () => {
  it('保留层级浏览与画布定位，不提供第二套编辑入口', () => {
    seed({
      islands: [island('chapter', { title: '阅读方法' })],
      clusters: [
        cluster('claim', { title: '检视阅读值得先做', islandId: 'chapter' }),
        cluster('question', { title: '略读能否替代通读？', parentClusterId: 'claim', nodeKind: 'question' }),
      ],
    });
    render(<OutlinePanel />);

    expect(screen.getByText('一、阅读方法')).toBeTruthy();
    expect(screen.getByText('略读能否替代通读？').closest('div')?.className).toContain('--canvas-question-bg');
    expect(screen.queryByTitle('章节操作')).toBeNull();
    expect(screen.queryByTitle('调整位置')).toBeNull();

    fireEvent.doubleClick(screen.getByText('检视阅读值得先做'));
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByText('检视阅读值得先做'));
    expect(useCanvasStore.getState().activeClusterId).toBe('claim');
    expect(useCanvasStore.getState().pendingFocusClusterId).toBe('claim');
  });

  it('章节与子树仍可折叠', () => {
    seed({
      islands: [island('chapter', { title: '章节' })],
      clusters: [
        cluster('parent', { title: '父观点', islandId: 'chapter' }),
        cluster('child', { title: '子观点', parentClusterId: 'parent' }),
      ],
    });
    render(<OutlinePanel />);

    fireEvent.click(screen.getByText('一、章节'));
    expect(screen.queryByText('父观点')).toBeNull();
    fireEvent.click(screen.getByText('一、章节'));
    fireEvent.click(screen.getByTitle('折叠'));
    expect(screen.queryByText('子观点')).toBeNull();
  });

  it('待整理区保持独立目录段，不成为章节', () => {
    seed({
      islands: [
        island('chapter', { title: '正式章节' }),
        island('inbox', { title: '待整理区', kind: 'inbox', orderIndex: null }),
      ],
      clusters: [
        cluster('placed', { title: '章内观点', islandId: 'chapter' }),
        cluster('loose', { title: '待整理观点', islandId: 'inbox' }),
      ],
    });
    render(<OutlinePanel />);

    expect(screen.getByText('一、正式章节')).toBeTruthy();
    expect(screen.queryByText('二、待整理区')).toBeNull();
    expect(screen.getByText('待整理观点')).toBeTruthy();
  });

  it('保留整纲与单章文章生成入口', () => {
    seed({
      islands: [island('chapter', { title: '睡眠债' })],
      clusters: [cluster('claim', { title: '补觉无法完全逆转损伤', islandId: 'chapter' })],
    });
    render(<OutlinePanel />);

    expect(screen.getByTestId('outline-draft-entry').hasAttribute('disabled')).toBe(false);
    expect(screen.getByTitle('生成本章草稿').hasAttribute('disabled')).toBe(false);
  });

  it('有材料的节点出「N 条材料」入口，点击打开该节点的内容卡', async () => {
    loadMaterialsByClusters.mockResolvedValue([
      { id: 'm1', clusterId: 'claim', content: '实验：先检视再精读', role: null, sourceMessageId: null, createdAt: 1 },
      { id: 'm2', clusterId: 'claim', content: '案例：三小时读完一本方法书', role: null, sourceMessageId: null, createdAt: 2 },
    ]);
    seed({
      islands: [island('chapter', { title: '阅读方法' })],
      clusters: [
        cluster('claim', { title: '检视阅读值得先做', islandId: 'chapter' }),
        cluster('bare', { title: '没有材料的观点', islandId: 'chapter' }),
      ],
    });
    render(<OutlinePanel />);

    const entry = await screen.findByText('2 条材料');
    expect(screen.queryByText('0 条材料')).toBeNull();
    fireEvent.click(entry);
    await waitFor(() => expect(useCanvasStore.getState().detailClusterId).toBe('claim'));
  });

  it('单书镜头不开放文章生成', () => {
    seed({
      topic: false,
      islands: [island('chapter')],
      clusters: [cluster('claim', { islandId: 'chapter' })],
    });
    render(<OutlinePanel />);
    expect(screen.getByTestId('outline-draft-entry').hasAttribute('disabled')).toBe(true);
  });
});

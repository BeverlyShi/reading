/**
 * OutlinePanel.test.tsx — 研究侧栏大纲（大纲 2.0 · 阶段 3b 第一批）
 *
 * 验收：观点 / 问题双形态（问题走暖色、两者都不上类型标签）、材料折叠入口取数
 * （canvas_materials 优先、旧卡回退节点详情）、关系行只在起点观点下出现一次、
 * 待整理区归集（inbox 哨兵岛 + 无岛簇）、点击行/关系行定位画布。
 * 真实 store，材料服务打桩（非 Tauri 下本就返回空，这里给出有行的那一路）。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useCanvasStore } from '@/stores/canvasStore';
import type {
  CanvasCluster, CanvasEdge, CanvasIsland, CanvasMaterial, CanvasNode,
} from '@/services/canvasService';

const loadMaterialsByClusters = vi.fn<(ids: string[]) => Promise<CanvasMaterial[]>>();
vi.mock('@/services/canvas/materials', () => ({
  loadMaterialsByClusters: (ids: string[]) => loadMaterialsByClusters(ids),
}));

const { OutlinePanel } = await import('../OutlinePanel');

let seq = 0;
const island = (id: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: 'b', projectId: null, title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, orderIndex: 1000, createdAt: seq++, ...over,
});
const clu = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});
const material = (id: string, clusterId: string, content: string): CanvasMaterial => ({
  id, clusterId, content, role: null, sourceMessageId: null, orderIndex: 1000, createdAt: seq++,
});
const node = (id: string, clusterId: string, label: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id, bookId: 'b', projectId: null, clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});
const edge = (id: string, source: string, target: string, over: Partial<CanvasEdge> = {}): CanvasEdge => ({
  id, bookId: 'b', projectId: null, sourceNodeId: source, targetNodeId: target,
  sourceKind: 'cluster', targetKind: 'cluster', sourceHandle: null, targetHandle: null,
  relationshipLabel: null, relationshipType: 'supports', evidenceQuote: null,
  edgeSource: 'batch', createdAt: seq++, ...over,
});

function seed(over: {
  islands?: CanvasIsland[]; clusters?: CanvasCluster[]; nodes?: CanvasNode[]; edges?: CanvasEdge[];
  /** 研究主题镜头（文章草稿入口只在这种镜头下有） */
  topicId?: string;
} = {}) {
  useCanvasStore.setState({
    islands: over.islands ?? [], clusters: over.clusters ?? [],
    nodes: over.nodes ?? [], edges: over.edges ?? [],
    scope: over.topicId ? { kind: 'project', id: over.topicId } : null,
    activeClusterId: null, pendingFocusClusterId: null,
  });
}

beforeEach(() => {
  loadMaterialsByClusters.mockReset();
  loadMaterialsByClusters.mockResolvedValue([]);
});

describe('OutlinePanel · 大纲行双形态', () => {
  it('观点与问题都只显示陈述句，不显示「观点」「问题」类型标签', async () => {
    seed({
      islands: [island('i1', { title: '阅读方法' })],
      clusters: [
        clu('c1', { title: '检视阅读值得先做', islandId: 'i1', sortKey: 1000 }),
        clu('c2', { title: '略读能否替代通读？', islandId: 'i1', sortKey: 2000, nodeKind: 'question' }),
      ],
    });
    render(<OutlinePanel />);

    expect(screen.getByText('检视阅读值得先做')).toBeTruthy();
    expect(screen.getByText('略读能否替代通读？')).toBeTruthy();
    expect(screen.queryByText('观点')).toBeNull();
    expect(screen.queryByText('问题')).toBeNull();
  });

  it('问题行走低饱和暖色，观点行不上色', () => {
    seed({
      islands: [island('i1')],
      clusters: [
        clu('c1', { title: '观点行', islandId: 'i1', sortKey: 1000 }),
        clu('c2', { title: '问题行', islandId: 'i1', sortKey: 2000, nodeKind: 'question' }),
      ],
    });
    render(<OutlinePanel />);

    const questionRow = screen.getByText('问题行').closest('div')!;
    const claimRow = screen.getByText('观点行').closest('div')!;
    expect(questionRow.className).toContain('--canvas-question-bg');
    expect(claimRow.className).not.toContain('--canvas-question-bg');
  });

  it('点大纲行 = 定位画布到该簇（不改结构）', () => {
    seed({ islands: [island('i1')], clusters: [clu('c1', { title: '观点行', islandId: 'i1' })] });
    render(<OutlinePanel />);

    fireEvent.click(screen.getByText('观点行'));
    expect(useCanvasStore.getState().activeClusterId).toBe('c1');
    expect(useCanvasStore.getState().pendingFocusClusterId).toBe('c1');
  });
});

describe('OutlinePanel · 材料折叠入口', () => {
  it('行尾「N 条材料」点开展开正文，再点收起', async () => {
    loadMaterialsByClusters.mockResolvedValue([
      material('m1', 'c1', '实验：先检视再精读，理解度提高'),
      material('m2', 'c1', '案例：三小时读完一本方法书'),
    ]);
    seed({ islands: [island('i1')], clusters: [clu('c1', { title: '检视阅读值得先做', islandId: 'i1' })] });
    render(<OutlinePanel />);

    const entry = await screen.findByText('2 条材料');
    expect(screen.queryByText('实验：先检视再精读，理解度提高')).toBeNull();

    fireEvent.click(entry);
    expect(screen.getByText('实验：先检视再精读，理解度提高')).toBeTruthy();
    expect(screen.getByText('案例：三小时读完一本方法书')).toBeTruthy();

    fireEvent.click(entry);
    expect(screen.queryByText('实验：先检视再精读，理解度提高')).toBeNull();
  });

  it('旧卡（没有 canvas_materials 行）回退节点详情，口径同详情档', async () => {
    seed({
      islands: [island('i1')],
      clusters: [clu('c1', { title: '旧卡观点', islandId: 'i1' })],
      nodes: [node('n1', 'c1', '旧卡要点', {
        detail: { role: 'point', summary: '要点摘要', sections: [] },
      })],
    });
    render(<OutlinePanel />);

    fireEvent.click(await screen.findByText('1 条材料'));
    expect(screen.getByText('旧卡要点 要点摘要')).toBeTruthy();
  });

  it('没有材料的行不出材料入口', async () => {
    seed({ islands: [island('i1')], clusters: [clu('c1', { title: '光杆观点', islandId: 'i1' })] });
    render(<OutlinePanel />);

    await waitFor(() => expect(loadMaterialsByClusters).toHaveBeenCalled());
    expect(screen.queryByText(/条材料/)).toBeNull();
  });
});

describe('OutlinePanel · 语义关系行', () => {
  it('每条关系只在起点观点下出现一次，点击定位到目标观点', () => {
    seed({
      islands: [island('i1')],
      clusters: [
        clu('c1', { title: '起点观点', islandId: 'i1', sortKey: 1000 }),
        clu('c2', { title: '目标观点', islandId: 'i1', sortKey: 2000 }),
      ],
      edges: [edge('e1', 'c1', 'c2')],
    });
    render(<OutlinePanel />);

    const rows = screen.getAllByText('→ 支撑');
    expect(rows).toHaveLength(1); // 终点侧不重复占大纲空间

    fireEvent.click(rows[0]);
    expect(useCanvasStore.getState().activeClusterId).toBe('c2');
    expect(useCanvasStore.getState().pendingFocusClusterId).toBe('c2');
  });
});

describe('OutlinePanel · 待整理区', () => {
  it('inbox 哨兵岛下的簇 + 无岛簇归到底部折叠段，哨兵岛不成章', () => {
    seed({
      islands: [
        island('i1', { title: '正式章节' }),
        island('ib', { title: '待整理区', kind: 'inbox', orderIndex: null }),
      ],
      clusters: [
        clu('c1', { title: '章内观点', islandId: 'i1' }),
        clu('c2', { title: '哨兵岛里的观点', islandId: 'ib' }),
        clu('c3', { title: '无岛观点', islandId: null }),
      ],
    });
    render(<OutlinePanel />);

    expect(screen.getByText('一、正式章节')).toBeTruthy();
    expect(screen.queryByText('二、待整理区')).toBeNull(); // 哨兵岛不进章节序
    expect(screen.getByText('待整理区')).toBeTruthy();
    expect(screen.getByText('哨兵岛里的观点')).toBeTruthy();
    expect(screen.getByText('无岛观点')).toBeTruthy();

    fireEvent.click(screen.getByText('待整理区'));
    expect(screen.queryByText('哨兵岛里的观点')).toBeNull(); // 折叠段可收起
  });

  it('没有待整理内容时不占地方', () => {
    seed({ islands: [island('i1', { title: '正式章节' })], clusters: [clu('c1', { islandId: 'i1' })] });
    render(<OutlinePanel />);
    expect(screen.queryByText('待整理区')).toBeNull();
  });
});

describe('OutlinePanel · 文章草稿入口（阶段 5）', () => {
  it('主题镜头且有观点：顶部「生成文章」可点，章头菜单出「生成本章草稿」', () => {
    seed({
      topicId: 't1',
      islands: [island('i1', { title: '睡眠债' })],
      clusters: [clu('c1', { title: '补觉无法完全逆转损伤', islandId: 'i1' })],
    });
    render(<OutlinePanel />);

    expect(screen.getByTestId('outline-draft-entry').hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByTitle('章节操作'));
    expect(screen.getByText('生成本章草稿').hasAttribute('disabled')).toBe(false);
  });

  it('空章 / 空大纲：入口置灰，点不动就不会发起空调用', () => {
    seed({ topicId: 't1', islands: [island('i1', { title: '还没写的一章' })] });
    render(<OutlinePanel />);

    expect(screen.getByTestId('outline-draft-entry').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTitle('章节操作'));
    expect(screen.getByText('生成本章草稿').hasAttribute('disabled')).toBe(true);
  });

  it('单书镜头没有研究主题：入口置灰', () => {
    seed({ islands: [island('i1')], clusters: [clu('c1', { title: '观点', islandId: 'i1' })] });
    render(<OutlinePanel />);
    expect(screen.getByTestId('outline-draft-entry').hasAttribute('disabled')).toBe(true);
  });
});

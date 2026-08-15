/**
 * outlineEdit.test.ts — 用户手编大纲的写路径（大纲 2.0 · 阶段 3b）
 *
 * 覆盖 canvasStore/outlineEdit 切片：改陈述（复用执行器的 rewrite_node 落库原语、
 * 簇 title 镜像节点 label、user_edited 留痕）、新增观点/问题（1 簇 + 1 节点）、
 * 兄弟调序（写 sort_key）、跨章移动 / 移入待整理区（inbox 哨兵岛懒创建）、章节调序（写 order_index），
 * 以及每次结构性写入后的大纲版本 +1（与 Agent 共享同一个版本时钟）。
 * DB 写函数一律打桩（非 Tauri 下本就 no-op，这里显式固定以便断言调用参数）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@/services/canvasService', async (importActual) => {
  const actual = await importActual<typeof import('@/services/canvasService')>();
  return {
    ...actual,
    applyOutlineChangeOp: vi.fn(async () => {}),
    updateClusterTitle: vi.fn(async () => {}),
    updateClusterSortKey: vi.fn(async () => {}),
    setClusterPlacement: vi.fn(async () => {}),
    updateIslandOrderIndex: vi.fn(async () => {}),
    renameIslandByUser: vi.fn(async () => {}),
    bumpOutlineVersion: vi.fn(async () => 1),
  };
});

import { useCanvasStore } from '@/stores/canvasStore';
import * as svc from '@/services/canvasService';
import type { CanvasCluster, CanvasIsland, CanvasNode } from '@/services/canvasService';

let seq = 0;
const clu = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: null, projectId: 'p1', sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', archetype: 'card', parentClusterId: null, islandId: 'i1',
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});
const isl = (id: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: null, projectId: 'p1', title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, orderIndex: 1000, createdAt: seq++, ...over,
});
const nod = (id: string, clusterId: string, label: string): CanvasNode => ({
  id, bookId: null, projectId: 'p1', clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++,
});

const seed = (over: { clusters?: CanvasCluster[]; islands?: CanvasIsland[]; nodes?: CanvasNode[] } = {}) => {
  useCanvasStore.setState({
    scope: { kind: 'project', id: 'p1' },
    clusters: over.clusters ?? [], islands: over.islands ?? [], nodes: over.nodes ?? [], edges: [],
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  seed();
});

describe('renameOutlineNode · 改陈述', () => {
  it('复用执行器的 rewrite_node 原语：簇 title 与节点 label 同一句（双写镜像）', async () => {
    seed({ clusters: [clu('c1')], nodes: [nod('n1', 'c1', '旧陈述')] });
    await useCanvasStore.getState().renameOutlineNode('c1', '  检视阅读值得先做  ');

    expect(svc.applyOutlineChangeOp).toHaveBeenCalledWith({
      kind: 'rewrite_node', clusterId: 'c1', title: '检视阅读值得先做', label: '检视阅读值得先做',
    });
    const { clusters, nodes } = useCanvasStore.getState();
    expect(clusters[0].title).toBe('检视阅读值得先做');
    expect(nodes[0].label).toBe('检视阅读值得先做'); // 一簇一节点 → 镜像
  });

  it('置 user_edited 痕迹（AI 整合据此保护用户改动）并把大纲版本 +1', async () => {
    seed({ clusters: [clu('c1')], nodes: [nod('n1', 'c1', '旧陈述')] });
    await useCanvasStore.getState().renameOutlineNode('c1', '新陈述');

    expect(svc.updateClusterTitle).toHaveBeenCalledWith('c1', '新陈述');
    expect(useCanvasStore.getState().clusters[0].userEdited).toBe(true);
    expect(svc.bumpOutlineVersion).toHaveBeenCalledWith('p1');
  });

  it('存量多节点旧卡只改簇标题，不动任何节点 label', async () => {
    seed({ clusters: [clu('c1')], nodes: [nod('n1', 'c1', '要点一'), nod('n2', 'c1', '要点二')] });
    await useCanvasStore.getState().renameOutlineNode('c1', '新陈述');

    expect(useCanvasStore.getState().nodes.map(n => n.label)).toEqual(['要点一', '要点二']);
    expect(useCanvasStore.getState().clusters[0].title).toBe('新陈述');
  });

  it('空白文本静默跳过，不落库不进版本', async () => {
    seed({ clusters: [clu('c1')], nodes: [nod('n1', 'c1', '旧陈述')] });
    await useCanvasStore.getState().renameOutlineNode('c1', '   ');

    expect(svc.applyOutlineChangeOp).not.toHaveBeenCalled();
    expect(svc.bumpOutlineVersion).not.toHaveBeenCalled();
  });
});

describe('createOutlineNode · 新增观点 / 问题', () => {
  it('落 1 簇 + 1 节点，陈述句同时进簇 title 与节点 label', async () => {
    seed({ clusters: [clu('c1', { sortKey: 1000 })], islands: [isl('i1')] });
    const id = await useCanvasStore.getState().createOutlineNode({
      islandId: 'i1', nodeKind: 'question', text: '略读能否替代通读？',
    });

    expect(id).toBeTruthy();
    const { clusters, nodes } = useCanvasStore.getState();
    expect(clusters).toHaveLength(2);
    const created = clusters.find(c => c.id === id)!;
    expect(created.title).toBe('略读能否替代通读？');
    expect(created.nodeKind).toBe('question');
    expect(created.islandId).toBe('i1');
    expect(created.archetype).toBe('card');
    const own = nodes.filter(n => n.clusterId === id);
    expect(own).toHaveLength(1);
    expect(own[0].label).toBe('略读能否替代通读？');
  });

  it('排在本章末尾（sort_key 接在最后一位之后），并走 create_node 原语 + 版本 +1', async () => {
    seed({ clusters: [clu('c1', { sortKey: 1000 }), clu('c2', { sortKey: 2000 })], islands: [isl('i1')] });
    const id = await useCanvasStore.getState().createOutlineNode({
      islandId: 'i1', nodeKind: 'claim', text: '新观点',
    });

    expect(useCanvasStore.getState().clusters.find(c => c.id === id)!.sortKey).toBe(3000);
    expect(svc.applyOutlineChangeOp).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'create_node', topicId: 'p1', clusterId: id, nodeKind: 'claim',
      text: '新观点', islandId: 'i1', parentClusterId: null, sortKey: 3000,
    }));
    expect(svc.bumpOutlineVersion).toHaveBeenCalledWith('p1');
  });

  it('单书镜头没有大纲 → 返回 null，不落库', async () => {
    useCanvasStore.setState({ scope: { kind: 'book', id: 'b1' }, clusters: [], islands: [], nodes: [] });
    const id = await useCanvasStore.getState().createOutlineNode({ islandId: null, nodeKind: 'claim', text: '新观点' });

    expect(id).toBeNull();
    expect(svc.applyOutlineChangeOp).not.toHaveBeenCalled();
  });
});

describe('reorderOutlineNode · 兄弟顺序', () => {
  it('上移 = 插到上一位之前（写 sort_key 取中点）', async () => {
    seed({
      clusters: [clu('c1', { sortKey: 1000 }), clu('c2', { sortKey: 2000 }), clu('c3', { sortKey: 3000 })],
      islands: [isl('i1')],
    });
    await useCanvasStore.getState().reorderOutlineNode('c3', 'up');

    expect(svc.updateClusterSortKey).toHaveBeenCalledWith('c3', 1500);
    expect(useCanvasStore.getState().clusters.find(c => c.id === 'c3')!.sortKey).toBe(1500);
    expect(svc.bumpOutlineVersion).toHaveBeenCalledWith('p1');
  });

  it('首位往上 / 末位往下 = 静默不动（不写库不进版本）', async () => {
    seed({ clusters: [clu('c1', { sortKey: 1000 }), clu('c2', { sortKey: 2000 })], islands: [isl('i1')] });
    await useCanvasStore.getState().reorderOutlineNode('c1', 'up');
    await useCanvasStore.getState().reorderOutlineNode('c2', 'down');

    expect(svc.updateClusterSortKey).not.toHaveBeenCalled();
    expect(svc.bumpOutlineVersion).not.toHaveBeenCalled();
  });

  it('下移到末位 = 接在最后一位之后（+GAP）', async () => {
    seed({ clusters: [clu('c1', { sortKey: 1000 }), clu('c2', { sortKey: 2000 })], islands: [isl('i1')] });
    await useCanvasStore.getState().reorderOutlineNode('c1', 'down');

    expect(svc.updateClusterSortKey).toHaveBeenCalledWith('c1', 3000);
  });

  it('只在同级兄弟内比较（别章的簇不参与）', async () => {
    seed({
      clusters: [
        clu('a1', { islandId: 'i1', sortKey: 1000 }),
        clu('b1', { islandId: 'i2', sortKey: 500 }),
        clu('a2', { islandId: 'i1', sortKey: 2000 }),
      ],
      islands: [isl('i1'), isl('i2', { orderIndex: 2000 })],
    });
    await useCanvasStore.getState().reorderOutlineNode('a2', 'up');

    // 章内首位（a1=1000）之前 → 1000-GAP=0；隔壁章 b1 的 500 不参与比较
    expect(svc.updateClusterSortKey).toHaveBeenCalledWith('a2', 0);
  });
});

describe('moveOutlineNodeToChapter / moveOutlineNodeToInbox · 跨章移动', () => {
  it('跨章移动：改岛归属并排到目标章末尾', async () => {
    seed({
      clusters: [clu('c1', { islandId: 'i1', sortKey: 1000 }), clu('c2', { islandId: 'i2', sortKey: 5000 })],
      islands: [isl('i1'), isl('i2', { orderIndex: 2000 })],
    });
    await useCanvasStore.getState().moveOutlineNodeToChapter('c1', 'i2');

    expect(svc.setClusterPlacement).toHaveBeenCalledWith('c1', {
      parentClusterId: null, islandId: 'i2', sortKey: 6000,
    });
    const moved = useCanvasStore.getState().clusters.find(c => c.id === 'c1')!;
    expect(moved.islandId).toBe('i2');
    expect(moved.sortKey).toBe(6000);
    expect(svc.bumpOutlineVersion).toHaveBeenCalledWith('p1');
  });

  it('移入待整理区：inbox 哨兵岛懒创建并进内存，簇挂到它下面', async () => {
    seed({ clusters: [clu('c1', { islandId: 'i1', sortKey: 1000 })], islands: [isl('i1')] });
    await useCanvasStore.getState().moveOutlineNodeToInbox('c1');

    const { islands, clusters } = useCanvasStore.getState();
    const inbox = islands.find(i => i.kind === 'inbox')!;
    expect(inbox).toBeTruthy();
    expect(inbox.orderIndex).toBeNull();   // 哨兵岛不进章节序
    expect(inbox.titleLocked).toBe(true);  // 自动命名不得把它改成普通章节
    expect(clusters[0].islandId).toBe(inbox.id);
    expect(svc.setClusterPlacement).toHaveBeenCalledWith('c1', expect.objectContaining({
      parentClusterId: null, islandId: inbox.id,
    }));
  });
});

describe('reorderOutlineChapter · 章节顺序', () => {
  it('下移一章 = 写 order_index 取中点', async () => {
    seed({
      islands: [isl('i1', { orderIndex: 1000 }), isl('i2', { orderIndex: 2000 }), isl('i3', { orderIndex: 3000 })],
    });
    await useCanvasStore.getState().reorderOutlineChapter('i1', 'down');

    expect(svc.updateIslandOrderIndex).toHaveBeenCalledWith('i1', 2500);
    expect(useCanvasStore.getState().islands.find(i => i.id === 'i1')!.orderIndex).toBe(2500);
    expect(svc.bumpOutlineVersion).toHaveBeenCalledWith('p1');
  });

  it('inbox 哨兵岛不参与章节序（既不占位也不可被越过）', async () => {
    seed({
      islands: [
        isl('ib', { kind: 'inbox', orderIndex: null }),
        isl('i1', { orderIndex: 1000 }),
        isl('i2', { orderIndex: 2000 }),
      ],
    });
    await useCanvasStore.getState().reorderOutlineChapter('i1', 'up');
    expect(svc.updateIslandOrderIndex).not.toHaveBeenCalled(); // i1 已是首章

    await useCanvasStore.getState().reorderOutlineChapter('i2', 'up');
    expect(svc.updateIslandOrderIndex).toHaveBeenCalledWith('i2', 0);
  });
});

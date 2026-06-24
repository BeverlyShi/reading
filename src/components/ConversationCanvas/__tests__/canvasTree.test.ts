/**
 * canvasTree.test.ts — 层级树派生（buildCanvasTree）+ tidy tree 布局（buildTreeLayout）（BEV-251）
 *
 * 覆盖：来源聚合 / 综合区排序、逐级收展不占空间、簇展开挂节点块、归属树枝、列坐标。
 */

import { describe, it, expect } from 'vitest';
import type { CanvasCluster } from '@/services/canvasService';
import {
  buildCanvasTree, buildTreeLayout, sourceKeyOf, buildClusterForest,
  SYNTHESIS_SOURCE, TOPIC_ID, TREE_SIZE, treeColX, srcNodeId, cluPillId, cluBoxId,
  type CollapseState, type ClusterTreeNode,
} from '../canvasTree';

function cluster(id: string, over: Partial<CanvasCluster> = {}): CanvasCluster {
  return {
    id, bookId: null, projectId: 'p1', sourceBookId: null, sourceMessageId: null, sourceQuote: null,
    title: id, clusterSource: 'ai', parentClusterId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
    ...over,
  };
}
const noCollapse = (over: Partial<CollapseState> = {}): CollapseState => ({
  topicCollapsed: false, collapsedSources: new Set(), collapsedClusters: new Set(), ...over,
});
const box = () => ({ w: 300, h: 200 }); // 固定节点块尺寸便于断言

/** 把森林压成易断言的 [id, [子...]] 形状 */
const shape = (nodes: ClusterTreeNode[]): unknown[] =>
  nodes.map(n => (n.children.length ? [n.id, shape(n.children)] : n.id));

describe('buildClusterForest（BEV-260 多级簇）', () => {
  it('全 null（迁移后扁平态）→ 全是一级簇，按 createdAt 升序', () => {
    const forest = buildClusterForest([
      cluster('B', { createdAt: 2 }),
      cluster('A', { createdAt: 1 }),
      cluster('C', { createdAt: 3 }),
    ]);
    expect(shape(forest)).toEqual(['A', 'B', 'C']);
  });

  it('父子 + 同层 createdAt 升序', () => {
    const forest = buildClusterForest([
      cluster('root', { createdAt: 1 }),
      cluster('c2', { parentClusterId: 'root', createdAt: 3 }),
      cluster('c1', { parentClusterId: 'root', createdAt: 2 }),
      cluster('other', { createdAt: 4 }),
    ]);
    expect(shape(forest)).toEqual([['root', ['c1', 'c2']], 'other']);
  });

  it('多级（三层）按 parentClusterId 串成链', () => {
    const forest = buildClusterForest([
      cluster('L1', { createdAt: 1 }),
      cluster('L2', { parentClusterId: 'L1', createdAt: 2 }),
      cluster('L3', { parentClusterId: 'L2', createdAt: 3 }),
    ]);
    expect(shape(forest)).toEqual([['L1', [['L2', ['L3']]]]]);
  });

  it('悬空父（指向已删/不存在簇）→ 容错为一级，不丢失', () => {
    const forest = buildClusterForest([
      cluster('orphan', { parentClusterId: 'gone', createdAt: 1 }),
      cluster('normal', { createdAt: 2 }),
    ]);
    expect(shape(forest)).toEqual(['orphan', 'normal']);
  });

  it('自引用（parent = 自己，脏数据）→ 一级，不死循环、不丢失', () => {
    const forest = buildClusterForest([cluster('self', { parentClusterId: 'self', createdAt: 1 })]);
    expect(shape(forest)).toEqual(['self']);
  });
});

describe('buildCanvasTree', () => {
  it('按来源书聚合：同一本书的多个簇归到同一来源', () => {
    const tree = buildCanvasTree([
      cluster('A', { sourceBookId: 'book1', createdAt: 1 }),
      cluster('B', { sourceBookId: 'book1', createdAt: 2 }),
      cluster('C', { sourceBookId: 'book2', createdAt: 3 }),
    ]);
    expect(tree.sources).toHaveLength(2);
    const s1 = tree.sources.find(s => s.key === 'book1')!;
    expect(s1.clusterIds).toEqual(['A', 'B']);
    expect(s1.bookId).toBe('book1');
    expect(tree.sources.find(s => s.key === 'book2')!.clusterIds).toEqual(['C']);
  });

  it('来源键优先用 sourceBookId，退回 bookId，再退回综合区', () => {
    expect(sourceKeyOf(cluster('A', { sourceBookId: 'b', bookId: 'x' }))).toBe('b');
    expect(sourceKeyOf(cluster('A', { sourceBookId: null, bookId: 'x' }))).toBe('x');
    expect(sourceKeyOf(cluster('A', { sourceBookId: null, bookId: null }))).toBe(SYNTHESIS_SOURCE);
  });

  it('综合区（无来源书）单列且排在最后', () => {
    const tree = buildCanvasTree([
      cluster('S', { sourceBookId: null, bookId: null, createdAt: 1 }),
      cluster('A', { sourceBookId: 'book1', createdAt: 2 }),
    ]);
    expect(tree.sources.map(s => s.key)).toEqual(['book1', SYNTHESIS_SOURCE]);
    expect(tree.sources[1].bookId).toBeNull();
  });

  it('来源间按各自最早簇 createdAt 升序；簇内也按 createdAt 升序', () => {
    const tree = buildCanvasTree([
      cluster('B2', { sourceBookId: 'book2', createdAt: 5 }),
      cluster('A1', { sourceBookId: 'book1', createdAt: 10 }),
      cluster('A2', { sourceBookId: 'book1', createdAt: 1 }),
    ]);
    expect(tree.sources.map(s => s.key)).toEqual(['book1', 'book2']); // book1 最早簇=1 < book2=5
    expect(tree.sources[0].clusterIds).toEqual(['A2', 'A1']);
  });
});

describe('buildTreeLayout', () => {
  const tree = buildCanvasTree([
    cluster('A', { sourceBookId: 'book1', createdAt: 1 }),
    cluster('B', { sourceBookId: 'book1', createdAt: 2 }),
    cluster('C', { sourceBookId: 'book2', createdAt: 3 }),
  ]);

  it('全部收起（簇收起）：主题/来源/簇标题各一 pill，无节点块', () => {
    const { pos } = buildTreeLayout(tree, noCollapse({ collapsedClusters: new Set(['A', 'B', 'C']) }), box);
    expect(pos.has(TOPIC_ID)).toBe(true);
    expect(pos.has(srcNodeId('book1'))).toBe(true);
    expect(pos.has(cluPillId('A'))).toBe(true);
    expect(pos.has(cluBoxId('A'))).toBe(false); // 收起 → 无节点块
  });

  it('列坐标：主题/来源/簇标题/节点块 落在各自列', () => {
    const { pos } = buildTreeLayout(tree, noCollapse({ collapsedClusters: new Set(['B', 'C']) }), box);
    expect(pos.get(TOPIC_ID)!.x).toBe(treeColX.topic);
    expect(pos.get(srcNodeId('book1'))!.x).toBe(treeColX.source);
    expect(pos.get(cluPillId('A'))!.x).toBe(treeColX.cluster);
    expect(pos.get(cluBoxId('A'))!.x).toBe(treeColX.box); // A 展开 → 节点块在 box 列
  });

  it('簇展开：挂出节点块（尺寸取 boxSizeOf）+ pill 竖直居中于块 + pill→block 树枝', () => {
    const { pos, links } = buildTreeLayout(tree, noCollapse({ collapsedClusters: new Set(['B', 'C']) }), box);
    const b = pos.get(cluBoxId('A'))!;
    const pill = pos.get(cluPillId('A'))!;
    expect(b).toMatchObject({ w: 300, h: 200 });
    // pill 中心 = 块中心
    expect(pill.y + pill.h / 2).toBeCloseTo(b.y + b.h / 2);
    expect(links).toContainEqual([cluPillId('A'), cluBoxId('A')]);
  });

  it('来源收起：其下簇不参与布局（不占空间、无 pill）', () => {
    const { pos, links } = buildTreeLayout(tree, noCollapse({ collapsedSources: new Set(['book1']) }), box);
    expect(pos.has(srcNodeId('book1'))).toBe(true);
    expect(pos.has(cluPillId('A'))).toBe(false);
    expect(pos.has(cluPillId('B'))).toBe(false);
    // book2 的簇仍在
    expect(pos.has(cluPillId('C'))).toBe(true);
    // 不应有指向被收起来源下簇的树枝
    expect(links.some(([, to]) => to === cluPillId('A'))).toBe(false);
  });

  it('主题收起：只有主题节点，来源/簇全部不渲染', () => {
    const { pos, links } = buildTreeLayout(tree, noCollapse({ topicCollapsed: true }), box);
    expect([...pos.keys()]).toEqual([TOPIC_ID]);
    expect(links).toHaveLength(0);
  });

  it('归属树枝：主题→来源→簇标题 全连上（簇全收起时）', () => {
    const { links } = buildTreeLayout(tree, noCollapse({ collapsedClusters: new Set(['A', 'B', 'C']) }), box);
    expect(links).toContainEqual([TOPIC_ID, srcNodeId('book1')]);
    expect(links).toContainEqual([TOPIC_ID, srcNodeId('book2')]);
    expect(links).toContainEqual([srcNodeId('book1'), cluPillId('A')]);
    expect(links).toContainEqual([srcNodeId('book1'), cluPillId('B')]);
  });

  it('主题竖直居中于其可见来源（单来源时与该来源同中心）', () => {
    const single = buildCanvasTree([cluster('A', { sourceBookId: 'book1', createdAt: 1 })]);
    const { pos } = buildTreeLayout(single, noCollapse({ collapsedClusters: new Set(['A']) }), box);
    const topic = pos.get(TOPIC_ID)!, src = pos.get(srcNodeId('book1'))!;
    expect(topic.y + topic.h / 2).toBeCloseTo(src.y + src.h / 2);
  });

  it('pill 尺寸取自 TREE_SIZE', () => {
    const { pos } = buildTreeLayout(tree, noCollapse({ collapsedClusters: new Set(['A', 'B', 'C']) }), box);
    expect(pos.get(TOPIC_ID)!).toMatchObject(TREE_SIZE.topic);
    expect(pos.get(srcNodeId('book1'))!).toMatchObject({ w: TREE_SIZE.source.w, h: TREE_SIZE.source.h });
    expect(pos.get(cluPillId('A'))!).toMatchObject({ w: TREE_SIZE.cluster.w, h: TREE_SIZE.cluster.h });
  });
});

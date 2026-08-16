/**
 * canvasTree.test.ts — 层级树派生（buildCanvasTree）+ tidy tree 布局（buildTreeLayout）（BEV-251）
 *
 * 覆盖：来源聚合 / 综合区排序、逐级收展不占空间、簇展开挂节点块、归属树枝、列坐标。
 */

import { describe, it, expect } from 'vitest';
import type { CanvasCluster } from '@/services/canvasService';
import {
  buildCanvasTree, buildTreeLayout, sourceKeyOf, buildClusterForest, buildForestLayout, partitionBranches,
  SYNTHESIS_SOURCE, TOPIC_ID, TREE_SIZE, TREE_GAP, treeColX, srcNodeId, cluPillId, cluBoxId, cluNodeId,
  isCardStack, type CollapseState, type ClusterTreeNode,
} from '../canvasTree';

function cluster(id: string, over: Partial<CanvasCluster> = {}): CanvasCluster {
  return {
    id, bookId: null, projectId: 'p1', sourceBookId: null, sourceMessageId: null, sourceQuote: null,
    title: id, clusterSource: 'ai', parentClusterId: null, islandId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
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

describe('isCardStack（大纲节点复用完整卡片）', () => {
  it('研究主题中所有层级和旧 archetype 节点都走完整 CanvasNode', () => {
    expect(isCardStack(cluster('child', { archetype: 'card', parentClusterId: 'parent' }), true)).toBe(true);
    expect(isCardStack(cluster('legacy', { archetype: null }), true)).toBe(true);
    expect(isCardStack(cluster('legacy-child', { archetype: 'points', parentClusterId: 'parent' }), true)).toBe(true);
  });

  it('单书旧群岛仍只把顶层 card 渲成完整卡片', () => {
    expect(isCardStack(cluster('root', { archetype: 'card' }))).toBe(true);
    expect(isCardStack(cluster('child', { archetype: 'card', parentClusterId: 'parent' }))).toBe(false);
    expect(isCardStack(cluster('legacy', { archetype: null }))).toBe(false);
  });
});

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

describe('buildForestLayout（BEV-266 正交四向平衡树）', () => {
  const fnode = (id: string, children: ClusterTreeNode[] = []): ClusterTreeNode => ({ id, children });
  const collapse = (collapsedClusters: string[] = [], topicCollapsed = false): CollapseState => ({
    topicCollapsed, collapsedSources: new Set(), collapsedClusters: new Set(collapsedClusters),
  });
  const bx = (w: number, h: number) => () => ({ w, h });
  const tW = TREE_SIZE.topic.w, tH = TREE_SIZE.topic.h;

  it('主题居中于坐标原点', () => {
    const { pos } = buildForestLayout([fnode('A')], collapse(['A']), bx(300, 200));
    expect(pos.get(TOPIC_ID)!).toMatchObject({ x: -tW / 2, y: -tH / 2, w: tW, h: tH });
  });

  it('单根 → 右向，深度从主题右缘 + col 起、竖直居中于原点', () => {
    const { pos, links } = buildForestLayout([fnode('A')], collapse(['A']), bx(300, 200));
    const a = pos.get(cluNodeId('A'))!;
    expect(a).toMatchObject({ x: tW / 2 + TREE_GAP.root, w: TREE_SIZE.cluster.w, h: TREE_SIZE.cluster.h });
    expect(a.y + a.h / 2).toBeCloseTo(0); // 单分支竖直居中于原点
    expect(links).toContainEqual([TOPIC_ID, cluNodeId('A')]);
  });

  it('两根 → 一右一左（水平优先），左右镜像', () => {
    const { pos } = buildForestLayout([fnode('A'), fnode('B')], collapse(['A', 'B']), bx(300, 200));
    const a = pos.get(cluNodeId('A'))!, b = pos.get(cluNodeId('B'))!;
    expect(a.x).toBe(tW / 2 + TREE_GAP.root);   // A → 右
    expect(b.x + b.w).toBe(-(tW / 2 + TREE_GAP.root)); // B → 左（右缘贴主题左侧）
  });

  it('四根等体量 → 右/左/下/上 各一，四象限铺开', () => {
    const f = ['A', 'B', 'C', 'D'].map(id => fnode(id));
    const { pos } = buildForestLayout(f, collapse(['A', 'B', 'C', 'D']), bx(300, 200));
    const boxes = ['A', 'B', 'C', 'D'].map(id => pos.get(cluNodeId(id))!);
    expect(boxes.some(n => n.x > 0)).toBe(true);        // 右
    expect(boxes.some(n => n.x + n.w < 0)).toBe(true);  // 左
    expect(boxes.some(n => n.y > 0)).toBe(true);        // 下
    expect(boxes.some(n => n.y + n.h < 0)).toBe(true);  // 上
  });

  it('右向多级链：深度沿 +x 递推，卡片尺寸不变', () => {
    const forest = [fnode('L1', [fnode('L2', [fnode('L3')])])]; // 单根 → 右向
    const { pos } = buildForestLayout(forest, collapse(['L3']), bx(300, 200));
    const l1 = pos.get(cluNodeId('L1'))!, l2 = pos.get(cluNodeId('L2'))!, l3 = pos.get(cluNodeId('L3'))!;
    expect(l1.x).toBe(tW / 2 + TREE_GAP.root);
    expect(l2.x).toBe(l1.x + 300 + TREE_GAP.col);
    expect(l3.x).toBe(l2.x + 300 + TREE_GAP.col);
    expect(l1.w).toBe(300);
    expect(l3.w).toBe(TREE_SIZE.cluster.w); // 横排卡片，宽度即卡宽
  });

  it('收起的簇：其子树不参与布局（不占位、无坐标）', () => {
    const forest = [fnode('P', [fnode('child')])];
    const { pos, links } = buildForestLayout(forest, collapse(['P', 'child']), bx(300, 200));
    expect(pos.has(cluNodeId('P'))).toBe(true);
    expect(pos.has(cluNodeId('child'))).toBe(false);
    expect(links).not.toContainEqual([cluNodeId('P'), cluNodeId('child')]);
  });

  it('主题收起：只剩主题节点（居中原点），森林不参与布局', () => {
    const forest = [fnode('A'), fnode('B')];
    const { pos } = buildForestLayout(forest, collapse([], true), bx(300, 200));
    expect(pos.has(TOPIC_ID)).toBe(true);
    expect(pos.has(cluNodeId('A'))).toBe(false);
  });
});

describe('partitionBranches（BEV-266 四向分组：首次适配 + 水平优先 + 稳定）', () => {
  const fnode = (id: string): ClusterTreeNode => ({ id, children: [] });
  const ids = (ns: ClusterTreeNode[]) => ns.map(n => n.id);
  const ones = () => 1;

  it('1 根 → 只用右', () => {
    const g = partitionBranches([fnode('A')], ones);
    expect(ids(g.right)).toEqual(['A']);
    expect(g.left.concat(g.up, g.down)).toHaveLength(0);
  });

  it('2 根 → 右、左（水平优先，不碰上下）', () => {
    const g = partitionBranches([fnode('A'), fnode('B')], ones);
    expect(ids(g.right)).toEqual(['A']);
    expect(ids(g.left)).toEqual(['B']);
    expect(g.up.concat(g.down)).toHaveLength(0);
  });

  it('4 根等体量 → 右/左/下/上 各一', () => {
    const g = partitionBranches(['A', 'B', 'C', 'D'].map(fnode), ones);
    expect(ids(g.right)).toEqual(['A']);
    expect(ids(g.left)).toEqual(['B']);
    expect(ids(g.down)).toEqual(['C']);
    expect(ids(g.up)).toEqual(['D']);
  });

  it('体量不均：大分支独占一向，后续按 load 均衡', () => {
    const mass: Record<string, number> = { A: 4, B: 1, C: 1, D: 1, E: 1 };
    const g = partitionBranches(['A', 'B', 'C', 'D', 'E'].map(fnode), n => mass[n.id]);
    expect(ids(g.right)).toEqual(['A']);          // A(4) 占右
    expect(ids(g.left)).toEqual(['B', 'E']);      // E 进当时最空(左 load=1)
    expect(ids(g.down)).toEqual(['C']);
    expect(ids(g.up)).toEqual(['D']);
  });

  it('深分支（有子树）偏好水平，叶子填上下', () => {
    const deep = (id: string): ClusterTreeNode => ({ id, children: [{ id: id + '_c', children: [] }] });
    const forest = [deep('D1'), deep('D2'), fnode('L1'), fnode('L2')];
    const g = partitionBranches(forest, () => 1);
    expect(ids(g.right)).toEqual(['D1']); // 深 → 右
    expect(ids(g.left)).toEqual(['D2']);  // 深 → 左
    expect(ids(g.down)).toEqual(['L1']);  // 叶 → 下
    expect(ids(g.up)).toEqual(['L2']);    // 叶 → 上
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

describe('buildClusterForest / sortKey 显式排序（BEV-295）', () => {
  it('sortKey 优先于 createdAt：parallel 中值键插在目标下方', () => {
    const forest = buildClusterForest([
      cluster('A', { createdAt: 1000 }),
      cluster('B', { createdAt: 2000 }),
      // 新簇 createdAt 最大，但 sortKey 取 A/B 中值 → 排在 A 与 B 之间
      cluster('N', { createdAt: 9000, sortKey: 1500 }),
    ]);
    expect(shape(forest)).toEqual(['A', 'N', 'B']);
  });

  it('无 sortKey 回退 createdAt 旧序；同键按 createdAt 稳定', () => {
    const forest = buildClusterForest([
      cluster('B', { createdAt: 2 }),
      cluster('A', { createdAt: 1 }),
      cluster('X', { createdAt: 5, sortKey: 1 }),
      cluster('Y', { createdAt: 4, sortKey: 1 }),
    ]);
    // A(createdAt=1) 与 X/Y(sortKey=1) 同键 → 按 createdAt 稳定：A(1) < Y(4) < X(5)
    expect(shape(forest)).toEqual(['A', 'Y', 'X', 'B']);
  });

  it('子层同样生效', () => {
    const forest = buildClusterForest([
      cluster('root', { createdAt: 1 }),
      cluster('c1', { parentClusterId: 'root', createdAt: 10 }),
      cluster('c2', { parentClusterId: 'root', createdAt: 20, sortKey: 5 }),
    ]);
    expect(shape(forest)).toEqual([['root', ['c2', 'c1']]]);
  });
});

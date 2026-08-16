/**
 * canvasIslands.test.ts — 群岛布局 buildIslandLayout 回归（BEV-273 · P2）
 *
 * 验收：岛之间不重叠、岛内层级正确（BEV-305 竖排树形：深度缩进、簇→子簇树枝）、pin/手动定位的岛固定不动、
 * 簇坐标落在各自岛轮廓内、空岛不塌陷。纯函数、零 UI。
 */

import { describe, it, expect } from 'vitest';
import {
  buildIslandLayout, islandBoxesOverlap, orderIslandsByLinks,
  ISLAND_PAD, ISLAND_HEADER,
  type IslandInput,
} from '../canvasIslands';
import { cluNodeId, type CollapseState } from '../canvasTree';
import { DEPTH_INDENT } from '../canvasSpine';
import type { CanvasCluster } from '../../../services/canvasService';

let seq = 0;
const clu = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});

const collapse = (collapsedClusters: string[] = []): CollapseState => ({
  topicCollapsed: false,
  collapsedSources: new Set(),
  collapsedClusters: new Set(collapsedClusters),
});

const BOX = { w: 200, h: 100 };
const boxSizeOf = () => BOX;

/** 节点矩形是否完全落在岛内容区（轮廓去掉 header + padding）内。 */
function withinIsland(node: { x: number; y: number; w: number; h: number }, box: { x: number; y: number; w: number; h: number }) {
  const eps = 0.001;
  return (
    node.x >= box.x + ISLAND_PAD - eps &&
    node.y >= box.y + ISLAND_HEADER + ISLAND_PAD - eps &&
    node.x + node.w <= box.x + box.w - ISLAND_PAD + eps &&
    node.y + node.h <= box.y + box.h - ISLAND_PAD + eps
  );
}

describe('buildIslandLayout · 岛内布局', () => {
  it('大纲纯一级节点：完整单列纵排，不生成树形站点或连线', () => {
    const clusters = Array.from({ length: 5 }, (_, i) => clu(`root-${i}`));
    const { pos, links, stations } = buildIslandLayout(
      [{ id: 'i1', title: '阅读笔记' }],
      new Map([['i1', clusters]]),
      collapse(),
      boxSizeOf,
      true,
    );
    const boxes = clusters.map(c => pos.get(cluNodeId(c.id))!);
    expect(new Set(boxes.map(box => box.x)).size).toBe(1);
    expect(boxes.map(box => box.y)).toEqual([...boxes.map(box => box.y)].sort((a, b) => a - b));
    expect(links).toEqual([]);
    expect(stations).toBeUndefined();
  });

  it('旧群岛纯一级节点：四项以上仍保留双列平铺', () => {
    const clusters = Array.from({ length: 5 }, (_, i) => clu(`legacy-${i}`));
    const { pos, stations } = buildIslandLayout(
      [{ id: 'i1', title: '旧群岛' }],
      new Map([['i1', clusters]]),
      collapse(),
      boxSizeOf,
    );
    expect(new Set(clusters.map(c => pos.get(cluNodeId(c.id))!.x)).size).toBe(2);
    expect(stations).toBeUndefined();
  });

  it('簇→子簇：树形竖排缩进，产出树枝，坐标落在岛内', () => {
    const clusters = [clu('root'), clu('child', { parentClusterId: 'root' })];
    const { pos, links, stations, islands } = buildIslandLayout(
      [{ id: 'i1', title: '阅读方法' }],
      new Map([['i1', clusters]]),
      collapse(),
      () => ({ w: 340, h: 100 }),
      true,
    );
    const root = pos.get(cluNodeId('root'))!;
    const child = pos.get(cluNodeId('child'))!;
    expect(root).toBeDefined();
    expect(child).toBeDefined();
    expect(child.x).toBe(root.x + DEPTH_INDENT); // 子簇缩进一级
    expect(child.x + child.w).toBe(root.x + root.w); // 宽度同步收窄，视觉右边缘对齐
    expect(child.y).toBeGreaterThan(root.y); // 子簇在父下方（竖排）
    expect(links).toContainEqual([cluNodeId('root'), cluNodeId('child')]);
    expect(stations).toBeDefined();
    // 都在岛轮廓内
    expect(withinIsland(root, islands[0])).toBe(true);
    expect(withinIsland(child, islands[0])).toBe(true);
  });

  it('收起的簇：子树不参与布局（无坐标）', () => {
    const clusters = [clu('root'), clu('child', { parentClusterId: 'root' })];
    const { pos } = buildIslandLayout(
      [{ id: 'i1', title: 'x' }],
      new Map([['i1', clusters]]),
      collapse(['root']), // root 收起
      boxSizeOf,
    );
    expect(pos.get(cluNodeId('root'))).toBeDefined();
    expect(pos.get(cluNodeId('child'))).toBeUndefined();
  });

  it('空岛：仍有轮廓、无簇坐标', () => {
    const { pos, islands } = buildIslandLayout(
      [{ id: 'empty', title: '空' }],
      new Map(),
      collapse(),
      boxSizeOf,
    );
    expect(pos.size).toBe(0);
    expect(islands).toHaveLength(1);
    expect(islands[0].w).toBeGreaterThan(0);
    expect(islands[0].h).toBeGreaterThan(0);
  });
});

describe('buildIslandLayout · 岛间装箱', () => {
  const mkIslands = (n: number): { islands: IslandInput[]; map: Map<string, CanvasCluster[]> } => {
    const islands: IslandInput[] = [];
    const map = new Map<string, CanvasCluster[]>();
    for (let i = 0; i < n; i++) {
      const iid = `i${i}`;
      islands.push({ id: iid, title: `岛${i}` });
      map.set(iid, [clu(`${iid}-a`), clu(`${iid}-b`)]);
    }
    return { islands, map };
  };

  it('两个自动岛不重叠', () => {
    const { islands, map } = mkIslands(2);
    const out = buildIslandLayout(islands, map, collapse(), boxSizeOf);
    expect(islandBoxesOverlap(out.islands[0], out.islands[1])).toBe(false);
  });

  it('多个岛两两不重叠', () => {
    const { islands, map } = mkIslands(5);
    const out = buildIslandLayout(islands, map, collapse(), boxSizeOf);
    const b = out.islands;
    for (let i = 0; i < b.length; i++)
      for (let j = i + 1; j < b.length; j++)
        expect(islandBoxesOverlap(b[i], b[j])).toBe(false);
  });

  it('每个岛的簇都落在自己的轮廓内（不串岛）', () => {
    const { islands, map } = mkIslands(4);
    const out = buildIslandLayout(islands, map, collapse(), boxSizeOf);
    for (const box of out.islands) {
      for (const cid of map.get(box.id)!.map(c => cluNodeId(c.id))) {
        expect(withinIsland(out.pos.get(cid)!, box)).toBe(true);
      }
    }
  });

  it('pin / 手动定位的岛固定不动，自动岛绕开它', () => {
    const islands: IslandInput[] = [
      { id: 'fixed', title: '钉住', fixed: true, x: 1000, y: 1000 },
      { id: 'auto', title: '自动' },
    ];
    const map = new Map<string, CanvasCluster[]>([
      ['fixed', [clu('f-a')]],
      ['auto', [clu('a-a')]],
    ]);
    const out = buildIslandLayout(islands, map, collapse(), boxSizeOf);
    const fixed = out.islands.find(b => b.id === 'fixed')!;
    const auto = out.islands.find(b => b.id === 'auto')!;
    expect(fixed.x).toBe(1000);
    expect(fixed.y).toBe(1000);
    expect(islandBoxesOverlap(fixed, auto)).toBe(false);
  });

  it('重跑稳定：同输入 → 同输出', () => {
    const { islands, map } = mkIslands(4);
    const a = buildIslandLayout(islands, map, collapse(), boxSizeOf);
    const b = buildIslandLayout(islands, map, collapse(), boxSizeOf);
    expect(b.islands).toEqual(a.islands);
    expect([...b.pos.entries()]).toEqual([...a.pos.entries()]);
  });
});

describe('orderIslandsByLinks · 连线感知装箱顺序', () => {
  const isl = (id: string): IslandInput => ({ id, title: id });
  const ids = (arr: IslandInput[]) => arr.map(i => i.id);

  it('空 weights → 顺序不变', () => {
    const inputs = [isl('A'), isl('B'), isl('C')];
    const out = orderIslandsByLinks(inputs, new Map());
    expect(ids(out)).toEqual(['A', 'B', 'C']);
  });

  it('仅 B–D 有边 → 输出中 B 与 D 相邻', () => {
    const inputs = [isl('A'), isl('B'), isl('C'), isl('D')];
    const weights = new Map([['B|D', 1]]);
    const out = ids(orderIslandsByLinks(inputs, weights));
    const bi = out.indexOf('B');
    const di = out.indexOf('D');
    expect(Math.abs(bi - di)).toBe(1);
  });

  it('权重优先：A–B 权重 1、A–C 权重 2 → C 比 B 更早跟在 A 侧', () => {
    const inputs = [isl('A'), isl('B'), isl('C')];
    const weights = new Map([
      ['A|B', 1],
      ['A|C', 2],
    ]);
    const out = ids(orderIslandsByLinks(inputs, weights));
    expect(out).toEqual(['A', 'C', 'B']);
  });

  it('孤立岛保持相对顺序：仅 A–C 有边 → [A, C, B]', () => {
    const inputs = [isl('A'), isl('B'), isl('C')];
    const weights = new Map([['A|C', 1]]);
    const out = ids(orderIslandsByLinks(inputs, weights));
    expect(out).toEqual(['A', 'C', 'B']);
  });

  it('确定性：同输入调两次结果逐项相等', () => {
    const inputs = [isl('A'), isl('B'), isl('C'), isl('D')];
    const weights = new Map([
      ['A|B', 1],
      ['A|C', 2],
      ['B|D', 1],
    ]);
    const out1 = orderIslandsByLinks(inputs, weights);
    const out2 = orderIslandsByLinks(inputs, weights);
    expect(ids(out1)).toEqual(ids(out2));
  });
});

/**
 * canvasOutline.test.ts — 写作大纲投影 buildOutline / outlineToMarkdown 回归（BEV-268）
 *
 * 验收：三层投影（岛=章 / 顶层簇=节 / 子簇=子论点）、子簇深度压平到 level 3、
 * 章按岛坐标阅读序（回退 createdAt）、空岛跳过、未分组簇计数、未命名簇兜底、Markdown 序列化。
 * 纯函数、零 UI、零网络。
 */

import { describe, it, expect } from 'vitest';
import { buildOutline, outlineToMarkdown } from '../canvasOutline';
import type { CanvasCluster, CanvasIsland, CanvasNode } from '../../../services/canvasService';

let seq = 0;
const island = (id: string, over: Partial<CanvasIsland> = {}): CanvasIsland => ({
  id, bookId: 'b', projectId: null, title: id, titleLocked: false,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});
const clu = (id: string, over: Partial<CanvasCluster> = {}): CanvasCluster => ({
  id, bookId: 'b', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: id, clusterSource: 'ai', parentClusterId: null, islandId: null,
  positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});
const node = (id: string, clusterId: string, label: string, over: Partial<CanvasNode> = {}): CanvasNode => ({
  id, bookId: 'b', projectId: null, clusterId, label, detail: null, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: seq++, ...over,
});

describe('buildOutline · 三层投影', () => {
  it('岛=章 / 顶层簇=节 / 子簇=子论点', () => {
    const isl = island('i1', { title: '阅读方法', positionX: 100, positionY: 100 });
    const clusters = [
      clu('c1', { title: '检视阅读', islandId: 'i1' }),
      clu('c2', { title: '分析阅读', islandId: 'i1' }),
      clu('c2a', { title: '分析阅读四问', parentClusterId: 'c2' }),
    ];
    const { chapters, unassignedCount } = buildOutline([isl], clusters, []);
    expect(unassignedCount).toBe(0);
    expect(chapters).toHaveLength(1);
    expect(chapters[0].title).toBe('阅读方法');
    expect(chapters[0].items).toEqual([
      { id: 'c1', title: '检视阅读', level: 2 },
      { id: 'c2', title: '分析阅读', level: 2 },
      { id: 'c2a', title: '分析阅读四问', level: 3 },
    ]);
  });

  it('子簇任意深度统一压平到 level 3（方案 A）', () => {
    const isl = island('i1', { positionX: 1, positionY: 1 });
    const clusters = [
      clu('top', { title: 'T', islandId: 'i1' }),
      clu('d1', { title: 'D1', parentClusterId: 'top' }),
      clu('d2', { title: 'D2', parentClusterId: 'd1' }),   // 第 3 层
      clu('d3', { title: 'D3', parentClusterId: 'd2' }),   // 第 4 层
    ];
    const { chapters } = buildOutline([isl], clusters, []);
    const levels = chapters[0].items.map(i => i.level);
    expect(levels).toEqual([2, 3, 3, 3]); // 顶层=2，所有后代不论深度=3
    expect(chapters[0].items.map(i => i.id)).toEqual(['top', 'd1', 'd2', 'd3']); // DFS 顺序
  });
});

describe('buildOutline · 排序', () => {
  it('已落位的岛按 (y, x) 阅读序', () => {
    const a = island('a', { title: 'A', positionX: 0, positionY: 300 });
    const b = island('b', { title: 'B', positionX: 0, positionY: 100 });
    const c = island('c', { title: 'C', positionX: 500, positionY: 100 });
    const clusters = [
      clu('ca', { islandId: 'a' }), clu('cb', { islandId: 'b' }), clu('cc', { islandId: 'c' }),
    ];
    const { chapters } = buildOutline([a, b, c], clusters, []);
    expect(chapters.map(ch => ch.title)).toEqual(['B', 'C', 'A']); // y=100 行(B,C 按 x) → y=300(A)
  });

  it('未落位（0,0）的岛回退 createdAt，且排在已落位之后', () => {
    const placed = island('p', { title: 'P', positionX: 10, positionY: 10 });
    const fresh1 = island('f1', { title: 'F1' }); // createdAt 较早
    const fresh2 = island('f2', { title: 'F2' });
    const clusters = [
      clu('cp', { islandId: 'p' }), clu('cf1', { islandId: 'f1' }), clu('cf2', { islandId: 'f2' }),
    ];
    const { chapters } = buildOutline([fresh2, placed, fresh1], clusters, []);
    expect(chapters.map(ch => ch.title)).toEqual(['P', 'F1', 'F2']);
  });
});

describe('buildOutline · 兜底', () => {
  it('空岛跳过、不产空章', () => {
    const full = island('full', { title: 'Full', positionX: 1, positionY: 1 });
    const empty = island('empty', { title: 'Empty', positionX: 1, positionY: 2 });
    const { chapters } = buildOutline([full, empty], [clu('c', { islandId: 'full' })], []);
    expect(chapters.map(ch => ch.title)).toEqual(['Full']);
  });

  it('未分组顶层簇不进正文、计入 unassignedCount', () => {
    const isl = island('i1', { positionX: 1, positionY: 1 });
    const clusters = [
      clu('in', { islandId: 'i1' }),
      clu('out1', { islandId: null }),
      clu('out2', { islandId: 'ghost' }), // 悬空岛 id
    ];
    const { chapters, unassignedCount } = buildOutline([isl], clusters, []);
    expect(unassignedCount).toBe(2);
    expect(chapters[0].items.map(i => i.id)).toEqual(['in']);
  });

  it('未命名簇用代表节点 label 兜底', () => {
    const isl = island('i1', { positionX: 1, positionY: 1 });
    const clusters = [clu('c1', { title: null, islandId: 'i1' })];
    const nodes = [node('n1', 'c1', '主动回忆')];
    const { chapters } = buildOutline([isl], clusters, nodes);
    expect(chapters[0].items[0].title).toBe('主动回忆');
  });

  it('无岛 → 空大纲', () => {
    const { chapters, unassignedCount } = buildOutline([], [clu('c', { islandId: null })], []);
    expect(chapters).toEqual([]);
    expect(unassignedCount).toBe(1);
  });
});

describe('outlineToMarkdown', () => {
  it('# 章 / ## 节 / ### 子论点，章间空行', () => {
    const isl1 = island('i1', { title: '阅读方法', positionX: 1, positionY: 1 });
    const isl2 = island('i2', { title: '记忆', positionX: 1, positionY: 2 });
    const clusters = [
      clu('c1', { title: '检视阅读', islandId: 'i1' }),
      clu('c1a', { title: '快速浏览', parentClusterId: 'c1' }),
      clu('c2', { title: '主动回忆', islandId: 'i2' }),
    ];
    const md = outlineToMarkdown(buildOutline([isl1, isl2], clusters, []));
    expect(md).toBe('# 阅读方法\n## 检视阅读\n### 快速浏览\n\n# 记忆\n## 主动回忆\n');
  });
});

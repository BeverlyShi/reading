/**
 * canvasOutline.test.ts — 写作大纲投影 buildOutline / outlineToMarkdown 回归（BEV-268）
 *
 * 验收：三层投影（岛=章 / 顶层簇=节 / 子簇=子论点）、子簇深度压平到 level 3、
 * 章按 order_index（大纲 2.0 阶段 2a 事实源翻转；缺失才回退岛坐标兜底）、拖岛不改章序、
 * inbox 岛不进章节序、空岛跳过、未分组簇计数、未命名簇兜底、Markdown 序列化。
 * 纯函数、零 UI、零网络。
 */

import { describe, it, expect } from 'vitest';
import { buildOutline, buildSidebarOutline, outlineToMarkdown } from '../canvasOutline';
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
  it('章序读 order_index（事实源），与岛坐标无关', () => {
    const a = island('a', { title: 'A', orderIndex: 3000, positionX: 0, positionY: 0 });
    const b = island('b', { title: 'B', orderIndex: 1000, positionX: 0, positionY: 9999 });
    const c = island('c', { title: 'C', orderIndex: 2000, positionX: 999, positionY: 0 });
    const clusters = [
      clu('ca', { islandId: 'a' }), clu('cb', { islandId: 'b' }), clu('cc', { islandId: 'c' }),
    ];
    const { chapters } = buildOutline([a, b, c], clusters, []);
    expect(chapters.map(ch => ch.title)).toEqual(['B', 'C', 'A']);
  });

  it('拖岛不改章序：只改坐标，章节顺序原样不动（阶段 2a 验收硬条件）', () => {
    const a = island('a', { title: 'A', orderIndex: 1000, positionX: 0, positionY: 0 });
    const b = island('b', { title: 'B', orderIndex: 2000, positionX: 0, positionY: 100 });
    const clusters = [clu('ca', { islandId: 'a' }), clu('cb', { islandId: 'b' })];
    const before = buildOutline([a, b], clusters, []).chapters.map(ch => ch.title);
    // 把 B 拖到 A 上方（坐标序翻转），order_index 不动
    const bDragged = { ...b, positionX: -400, positionY: -900 };
    const after = buildOutline([a, bDragged], clusters, []).chapters.map(ch => ch.title);
    expect(before).toEqual(['A', 'B']);
    expect(after).toEqual(before);
  });

  it('章内节按 sort_key，缺失回退 createdAt', () => {
    const isl = island('i1', { orderIndex: 1000 });
    const clusters = [
      clu('c1', { title: 'C1', islandId: 'i1', sortKey: 3000 }),
      clu('c2', { title: 'C2', islandId: 'i1', sortKey: 1000 }),
      clu('c3', { title: 'C3', islandId: 'i1', sortKey: 2000 }),
    ];
    const { chapters } = buildOutline([isl], clusters, []);
    expect(chapters[0].items.map(i => i.id)).toEqual(['c2', 'c3', 'c1']);
  });

  it('inbox 哨兵岛不进章节序（本阶段还不创建，先容忍其存在）', () => {
    const chapter = island('ch', { title: '章', orderIndex: 2000 });
    const inbox = island('ib', { title: '待整理', kind: 'inbox', orderIndex: 1000 });
    const clusters = [clu('cc', { islandId: 'ch' }), clu('ci', { islandId: 'ib' })];
    const { chapters } = buildOutline([chapter, inbox], clusters, []);
    expect(chapters.map(ch => ch.title)).toEqual(['章']);
  });

  it('order_index 全缺失（ensure 之前的老库）→ 兜底按 (y, x) 阅读序', () => {
    const a = island('a', { title: 'A', positionX: 0, positionY: 300 });
    const b = island('b', { title: 'B', positionX: 0, positionY: 100 });
    const c = island('c', { title: 'C', positionX: 500, positionY: 100 });
    const clusters = [
      clu('ca', { islandId: 'a' }), clu('cb', { islandId: 'b' }), clu('cc', { islandId: 'c' }),
    ];
    const { chapters } = buildOutline([a, b, c], clusters, []);
    expect(chapters.map(ch => ch.title)).toEqual(['B', 'C', 'A']); // y=100 行(B,C 按 x) → y=300(A)
  });

  it('兜底口径：未落位（0,0）的岛回退 createdAt，且排在已落位之后', () => {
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

describe('buildSidebarOutline · 研究侧栏大纲（大纲 2.0 阶段 3b）', () => {
  it('层级不压平，观点 / 问题形态随 node_kind（缺省 claim）', () => {
    const isl = island('i1', { title: '阅读方法', orderIndex: 1000 });
    const clusters = [
      clu('c1', { title: '检视阅读值得先做', islandId: 'i1' }),
      clu('c1a', { title: '略读能否替代通读？', parentClusterId: 'c1', nodeKind: 'question' }),
      clu('c1a1', { title: '略读只解决选书', parentClusterId: 'c1a' }),
    ];
    const { chapters } = buildSidebarOutline([isl], clusters, []);
    expect(chapters).toHaveLength(1);
    expect(chapters[0].nodes.map(n => n.id)).toEqual(['c1']);
    const child = chapters[0].nodes[0].children[0];
    expect(child.kind).toBe('question');
    expect(child.children.map(n => n.id)).toEqual(['c1a1']); // 第三层仍在自己的父下，不压平
    expect(chapters[0].nodes[0].kind).toBe('claim'); // node_kind 缺省 = 观点
  });

  it('待整理区 = inbox 哨兵岛下的簇 ∪ 无岛簇 ∪ 悬空岛簇；哨兵岛不成章', () => {
    const chapter = island('ch', { title: '章', orderIndex: 1000 });
    const inbox = island('ib', { title: '待整理区', kind: 'inbox', orderIndex: null });
    const clusters = [
      clu('inChapter', { islandId: 'ch', sortKey: 1000 }),
      clu('inInbox', { islandId: 'ib', sortKey: 1000 }),
      clu('noIsland', { islandId: null, sortKey: 2000 }),
      clu('ghostIsland', { islandId: 'ghost', sortKey: 3000 }),
      clu('kid', { parentClusterId: 'inInbox' }), // 子簇随父簇，不单独进待整理区
    ];
    const { chapters, inbox: loose } = buildSidebarOutline([chapter, inbox], clusters, []);
    expect(chapters.map(ch => ch.islandId)).toEqual(['ch']);
    expect(chapters[0].nodes.map(n => n.id)).toEqual(['inChapter']);
    expect(loose.map(n => n.id)).toEqual(['inInbox', 'noIsland', 'ghostIsland']);
    expect(loose[0].children.map(n => n.id)).toEqual(['kid']);
  });

  it('章序读 order_index、章内读 sort_key（与 order.ts 同一套比较器）', () => {
    const a = island('a', { title: 'A', orderIndex: 2000 });
    const b = island('b', { title: 'B', orderIndex: 1000 });
    const clusters = [
      clu('a1', { islandId: 'a', sortKey: 2000 }),
      clu('a2', { islandId: 'a', sortKey: 1000 }),
      clu('b1', { islandId: 'b', sortKey: 1000 }),
    ];
    const { chapters } = buildSidebarOutline([a, b], clusters, []);
    expect(chapters.map(ch => ch.title)).toEqual(['B', 'A']);
    expect(chapters[1].nodes.map(n => n.id)).toEqual(['a2', 'a1']);
  });

  it('空章保留（章节是结构容器）、未命名簇用代表节点 label 兜底', () => {
    const full = island('full', { title: 'Full', orderIndex: 1000 });
    const empty = island('empty', { title: 'Empty', orderIndex: 2000 });
    const clusters = [clu('c1', { title: null, islandId: 'full' })];
    const { chapters } = buildSidebarOutline([full, empty], clusters, [node('n1', 'c1', '主动回忆')]);
    expect(chapters.map(ch => ch.title)).toEqual(['Full', 'Empty']);
    expect(chapters[0].nodes[0].title).toBe('主动回忆');
    expect(chapters[1].nodes).toEqual([]);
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

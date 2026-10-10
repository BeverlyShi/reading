import { describe, expect, it } from 'vitest';
import { buildRelationMap } from '../relationMap';
import { buildWikiIndex } from '../wikiIndex';
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '../graphNodeMetrics';
import { nearestPointOnRect, nodeTopics, orphanNodes, orphanZoneRect, regionAnchor, regionAssignment, topicMembers, topicRegionRect } from '../topicRegions';

const page = (front = '', body = '') => `---\n${front}\n---\n\n${body}\n`;
const id = (rel: string) => `page:${rel}`;
const A = id('questions/甲主题.md');
const B = id('questions/乙主题.md');

async function build(files: Record<string, string>) {
  const index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel] ?? '',
  });
  return buildRelationMap(index, [{ id: 'b1', title: '书一' }, { id: 'b2', title: '书二' }, { id: 'b3', title: '书三' }, { id: 'b4', title: '书四' }]);
}

const files: Record<string, string> = {
  'questions/甲主题.md': page('book_ids: [b1, b2]'),
  'questions/乙主题.md': page('book_ids: [b2]'),
  'questions/空主题.md': page(),
  '输出/甲总结.md': page('relations:\n  parent: [甲主题]', '[[独占概念]] [[共享概念]] [[独占实体]]'),
  '输出/乙总结.md': page('relations:\n  parent: [乙主题]', '[[共享概念]]'),
  '输出/散稿.md': page('', '[[散稿概念]]'),
  'excerpts/书一总结.md': page('book_id: b1'),
  'excerpts/书二总结.md': page('book_id: b2'),
  'excerpts/书三总结.md': page('book_id: b3'),
  'excerpts/书四总结.md': page('book_id: b4', '[[散稿概念]]'),
  'excerpts/书一摘录.md': page('book_id: b1'),
  'concepts/独占概念.md': page(),
  'concepts/共享概念.md': page(),
  'concepts/出处概念.md': page('book_ids: [b1]'),
  'concepts/跨书概念.md': page('book_ids: [b1, b2]'),
  'concepts/散稿概念.md': page(),
  'concepts/孤立概念.md': page(),
  'entities/独占实体.md': page(),
};

describe('topicMembers / nodeTopics', () => {
  it('原文可同时在两个主题；挂主题的总结只在父主题；摘录跟着原文走', async () => {
    const graph = await build(files);
    const members = topicMembers(graph);
    const topics = nodeTopics(graph);
    expect(members.get(A)!.has('book:b1')).toBe(true);
    expect(members.get(A)!.has('book:b2')).toBe(true);
    expect(members.get(B)!.has('book:b2')).toBe(true);
    expect(members.get(B)!.has('book:b1')).toBe(false);
    expect(topics.get('book:b2')).toEqual(expect.arrayContaining([A, B]));
    expect(topics.get(id('输出/甲总结.md'))).toEqual([A]);
    expect(topics.get(id('输出/乙总结.md'))).toEqual([B]);
    expect(topics.has(id('输出/散稿.md'))).toBe(false);
    expect(topics.get(id('excerpts/书一总结.md'))).toEqual([A]);
    expect(topics.get(id('excerpts/书一摘录.md'))).toEqual([A]);
    expect(topics.get(id('excerpts/书二总结.md'))).toEqual(expect.arrayContaining([A, B]));
    expect(topics.has(id('excerpts/书三总结.md'))).toBe(false);
    expect(members.get(id('questions/空主题.md'))).toEqual(new Set());
    for (const set of members.values()) for (const topic of [A, B]) expect(set.has(topic)).toBe(false);
  });

  it('概念 / 实体只与一个主题有关才算成员，与多个有关的不算但 nodeTopics 全给，谁都没引用的不算', async () => {
    const graph = await build(files);
    const members = topicMembers(graph);
    const topics = nodeTopics(graph);
    expect(members.get(A)!.has(id('concepts/独占概念.md'))).toBe(true);
    expect(members.get(A)!.has(id('entities/独占实体.md'))).toBe(true);
    expect(members.get(A)!.has(id('concepts/共享概念.md'))).toBe(false);
    expect(members.get(B)!.has(id('concepts/共享概念.md'))).toBe(false);
    expect(topics.get(id('concepts/共享概念.md'))).toEqual(expect.arrayContaining([A, B]));
    expect(topics.get(id('concepts/共享概念.md'))).toHaveLength(2);
    expect(members.get(A)!.has(id('concepts/出处概念.md'))).toBe(true);
    expect(topics.get(id('concepts/跨书概念.md'))).toEqual(expect.arrayContaining([A, B]));
    expect([...members.values()].some(set => set.has(id('concepts/跨书概念.md')))).toBe(false);
    for (const rel of ['concepts/散稿概念.md', 'concepts/孤立概念.md']) {
      expect(topics.has(id(rel))).toBe(false);
      expect([...members.values()].some(set => set.has(id(rel)))).toBe(false);
    }
  });
});

describe('regionAssignment / orphanNodes', () => {
  it('只与一个主题有关的节点归那个区域（含跟着原文的卫星）；同时收进两个主题的原文与跨主题概念没有归属', async () => {
    const graph = await build(files);
    const assigned = regionAssignment(graph);
    expect(assigned.get('book:b1')).toBe(A);
    expect(assigned.get(id('excerpts/书一总结.md'))).toBe(A);
    expect(assigned.get(id('excerpts/书一摘录.md'))).toBe(A);
    expect(assigned.get(id('concepts/独占概念.md'))).toBe(A);
    expect(assigned.get(id('输出/乙总结.md'))).toBe(B);
    expect(assigned.has('book:b2')).toBe(false);
    expect(assigned.has(id('excerpts/书二总结.md'))).toBe(false);
    expect(assigned.has(id('concepts/共享概念.md'))).toBe(false);
    expect(assigned.has(id('concepts/跨书概念.md'))).toBe(false);
    expect(assigned.has(id('concepts/孤立概念.md'))).toBe(false);
  });

  it('孤立节点 = 没主题也没连着别的内容；散稿和它引用的概念互相连着不算，书三只连着自己的总结算孤立，书四的总结连出去了就不算，卫星不算', async () => {
    const orphans = orphanNodes(await build(files));
    expect(orphans.has(id('concepts/孤立概念.md'))).toBe(true);
    expect(orphans.has('book:b3')).toBe(true);
    expect(orphans.has('book:b4')).toBe(false);
    expect(orphans.has(id('excerpts/书四总结.md'))).toBe(false);
    expect(orphans.has(id('excerpts/书三总结.md'))).toBe(false);
    expect(orphans.has(id('输出/散稿.md'))).toBe(false);
    expect(orphans.has(id('concepts/散稿概念.md'))).toBe(false);
    expect(orphans.has('book:b1')).toBe(false);
    expect(orphans.has(A)).toBe(false);
  });

  it('未归类软区就是孤立节点的区域矩形；没有孤立节点就没有', () => {
    expect(orphanZoneRect([])).toBeNull();
    expect(orphanZoneRect([{ x: 0, y: 0 }, { x: 400, y: 300 }])).toEqual(topicRegionRect([{ x: 0, y: 0 }, { x: 400, y: 300 }], { x: 0, y: 0 }));
  });
});

describe('topicRegionRect', () => {
  it('成员节点框外接再加 20 边距，顶上多留 20 的标题带，圆角 12', () => {
    const rect = topicRegionRect([{ x: 0, y: 0 }, { x: 400, y: 300 }], { x: 9999, y: 9999 });
    expect(rect).toMatchObject({
      x: -GRAPH_NODE_WIDTH / 2 - 20,
      y: -GRAPH_NODE_HEIGHT / 2 - 40,
      width: 400 + GRAPH_NODE_WIDTH + 40,
      height: 300 + GRAPH_NODE_HEIGHT + 60,
      rx: 12,
    });
  });

  it('不足最小尺寸时以中心撑到 200×120', () => {
    const rect = topicRegionRect([{ x: 100, y: 50 }], { x: 0, y: 0 });
    expect(rect).toMatchObject({ x: 0, y: -20, width: 200, height: 120, rx: 12 });
  });

  it('没有成员用主题自己的坐标为中心画最小尺寸', () => {
    expect(topicRegionRect([], { x: 10, y: 20 })).toMatchObject({ x: -90, y: -50, width: 200, height: 120, rx: 12 });
  });
});

describe('regionAnchor', () => {
  it('按落点画出的最小框正好落回原矩形的位置；矩形中心当落点会往上偏', () => {
    const rect = { x: 300, y: 40, width: 200, height: 120 };
    const anchor = regionAnchor(rect);
    expect(topicRegionRect([], anchor)).toMatchObject({ x: 300, y: 40, width: 200, height: 120 });
    expect(topicRegionRect([], { x: 400, y: 100 }).y).toBeLessThan(40);
  });
});

describe('nearestPointOnRect', () => {
  const rect = { x: 0, y: 0, width: 200, height: 100 };

  it('点在矩形外：正对一条边落在边上，斜对角落在角上', () => {
    expect(nearestPointOnRect({ x: 80, y: -50 }, rect)).toEqual({ x: 80, y: 0 });
    expect(nearestPointOnRect({ x: 300, y: 40 }, rect)).toEqual({ x: 200, y: 40 });
    expect(nearestPointOnRect({ x: -30, y: 160 }, rect)).toEqual({ x: 0, y: 100 });
  });

  it('点在矩形里：投到最近的那条边上', () => {
    expect(nearestPointOnRect({ x: 10, y: 50 }, rect)).toEqual({ x: 0, y: 50 });
    expect(nearestPointOnRect({ x: 100, y: 90 }, rect)).toEqual({ x: 100, y: 100 });
    expect(nearestPointOnRect({ x: 190, y: 50 }, rect)).toEqual({ x: 200, y: 50 });
  });
});

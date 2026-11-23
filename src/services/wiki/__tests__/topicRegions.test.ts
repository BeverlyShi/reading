// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildRelationMap } from '../relationMap';
import { buildWikiIndex } from '../wikiIndex';
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '../graphNodeMetrics';
import { REGION_PADDING, REGION_TITLE_BAND } from '../topicRegions';
import { clampIntoRegion, mapPlacement, nearestPointOnRect, nodeTopics, orphanNodes, orphanZoneRect, regionAnchor, regionAssignment, topicMembers, topicRegionRect } from '../topicRegions';

const page = (front = '', body = '') => `---\n${front}\n---\n\n${body}\n`;
const id = (rel: string) => `page:${rel}`;
const A = id('questions/甲主题.md');
const B = id('questions/乙主题.md');

async function build(files: Record<string, string>, extraBooks: Array<{ id: string; title: string }> = []) {
  const index = await buildWikiIndex({
    listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel] ?? '',
  });
  return buildRelationMap(index, [{ id: 'b1', title: '书一' }, { id: 'b2', title: '书二' }, { id: 'b3', title: '书三' }, { id: 'b4', title: '书四' }, ...extraBooks]);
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
  'concepts/独占概念.md': page('relations:\n  parent: [甲主题]'),
  'concepts/共享概念.md': page('relations:\n  parent: [乙主题]'),
  'concepts/出处概念.md': page('', '[[book:b1]]'),
  'concepts/跨书概念.md': page('', '[[book:b1]] [[book:b2]]'),
  'concepts/旧页头概念.md': page('book_ids: [b1]'),
  'concepts/散稿概念.md': page(),
  'concepts/孤立概念.md': page(),
  'entities/独占实体.md': page('relations:\n  parent: [甲主题]'),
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

  it('概念 / 实体只按页头 parent 归属：被别的主题的总结引用也只在自己主题；正文引书、残留的 book_ids 都不算归属', async () => {
    const graph = await build(files);
    const members = topicMembers(graph);
    const topics = nodeTopics(graph);
    expect(members.get(A)!.has(id('concepts/独占概念.md'))).toBe(true);
    expect(members.get(A)!.has(id('entities/独占实体.md'))).toBe(true);
    expect(topics.get(id('concepts/独占概念.md'))).toEqual([A]);
    expect(topics.get(id('concepts/共享概念.md'))).toEqual([B]);
    expect(members.get(B)!.has(id('concepts/共享概念.md'))).toBe(true);
    expect(members.get(A)!.has(id('concepts/共享概念.md'))).toBe(false);
    for (const rel of ['concepts/出处概念.md', 'concepts/跨书概念.md', 'concepts/旧页头概念.md', 'concepts/散稿概念.md', 'concepts/孤立概念.md']) {
      expect(topics.has(id(rel))).toBe(false);
      expect([...members.values()].some(set => set.has(id(rel)))).toBe(false);
    }
  });
});

describe('mapPlacement', () => {
  const placementFiles: Record<string, string> = {
    ...files,
    '输出/引甲主题.md': page('', '[[甲主题]]'),
    '输出/引成员.md': page('', '[[独占概念]]'),
    '输出/链中.md': page('', '[[独占概念]] [[链尾概念]]'),
    'concepts/链尾概念.md': page(),
    '输出/两头.md': page('', '[[甲总结]] [[乙总结]]'),
    '输出/成对.md': page('', '[[成对概念]]'),
    'concepts/成对概念.md': page(),
    'excerpts/书五总结.md': page('book_id: b5', '[[独占概念]]'),
    'concepts/两头概念.md': page('', '[[甲总结]] [[乙总结]]'),
  };
  const placements = async () => mapPlacement(await build(placementFiles, [{ id: 'b5', title: '书五' }]));

  it('老布局：主题成员是 member；只是链到主题或成员的不再贴靠，一律 unclassified', async () => {
    const placed = await placements();
    expect(placed.get('book:b1')).toEqual({ kind: 'member', topic: A });
    expect(placed.get(id('concepts/独占概念.md'))).toEqual({ kind: 'member', topic: A });
    for (const rel of ['输出/引甲主题.md', '输出/引成员.md', '输出/链中.md', 'concepts/链尾概念.md', 'concepts/出处概念.md']) {
      expect(placed.get(id(rel)), rel).toEqual({ kind: 'unclassified' });
    }
    // 被甲主题的总结引用的乙主题概念：落在乙主题自己的区域
    expect(placed.get(id('concepts/共享概念.md'))).toEqual({ kind: 'member', topic: B });
  });

  it('老布局：碰两个主题的、同时收进两个主题的原文也进 unclassified，不再停在框之间', async () => {
    const placed = await placements();
    expect(placed.get(id('输出/两头.md'))).toEqual({ kind: 'unclassified' });
    expect(placed.get(id('concepts/两头概念.md'))).toEqual({ kind: 'unclassified' });
    expect(placed.get('book:b2')).toEqual({ kind: 'unclassified' });
  });

  it('不碰任何主题的是 unclassified：孤立的、只互相连着的一对、只连着自己卫星的原文', async () => {
    const placed = await placements();
    expect(placed.get(id('concepts/孤立概念.md'))).toEqual({ kind: 'unclassified' });
    expect(placed.get(id('输出/成对.md'))).toEqual({ kind: 'unclassified' });
    expect(placed.get(id('concepts/成对概念.md'))).toEqual({ kind: 'unclassified' });
    expect(placed.get('book:b3')).toEqual({ kind: 'unclassified' });
    expect(placed.get(id('输出/散稿.md'))).toEqual({ kind: 'unclassified' });
    expect(placed.get('book:b4')).toEqual({ kind: 'unclassified' });
  });

  it('卫星连到主题成员也不让原文贴靠；卫星与主题本身不在结果里', async () => {
    const placed = await placements();
    expect(placed.get('book:b5')).toEqual({ kind: 'unclassified' });
    for (const satellite of ['excerpts/书一总结.md', 'excerpts/书五总结.md', 'excerpts/书一摘录.md']) expect(placed.has(id(satellite))).toBe(false);
    expect(placed.has(A)).toBe(false);
  });
});

describe('regionAssignment / orphanNodes', () => {
  it('只与一个主题有关的节点归那个区域（含跟着原文的卫星）；同时收进两个主题的原文与没主题的概念没有归属', async () => {
    const graph = await build(files);
    const assigned = regionAssignment(graph);
    expect(assigned.get('book:b1')).toBe(A);
    expect(assigned.get(id('excerpts/书一总结.md'))).toBe(A);
    expect(assigned.get(id('excerpts/书一摘录.md'))).toBe(A);
    expect(assigned.get(id('concepts/独占概念.md'))).toBe(A);
    expect(assigned.get(id('输出/乙总结.md'))).toBe(B);
    expect(assigned.has('book:b2')).toBe(false);
    expect(assigned.has(id('excerpts/书二总结.md'))).toBe(false);
    expect(assigned.get(id('concepts/共享概念.md'))).toBe(B);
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

  it('老布局主题收录的书仍归那个主题，摘录跟着它', async () => {
    const graph = await build({
      'questions/甲主题.md': page('book_ids: [b1]'),
      'excerpts/书一摘录.md': page('book_id: b1'),
    });
    expect(graph.nodes.find(node => node.id === 'book:b1')?.home).toBeUndefined();
    expect(regionAssignment(graph).get('book:b1')).toBe(A);
    expect(regionAssignment(graph).get(id('excerpts/书一摘录.md'))).toBe(A);
    expect(mapPlacement(graph).get('book:b1')).toEqual({ kind: 'member', topic: A });
  });

  it('未归类软区就是孤立节点的区域矩形；没有孤立节点就没有', () => {
    expect(orphanZoneRect([])).toBeNull();
    expect(orphanZoneRect([{ x: 0, y: 0 }, { x: 400, y: 300 }])).toEqual(topicRegionRect([{ x: 0, y: 0 }, { x: 400, y: 300 }], { x: 0, y: 0 }));
  });
});

describe('新布局：画进文件实际存放的主题文件夹', () => {
  const FA = id('甲/主题.md');
  const FB = id('乙/主题.md');
  const folderFiles: Record<string, string> = {
    '甲/主题.md': page('status: 未解答'),
    '乙/主题.md': page('status: 未解答'),
    '甲/笔记.md': page('', '[[book:b1]]'),
    '乙/调研 引用.md': page('type: source-ref\nbook_id: b1', ''),
    '待整理/调研 摘录.md': page('type: excerpt\nbook_id: b1'),
    '待整理/散稿.md': page('', '[[甲]] [[笔记]] [[book:b3]] [[book:b4]]'),
    '杂物/没有主题页.md': page('', '[[甲]]'),
  };
  const locations = new Map([['b1', '甲/调研.pdf'], ['b2', '乙/资料.pdf'], ['b3', '杂物/报告.pdf'], ['b4', '根.pdf']]);
  const buildFolders = async () => {
    const index = await buildWikiIndex({
      listTree: async () => Object.keys(folderFiles).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
      readFile: async rel => folderFiles[rel] ?? '',
    }, { bookLocations: locations });
    return buildRelationMap(index, [{ id: 'b1', title: '调研' }, { id: 'b2', title: '资料' }, { id: 'b3', title: '报告' }, { id: 'b4', title: '根' }]);
  };

  it('原文在甲、乙放了替身：原文只画进甲，乙不框它，只有一条乙 → 原文的替身收录线', async () => {
    const graph = await buildFolders();
    expect(graph.nodes.find(node => node.id === 'book:b1')?.home).toBe(FA);
    expect(regionAssignment(graph).get('book:b1')).toBe(FA);
    expect(mapPlacement(graph).get('book:b1')).toEqual({ kind: 'member', topic: FA });
    const relations = graph.edges.flatMap(edge => edge.relations);
    expect(relations).toContainEqual({ source: FB, target: 'book:b1', kind: 'includes', reference: true });
    // 列表那边乙仍有这份资料
    expect(topicMembers(graph).get(FB)!.has('book:b1')).toBe(true);
  });

  it('摘录文件放在待整理，原文在甲：摘录跟原文画进甲', async () => {
    const graph = await buildFolders();
    expect(graph.nodes.find(node => node.id === id('待整理/调研 摘录.md'))?.home).toBe(FA);
    expect(regionAssignment(graph).get(id('待整理/调研 摘录.md'))).toBe(FA);
  });

  it('待整理、根目录、没有主题页的文件夹里的都进未归类，链到主题或主题成员也不贴靠', async () => {
    const graph = await buildFolders();
    const placed = mapPlacement(graph);
    const relations = graph.edges.flatMap(edge => edge.relations);
    expect(relations).toContainEqual({ source: id('待整理/散稿.md'), target: FA, kind: 'link' });
    expect(relations).toContainEqual({ source: id('待整理/散稿.md'), target: id('甲/笔记.md'), kind: 'link' });
    expect(placed.get(id('甲/笔记.md'))).toEqual({ kind: 'member', topic: FA });
    expect(placed.get(id('待整理/散稿.md'))).toEqual({ kind: 'unclassified' });
    expect(placed.get('book:b3')).toEqual({ kind: 'unclassified' });
    expect(placed.get('book:b4')).toEqual({ kind: 'unclassified' });
    expect(graph.nodes.some(node => node.id === id('杂物/没有主题页.md'))).toBe(false);
    for (const nodeId of [id('待整理/散稿.md'), 'book:b3', 'book:b4']) expect(regionAssignment(graph).has(nodeId)).toBe(false);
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

describe('clampIntoRegion', () => {
  const others = [{ x: 0, y: 0 }, { x: 300, y: 200 }];
  const anchor = { x: 150, y: 110 };
  const inside = (point: { x: number; y: number }, rect: { x: number; y: number; width: number; height: number }) => {
    expect(point.x - GRAPH_NODE_WIDTH / 2).toBeGreaterThanOrEqual(rect.x + REGION_PADDING - 1e-9);
    expect(point.x + GRAPH_NODE_WIDTH / 2).toBeLessThanOrEqual(rect.x + rect.width - REGION_PADDING + 1e-9);
    expect(point.y - GRAPH_NODE_HEIGHT / 2).toBeGreaterThanOrEqual(rect.y + REGION_PADDING + REGION_TITLE_BAND - 1e-9);
    expect(point.y + GRAPH_NODE_HEIGHT / 2).toBeLessThanOrEqual(rect.y + rect.height - REGION_PADDING + 1e-9);
  };

  it('框里的点不动', () => {
    expect(clampIntoRegion({ x: 120, y: 90 }, others, anchor)).toEqual({ x: 120, y: 90 });
  });

  it('出框的点夹到其他成员撑出的框边上，框不被拖大', () => {
    const rect = topicRegionRect(others, anchor);
    const point = clampIntoRegion({ x: 3000, y: -900 }, others, anchor);
    expect(point).toEqual({ x: 300, y: 0 });
    inside(point, rect);
    expect(topicRegionRect([...others, point], anchor)).toEqual(rect);
    expect(clampIntoRegion({ x: -3000, y: 5000 }, others, anchor)).toEqual({ x: 0, y: 200 });
  });

  it('单成员主题（没有其他成员）夹在落点的最小框里', () => {
    const rect = topicRegionRect([], anchor);
    const point = clampIntoRegion({ x: 900, y: 900 }, [], anchor);
    inside(point, rect);
    // 最小框以成员为中心撑开，会跟着挪一点，但不会变大
    const after = topicRegionRect([point], anchor);
    expect([after.width, after.height]).toEqual([rect.width, rect.height]);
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

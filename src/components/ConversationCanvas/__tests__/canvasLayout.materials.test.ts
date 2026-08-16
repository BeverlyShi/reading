/**
 * canvasLayout.materials.test.ts — 卡底入口区估高（大纲 2.0 · 阶段 3b + 卡底双入口）
 *
 * 布局槽位与渲染层吃同一份材料，否则展开材料的卡会撑出岛外。两条内容源在调用方
 * （useClusterMaterials）已归一，这里各验一例：canvas_materials 行 / 旧卡回退节点详情。
 * 材料入口与关系入口共用卡底一行（PRD 12.4），故两者只要有其一就多占一行、不重复占。
 */

import { describe, it, expect } from 'vitest';
import { estimateCanvasNodeSize, CARD_NODE_W } from '../canvasLayout';
import { legacyMaterialsOf } from '@/services/canvas/outlineRead';
import type { CanvasCluster, CanvasNode, NodeDetail } from '@/services/canvasService';

const head = (detail: NodeDetail | null = { role: 'point', summary: '', sections: [] }) => ({ detail, label: '陈述句' });
/** 单行陈述句的卡头高度：22（上下内边距 + 边框）+ 19（12px / 1.55）。 */
const HEAD_1LINE = 41;

const clu = (id: string): CanvasCluster => ({
  id, bookId: 'b1', projectId: null, sourceBookId: null, sourceMessageId: null, sourceQuote: null,
  title: '陈述句', clusterSource: 'ai', archetype: 'card', parentClusterId: null, islandId: 'i1',
  positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});
const node = (id: string, clusterId: string, label: string, detail: NodeDetail | null): CanvasNode => ({
  id, bookId: 'b1', projectId: null, clusterId, label, detail, nodeSource: 'ai',
  derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
});

describe('estimateCanvasNodeSize · 材料区（canvas_materials 行）', () => {
  const materials = [
    { id: 'm1', content: '实验：先检视再精读，理解度提高' },
    { id: 'm2', content: '案例：三小时读完一本方法书' },
  ];

  it('没有材料、没有关系 → 折叠卡头只有陈述句行', () => {
    expect(estimateCanvasNodeSize(head(), false, '陈述句')).toEqual({ w: CARD_NODE_W, h: HEAD_1LINE });
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { materials: [] }))
      .toEqual({ w: CARD_NODE_W, h: HEAD_1LINE });
  });

  it('有材料未展开 → 只加入口行（26px），与条数无关', () => {
    const one = estimateCanvasNodeSize(head(), false, '陈述句', { materials: materials.slice(0, 1) });
    const two = estimateCanvasNodeSize(head(), false, '陈述句', { materials });
    expect(one.h).toBe(HEAD_1LINE + 26);
    expect(two.h).toBe(one.h);
  });

  it('展开 → 入口行之外按条数与正文长度累加（每条 ≥ 19 + 8）', () => {
    const folded = estimateCanvasNodeSize(head(), false, '陈述句', { materials });
    const open = estimateCanvasNodeSize(head(), false, '陈述句', { materials, materialsExpanded: true });
    expect(open.h).toBe(folded.h + 2 * (19 + 8)); // 两条都是单行（cpl = floor((340-42)/13) = 22）
  });

  it('只有关系（无材料）→ 同样占一个入口行', () => {
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { relations: 2 }).h).toBe(HEAD_1LINE + 26);
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { relations: 0 }).h).toBe(HEAD_1LINE);
  });

  it('材料 + 关系共用同一行，不各占一行', () => {
    const both = estimateCanvasNodeSize(head(), false, '陈述句', { materials, relations: 3 });
    expect(both.h).toBe(HEAD_1LINE + 26);
  });

  it('展开态卡头（有摘要 / 积木）同样计入材料区', () => {
    const detail: NodeDetail = { role: 'point', summary: '摘要', sections: [] };
    const without = estimateCanvasNodeSize(head(detail), true, '陈述句');
    const with_ = estimateCanvasNodeSize(head(detail), true, '陈述句', { materials, materialsExpanded: true });
    expect(with_.h).toBe(without.h + 26 + 2 * (19 + 8));
  });
});

describe('estimateCanvasNodeSize · 材料区（旧卡回退节点详情）', () => {
  it('旧卡的材料来自节点详情，估高与材料行同口径', () => {
    const cluster = clu('c1');
    const nodes = [node('n1', 'c1', '旧卡要点', { role: 'point', summary: '要点摘要', sections: [] })];
    const legacy = legacyMaterialsOf(cluster, nodes);
    expect(legacy).toHaveLength(1);

    const folded = estimateCanvasNodeSize(head(), false, '陈述句', { materials: legacy });
    expect(folded.h).toBe(HEAD_1LINE + 26);

    const open = estimateCanvasNodeSize(head(), false, '陈述句', { materials: legacy, materialsExpanded: true });
    // 「旧卡要点\n要点摘要」9 字 → 单行（cpl=22）
    expect(open.h).toBe(folded.h + (19 + 8));
  });

  it('长材料按 340 宽折行累加（宁高留缝，不偏低致卡出岛）', () => {
    const long = [{ id: 'm1', content: '一'.repeat(45) }]; // cpl=22 → 3 行
    const open = estimateCanvasNodeSize(head(), false, '陈述句', { materials: long, materialsExpanded: true });
    expect(open.h).toBe(HEAD_1LINE + 26 + 3 * 19 + 8);
  });
});

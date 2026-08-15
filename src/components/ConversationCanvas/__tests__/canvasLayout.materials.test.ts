/**
 * canvasLayout.materials.test.ts — 卡底材料区估高（大纲 2.0 · 阶段 3b）
 *
 * 布局槽位与渲染层吃同一份材料，否则展开材料的卡会撑出岛外。两条内容源在调用方
 * （useClusterMaterials）已归一，这里各验一例：canvas_materials 行 / 旧卡回退节点详情。
 */

import { describe, it, expect } from 'vitest';
import { estimateCanvasNodeSize, CARD_HEAD_PILL, CARD_NODE_W } from '../canvasLayout';
import { legacyMaterialsOf } from '@/services/canvas/outlineRead';
import type { CanvasCluster, CanvasNode, NodeDetail } from '@/services/canvasService';

const head = (detail: NodeDetail | null = { role: 'point', summary: '', sections: [] }) => ({ detail, label: '陈述句' });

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

  it('没有材料 → 折叠卡头维持单行 pill 定高', () => {
    expect(estimateCanvasNodeSize(head(), false, '陈述句')).toEqual({ w: CARD_NODE_W, h: CARD_HEAD_PILL });
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { materials: [] }))
      .toEqual({ w: CARD_NODE_W, h: CARD_HEAD_PILL });
  });

  it('有材料未展开 → 只加入口行（26px），与条数无关', () => {
    const one = estimateCanvasNodeSize(head(), false, '陈述句', { materials: materials.slice(0, 1) });
    const two = estimateCanvasNodeSize(head(), false, '陈述句', { materials });
    expect(one.h).toBe(CARD_HEAD_PILL + 26);
    expect(two.h).toBe(one.h);
  });

  it('展开 → 入口行之外按条数与正文长度累加（每条 ≥ 19 + 8）', () => {
    const folded = estimateCanvasNodeSize(head(), false, '陈述句', { materials });
    const open = estimateCanvasNodeSize(head(), false, '陈述句', { materials, materialsExpanded: true });
    expect(open.h).toBe(folded.h + 2 * (19 + 8)); // 两条都是单行（cpl = floor((340-42)/13) = 22）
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
    expect(folded.h).toBe(CARD_HEAD_PILL + 26);

    const open = estimateCanvasNodeSize(head(), false, '陈述句', { materials: legacy, materialsExpanded: true });
    // 「旧卡要点\n要点摘要」9 字 → 单行（cpl=22）
    expect(open.h).toBe(folded.h + (19 + 8));
  });

  it('长材料按 340 宽折行累加（宁高留缝，不偏低致卡出岛）', () => {
    const long = [{ id: 'm1', content: '一'.repeat(45) }]; // cpl=22 → 3 行
    const open = estimateCanvasNodeSize(head(), false, '陈述句', { materials: long, materialsExpanded: true });
    expect(open.h).toBe(CARD_HEAD_PILL + 26 + 3 * 19 + 8);
  });
});

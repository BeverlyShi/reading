/**
 * canvasLayout.materials.test.ts — 卡底入口区估高（大纲 2.0 · 阶段 3b + 卡底双入口）
 *
 * 批次二起材料正文只在内容卡里呈现，画布卡上只剩一行计数入口 → 卡底高度与材料条数、
 * 正文长度都无关，只看「有没有」。材料入口与关系入口共用卡底一行（PRD 12.4），
 * 故两者只要有其一就多占一行、不重复占。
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

describe('estimateCanvasNodeSize · 卡底入口区', () => {
  it('没有材料、没有关系 → 折叠卡头只有陈述句行', () => {
    expect(estimateCanvasNodeSize(head(), false, '陈述句')).toEqual({ w: CARD_NODE_W, h: HEAD_1LINE });
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { materialCount: 0 }))
      .toEqual({ w: CARD_NODE_W, h: HEAD_1LINE });
  });

  it('有材料 → 只加入口行（26px），与条数无关', () => {
    const one = estimateCanvasNodeSize(head(), false, '陈述句', { materialCount: 1 });
    const many = estimateCanvasNodeSize(head(), false, '陈述句', { materialCount: 12 });
    expect(one.h).toBe(HEAD_1LINE + 26);
    expect(many.h).toBe(one.h);
  });

  it('只有关系（无材料）→ 同样占一个入口行', () => {
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { relations: 2 }).h).toBe(HEAD_1LINE + 26);
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { relations: 0 }).h).toBe(HEAD_1LINE);
  });

  it('材料 + 关系共用同一行，不各占一行', () => {
    const both = estimateCanvasNodeSize(head(), false, '陈述句', { materialCount: 2, relations: 3 });
    expect(both.h).toBe(HEAD_1LINE + 26);
  });

  it('展开态卡头（有摘要 / 积木）同样只加一个入口行', () => {
    const detail: NodeDetail = { role: 'point', summary: '摘要', sections: [] };
    const without = estimateCanvasNodeSize(head(detail), true, '陈述句');
    const with_ = estimateCanvasNodeSize(head(detail), true, '陈述句', { materialCount: 2 });
    expect(with_.h).toBe(without.h + 26);
  });

  it('旧卡回退节点详情的材料，同样只出一行入口', () => {
    const legacy = legacyMaterialsOf(clu('c1'), [
      node('n1', 'c1', '旧卡要点', { role: 'point', summary: '要点摘要', sections: [] }),
    ]);
    expect(legacy).toHaveLength(1);
    expect(estimateCanvasNodeSize(head(), false, '陈述句', { materialCount: legacy.length }).h)
      .toBe(HEAD_1LINE + 26);
  });
});

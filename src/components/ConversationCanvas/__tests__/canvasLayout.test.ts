/**
 * canvasLayout.test.ts — 折叠态尺寸估算（S3 BEV-130）+ dagre 簇内分层布局（S4 BEV-131）
 *
 * estimateCollapsedSize：S4 布局的输入契约（旧节点回退固定尺寸 / concept 更宽 / 高度随摘要封顶）。
 * layoutCluster：漏斗分层正确、并列同层、0 边不崩、contrasts_with 不改变上下分层（决策 5）。
 */

import { describe, it, expect } from 'vitest';
import { estimateCollapsedSize, layoutCluster, NODE_W, NODE_H } from '../canvasLayout';
import type { CanvasNode, NodeDetail, RelationshipType } from '@/services/canvasService';

function makeNode(detail: NodeDetail | null): CanvasNode {
  return {
    id: 'n1', bookId: 'b1', projectId: null, clusterId: 'c1', label: '标题',
    detail, nodeSource: 'ai', derivedFromNodeId: null, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
  };
}
const detail = (role: NodeDetail['role'], summary: string): NodeDetail => ({ role, summary, sections: [] });

describe('estimateCollapsedSize', () => {
  it('旧节点（detail===null）→ 回退小标签固定尺寸', () => {
    expect(estimateCollapsedSize(makeNode(null))).toEqual({ w: NODE_W, h: NODE_H });
  });

  it('折叠态 point/concept 同宽（248，与 CanvasNode w-[248px] 对齐）', () => {
    const c = estimateCollapsedSize(makeNode(detail('concept', '')));
    const p = estimateCollapsedSize(makeNode(detail('point', '')));
    expect(c.w).toBe(248);
    expect(p.w).toBe(248);
  });

  it('空 summary → 单行高度（38 + 18 + 16 = 72）', () => {
    expect(estimateCollapsedSize(makeNode(detail('concept', '')))).toEqual({ w: 248, h: 72 });
    expect(estimateCollapsedSize(makeNode(detail('point', '')))).toEqual({ w: 248, h: 72 });
  });

  it('高度随 summary 增长：concept 约 40 字 → 3 行（38 + 54 + 16 = 108）', () => {
    // charsPerLine = floor((248-26)/13) = 17；40 字 → ceil(40/17)=3 行
    const long = '一'.repeat(40);
    expect(estimateCollapsedSize(makeNode(detail('concept', long))).h).toBe(108);
  });

  it('summary 超长 → 封顶 3 行（不会无限增高）', () => {
    const veryLong = '字'.repeat(500);
    expect(estimateCollapsedSize(makeNode(detail('concept', veryLong))).h).toBe(108);
    expect(estimateCollapsedSize(makeNode(detail('point', veryLong))).h).toBe(108);
  });

  it('短 summary 仍为单行（不低于 1 行）', () => {
    expect(estimateCollapsedSize(makeNode(detail('concept', '短'))).h).toBe(72);
  });
});

// ── layoutCluster（dagre 簇内分层）──────────────────────────────────────────

const ln = (id: string) => ({ id, detail: detail('point', '') }); // 同尺寸，便于比对 y
const rel = (s: string, t: string, type: RelationshipType) =>
  ({ sourceNodeId: s, targetNodeId: t, relationshipType: type });
const SAME = 1; // 同层 y 容差（同尺寸节点同 rank → y 相等，留 1px 容错）

describe('layoutCluster（dagre 簇内分层）', () => {
  it('漏斗形：源在顶层、汇在底层，中间两节点同层', () => {
    // A → B, A → C, B → D, C → D
    const nodes = ['A', 'B', 'C', 'D'].map(ln);
    const edges = [
      rel('A', 'B', 'caused_by'), rel('A', 'C', 'caused_by'),
      rel('B', 'D', 'caused_by'), rel('C', 'D', 'caused_by'),
    ];
    const p = layoutCluster(nodes, edges);
    expect(p.A.y).toBeLessThan(p.B.y);          // 源在上
    expect(Math.abs(p.B.y - p.C.y)).toBeLessThan(SAME); // B、C 同层
    expect(p.D.y).toBeGreaterThan(p.B.y);       // 汇在下
  });

  it('并列：同源两子节点同层、左右分开', () => {
    const nodes = ['A', 'B', 'C'].map(ln);
    const p = layoutCluster(nodes, [rel('A', 'B', 'caused_by'), rel('A', 'C', 'caused_by')]);
    expect(Math.abs(p.B.y - p.C.y)).toBeLessThan(SAME); // 同层
    expect(p.B.x).not.toBe(p.C.x);                       // 左右分开
  });

  it('0 边：每节点都有坐标、不抛错', () => {
    const p = layoutCluster(['A', 'B', 'C'].map(ln), []);
    expect(Object.keys(p)).toEqual(['A', 'B', 'C']);
  });

  it('空节点 → 空对象', () => {
    expect(layoutCluster([], [])).toEqual({});
  });

  it('contrasts_with 不参与分层：对比两节点同层并排，不被排成上下', () => {
    const nodes = ['A', 'B'].map(ln);
    const p = layoutCluster(nodes, [rel('A', 'B', 'contrasts_with')]);
    expect(Math.abs(p.A.y - p.B.y)).toBeLessThan(SAME); // 同层（未被当因果边上下堆叠）
  });

  it('指向不存在节点的边被忽略、不抛错', () => {
    const p = layoutCluster([ln('A')], [rel('A', 'ghost', 'caused_by')]);
    expect(p.A).toBeDefined();
  });
});

/**
 * canvasLayout.test.ts — 折叠态尺寸估算（C 方案 S3 BEV-130 · 决策 A）
 *
 * estimateCollapsedSize 是 S4（BEV-131）布局的输入契约，必须可测：
 *   - 旧节点（detail===null）回退小标签固定尺寸
 *   - concept 比 point 宽
 *   - 高度随 summary 文本长度增长，并在 3 行处封顶
 */

import { describe, it, expect } from 'vitest';
import { estimateCollapsedSize, NODE_W, NODE_H } from '../canvasLayout';
import type { CanvasNode, NodeDetail } from '@/services/canvasService';

function makeNode(detail: NodeDetail | null): CanvasNode {
  return {
    id: 'n1', bookId: 'b1', clusterId: 'c1', label: '标题',
    detail, positionX: 0, positionY: 0, positionLocked: false, createdAt: 0,
  };
}
const detail = (role: NodeDetail['role'], summary: string): NodeDetail => ({ role, summary, sections: [] });

describe('estimateCollapsedSize', () => {
  it('旧节点（detail===null）→ 回退小标签固定尺寸', () => {
    expect(estimateCollapsedSize(makeNode(null))).toEqual({ w: NODE_W, h: NODE_H });
  });

  it('concept 比 point 宽', () => {
    const c = estimateCollapsedSize(makeNode(detail('concept', '')));
    const p = estimateCollapsedSize(makeNode(detail('point', '')));
    expect(c.w).toBe(262);
    expect(p.w).toBe(230);
    expect(c.w).toBeGreaterThan(p.w);
  });

  it('空 summary → 单行高度（38 + 18 + 16 = 72）', () => {
    expect(estimateCollapsedSize(makeNode(detail('concept', '')))).toEqual({ w: 262, h: 72 });
    expect(estimateCollapsedSize(makeNode(detail('point', '')))).toEqual({ w: 230, h: 72 });
  });

  it('高度随 summary 增长：concept 约 40 字 → 3 行（38 + 54 + 16 = 108）', () => {
    // concept charsPerLine = floor((262-26)/13) = 18；40 字 → ceil(40/18)=3 行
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

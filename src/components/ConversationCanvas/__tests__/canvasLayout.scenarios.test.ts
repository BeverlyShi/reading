/**
 * canvasLayout.scenarios.test.ts — S4 布局（BEV-131）验收级场景测试
 *
 * 不同于 canvasLayout.test.ts 的单点断言，本文件用真实知识图形态，程序化校验
 * BEV-131 的验收标准（对照原型效果），把"肉眼看排得整不整齐"翻译成可断言的几何性质：
 *
 *   ① 因果方向一致：每条有向边都自上而下（target 严格在 source 下方）→ 无逆向箭头、流向可读。
 *   ② 无重叠：按折叠态尺寸算每个节点的包围盒，两两不相交（决策 6）。
 *   ③ 同层并列：同源的并列子节点排在同一层、左右分开。
 *   ④ 中心放射：父节点重心对齐——横坐标落在子节点跨度之内（居中，不偏在一侧）。
 *   ⑤ 对比并排：contrasts_with 的两节点同层并排，不被排成上下因果（决策 5）。
 *   ⑥ 纯解释/边界：单节点、0 边不崩。
 *   ⑦ 确定性：同输入两次布局结果完全一致（保证预览=入库所存，决策 4）。
 */

import { describe, it, expect } from 'vitest';
import { layoutCluster, estimateCollapsedSize } from '../canvasLayout';
import type { NodeDetail, RelationshipType } from '@/services/canvasService';

// ── 构造辅助 ──────────────────────────────────────────────────────────────────

type N = { id: string; detail: NodeDetail | null };
const node = (id: string, role: NodeDetail['role'] = 'point', summary = ''): N =>
  ({ id, detail: { role, summary, sections: [] } });
const rel = (s: string, t: string, type: RelationshipType) =>
  ({ sourceNodeId: s, targetNodeId: t, relationshipType: type });

interface Box { id: string; x: number; y: number; w: number; h: number }
const boxesOf = (nodes: N[], pos: Record<string, { x: number; y: number }>): Box[] =>
  nodes.map(n => {
    const { w, h } = estimateCollapsedSize(n);
    return { id: n.id, x: pos[n.id].x, y: pos[n.id].y, w, h };
  });

/** 返回第一对相交的包围盒 id（无重叠返回 null）。同尺寸/混合尺寸通用 */
function firstOverlap(bs: Box[]): [string, string] | null {
  for (let i = 0; i < bs.length; i++) {
    for (let j = i + 1; j < bs.length; j++) {
      const a = bs[i], b = bs[j];
      const hit = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      if (hit) return [a.id, b.id];
    }
  }
  return null;
}

/** 节点垂直中心 */
const cy = (pos: Record<string, { x: number; y: number }>, n: N) =>
  pos[n.id].y + estimateCollapsedSize(n).h / 2;

// ── 场景 ─────────────────────────────────────────────────────────────────────

describe('S4 布局验收 · 因果级联（链式 A→B→C→D）', () => {
  const nodes = [node('A', 'concept', '源头概念'), node('B'), node('C'), node('D', 'concept', '最终结论')];
  const edges = [rel('A', 'B', 'caused_by'), rel('B', 'C', 'caused_by'), rel('C', 'D', 'caused_by')];
  const pos = layoutCluster(nodes, edges);

  it('① 链路严格自上而下递增', () => {
    expect(pos.A.y).toBeLessThan(pos.B.y);
    expect(pos.B.y).toBeLessThan(pos.C.y);
    expect(pos.C.y).toBeLessThan(pos.D.y);
  });
  it('② 无重叠', () => {
    expect(firstOverlap(boxesOf(nodes, pos))).toBeNull();
  });
});

describe('S4 布局验收 · 漏斗（A→B, A→C, B→D, C→D）', () => {
  const nodes = ['A', 'B', 'C', 'D'].map(id => node(id));
  const edges = [
    rel('A', 'B', 'caused_by'), rel('A', 'C', 'caused_by'),
    rel('B', 'D', 'caused_by'), rel('C', 'D', 'caused_by'),
  ];
  const pos = layoutCluster(nodes, edges);

  it('① 每条有向边都向下（无逆向）', () => {
    for (const e of edges) {
      expect(cy(pos, node(e.targetNodeId))).toBeGreaterThan(cy(pos, node(e.sourceNodeId)));
    }
  });
  it('③ 中间两节点 B、C 同层并列、左右分开', () => {
    expect(Math.abs(pos.B.y - pos.C.y)).toBeLessThan(1);
    expect(pos.B.x).not.toBe(pos.C.x);
  });
  it('源 A 在最顶、汇 D 在最底', () => {
    const ys = Object.values(pos).map(p => p.y);
    expect(pos.A.y).toBe(Math.min(...ys));
    expect(pos.D.y).toBe(Math.max(...ys));
  });
  it('② 无重叠', () => {
    expect(firstOverlap(boxesOf(nodes, pos))).toBeNull();
  });
});

describe('S4 布局验收 · 中心放射（C → A,B,D,E）', () => {
  const nodes = ['C', 'A', 'B', 'D', 'E'].map(id => node(id));
  const edges = ['A', 'B', 'D', 'E'].map(t => rel('C', t, 'caused_by'));
  const pos = layoutCluster(nodes, edges);

  it('④ 父节点居中：C.x 落在子节点横向跨度之内', () => {
    const childXs = ['A', 'B', 'D', 'E'].map(id => pos[id].x);
    expect(pos.C.x).toBeGreaterThanOrEqual(Math.min(...childXs));
    expect(pos.C.x).toBeLessThanOrEqual(Math.max(...childXs));
  });
  it('③ 四个子节点同层', () => {
    const childYs = ['A', 'B', 'D', 'E'].map(id => pos[id].y);
    expect(Math.max(...childYs) - Math.min(...childYs)).toBeLessThan(1);
  });
  it('父在子之上、无重叠', () => {
    expect(pos.C.y).toBeLessThan(pos.A.y);
    expect(firstOverlap(boxesOf(nodes, pos))).toBeNull();
  });
});

describe('S4 布局验收 · 对比并列（急性压力 ⟷ 慢性压力 → 应对方式）', () => {
  const nodes = [node('急性压力', 'concept'), node('慢性压力', 'concept'), node('应对方式')];
  const edges = [
    rel('急性压力', '慢性压力', 'contrasts_with'), // 无向，不分层
    rel('急性压力', '应对方式', 'caused_by'),
    rel('慢性压力', '应对方式', 'caused_by'),
  ];
  const pos = layoutCluster(nodes, edges);

  it('⑤ 对比两概念同层并排，不被排成上下因果', () => {
    expect(Math.abs(pos['急性压力'].y - pos['慢性压力'].y)).toBeLessThan(1);
    expect(pos['急性压力'].x).not.toBe(pos['慢性压力'].x);
  });
  it('应对方式在对比层下方（仅受有向边影响）', () => {
    expect(pos['应对方式'].y).toBeGreaterThan(pos['急性压力'].y);
  });
});

describe('S4 布局验收 · 混合尺寸不重叠（富卡片 concept + 光杆 point）', () => {
  // concept 长摘要更高更宽，point 空摘要更小——验证按真实折叠态尺寸排布仍不挤压
  const nodes = [
    node('根概念', 'concept', '一段比较长的摘要文本'.repeat(3)),
    node('分支一', 'concept', '中等长度摘要'),
    node('分支二'),
    node('细节A'), node('细节B'), node('结论', 'concept', '汇总'),
  ];
  const edges = [
    rel('根概念', '分支一', 'composed_of'), rel('根概念', '分支二', 'composed_of'),
    rel('分支一', '细节A', 'supports'), rel('分支二', '细节B', 'supports'),
    rel('细节A', '结论', 'caused_by'), rel('细节B', '结论', 'caused_by'),
  ];
  const pos = layoutCluster(nodes, edges);

  it('② 任意两节点（含混合尺寸）包围盒不相交', () => {
    expect(firstOverlap(boxesOf(nodes, pos))).toBeNull();
  });
  it('① 全部有向边自上而下', () => {
    for (const e of edges) {
      expect(cy(pos, nodes.find(n => n.id === e.targetNodeId)!))
        .toBeGreaterThan(cy(pos, nodes.find(n => n.id === e.sourceNodeId)!));
    }
  });
});

describe('S4 布局验收 · 边界形态', () => {
  it('⑥ 纯解释：单节点 0 边，落点有效', () => {
    const p = layoutCluster([node('唯一概念', 'concept', '一段解释')], []);
    expect(Number.isFinite(p['唯一概念'].x)).toBe(true);
    expect(Number.isFinite(p['唯一概念'].y)).toBe(true);
  });
  it('⑥ 多节点 0 边：各有坐标且互不重叠', () => {
    const nodes = ['A', 'B', 'C'].map(id => node(id));
    const p = layoutCluster(nodes, []);
    expect(firstOverlap(boxesOf(nodes, p))).toBeNull();
  });
});

describe('S4 布局验收 · 确定性（预览=入库所存的前提）', () => {
  it('⑦ 同输入两次布局结果完全一致', () => {
    const nodes = ['A', 'B', 'C', 'D'].map(id => node(id, 'concept', `摘要${id}`));
    const edges = [
      rel('A', 'B', 'caused_by'), rel('A', 'C', 'caused_by'), rel('B', 'D', 'supports'),
    ];
    expect(layoutCluster(nodes, edges)).toEqual(layoutCluster(nodes, edges));
  });
});

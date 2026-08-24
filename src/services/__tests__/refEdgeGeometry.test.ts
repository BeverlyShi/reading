/**
 * refEdgeGeometry.test.ts — 引用连线端点几何的验收（卡片引用与关联卡 · 批 3）
 *
 * 边的渲染在 jsdom 里跑不动（RF 的测量、viewport transform 全在真浏览器里才成立），
 * 所以只测唯一会算错的那段算术：三种相对摆位下端点落在哪条边、坐标是不是那条边的中点。
 *
 * 覆盖：
 *   AC-左→右：目标在源右侧 → 源右边中点 → 目标左边中点。
 *   AC-右→左：目标在源左侧 → 源左边中点 → 目标右边中点。
 *   AC-重叠：水平投影重叠 → 按垂直关系走上下边中点（目标在下 / 在上各一次）。
 */
import { describe, it, expect } from 'vitest';
import { computeRefAnchors, type RefRect } from '../canvas/refEdgeGeometry';

/** 一张标准写作卡的盒子（380×460） */
const card = (x: number, y: number): RefRect => ({ x, y, width: 380, height: 460 });

describe('computeRefAnchors', () => {
  it('AC-左→右：目标在源右侧，走源右边中点 → 目标左边中点', () => {
    const anchors = computeRefAnchors(card(0, 0), card(500, 100));
    expect(anchors).toEqual({
      sourceX: 380, sourceY: 230, sourceSide: 'right',
      targetX: 500, targetY: 330, targetSide: 'left',
    });
  });

  it('AC-左→右：贴边（目标左缘正好等于源右缘）仍算右侧', () => {
    const anchors = computeRefAnchors(card(0, 0), card(380, 0));
    expect(anchors.sourceSide).toBe('right');
    expect(anchors.targetSide).toBe('left');
  });

  it('AC-右→左：目标在源左侧，走源左边中点 → 目标右边中点', () => {
    const anchors = computeRefAnchors(card(600, 0), card(0, 40));
    expect(anchors).toEqual({
      sourceX: 600, sourceY: 230, sourceSide: 'left',
      targetX: 380, targetY: 270, targetSide: 'right',
    });
  });

  it('AC-重叠：水平投影重叠且目标在下，走源下边中点 → 目标上边中点', () => {
    const anchors = computeRefAnchors(card(0, 0), card(60, 600));
    expect(anchors).toEqual({
      sourceX: 190, sourceY: 460, sourceSide: 'bottom',
      targetX: 250, targetY: 600, targetSide: 'top',
    });
  });

  it('AC-重叠：水平投影重叠且目标在上，走源上边中点 → 目标下边中点', () => {
    const anchors = computeRefAnchors(card(0, 600), card(60, 0));
    expect(anchors).toEqual({
      sourceX: 190, sourceY: 600, sourceSide: 'top',
      targetX: 250, targetY: 460, targetSide: 'bottom',
    });
  });

  it('AC-重叠：两张卡完全重合时不抛错，退化成上下边（目标中心不高于源即向下）', () => {
    const anchors = computeRefAnchors(card(0, 0), card(0, 0));
    expect(anchors.sourceSide).toBe('bottom');
    expect(anchors.targetSide).toBe('top');
  });
});

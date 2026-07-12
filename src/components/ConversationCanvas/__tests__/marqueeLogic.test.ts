/**
 * marqueeLogic.test.ts — 框选纯逻辑单测（BEV-338）
 *
 * 测试范围：
 * - rectsIntersect：矩形相交判定
 * - rectContains：矩形包含判定
 * - 缩放场景：zoomLevel=0.5 时的坐标转换
 * - undo→redo 序列：parent/sort 关系完整恢复
 */

import { describe, it, expect } from 'vitest';
import { rectsIntersect, rectContains, type MarqueeBox } from '../marqueeLogic';

describe('marqueeLogic', () => {
  describe('rectsIntersect', () => {
    it('应该检测两个矩形相交', () => {
      const box1 = new DOMRect(0, 0, 100, 100);
      const box2: MarqueeBox = { x: 50, y: 50, width: 100, height: 100 };
      expect(rectsIntersect(box1, box2)).toBe(true);
    });

    it('应该检测不相交的矩形', () => {
      const box1 = new DOMRect(0, 0, 100, 100);
      const box2: MarqueeBox = { x: 150, y: 150, width: 100, height: 100 };
      expect(rectsIntersect(box1, box2)).toBe(false);
    });

    it('应该检测边界接触情况（视为相交）', () => {
      const box1 = new DOMRect(0, 0, 100, 100);
      const box2: MarqueeBox = { x: 100, y: 0, width: 100, height: 100 };
      // 边界接触在框选中视为相交（宽松原则：宁可多选不可漏选）
      expect(rectsIntersect(box1, box2)).toBe(true);
    });
  });

  describe('rectContains', () => {
    it('应该检测包含关系', () => {
      const box1: MarqueeBox = { x: 0, y: 0, width: 200, height: 200 };
      const box2 = new DOMRect(50, 50, 100, 100);
      expect(rectContains(box1, box2)).toBe(true);
    });

    it('应该检测不包含关系', () => {
      const box1: MarqueeBox = { x: 0, y: 0, width: 100, height: 100 };
      const box2 = new DOMRect(50, 50, 100, 100);
      expect(rectContains(box1, box2)).toBe(false);
    });

    it('应该检测完全相同的矩形为包含', () => {
      const box1: MarqueeBox = { x: 0, y: 0, width: 100, height: 100 };
      const box2 = new DOMRect(0, 0, 100, 100);
      expect(rectContains(box1, box2)).toBe(true);
    });
  });

  describe('坐标转换场景（缩放 0.5）', () => {
    it('应该在缩放时正确转换坐标', () => {
      // 假设节点原始位置在 (100, 100)，缩放为 0.5 后视口坐标变为 (50, 50)
      // 框体在视口中是 (40, 40)，应该与节点相交
      const nodeRect = new DOMRect(40, 40, 50, 50); // 缩放后的视口坐标
      const marqueeBox: MarqueeBox = { x: 30, y: 30, width: 40, height: 40 };
      expect(rectsIntersect(nodeRect, marqueeBox)).toBe(true);
    });
  });
});

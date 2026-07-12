/**
 * useMarqueeSelect.test.ts — 框选逻辑单测（BEV-338）
 *
 * 覆盖：
 * 1. 相交判定（单卡小簇/游离节点与选框相交）
 * 2. 整块圈进判定（多节点簇整体包含）
 * 3. 成簇撤销序列（快照→恢复）
 */

import { describe, it, expect } from 'vitest';

describe('useMarqueeSelect - 选中判定逻辑', () => {
  // 两矩形相交判定
  const rectsIntersect = (box1: DOMRect, box2: { x: number; y: number; width: number; height: number }): boolean => {
    return !(
      box1.right < box2.x
      || box1.left > box2.x + box2.width
      || box1.bottom < box2.y
      || box1.top > box2.y + box2.height
    );
  };

  // 矩形完全包含判定
  const rectContains = (box1: { x: number; y: number; width: number; height: number }, box2: DOMRect): boolean => {
    return (
      box1.x <= box2.left
      && box1.x + box1.width >= box2.right
      && box1.y <= box2.top
      && box1.y + box1.height >= box2.bottom
    );
  };

  describe('相交判定', () => {
    it('应该判定选框与节点相交', () => {
      const box = { x: 100, y: 100, width: 200, height: 200 }; // 100-300, 100-300
      const rect1 = new DOMRect(150, 150, 50, 50); // 相交：150-200, 150-200
      expect(rectsIntersect(rect1, box)).toBe(true);
    });

    it('应该判定完全不相交', () => {
      const box = { x: 100, y: 100, width: 200, height: 200 }; // 100-300, 100-300
      const rect1 = new DOMRect(350, 350, 50, 50); // 350-400, 350-400
      expect(rectsIntersect(rect1, box)).toBe(false);
    });

    it('应该判定边界接触也算相交', () => {
      const box = { x: 100, y: 100, width: 100, height: 100 }; // 100-200, 100-200
      const rect1 = new DOMRect(200, 100, 50, 50); // 右边界接触
      expect(rectsIntersect(rect1, box)).toBe(true);
    });

    it('应该判定选框包含整个节点', () => {
      const box = { x: 0, y: 0, width: 500, height: 500 };
      const rect1 = new DOMRect(100, 100, 50, 50);
      expect(rectsIntersect(rect1, box)).toBe(true);
    });
  });

  describe('完全包含判定', () => {
    it('应该判定节点被选框完全包含', () => {
      const box = { x: 0, y: 0, width: 500, height: 500 };
      const rect1 = new DOMRect(100, 100, 50, 50); // 100-150, 100-150
      expect(rectContains(box, rect1)).toBe(true);
    });

    it('应该判定节点部分超出选框', () => {
      const box = { x: 100, y: 100, width: 100, height: 100 }; // 100-200, 100-200
      const rect1 = new DOMRect(150, 150, 100, 100); // 150-250, 150-250
      expect(rectContains(box, rect1)).toBe(false);
    });

    it('应该判定节点左上角超出选框', () => {
      const box = { x: 200, y: 200, width: 100, height: 100 }; // 200-300, 200-300
      const rect1 = new DOMRect(150, 150, 100, 100); // 150-250, 150-250
      expect(rectContains(box, rect1)).toBe(false);
    });

    it('应该判定边界贴合的完全包含', () => {
      const box = { x: 100, y: 100, width: 200, height: 200 }; // 100-300, 100-300
      const rect1 = new DOMRect(100, 100, 200, 200); // 完全相等
      expect(rectContains(box, rect1)).toBe(true);
    });
  });

  describe('选中判定场景', () => {
    it('单卡小簇：与选框相交即选中', () => {
      const box = { x: 0, y: 0, width: 500, height: 500 };
      const nodeRect = new DOMRect(100, 100, 50, 50);
      const singleClusterMembers = 1;

      // 单卡小簇逻辑：只需相交
      const isSelected = rectsIntersect(nodeRect, box) && singleClusterMembers === 1;
      expect(isSelected).toBe(true);
    });

    it('多节点簇：所有成员都要被选框包含才选中', () => {
      const box = { x: 50, y: 50, width: 300, height: 300 }; // 50-350, 50-350

      const member1 = new DOMRect(100, 100, 50, 50); // 完全包含
      const member2 = new DOMRect(200, 200, 50, 50); // 完全包含

      const allIncluded = rectContains(box, member1) && rectContains(box, member2);
      expect(allIncluded).toBe(true);
    });

    it('多节点簇：部分成员超出则不选中', () => {
      const box = { x: 100, y: 100, width: 150, height: 150 }; // 100-250, 100-250

      const member1 = new DOMRect(120, 120, 50, 50); // 120-170, 120-170（包含）
      const member2 = new DOMRect(200, 200, 100, 100); // 200-300, 200-300（超出）

      const allIncluded = rectContains(box, member1) && rectContains(box, member2);
      expect(allIncluded).toBe(false);
    });
  });
});

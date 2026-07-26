/**
 * canvasDragResolve.test.ts — 落点判定单测
 *
 * 覆盖：三带判定、嵌套卡优先级、禁区、岛判定、空白判定、线几何、幽灵文案等。
 */

import { describe, it, expect } from 'vitest';
import {
  resolveDropTarget,
  ghostBadgeText,
  ghostSubtreeText,
  type DragGeometry,
  type DragContext,
} from '../canvasDragResolve';

/**
 * 测试辅助：构建 DragGeometry fixture。
 */
function buildGeometry(
  islands: Array<{ id: string; x: number; y: number; w: number; h: number }> = [],
  cardRects: Array<[string, { x: number; y: number; w: number; h: number }]> = [],
  subtreeRects: Array<[string, { x: number; y: number; w: number; h: number }]> = [],
): DragGeometry {
  return {
    islands,
    cardRects: new Map(cardRects),
    subtreeRects: new Map(subtreeRects),
  };
}

/**
 * 测试辅助：构建 DragContext fixture。
 */
function buildContext(
  srcClusterId: string = 'src-1',
  srcIsSoloIsland: boolean = false,
  subtreeIds: string[] = ['src-1'],
  sourceIslandId?: string,
): DragContext {
  return {
    srcClusterId,
    srcIsSoloIsland,
    subtreeIds: new Set(subtreeIds),
    sourceIslandId,
  };
}

describe('resolveDropTarget', () => {
  describe('三带判定', () => {
    it('卡上 24% 判为 before', () => {
      const geom = buildGeometry([], [['card-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 50, y: 24 }, geom, ctx);
      expect(result.kind).toBe('insert');
      if (result.kind === 'insert') {
        expect(result.position).toBe('before');
      }
    });

    it('卡上 26% 判为 child', () => {
      const geom = buildGeometry([], [['card-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 50, y: 26 }, geom, ctx);
      expect(result.kind).toBe('child');
    });

    it('卡上 74% 判为 child', () => {
      const geom = buildGeometry([], [['card-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 50, y: 74 }, geom, ctx);
      expect(result.kind).toBe('child');
    });

    it('卡上 76% 判为 after', () => {
      const geom = buildGeometry([], [['card-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 50, y: 76 }, geom, ctx);
      expect(result.kind).toBe('insert');
      if (result.kind === 'insert') {
        expect(result.position).toBe('after');
      }
    });
  });

  describe('嵌套卡优先级', () => {
    it('多个命中取面积最小的', () => {
      const geom = buildGeometry(
        [],
        [
          ['large-1', { x: 0, y: 0, w: 200, h: 200 }], // 面积 40000
          ['small-1', { x: 50, y: 50, w: 100, h: 100 }], // 面积 10000
        ],
      );
      const ctx = buildContext();
      // 指针在小卡内部，应匹配小卡
      const result = resolveDropTarget({ x: 100, y: 100 }, geom, ctx);
      expect(result.kind).toBe('child');
      if (result.kind === 'child') {
        expect(result.targetClusterId).toBe('small-1');
      }
    });
  });

  describe('插入线几何', () => {
    it('before 线在卡矩形顶缘', () => {
      const geom = buildGeometry([], [['card-1', { x: 10, y: 20, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 60, y: 24 }, geom, ctx);
      expect(result.kind).toBe('insert');
      if (result.kind === 'insert') {
        expect(result.lineY).toBe(20); // 卡顶缘
        expect(result.lineX).toBe(10);
        expect(result.lineW).toBe(100);
      }
    });

    it('after 无子树展开时线在卡底缘', () => {
      const geom = buildGeometry([], [['card-1', { x: 10, y: 20, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 60, y: 96 }, geom, ctx); // 96 在 75%-100% 范围内
      expect(result.kind).toBe('insert');
      if (result.kind === 'insert') {
        expect(result.lineY).toBe(120); // 卡底缘 = 20 + 100
      }
    });

    it('after 有子树展开时线在子树块底缘', () => {
      const geom = buildGeometry(
        [],
        [['card-1', { x: 10, y: 20, w: 100, h: 100 }]],
        [['card-1', { x: 10, y: 20, w: 100, h: 200 }]], // 子树块更高
      );
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 60, y: 96 }, geom, ctx); // 96 在 75%-100% 范围内
      expect(result.kind).toBe('insert');
      if (result.kind === 'insert') {
        expect(result.lineY).toBe(220); // 子树块底缘 = 20 + 200
      }
    });
  });

  describe('禁区', () => {
    it('目标卡是拖动源本身 → forbidden', () => {
      const geom = buildGeometry([], [['src-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext('src-1', false, ['src-1']);
      const result = resolveDropTarget({ x: 50, y: 50 }, geom, ctx);
      expect(result.kind).toBe('forbidden');
    });

    it('目标卡是拖动源的直接子级 → forbidden', () => {
      const geom = buildGeometry([], [['child-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext('src-1', false, ['src-1', 'child-1']);
      const result = resolveDropTarget({ x: 50, y: 50 }, geom, ctx);
      expect(result.kind).toBe('forbidden');
    });

    it('目标卡是拖动源的深层后代 → forbidden', () => {
      const geom = buildGeometry([], [['grandchild-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext('src-1', false, ['src-1', 'child-1', 'grandchild-1']);
      const result = resolveDropTarget({ x: 50, y: 50 }, geom, ctx);
      expect(result.kind).toBe('forbidden');
    });

    it('游离卡命中自己的卡面（中间区）→ blank', () => {
      const geom = buildGeometry([], [['src-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext('src-1', true, ['src-1'], 'island-src');
      const result = resolveDropTarget({ x: 50, y: 50 }, geom, ctx);
      expect(result.kind).toBe('blank');
    });

    it('游离卡命中自己的卡面（上方区）→ blank', () => {
      const geom = buildGeometry([], [['src-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext('src-1', true, ['src-1'], 'island-src');
      const result = resolveDropTarget({ x: 50, y: 10 }, geom, ctx);
      expect(result.kind).toBe('blank');
    });
  });

  describe('岛判定', () => {
    it('单簇岛源命中自己 → blank', () => {
      const geom = buildGeometry([{ id: 'island-1', x: 0, y: 0, w: 500, h: 500 }]);
      const ctx = buildContext('src-1', true, ['src-1'], 'island-1');
      const result = resolveDropTarget({ x: 250, y: 250 }, geom, ctx);
      expect(result.kind).toBe('blank');
    });

    it('命中不同的岛 → promote', () => {
      const geom = buildGeometry([
        { id: 'island-1', x: 0, y: 0, w: 500, h: 500 },
        { id: 'island-2', x: 500, y: 0, w: 500, h: 500 },
      ]);
      const ctx = buildContext('src-1', false, ['src-1']);
      const result = resolveDropTarget({ x: 750, y: 250 }, geom, ctx);
      expect(result.kind).toBe('promote');
      if (result.kind === 'promote') {
        expect(result.targetIslandId).toBe('island-2');
      }
    });
  });

  describe('空白判定', () => {
    it('游离卡落画布空白 → blank', () => {
      const geom = buildGeometry(
        [{ id: 'island-1', x: 0, y: 0, w: 500, h: 500 }],
        [['card-1', { x: 100, y: 100, w: 100, h: 100 }]],
      );
      const ctx = buildContext('src-1', true, ['src-1']);
      const result = resolveDropTarget({ x: 2000, y: 2000 }, geom, ctx); // 画布外
      expect(result.kind).toBe('blank');
    });

    it('岛内普通簇拖出岛盒子落画布空白 → eject', () => {
      const geom = buildGeometry(
        [{ id: 'island-1', x: 0, y: 0, w: 500, h: 500 }],
        [['card-1', { x: 100, y: 100, w: 100, h: 100 }]],
      );
      const ctx = buildContext('src-1', false, ['src-1']);
      const result = resolveDropTarget({ x: 2000, y: 2000 }, geom, ctx); // 岛盒子外
      expect(result.kind).toBe('eject');
    });

    it('岛内普通簇带子树拖出（subtreeIds 含后代）→ eject（后代由 parent 链自动跟随）', () => {
      const geom = buildGeometry(
        [{ id: 'island-1', x: 0, y: 0, w: 500, h: 500 }],
        [['card-1', { x: 100, y: 100, w: 100, h: 100 }]],
      );
      const ctx = buildContext('src-1', false, ['src-1', 'child-1', 'child-2']);
      const result = resolveDropTarget({ x: 2000, y: 2000 }, geom, ctx);
      expect(result.kind).toBe('eject');
    });
  });

  describe('非法输入', () => {
    it('非法指针（NaN）→ none', () => {
      const geom = buildGeometry();
      const ctx = buildContext();
      const result = resolveDropTarget({ x: NaN, y: 100 }, geom, ctx);
      expect(result.kind).toBe('none');
    });

    it('非法指针（Infinity）→ none', () => {
      const geom = buildGeometry();
      const ctx = buildContext();
      const result = resolveDropTarget({ x: Infinity, y: 100 }, geom, ctx);
      expect(result.kind).toBe('none');
    });

    it('空几何 + 非游离源 → eject（落画布空白）', () => {
      const geom = buildGeometry([], [], []);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 100, y: 100 }, geom, ctx);
      expect(result.kind).toBe('eject');
    });

    it('空几何 + 游离源 → blank', () => {
      const geom = buildGeometry([], [], []);
      const ctx = buildContext('src-1', true, ['src-1']);
      const result = resolveDropTarget({ x: 100, y: 100 }, geom, ctx);
      expect(result.kind).toBe('blank');
    });
  });

  describe('边界情况', () => {
    it('卡矩形顶点 → 在矩形内', () => {
      const geom = buildGeometry([], [['card-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 0, y: 0 }, geom, ctx);
      expect(result.kind).toBe('insert'); // 应该在卡内
      if (result.kind === 'insert') {
        expect(result.position).toBe('before'); // y=0 在上方
      }
    });

    it('卡矩形外 → 未命中卡（非游离源 → eject）', () => {
      const geom = buildGeometry([], [['card-1', { x: 0, y: 0, w: 100, h: 100 }]]);
      const ctx = buildContext();
      const result = resolveDropTarget({ x: 101, y: 50 }, geom, ctx);
      // 未命中卡也未命中岛：非游离源落画布空白 = eject（若命中卡则应是 insert/child）
      expect(result.kind).toBe('eject');
    });
  });
});

describe('ghostBadgeText', () => {
  it('child', () => {
    const text = ghostBadgeText({ kind: 'child', targetClusterId: 'target' });
    expect(text).toBe('成为子级');
  });

  it('insert before', () => {
    const text = ghostBadgeText(
      { kind: 'insert', targetClusterId: 'target', position: 'before', lineY: 0, lineX: 0, lineW: 0 },
    );
    expect(text).toBe('排到此处');
  });

  it('insert after', () => {
    const text = ghostBadgeText(
      { kind: 'insert', targetClusterId: 'target', position: 'after', lineY: 0, lineX: 0, lineW: 0 },
    );
    expect(text).toBe('排到此处');
  });

  it('promote', () => {
    const text = ghostBadgeText({ kind: 'promote', targetIslandId: 'island' });
    expect(text).toBe('提为顶层');
  });

  it('blank', () => {
    const text = ghostBadgeText({ kind: 'blank' });
    expect(text).toBe('移动');
  });

  it('eject', () => {
    const text = ghostBadgeText({ kind: 'eject' });
    expect(text).toBe('移出分组');
  });

  it('forbidden 无反馈', () => {
    const text = ghostBadgeText({ kind: 'forbidden' });
    expect(text).toBe('');
  });

  it('none 无反馈', () => {
    const text = ghostBadgeText({ kind: 'none' });
    expect(text).toBe('');
  });
});

describe('ghostSubtreeText', () => {
  it('无后代', () => {
    const text = ghostSubtreeText(0);
    expect(text).toBe('');
  });

  it('有后代', () => {
    const text = ghostSubtreeText(3);
    expect(text).toBe('含 3 个子级');
  });

  it('单个后代', () => {
    const text = ghostSubtreeText(1);
    expect(text).toBe('含 1 个子级');
  });
});

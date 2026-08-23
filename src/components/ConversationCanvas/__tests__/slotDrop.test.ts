/**
 * slotDrop.test.ts — 卡片落点的几何裁决（画布布局模板 · 批 3）
 *
 * 拖拽本身在 jsdom 里跑不动（React Flow 的手势、缩放、父子坐标全在真浏览器里才成立），
 * 所以把「落在哪个空槽上」「还在区域里还是脱槽」这两条判定抽成纯函数单独测——真出 bug
 * 的从来是这两条算术，不是事件接线。
 */
import { describe, it, expect } from 'vitest';
import {
  DETACH_THRESHOLD, classifyDrop, hitEmptySlot, sameSlotHit,
  type DropRegionBox,
} from '@/services/canvas/slotDrop';

/** 一块 900×1200 的区域，摆在 (100, 50)，两个空槽 + 一个已经有卡的槽 */
const REGION: DropRegionBox = {
  regionId: 'rg-1',
  x: 100,
  y: 50,
  w: 900,
  h: 1200,
  slots: [
    { slotId: 's-empty-a', x: 40, y: 40, w: 380, h: 460, filled: false },
    { slotId: 's-filled', x: 40, y: 560, w: 380, h: 460, filled: true },
    { slotId: 's-empty-b', x: 480, y: 560, w: 380, h: 460, filled: false },
  ],
};

/** 第二块区域，摆在第一块右侧，用来测跨区域换槽 */
const OTHER: DropRegionBox = {
  ...REGION,
  regionId: 'rg-2',
  x: 1200,
  slots: [{ slotId: 't-empty', x: 20, y: 20, w: 380, h: 460, filled: false }],
};

describe('hitEmptySlot', () => {
  it('卡片中心落在空槽框里 → 命中这个槽', () => {
    // 槽 a 的画布坐标 = (140, 90) 起，380×460
    expect(hitEmptySlot([REGION], { x: 300, y: 300 })).toEqual({ regionId: 'rg-1', slotId: 's-empty-a' });
  });

  it('已经有卡的槽不接客（拖动中的那张卡自己的槽也在此列）', () => {
    // 槽 filled 的画布坐标 = (140, 610) 起
    expect(hitEmptySlot([REGION], { x: 300, y: 800 })).toBeNull();
  });

  it('落在区域里但不在任何槽框里 → 不命中', () => {
    expect(hitEmptySlot([REGION], { x: 950, y: 100 })).toBeNull();
  });

  it('离区域老远 → 不命中', () => {
    expect(hitEmptySlot([REGION], { x: -500, y: -500 })).toBeNull();
  });

  it('多块区域时认中心落在谁身上（跨区域换槽走的就是这条）', () => {
    // 第二块区域的槽 = (1220, 70) 起
    expect(hitEmptySlot([REGION, OTHER], { x: 1300, y: 200 })).toEqual({ regionId: 'rg-2', slotId: 't-empty' });
  });
});

describe('classifyDrop', () => {
  const region = { w: 900, h: 1200 };
  const placement = { w: 380, h: 460 };
  /** 让卡片中心正好落在 (cx, cy) 的左上角坐标 */
  const relFor = (cx: number, cy: number) => ({ x: cx - placement.w / 2, y: cy - placement.h / 2 });

  it('中心还在区域盒子里 → 留在槽里记偏移', () => {
    expect(classifyDrop(region, relFor(450, 600), placement)).toBe('stay');
  });

  it('中心出界但不超过 60px → 仍算留在槽里（手一抖不该脱槽）', () => {
    expect(classifyDrop(region, relFor(940, 600), placement)).toBe('stay');
    expect(classifyDrop(region, relFor(450, -DETACH_THRESHOLD), placement)).toBe('stay');
  });

  it('中心出界超过 60px → 脱槽', () => {
    expect(classifyDrop(region, relFor(1000, 600), placement)).toBe('detach');
    expect(classifyDrop(region, relFor(450, 1400), placement)).toBe('detach');
    expect(classifyDrop(region, relFor(-200, 600), placement)).toBe('detach');
  });

  it('阈值可调（0 = 一出界就脱槽）', () => {
    expect(classifyDrop(region, relFor(920, 600), placement, 0)).toBe('detach');
  });
});

describe('sameSlotHit', () => {
  it('同槽为真，换了区域或换了槽都是假，null 只与 null 相等', () => {
    const a = { regionId: 'rg-1', slotId: 's-1' };
    expect(sameSlotHit(a, { ...a })).toBe(true);
    expect(sameSlotHit(a, { regionId: 'rg-2', slotId: 's-1' })).toBe(false);
    expect(sameSlotHit(a, { regionId: 'rg-1', slotId: 's-2' })).toBe(false);
    expect(sameSlotHit(null, null)).toBe(true);
    expect(sameSlotHit(a, null)).toBe(false);
  });
});

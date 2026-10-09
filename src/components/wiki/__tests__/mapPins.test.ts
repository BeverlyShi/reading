import { describe, expect, it } from 'vitest';
import { offscreenPins, PIN_HEIGHT, type PinTarget } from '../mapPins';

const size = { width: 360, height: 460 };
const view = { x: 0, y: 0, scale: 1 };
const node = (id: string, x: number, y: number): PinTarget => ({ id, point: { x, y }, width: 120 });
const inside = (pin: { left: number; top: number; width: number }) =>
  pin.left >= 10 && pin.top >= 10 && pin.left + pin.width <= size.width - 10 && pin.top + PIN_HEIGHT <= size.height - 10;

describe('offscreenPins', () => {
  it('屏内的目标不出签', () => {
    expect(offscreenPins([node('a', 180, 230), node('b', 20, 20), node('c', 340, 440)], view, size)).toEqual([]);
  });

  it('屏外出签，落在朝目标那条视口边上、整体不出界', () => {
    const pins = offscreenPins([node('right', 2000, 230), node('top', 180, -900), node('corner', -500, 1200)], view, size);
    const byId = Object.fromEntries(pins.map(pin => [pin.id, pin]));
    expect(byId.right.edge).toBe('right');
    expect(byId.right.left + byId.right.width).toBe(size.width - 10);
    expect(byId.right.top + PIN_HEIGHT / 2).toBeCloseTo(230);
    expect(byId.right.angle).toBeCloseTo(0);
    expect(byId.top.edge).toBe('top');
    expect(byId.top.top).toBe(10);
    expect(byId.top.angle).toBeCloseTo(-90);
    expect(pins.every(inside)).toBe(true);
  });

  it('换了视口变换后按屏幕坐标判断', () => {
    // 画布 (1000, 0) 在 scale 0.5、x 偏 -300 下落在屏幕 200：屏内
    expect(offscreenPins([node('a', 1000, 460)], { x: -300, y: 0, scale: 0.5 }, size)).toEqual([]);
    expect(offscreenPins([node('a', 1000, 460)], view, size)).toHaveLength(1);
  });

  it('超过 5 个只取离视口中心最近的 5 个', () => {
    const targets = [1, 2, 3, 4, 5, 6, 7].map(i => node(`n${i}`, 400 + i * 100, 230 + (i % 2 ? -1 : 1) * i * 60));
    const pins = offscreenPins(targets, view, size);
    expect(pins.map(pin => pin.id)).toEqual(['n1', 'n2', 'n3', 'n4', 'n5']);
  });

  it('同一条边上的签重叠时沿边错开', () => {
    const pins = offscreenPins([node('a', 1000, 230), node('b', 1000, 231)], view, size);
    expect(pins.every(pin => pin.edge === 'right')).toBe(true);
    expect(Math.abs(pins[0].top - pins[1].top)).toBeGreaterThanOrEqual(PIN_HEIGHT);
    expect(pins.every(inside)).toBe(true);
  });

  it('主题按整个区域判断：中心点在屏外但区域压着视口就不出签', () => {
    const topic = (rect: { x: number; y: number; width: number; height: number }): PinTarget => ({
      id: 'topic', point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, rect, width: 120,
    });
    expect(offscreenPins([topic({ x: 300, y: 100, width: 600, height: 200 })], view, size)).toEqual([]);
    const pins = offscreenPins([topic({ x: 400, y: 100, width: 600, height: 200 })], view, size);
    expect(pins).toHaveLength(1);
    expect(pins[0].edge).toBe('right');
  });
});

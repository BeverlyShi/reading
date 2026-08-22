/**
 * readerPlacement.test.ts — 阅读栏摆放几何
 *
 * 验收：浮窗几何永远夹得回当前容器（换分辨率 / 收窄侧栏 / 存的是上台机器的坐标都算），
 * 吸附只认左边缘带，坏数据一律回到能用的贴边态。
 */

import { describe, it, expect } from 'vitest';
import {
  clampFloat, defaultFloat, defaultPlacement, normalizePlacement, snapsToDock, canFloat,
  FLOAT_MARGIN, FLOAT_MIN_W, FLOAT_MIN_H, FLOAT_MIN_CONTAINER_W, SNAP_BAND,
} from '../readerPlacement';

const CW = 1200;
const CH = 800;

describe('clampFloat', () => {
  it('容器内的几何原样返回', () => {
    const f = { x: 100, y: 80, w: 520, h: 640 };
    expect(clampFloat(f, CW, CH)).toEqual(f);
  });

  it('超出右/下边界的位置被推回留白之内', () => {
    const r = clampFloat({ x: CW, y: CH, w: 400, h: 300 }, CW, CH);
    expect(r.x).toBe(CW - 400 - FLOAT_MARGIN);
    expect(r.y).toBe(CH - 300 - FLOAT_MARGIN);
  });

  it('负坐标被推回留白', () => {
    const r = clampFloat({ x: -999, y: -999, w: 400, h: 300 }, CW, CH);
    expect(r.x).toBe(FLOAT_MARGIN);
    expect(r.y).toBe(FLOAT_MARGIN);
  });

  it('比容器还大的窗被收进容器（先夹尺寸再夹位置，右下不留缝）', () => {
    const r = clampFloat({ x: 0, y: 0, w: 9999, h: 9999 }, CW, CH);
    expect(r.w).toBe(CW - FLOAT_MARGIN * 2);
    expect(r.h).toBe(CH - FLOAT_MARGIN * 2);
    expect(r.x + r.w).toBe(CW - FLOAT_MARGIN);
    expect(r.y + r.h).toBe(CH - FLOAT_MARGIN);
  });

  it('尺寸不小于下限，容器再小也不返回负数', () => {
    const r = clampFloat({ x: 0, y: 0, w: 10, h: 10 }, 100, 100);
    expect(r.w).toBe(FLOAT_MIN_W);
    expect(r.h).toBe(FLOAT_MIN_H);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
  });
});

describe('canFloat', () => {
  it('窄容器不给浮窗', () => {
    expect(canFloat(FLOAT_MIN_CONTAINER_W - 1)).toBe(false);
    expect(canFloat(FLOAT_MIN_CONTAINER_W)).toBe(true);
  });
});

describe('snapsToDock', () => {
  it('只认左边缘带', () => {
    expect(snapsToDock(0)).toBe(true);
    expect(snapsToDock(SNAP_BAND)).toBe(true);
    expect(snapsToDock(SNAP_BAND + 1)).toBe(false);
    expect(snapsToDock(CW - 1)).toBe(false);
  });
});

describe('defaultFloat / defaultPlacement', () => {
  it('默认浮窗落在容器内、垂直居中', () => {
    const f = defaultFloat(CW, CH);
    expect(f).toEqual(clampFloat(f, CW, CH));
    expect(Math.abs((f.y + f.h / 2) - CH / 2)).toBeLessThanOrEqual(1);
  });

  it('默认形态是贴边（图 2 那个位置才是常态）', () => {
    expect(defaultPlacement(CW, CH).mode).toBe('docked');
  });
});

describe('normalizePlacement', () => {
  it('读回合法记录：形态与几何都保留', () => {
    const saved = { mode: 'float', float: { x: 100, y: 80, w: 520, h: 640 } };
    expect(normalizePlacement(saved, CW, CH)).toEqual({ mode: 'float', float: saved.float });
  });

  it('几何是上一台机器的大坐标：形态保留，几何夹回本机容器', () => {
    const saved = { mode: 'float', float: { x: 3000, y: 2000, w: 900, h: 900 } };
    const r = normalizePlacement(saved, CW, CH);
    expect(r.mode).toBe('float');
    expect(r.float).toEqual(clampFloat(saved.float, CW, CH));
  });

  it('坏数据（null / 缺字段 / NaN）一律回到能用的状态', () => {
    expect(normalizePlacement(null, CW, CH)).toEqual(defaultPlacement(CW, CH));
    expect(normalizePlacement('{}', CW, CH)).toEqual(defaultPlacement(CW, CH));
    expect(normalizePlacement({ mode: 'float' }, CW, CH).float).toEqual(defaultFloat(CW, CH));
    expect(normalizePlacement({ mode: 'float', float: { x: NaN, y: 0, w: 400, h: 300 } }, CW, CH).float)
      .toEqual(defaultFloat(CW, CH));
  });

  it('认不出的形态按贴边处理', () => {
    expect(normalizePlacement({ mode: '侧栏', float: { x: 1, y: 1, w: 400, h: 300 } }, CW, CH).mode)
      .toBe('docked');
  });
});

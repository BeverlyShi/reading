/**
 * anchorGeometry.test.ts — 悬浮球锚点 → 面板几何的推导（纯函数，不碰 DOM）
 */
import { describe, it, expect } from 'vitest';
import {
  floatRect, snapSide, parkedBallPos, clampBall, defaultBallPos,
  BALL, BALL_INSET, FLOAT_H, FLOAT_MAX_VH_RATIO, FLOAT_TOP_INSET, MARGIN, SNAP, DOCK_MIN_VW,
} from '../anchorGeometry';

const VW = 1400;
/** 比 FLOAT_H 高出足够余量，方向断言才验的是「朝哪长」而不是撞上视口夹取 */
const VH = 1000;
const W = 420;
/** 下半屏球位：向上长满 FLOAT_H 后仍留得住 MARGIN */
const LOW_Y = 800;

describe('floatRect', () => {
  it('左上球：向右下长，原点在球那个角', () => {
    const r = floatRect({ x: 300, y: 200 }, W, VW, VH);
    expect(r.left).toBe(300 - BALL / 2);
    expect(r.top).toBe(200 - BALL / 2);
    expect(r.transformOrigin).toBe('top left');
  });

  it('右上球：水平翻转向左长', () => {
    const r = floatRect({ x: 1100, y: 200 }, W, VW, VH);
    expect(r.left).toBe(1100 + BALL / 2 - W);
    expect(r.top).toBe(200 - BALL / 2);
    expect(r.transformOrigin).toBe('top right');
  });

  it('左下球：垂直翻转向上长', () => {
    const r = floatRect({ x: 300, y: LOW_Y }, W, VW, VH);
    expect(r.left).toBe(300 - BALL / 2);
    expect(r.top).toBe(LOW_Y + BALL / 2 - r.height);
    expect(r.transformOrigin).toBe('bottom left');
  });

  it('右下球（默认位）：向左上长', () => {
    const r = floatRect({ x: 1100, y: LOW_Y }, W, VW, VH);
    expect(r.left).toBe(1100 + BALL / 2 - W);
    expect(r.top).toBe(LOW_Y + BALL / 2 - r.height);
    expect(r.transformOrigin).toBe('bottom right');
  });

  it('高度按 FLOAT_H 取，视口不够高时收到 85% 与顶部让位的更小者', () => {
    expect(floatRect({ x: 300, y: 200 }, W, VW, VH).height).toBe(FLOAT_H);
    // vh=300：顶部让位后可用 232 < 85% 的 255，取更小者
    expect(floatRect({ x: 300, y: 100 }, W, VW, 300).height).toBe(300 - FLOAT_TOP_INSET - MARGIN);
    // vh=700：85% 的 595 < 让位后的 632
    expect(floatRect({ x: 300, y: 100 }, W, VW, 700).height).toBe(Math.round(700 * FLOAT_MAX_VH_RATIO));
  });

  it('顶边永远停在顶栏下沿之下：往上怎么拖都不钻到 z-50 顶栏底下', () => {
    // 回归：曾允许 top 贴到 MARGIN=12，面板钻进 44px 高的 z-50 顶栏底下——
    // 顶栏底边线横在面板上，标题栏（拖动把手）被盖住点不到，表现为「无法拖动」。
    const r = floatRect({ x: 300, y: BALL / 2 }, W, VW, VH);
    expect(r.top).toBe(FLOAT_TOP_INSET);
  });

  it('矮视口：面板不顶天立地，垂直方向留得住拖动余地', () => {
    // 回归：矮于 FLOAT_H + MARGIN*2 的视口曾把高度收成 vh - 24，top 的夹取区间
    // 塌缩成单点 → 垂直拖动完全失效，且上下 12px 缝里漏出底下正文。
    const vh = 700;
    const top = floatRect({ x: 300, y: BALL / 2 }, W, VW, vh);
    const bottom = floatRect({ x: 300, y: vh - BALL / 2 }, W, VW, vh);
    expect(top.height).toBe(Math.round(vh * FLOAT_MAX_VH_RATIO));
    // 球贴上沿 vs 贴下沿推出的 top 不同 = 垂直夹取区间非空，拖得动
    expect(bottom.top).toBeGreaterThan(top.top);
    // 上下留白合计 15% 视口，远宽于原来的 12px 裂缝
    expect(vh - top.height - MARGIN * 2).toBeGreaterThan(60);
  });

  it('贴边的球：矩形夹回视口，左右留 MARGIN、顶部留让位', () => {
    const topLeft = floatRect({ x: BALL / 2, y: BALL / 2 }, W, VW, VH);
    expect(topLeft.left).toBe(MARGIN);
    expect(topLeft.top).toBe(FLOAT_TOP_INSET);

    const bottomRight = floatRect({ x: VW - BALL / 2, y: VH - BALL / 2 }, W, VW, VH);
    expect(bottomRight.left).toBe(VW - W - MARGIN);
    expect(bottomRight.top).toBe(VH - bottomRight.height - MARGIN);
  });

  it('面板比视口还宽：上界兜底，不返回负坐标', () => {
    const r = floatRect({ x: 200, y: 200 }, 600, 400, 500);
    expect(r.left).toBe(MARGIN);
    expect(r.top).toBeGreaterThanOrEqual(MARGIN);
  });
});

describe('snapSide', () => {
  it('进左右边缘带才吸附，中间一律 null', () => {
    expect(snapSide(0, VW)).toBe('left');
    expect(snapSide(SNAP, VW)).toBe('left');
    expect(snapSide(SNAP + 1, VW)).toBeNull();
    expect(snapSide(VW / 2, VW)).toBeNull();
    expect(snapSide(VW - SNAP - 1, VW)).toBeNull();
    expect(snapSide(VW - SNAP, VW)).toBe('right');
    expect(snapSide(VW, VW)).toBe('right');
  });

  it('窄屏不给停靠', () => {
    expect(snapSide(0, DOCK_MIN_VW - 1)).toBeNull();
    expect(snapSide(DOCK_MIN_VW - 1, DOCK_MIN_VW - 1)).toBeNull();
    expect(snapSide(0, DOCK_MIN_VW)).toBe('left');
  });
});

describe('parkedBallPos', () => {
  it('停在停靠侧边缘、垂直居中', () => {
    expect(parkedBallPos('left', VW, VH)).toEqual({ x: MARGIN + BALL / 2, y: VH / 2 });
    expect(parkedBallPos('right', VW, VH)).toEqual({ x: VW - MARGIN - BALL / 2, y: VH / 2 });
  });
});

describe('clampBall / defaultBallPos', () => {
  it('球心夹回视口，整球可见', () => {
    expect(clampBall(-100, -100, VW, VH)).toEqual({ x: BALL / 2, y: BALL / 2 });
    expect(clampBall(9999, 9999, VW, VH)).toEqual({ x: VW - BALL / 2, y: VH - BALL / 2 });
    expect(clampBall(500, 400, VW, VH)).toEqual({ x: 500, y: 400 });
  });

  it('视口比球还小也不返回负坐标', () => {
    expect(clampBall(10, 10, 20, 20)).toEqual({ x: BALL / 2, y: BALL / 2 });
  });

  it('默认位在右下角（与 right-6 bottom-6 同口径）', () => {
    expect(defaultBallPos(VW, VH)).toEqual({
      x: VW - BALL_INSET - BALL / 2,
      y: VH - BALL_INSET - BALL / 2,
    });
  });
});

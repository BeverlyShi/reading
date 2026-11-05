import { describe, expect, it } from 'vitest';
import { placeAtCaret } from '@/components/wiki/slashMenu';

const viewport = { width: 1000, height: 800 };
const menu = { width: 224, height: 320 };
const line = (top: number, left = 100) => ({ top, bottom: top + 24, left });

describe('placeAtCaret', () => {
  it('下面放得下就往下开，贴着这一行', () => {
    expect(placeAtCaret(line(100), viewport, menu)).toMatchObject({ side: 'below', left: 100, top: 128, bottom: null });
  });

  it('文档底部：下面放不下、上面更宽就往上开，用 bottom 锚住', () => {
    const placement = placeAtCaret(line(760), viewport, menu);
    expect(placement).toMatchObject({ side: 'above', top: null, bottom: 44 });
    expect(placement.room).toBe(748);
  });

  it('矮窗口：两边都放不下，选更宽的一边，room 就是能用的高度', () => {
    const short = { width: 1000, height: 300 };
    expect(placeAtCaret(line(100), short, menu)).toMatchObject({ side: 'below', room: 164 });
    expect(placeAtCaret(line(180), short, menu)).toMatchObject({ side: 'above', room: 168 });
  });

  it('开着时方向不变：行挪到底部也不翻，只报更小的 room', () => {
    const placement = placeAtCaret(line(700), viewport, { ...menu, side: 'below' });
    expect(placement).toMatchObject({ side: 'below', top: 728, bottom: null, room: 64 });
  });

  it('靠右边时左移，不出窗口；窗口比面板还窄时贴左边', () => {
    expect(placeAtCaret(line(100, 900), viewport, menu).left).toBe(768);
    expect(placeAtCaret(line(100, 900), { width: 200, height: 800 }, menu).left).toBe(8);
  });
});

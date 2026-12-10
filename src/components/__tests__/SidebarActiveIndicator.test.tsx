import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SidebarActiveIndicator } from '../SidebarActiveIndicator';

/** 三项菜单：每项 32 高、间隔 8（jsdom 没有排版，按 data-indicator-key 打桩位置） */
function Menu({ active }: { active: string | null }) {
  return (
    <ul data-testid="menu">
      <SidebarActiveIndicator activeKey={active} />
      {['a', 'b', 'c'].map(key => <li key={key} data-indicator-key={key}>{key}</li>)}
    </ul>
  );
}

const rect = (top: number) => ({ left: 0, top, width: 200, height: 32, right: 200, bottom: top + 32, x: 0, y: top, toJSON() {} }) as DOMRect;

describe('SidebarActiveIndicator', () => {
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const key = this.dataset.indicatorKey;
    return rect(key ? ['a', 'b', 'c'].indexOf(key) * 40 : 0);
  });
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  afterEach(() => animate.mockClear());

  const pill = () => document.querySelector<HTMLElement>('[data-sidebar-indicator]')!;

  it('是菜单里的第一个 li、不进可访问性树；挂上时直接摆到选中项，不播动画', () => {
    render(<Menu active="b" />);
    expect(pill().tagName).toBe('LI');
    expect(pill()).toHaveAttribute('role', 'none');
    expect(pill().parentElement!.firstElementChild).toBe(pill());
    expect(pill().style.transform).toBe('translate(0px, 40px)');
    expect(pill().style.opacity).toBe('1');
    expect(animate).not.toHaveBeenCalled();
  });

  it('换项：从上一项的位置用弹簧滑过去（只动 transform，缓动是弹簧算出的 linear()）', () => {
    const { rerender } = render(<Menu active="a" />);
    rerender(<Menu active="c" />);
    expect(pill().style.transform).toBe('translate(0px, 80px)');
    expect(animate).toHaveBeenCalledWith(
      [{ transform: 'translate(0px, 0px)' }, { transform: 'translate(0px, 80px)' }],
      expect.objectContaining({ easing: expect.stringMatching(/^linear\(0, /) }),
    );
  });

  it('滑到一半又换项：从底块此刻的位置接着滑，不先跳回上一个落点', () => {
    const { rerender } = render(<Menu active="a" />);
    animate.mockReturnValueOnce({ cancel: vi.fn(), playState: 'running' } as never);
    rerender(<Menu active="c" />);
    const style = vi.spyOn(window, 'getComputedStyle').mockReturnValue({ transform: 'matrix(1, 0, 0, 1, 0, 30)' } as CSSStyleDeclaration);
    rerender(<Menu active="b" />);
    style.mockRestore();
    expect(animate).toHaveBeenLastCalledWith(
      [{ transform: 'translate(0px, 30px)' }, { transform: 'translate(0px, 40px)' }],
      expect.anything(),
    );
  });

  it('停到别处（置顶主题、待整理）：淡出；再回到一级项原地淡入', () => {
    const { rerender } = render(<Menu active="a" />);
    rerender(<Menu active={null} />);
    expect(pill().style.opacity).toBe('0');
    rerender(<Menu active="b" />);
    expect(pill().style.transform).toBe('translate(0px, 40px)');
    expect(animate).toHaveBeenLastCalledWith([{ opacity: 0 }, { opacity: 1 }], expect.objectContaining({ duration: 150 }));
  });
});

describe('springEasing', () => {
  it('从 0 到 1 的折线，snappy 微过冲后回到 1、settle 不过冲；结果缓存', async () => {
    const { springEasing, SPRING } = await import('@/lib/motion');
    const parse = (e: string) => e.slice('linear('.length, -1).split(', ').map(Number);
    const snappy = springEasing(SPRING.snappy);
    const pts = parse(snappy.easing);
    expect(pts[0]).toBe(0);
    expect(pts[pts.length - 1]).toBe(1);
    expect(Math.max(...pts)).toBeGreaterThan(1);
    expect(Math.max(...pts)).toBeLessThan(1.03);
    expect(snappy.duration).toBeGreaterThan(200);
    expect(snappy.duration).toBeLessThan(450);
    expect(Math.max(...parse(springEasing(SPRING.settle).easing))).toBeLessThanOrEqual(1);
    expect(springEasing(SPRING.snappy)).toBe(snappy);
  });
});

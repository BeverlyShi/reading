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

  it('换项：从上一项的位置滑过去（只动 transform）', () => {
    const { rerender } = render(<Menu active="a" />);
    rerender(<Menu active="c" />);
    expect(pill().style.transform).toBe('translate(0px, 80px)');
    expect(animate).toHaveBeenCalledWith(
      [{ transform: 'translate(0px, 0px)' }, { transform: 'translate(0px, 80px)' }],
      expect.objectContaining({ duration: 150 }),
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

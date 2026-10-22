/**
 * LoadingVeil.test.tsx — 统一加载遮罩：200ms 内只有读屏文字、过了才出白层；收起时淡出后卸载；默认文案「正在加载…」。
 */
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LoadingVeil } from '../LoadingVeil';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const veil = () => document.querySelector('.loading-veil');

describe('LoadingVeil', () => {
  it('加载不到 200ms：不出白层，只留读屏文字；过了 200ms 才出白层', () => {
    render(<LoadingVeil label="正在加载文章…" />);
    expect(screen.getByRole('status')).toHaveTextContent('正在加载文章…');
    expect(screen.getByRole('status')).toHaveClass('sr-only');
    expect(veil()).toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(veil()).not.toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('正在加载文章…');
  });

  it('快加载：200ms 内 show 变 false，白层始终不出现', () => {
    const { rerender } = render(<LoadingVeil show />);
    act(() => { vi.advanceTimersByTime(100); });
    rerender(<LoadingVeil show={false} />);
    act(() => { vi.advanceTimersByTime(500); });
    expect(veil()).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('收起：先挂淡出类，180ms 后卸载；默认文案是「正在加载…」', () => {
    const { rerender } = render(<LoadingVeil show />);
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getByRole('status')).toHaveTextContent('正在加载…');
    rerender(<LoadingVeil show={false} />);
    expect(veil()).toHaveClass('loading-veil--leaving');
    act(() => { vi.advanceTimersByTime(180); });
    expect(veil()).toBeNull();
  });
});

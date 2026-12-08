/**
 * motion.test.ts — 动效工具：usePresence 的退场挂载时序、motionMs 按「减少动态效果」折算。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { MOTION, motionMs, prefersReducedMotion, usePresence } from '../motion';

function mockReducedMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: reduce && query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('motionMs', () => {
  it('没开减少动态效果：原样返回', () => {
    mockReducedMotion(false);
    expect(prefersReducedMotion()).toBe(false);
    expect(motionMs(MOTION.panel)).toBe(300);
    expect(motionMs(MOTION.exitMicro)).toBe(100);
  });

  it('开了：统一压到 100ms，本来更短的不拉长', () => {
    mockReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
    expect(motionMs(MOTION.reveal)).toBe(MOTION.reduced);
    expect(motionMs(MOTION.exitPanel)).toBe(100);
    expect(motionMs(60)).toBe(60);
  });

  it('没有 matchMedia（非浏览器环境）当作没开', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(prefersReducedMotion()).toBe(false);
    expect(motionMs(450)).toBe(450);
  });
});

describe('usePresence', () => {
  beforeEach(() => {
    mockReducedMotion(false);
    vi.useFakeTimers();
  });

  it('一开始就开着：同一次渲染就挂上、state = open', () => {
    const { result } = renderHook(() => usePresence(true, 200));
    expect(result.current).toEqual({ mounted: true, state: 'open' });
  });

  it('一开始关着：不挂', () => {
    const { result } = renderHook(() => usePresence(false, 200));
    expect(result.current.mounted).toBe(false);
  });

  it('关掉：退场期间保持挂载、state = closed，时间到才卸载', () => {
    const { result, rerender } = renderHook(({ open }) => usePresence(open, 200), { initialProps: { open: true } });
    rerender({ open: false });
    expect(result.current).toEqual({ mounted: true, state: 'closed' });
    act(() => { vi.advanceTimersByTime(199); });
    expect(result.current.mounted).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.mounted).toBe(false);
  });

  it('从关到开：同一次渲染就挂上', () => {
    const { result, rerender } = renderHook(({ open }) => usePresence(open, 200), { initialProps: { open: false } });
    rerender({ open: true });
    expect(result.current).toEqual({ mounted: true, state: 'open' });
  });

  it('退场中途再打开：回到 open，之后不会被旧计时器卸掉', () => {
    const { result, rerender } = renderHook(({ open }) => usePresence(open, 200), { initialProps: { open: true } });
    rerender({ open: false });
    act(() => { vi.advanceTimersByTime(120); });
    rerender({ open: true });
    expect(result.current).toEqual({ mounted: true, state: 'open' });
    act(() => { vi.advanceTimersByTime(500); });
    expect(result.current).toEqual({ mounted: true, state: 'open' });
  });

  it('减少动态效果：退场按 100ms 算', () => {
    mockReducedMotion(true);
    const { result, rerender } = renderHook(({ open }) => usePresence(open, 200), { initialProps: { open: true } });
    rerender({ open: false });
    act(() => { vi.advanceTimersByTime(100); });
    expect(result.current.mounted).toBe(false);
  });
});

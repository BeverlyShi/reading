/**
 * usePeekColumns.test.ts — wiki 多栏并置的栏状态（局部关系图 · 预览栏）
 *
 * 钉这几件事：同一页不会被开成两栏、关栏顺手把「固定」清掉（否则关了还占着固定名额）、
 * 「关闭全部」留下固定的那几栏、窄屏整套不启用、滚动定位按等宽的栏算、
 * 聚焦栏跟着开栏走且被关掉就退回主栏、栏宽按栏数摊。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { COL_MAX, COL_MIN, GAP, columnWidth, peekScrollLeft, usePeekColumns } from '@/components/wiki/usePeekColumns';

const original = window.matchMedia;

/** 桩掉 matchMedia：jsdom 不算媒体查询，宽窄由用例自己说了算 */
function useViewport(wide: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: wide,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => { useViewport(true); });
afterEach(() => { window.matchMedia = original; });

describe('预览栏', () => {
  it('宽屏才启用', () => {
    const { result } = renderHook(() => usePeekColumns());
    expect(result.current.enabled).toBe(true);
  });

  it('窄屏不启用', () => {
    useViewport(false);
    const { result } = renderHook(() => usePeekColumns());
    expect(result.current.enabled).toBe(false);
  });

  it('同一页重复点只开一栏', () => {
    const { result } = renderHook(() => usePeekColumns());
    act(() => { result.current.openPeek('concepts/折现率.md'); });
    act(() => { result.current.openPeek('questions/甲.md'); });
    act(() => { result.current.openPeek('concepts/折现率.md'); });
    expect(result.current.open).toEqual(['concepts/折现率.md', 'questions/甲.md']);
  });

  it('关栏同时清掉它的固定', () => {
    const { result } = renderHook(() => usePeekColumns());
    act(() => { result.current.openPeek('concepts/折现率.md'); });
    act(() => { result.current.togglePin('concepts/折现率.md'); });
    expect(result.current.pinned.has('concepts/折现率.md')).toBe(true);
    act(() => { result.current.closePeek('concepts/折现率.md'); });
    expect(result.current.open).toEqual([]);
    expect(result.current.pinned.has('concepts/折现率.md')).toBe(false);
  });

  it('关闭全部只关没固定的', () => {
    const { result } = renderHook(() => usePeekColumns());
    act(() => { result.current.openPeek('a.md'); });
    act(() => { result.current.openPeek('b.md'); });
    act(() => { result.current.openPeek('c.md'); });
    act(() => { result.current.togglePin('b.md'); });
    act(() => { result.current.closeAll(); });
    expect(result.current.open).toEqual(['b.md']);
    expect(result.current.pinned.has('b.md')).toBe(true);
  });

  it('滚动定位按等宽的栏算：第 i 栏前面是主栏加 i 个预览栏', () => {
    expect(peekScrollLeft(1, 400)).toBe(832);
    expect(peekScrollLeft(0, 480)).toBe(480 + GAP);
    expect(peekScrollLeft(2, 480)).toBe(3 * (480 + GAP));
    // 相邻两栏正好差一个栏宽加一个间距
    expect(peekScrollLeft(3, 480) - peekScrollLeft(2, 480)).toBe(480 + GAP);
  });

  it('栏宽按栏数摊，上下限夹住；量不到宽度就按下限', () => {
    // 1440 的栏区两栏：(1440-48-16)/2 = 688 超上限，封到 COL_MAX
    expect(columnWidth(1440, 2)).toBe(COL_MAX);
    // 1440 的栏区三栏：(1440-48-32)/3 = 453
    expect(columnWidth(1440, 3)).toBe(453);
    // 挤不下就退到下限，栏区横向滚
    expect(columnWidth(900, 3)).toBe(COL_MIN);
    expect(columnWidth(0, 2)).toBe(COL_MIN);
  });

  it('开栏即聚焦，聚焦栏被关掉就退回主栏', () => {
    const { result } = renderHook(() => usePeekColumns());
    expect(result.current.focused).toBeNull();
    act(() => { result.current.openPeek('a.md'); });
    expect(result.current.focused).toBe('a.md');
    act(() => { result.current.openPeek('b.md'); });
    expect(result.current.focused).toBe('b.md');
    // 关的不是聚焦栏：聚焦不动
    act(() => { result.current.closePeek('a.md'); });
    expect(result.current.focused).toBe('b.md');
    act(() => { result.current.closePeek('b.md'); });
    expect(result.current.focused).toBeNull();
  });

  it('定位锚点用完就清，同一段再点还能滚（seq 自增）', () => {
    const { result } = renderHook(() => usePeekColumns());
    act(() => { result.current.openPeek('concepts/折现率.md', { blockId: 'k3f9a2' }); });
    expect(result.current.anchor).toMatchObject({ rel: 'concepts/折现率.md', blockId: 'k3f9a2' });
    const seq = result.current.anchor?.seq ?? 0;
    act(() => { result.current.clearAnchor(); });
    expect(result.current.anchor).toBeNull();
    // 同一栏同一段再点一次：锚点重新出现，seq 变了才会再滚一趟
    act(() => { result.current.openPeek('concepts/折现率.md', { blockId: 'k3f9a2' }); });
    expect(result.current.anchor?.seq).toBe(seq + 1);
  });

  it('Esc 关掉最右侧一个没固定的栏', () => {
    const { result } = renderHook(() => usePeekColumns());
    act(() => { result.current.openPeek('a.md'); });
    act(() => { result.current.openPeek('b.md'); });
    act(() => { result.current.togglePin('b.md'); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(result.current.open).toEqual(['b.md']);
  });
});

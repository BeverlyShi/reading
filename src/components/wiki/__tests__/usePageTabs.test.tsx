import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTabsState, tabsReducer } from '../pageTabs';
import { serializeTabs, topicTabsStorageKey } from '../pageTabsStorage';
import { usePageTabs } from '../usePageTabs';

// 发布给 get_app_context 的那一下：只看调用，不拉起真的组装
const publishPageTabs = vi.hoisted(() => vi.fn());
vi.mock('@/services/appContextService', () => ({ publishPageTabs }));

const MAIN = 'questions/久期是什么.md';
const A = 'concepts/某个概念.md';
const all = () => true;

/** 盘上预先存着的一套：main + A */
function seeded(): string {
  return JSON.stringify(serializeTabs(tabsReducer(createTabsState(MAIN), { type: 'open', rel: A })));
}

describe('usePageTabs · 持久化', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    localStorage.clear();
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
  });
  afterEach(() => { window.matchMedia = original; });

  it('给了键：读盘恢复，改动写回同一个键', async () => {
    const key = topicTabsStorageKey(MAIN);
    localStorage.setItem(key, seeded());
    const { result } = renderHook(() => usePageTabs(MAIN, { storageKey: key, pageExists: all }));
    await waitFor(() => expect(result.current.state.panes[0].tabs.map(tab => tab.rel)).toEqual([MAIN, A]));

    act(() => result.current.dispatch({ type: 'close', tabId: result.current.state.panes[0].tabs[1].id }));
    await waitFor(() => expect(localStorage.getItem(key)).not.toContain(A));
  });

  it('不给键：既不读盘也不写盘', async () => {
    const key = topicTabsStorageKey(MAIN);
    const before = seeded();
    localStorage.setItem(key, before);
    const { result } = renderHook(() => usePageTabs(MAIN, { pageExists: all }));
    act(() => result.current.openPeek('entities/某个人.md'));
    // 写盘是 debounce 300ms 的，等过这一拍再看
    await new Promise(resolve => setTimeout(resolve, 400));

    expect(result.current.state.panes[0].tabs.map(tab => tab.rel)).toEqual([MAIN, 'entities/某个人.md']);
    expect(localStorage.getItem(key)).toBe(before);
    expect(localStorage.length).toBe(1);
  });
});

describe('usePageTabs · 报给 get_app_context', () => {
  const original = window.matchMedia;
  const mockWide = (matches: boolean) => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
  };
  beforeEach(() => publishPageTabs.mockClear());
  afterEach(() => { window.matchMedia = original; });

  it('状态一变就按宿主 rel 发布，卸载时清掉自己那份（带同一个身份）', () => {
    mockWide(true);
    const { result, unmount } = renderHook(() => usePageTabs(MAIN));
    act(() => result.current.openPeek(A));
    const [rel, state, owner] = publishPageTabs.mock.calls[publishPageTabs.mock.calls.length - 1];
    expect(rel).toBe(MAIN);
    expect(state.panes[0].tabs.map((tab: { rel: string }) => tab.rel)).toEqual([MAIN, A]);
    expect(owner).toBeTypeOf('object');

    publishPageTabs.mockClear();
    unmount();
    expect(publishPageTabs).toHaveBeenCalledWith(MAIN, null, owner);
  });

  it('窄屏没启用标签：只报 null', () => {
    mockWide(false);
    renderHook(() => usePageTabs(MAIN));
    expect(publishPageTabs.mock.calls.length).toBeGreaterThan(0);
    for (const [, state] of publishPageTabs.mock.calls) expect(state).toBeNull();
  });
});

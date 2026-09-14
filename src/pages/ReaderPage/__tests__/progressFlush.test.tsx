/**
 * 阅读进度卸载即存（EPUB 的 useSaveProgress 与 PDF / 文章的 useNonEpubProgress），
 * 以及嵌入阅读器的「进入阅读」副作用只做一次。
 */

import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EpubLocation } from '@/hooks/useEpub';
import type { Book } from '@/types/book';

const state = vi.hoisted(() => ({
  saveProgress: vi.fn(async () => {}),
  patchBook: vi.fn(),
  enterReading: vi.fn(),
}));

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: unknown) => unknown) => selector({ saveProgress: state.saveProgress, patchBook: state.patchBook }),
}));
vi.mock('@/services/library/enterReading', () => ({ enterReading: state.enterReading }));

import { useSaveProgress } from '../hooks/useSaveProgress';
import { useEnterReadingOnce } from '../hooks/useEnterReadingOnce';
import { useNonEpubProgress } from '@/hooks/useNonEpubProgress';

function loc(cfi: string, percentage: number): EpubLocation {
  return { cfi, percentage } as EpubLocation;
}

beforeEach(() => {
  vi.useFakeTimers();
  state.saveProgress.mockClear();
  state.patchBook.mockClear();
  state.enterReading.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useSaveProgress', () => {
  function render(location: EpubLocation | null) {
    return renderHook(
      ({ location }) => useSaveProgress({ location, bookId: 'b1', chapterLabel: '第一章', saveProgress: state.saveProgress }),
      { initialProps: { location } },
    );
  }

  it('防抖期内照旧不写，2s 到期写一次', () => {
    const hook = render(loc('epubcfi(/6/2)', 10));
    vi.advanceTimersByTime(1999);
    expect(state.saveProgress).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(state.saveProgress).toHaveBeenCalledOnce();
    hook.unmount();
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });

  it('防抖期内卸载：立刻写，以卸载时的最新位置为准', () => {
    const hook = render(loc('epubcfi(/6/2)', 10));
    hook.rerender({ location: loc('epubcfi(/6/8)', 42) });
    vi.advanceTimersByTime(500);
    hook.unmount();
    expect(state.saveProgress).toHaveBeenCalledExactlyOnceWith('b1', expect.objectContaining({
      cfiPosition: 'epubcfi(/6/8)',
      progressPercent: 42,
      currentChapter: '第一章',
    }));
    vi.advanceTimersByTime(5000);
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });

  it('没有待保存的变化时卸载不写', () => {
    render(null).unmount();
    expect(state.saveProgress).not.toHaveBeenCalled();
  });
});

describe('useNonEpubProgress', () => {
  // 进度已大于 0，打开时不补「开始阅读」那一笔，只看防抖写
  const book = { id: 'a1', format: 'article', progress: { progressPercent: 20, cfiPosition: 'para:1' } } as unknown as Book;

  it('防抖期内卸载：立刻写最新位置', () => {
    const hook = renderHook(() => useNonEpubProgress(book));
    hook.result.current.handleProgress('para:3', 30);
    hook.result.current.handleProgress('para:7', 40);
    hook.unmount();
    expect(state.saveProgress).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ cfiPosition: 'para:7', progressPercent: 40 }));
    vi.advanceTimersByTime(5000);
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });

  it('已经写出去了或从没翻动过，卸载不写', () => {
    const hook = renderHook(() => useNonEpubProgress(book));
    hook.result.current.handleProgress('para:3', 30);
    vi.advanceTimersByTime(2000);
    expect(state.saveProgress).toHaveBeenCalledOnce();
    hook.unmount();
    expect(state.saveProgress).toHaveBeenCalledOnce();

    renderHook(() => useNonEpubProgress(book)).unmount();
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });
});

describe('useEnterReadingOnce', () => {
  it('非嵌入（整屏）不做：那条在 App 导航前已经做过', () => {
    renderHook(() => useEnterReadingOnce('b1', false, true));
    expect(state.enterReading).not.toHaveBeenCalled();
  });

  it('书进 store 之后做一次，同一实例之后不再重复', () => {
    const hook = renderHook(({ loaded }) => useEnterReadingOnce('b1', true, loaded), { initialProps: { loaded: false } });
    expect(state.enterReading).not.toHaveBeenCalled();
    hook.rerender({ loaded: true });
    expect(state.enterReading).toHaveBeenCalledExactlyOnceWith('b1');
    hook.rerender({ loaded: true });
    hook.rerender({ loaded: false });
    hook.rerender({ loaded: true });
    expect(state.enterReading).toHaveBeenCalledOnce();
  });
});

/**
 * 阅读进度卸载即存 / 进整屏前 flush（EPUB 的 useSaveProgress 与 PDF / 文章的 useNonEpubProgress），
 * 以及嵌入阅读器的「进入阅读」副作用只做一次。
 * useReaderPage 的用例只看「整屏阅读」的先写后走，其余子 hook 与 store 一律桩掉。
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EpubLocation } from '@/hooks/useEpub';
import type { Book } from '@/types/book';

const state = vi.hoisted(() => {
  const noop = () => {};
  return {
    saveProgress: vi.fn(async () => {}),
    patchBook: vi.fn(),
    enterReading: vi.fn(),
    books: [] as unknown[],
    epubLocation: null as unknown,
    noop,
    settings: { reader: { fontFamily: 'serif', fontSize: 18 }, loaded: false, load: noop, update: noop },
    translation: {
      bubble: { showActionBar: false, visible: false }, setBubble: noop, closeBubble: noop,
      allTranslations: [], loadBookTranslations: noop, apiKey: '', loadApiKey: noop, setApiKey: noop,
    },
  };
});

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (value: unknown) => unknown) => selector({ saveProgress: state.saveProgress, patchBook: state.patchBook, books: state.books }),
  getBookSource: () => ({ type: 'file' }),
}));
vi.mock('@/services/library/enterReading', () => ({ enterReading: state.enterReading }));
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => state.settings }));
vi.mock('@/stores/translationStore', () => ({ useTranslationStore: () => state.translation }));
vi.mock('@/services/embeddingService', () => ({ getSiliconflowKey: async () => null, saveSiliconflowKey: async () => {} }));
vi.mock('@/hooks/useChapterReadTimer', () => ({ useChapterReadTimer: () => ({ onLocationChange: state.noop }) }));
vi.mock('@/hooks/useKeyboardShortcuts', () => ({ useKeyboardShortcuts: () => {} }));
vi.mock('@/hooks/useBookImportPipeline', () => ({ useBookImportPipeline: () => {} }));
vi.mock('../hooks/useBubbleActions', () => ({
  useBubbleActions: () => ({
    handleActionBarTranslate: state.noop, handleActionBarSave: state.noop, handleActionBarCopy: state.noop,
    handleSaveTranslation: state.noop, handleRetryTranslation: state.noop,
  }),
}));
vi.mock('../hooks/useReaderReconcile', () => ({ useReaderReconcile: () => ({ isResizing: false }) }));
vi.mock('@/hooks/useEpub', () => {
  const containerRef = { current: null };
  const resolved = async () => {};
  const handles = {
    prev: resolved, next: resolved, displayToAnchor: resolved,
    setFontFamily: state.noop, setFontSize: state.noop, addHighlight: state.noop,
    getBook: () => null, reflowNow: state.noop,
  };
  return {
    READER_BG: '#ffffff',
    READER_FG: '#1a1a1a',
    useEpub: () => ({
      containerRef, ready: false, error: null, location: state.epubLocation,
      fontFamily: 'serif', fontSize: 18, ...handles,
    }),
  };
});

import { useSaveProgress } from '../hooks/useSaveProgress';
import { useEnterReadingOnce } from '../hooks/useEnterReadingOnce';
import { useReaderPage } from '../useReaderPage';
import { useNonEpubProgress } from '@/hooks/useNonEpubProgress';

function loc(cfi: string, percentage: number): EpubLocation {
  return { cfi, percentage } as EpubLocation;
}

beforeEach(() => {
  vi.useFakeTimers();
  state.books = [];
  state.epubLocation = null;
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

  it('flush：有待写时立刻写一次最新位置，之后到期、卸载都不再写', () => {
    const hook = render(loc('epubcfi(/6/2)', 10));
    hook.rerender({ location: loc('epubcfi(/6/8)', 42) });
    hook.result.current.flush();
    expect(state.saveProgress).toHaveBeenCalledExactlyOnceWith('b1', expect.objectContaining({
      cfiPosition: 'epubcfi(/6/8)',
      progressPercent: 42,
    }));
    vi.advanceTimersByTime(5000);
    hook.unmount();
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });

  it('flush：没翻动过、或那一笔已经到期写掉，都不写', () => {
    const idle = render(null);
    idle.result.current.flush();
    idle.unmount();
    expect(state.saveProgress).not.toHaveBeenCalled();

    const hook = render(loc('epubcfi(/6/2)', 10));
    vi.advanceTimersByTime(2000);
    expect(state.saveProgress).toHaveBeenCalledOnce();
    hook.result.current.flush();
    expect(state.saveProgress).toHaveBeenCalledOnce();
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

  it('flush：有待写时立刻写一次最新位置，之后到期、卸载都不再写', () => {
    const hook = renderHook(() => useNonEpubProgress(book));
    hook.result.current.handleProgress('para:3', 30);
    hook.result.current.handleProgress('para:7', 40);
    hook.result.current.flush();
    expect(state.saveProgress).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ cfiPosition: 'para:7', progressPercent: 40 }));
    vi.advanceTimersByTime(5000);
    hook.unmount();
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });

  it('flush：没翻动过、或那一笔已经到期写掉，都不写', () => {
    const idle = renderHook(() => useNonEpubProgress(book));
    idle.result.current.flush();
    idle.unmount();
    expect(state.saveProgress).not.toHaveBeenCalled();

    const hook = renderHook(() => useNonEpubProgress(book));
    hook.result.current.handleProgress('para:3', 30);
    vi.advanceTimersByTime(2000);
    expect(state.saveProgress).toHaveBeenCalledOnce();
    hook.result.current.flush();
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });
});

describe('useReaderPage · 嵌入「整屏阅读」', () => {
  const shell = { onClose: () => {} };

  it('EPUB：先写掉待写进度，再调 onOpenFullScreen；之后卸载不再写', () => {
    state.books = [{ id: 'b1', format: 'epub', title: 'EPUB 书', toc: [], progress: { progressPercent: 10, cfiPosition: 'epubcfi(/6/2)' } }];
    state.epubLocation = loc('epubcfi(/6/8)', 42);
    const onOpenFullScreen = vi.fn();
    const embedded = { onOpenFullScreen };
    const hook = renderHook(() => useReaderPage({ bookId: 'b1', shell, embedded }));
    expect(state.saveProgress).not.toHaveBeenCalled();

    act(() => hook.result.current.openFullScreen());
    expect(state.saveProgress).toHaveBeenCalledExactlyOnceWith('b1', expect.objectContaining({ cfiPosition: 'epubcfi(/6/8)', progressPercent: 42 }));
    expect(onOpenFullScreen).toHaveBeenCalledOnce();
    expect(state.saveProgress.mock.invocationCallOrder[0]).toBeLessThan(onOpenFullScreen.mock.invocationCallOrder[0]);

    hook.unmount();
    vi.advanceTimersByTime(5000);
    expect(state.saveProgress).toHaveBeenCalledOnce();
  });

  it('文章：先写掉待写进度，再调 onOpenFullScreen；之后卸载不再写', () => {
    state.books = [{ id: 'a1', format: 'article', title: '网页文章', toc: [], progress: { progressPercent: 20, cfiPosition: 'para:1' } }];
    const onOpenFullScreen = vi.fn();
    const embedded = { onOpenFullScreen };
    const hook = renderHook(() => useReaderPage({ bookId: 'a1', shell, embedded }));
    act(() => hook.result.current.handleNonEpubProgress('para:7', 40));
    expect(state.saveProgress).not.toHaveBeenCalled();

    act(() => hook.result.current.openFullScreen());
    expect(state.saveProgress).toHaveBeenCalledExactlyOnceWith('a1', expect.objectContaining({ cfiPosition: 'para:7', progressPercent: 40 }));
    expect(onOpenFullScreen).toHaveBeenCalledOnce();
    expect(state.saveProgress.mock.invocationCallOrder[0]).toBeLessThan(onOpenFullScreen.mock.invocationCallOrder[0]);

    hook.unmount();
    vi.advanceTimersByTime(5000);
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

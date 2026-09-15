/**
 * 待跳转位置（摘录页的「原文位置」）：阅读器就绪后跳一次，跳完回调让调用方清掉待办。
 * 三种位置各走各的路，跳不成时重试到正文渲染出来；实在找不到也要回调，不把待办留在那儿。
 */

import { createRef } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReaderHandle } from '@/types/reader';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }));

import { useReaderLocate } from '../hooks/useReaderLocate';

/** 非 EPUB 阅读器的句柄：jumpTo 按给定的结果序列作答，序列走完就一直是最后那个答案 */
function handleRef(results: boolean[]) {
  const queue = [...results];
  const jumpTo = vi.fn(async () => (queue.length > 1 ? queue.shift()! : queue[0] ?? true));
  const ref = createRef<ReaderHandle | null>() as { current: ReaderHandle | null };
  ref.current = { jumpTo, removeHighlight: () => {}, getProgress: () => 0, getCurrentPosition: () => 'para:0' };
  return { ref, jumpTo };
}

function setup(locate: string | undefined, opts: { isEpub?: boolean; ready?: boolean; results?: boolean[]; active?: boolean } = {}) {
  const { ref, jumpTo } = handleRef(opts.results ?? [true]);
  const onLocated = vi.fn();
  const displayToCfi = vi.fn(async () => {});
  const view = renderHook(({ locate: value, ready, active }: { locate?: string; ready: boolean; active: boolean }) => useReaderLocate({
    locate: value, onLocated, isEpub: !!opts.isEpub, ready, nonEpubReaderRef: ref, displayToCfi, active,
  }), { initialProps: { locate, ready: opts.ready ?? true, active: opts.active ?? true } });
  return { ...view, jumpTo, onLocated, displayToCfi };
}

describe('useReaderLocate', () => {
  it('文章 / PDF：把位置交给 jumpTo，跳完回调一次', async () => {
    const { jumpTo, onLocated } = setup('para:3');
    await waitFor(() => expect(onLocated).toHaveBeenCalledOnce());
    expect(jumpTo).toHaveBeenCalledExactlyOnceWith('para:3');
    expect(toastError).not.toHaveBeenCalled();
  });

  it('正文还没渲染出来：隔一会儿再试，跳成了才回调', async () => {
    const { jumpTo, onLocated } = setup('page:12', { results: [false, false, true] });
    await waitFor(() => expect(onLocated).toHaveBeenCalledOnce(), { timeout: 2000 });
    expect(jumpTo.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('EPUB：rendition 就绪后才跳 CFI；没就绪时先按兵不动', async () => {
    const { rerender, displayToCfi, onLocated } = setup('epubcfi(/6/14!/4/2)', { isEpub: true, ready: false });
    await waitFor(() => expect(displayToCfi).not.toHaveBeenCalled());
    expect(onLocated).not.toHaveBeenCalled();

    rerender({ locate: 'epubcfi(/6/14!/4/2)', ready: true, active: true });
    await waitFor(() => expect(onLocated).toHaveBeenCalledOnce());
    expect(displayToCfi).toHaveBeenCalledExactlyOnceWith('epubcfi(/6/14!/4/2)');
  });

  it('位置解析不出：提示一句并照样回调，待办不留着反复触发', async () => {
    toastError.mockClear();
    const { jumpTo, onLocated } = setup('第三章开头');
    await waitFor(() => expect(onLocated).toHaveBeenCalledOnce());
    expect(jumpTo).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('没找到对应的原文位置');
  });

  it('目标段一直找不到：重试到底也回调，并提示', async () => {
    toastError.mockClear();
    const { onLocated } = setup('para:99', { results: [false] });
    await waitFor(() => expect(onLocated).toHaveBeenCalledOnce(), { timeout: 8000 });
    expect(toastError).toHaveBeenCalledWith('没找到对应的原文位置');
  }, 10_000);

  it('正文不在屏幕上：先不跳也不消耗待办，切出来了再跳', async () => {
    const { rerender, jumpTo, onLocated } = setup('para:3', { active: false });
    await waitFor(() => expect(jumpTo).not.toHaveBeenCalled());
    expect(onLocated).not.toHaveBeenCalled();

    rerender({ locate: 'para:3', ready: true, active: true });
    await waitFor(() => expect(onLocated).toHaveBeenCalledOnce());
    expect(jumpTo).toHaveBeenCalledExactlyOnceWith('para:3');
  });

  it('没有待跳转位置：什么都不做', async () => {
    const { jumpTo, onLocated, displayToCfi } = setup(undefined);
    await waitFor(() => expect(jumpTo).not.toHaveBeenCalled());
    expect(displayToCfi).not.toHaveBeenCalled();
    expect(onLocated).not.toHaveBeenCalled();
  });
});

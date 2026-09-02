/**
 * useCitationJump.test.ts — 引用跳转的接线回归。
 * 画布退役时误删了唯一的 registerCitationJump 调用点，链路静默断掉（引用全变不可点），
 * 这里守住「阅读器挂上就有人接、卸载后放手」这两条。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { createRef } from 'react';
import { useCitationJump } from '../useCitationJump';
import { useAgentShellStore } from '@/stores/agentShellStore';
import type { Citation } from '@/services/aiChatService';
import type { Book } from '@/types/book';
import type { ReaderHandle } from '@/types/reader';

function citation(): Citation {
  return { no: 1, jumpCfi: 'para:3', highlightCfis: [], text: '' } as unknown as Citation;
}

function renderWith(handle: ReaderHandle | null) {
  const ref = createRef<ReaderHandle>() as { current: ReaderHandle | null };
  ref.current = handle;
  return renderHook(() => useCitationJump({
    book: { id: 'b-1', title: '文章', format: 'article', createdAt: 0 } as Book,
    displayToCfi: vi.fn(async () => {}),
    addHighlight: vi.fn(),
    removeHighlight: vi.fn(),
    nonEpubReaderRef: ref,
  }));
}

describe('useCitationJump', () => {
  beforeEach(() => {
    useAgentShellStore.setState({ citationJump: null });
  });

  it('挂载即把跳转注册进 agentShellStore，卸载后清空', () => {
    const { unmount } = renderWith(null);
    expect(useAgentShellStore.getState().citationJump).toBeInstanceOf(Function);
    unmount();
    expect(useAgentShellStore.getState().citationJump).toBeNull();
  });

  it('store 上的回调真能驱动非 epub 阅读器跳转', async () => {
    const jumpTo = vi.fn(async () => {});
    const removeHighlight = vi.fn();
    renderWith({ jumpTo, removeHighlight } as unknown as ReaderHandle);

    await useAgentShellStore.getState().citationJump?.(citation());
    expect(jumpTo).toHaveBeenCalledWith('para:3');
  });
});

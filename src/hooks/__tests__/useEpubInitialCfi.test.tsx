/**
 * useEpub 的初始位置：这本书首次 display 之前跟随传入的最新 initialCfi，display 那一刻起冻结；
 * 换 source 算另一本书，重新跟随。epubjs 整个桩掉，只看 display 拿到的是哪个位置。
 */

import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParseSource } from '@/services/parsers/base';

const epub = vi.hoisted(() => ({ display: vi.fn(async (_target?: string) => {}) }));

vi.mock('epubjs', () => ({
  default: () => ({
    renderTo: () => ({
      themes: { override: () => {} },
      on: () => {},
      display: epub.display,
      destroy: () => {},
    }),
    locations: { generate: () => new Promise(() => {}) },
    destroy: () => {},
  }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => { throw new Error('not tauri'); },
}));

import { useEpub } from '../useEpub';

/** 读文件卡在 gate 上，由用例决定 init 什么时候走到 display */
function gatedSource(): { source: ParseSource; open: () => void } {
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const file = { arrayBuffer: async () => { await gate; return new ArrayBuffer(0); } };
  return { source: { type: 'file', file } as unknown as ParseSource, open };
}

function Harness({ source, cfi }: { source: ParseSource; cfi?: string }) {
  const { containerRef } = useEpub(source, cfi);
  return <div ref={containerRef} />;
}

beforeEach(() => {
  epub.display.mockClear();
});

describe('useEpub 初始位置', () => {
  it('首次 display 之前 initialCfi 变了：从最新的位置开始；display 之后再变不重新定位', async () => {
    const book = gatedSource();
    const view = render(<Harness source={book.source} cfi="epubcfi(/6/2)" />);
    // 旧实例卸载时补存了进度：新实例首次渲染之后才读到新位置
    view.rerender(<Harness source={book.source} cfi="epubcfi(/6/8)" />);
    await act(async () => { book.open(); });
    await waitFor(() => expect(epub.display).toHaveBeenCalledOnce());
    expect(epub.display).toHaveBeenCalledWith('epubcfi(/6/8)');

    view.rerender(<Harness source={book.source} cfi="epubcfi(/6/20)" />);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(epub.display).toHaveBeenCalledOnce();
  });

  it('同一实例换 source：上一本的冻结不带过来，新书从自己的最新位置开始', async () => {
    const first = gatedSource();
    const view = render(<Harness source={first.source} cfi="epubcfi(/6/2)" />);
    await act(async () => { first.open(); });
    await waitFor(() => expect(epub.display).toHaveBeenCalledWith('epubcfi(/6/2)'));

    const second = gatedSource();
    view.rerender(<Harness source={second.source} cfi="epubcfi(/6/30)" />);
    await act(async () => { second.open(); });
    await waitFor(() => expect(epub.display).toHaveBeenCalledTimes(2));
    expect(epub.display).toHaveBeenLastCalledWith('epubcfi(/6/30)');
  });
});

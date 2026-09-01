/**
 * peekContext.test.ts — 正文里点 wiki 链接该开栏还是该跳转
 *
 * 钉两件事：栏区子树里（有 provider）走「开预览栏」，子树之外（窄屏回退版面）走传入的跳转
 * 函数——没 provider 不等于什么都不做，fallback 必须真的被调到。
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { PeekContext, useOpenPeekOrNavigate } from '@/components/wiki/peekContext';

describe('useOpenPeekOrNavigate', () => {
  it('在栏区子树里开新栏，不跳转', () => {
    const openPeek = vi.fn();
    const navigate = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(PeekContext.Provider, { value: openPeek }, children);

    const { result } = renderHook(() => useOpenPeekOrNavigate(navigate), { wrapper });
    result.current('concepts/折现率.md');

    expect(openPeek).toHaveBeenCalledWith('concepts/折现率.md');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('没有 provider 时退回跳转', () => {
    const navigate = vi.fn();
    const { result } = renderHook(() => useOpenPeekOrNavigate(navigate));
    result.current('concepts/折现率.md');

    expect(navigate).toHaveBeenCalledWith('concepts/折现率.md');
  });
});

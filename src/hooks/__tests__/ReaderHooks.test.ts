import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { matchesLocation } from '@/components/TocPanel';

// ── matchesLocation ────────────────────────────────────────────────────────

describe('matchesLocation', () => {
  it('matches identical hrefs', () => {
    expect(matchesLocation('chapter1.html', 'chapter1.html')).toBe(true);
  });

  it('matches different paths with same fragment', () => {
    expect(matchesLocation('OEBPS/text/ch01.html#s1', '/6/4[ch01]!/4/2#s1')).toBe(true);
  });

  it('does NOT match different fragments', () => {
    expect(matchesLocation('ch01.html#s1', 'ch01.html#s2')).toBe(false);
  });

  it('matches without fragments', () => {
    expect(matchesLocation('ch01.html', 'ch01.html')).toBe(true);
  });

  it('returns false for empty strings', () => {
    expect(matchesLocation('', 'ch01.html')).toBe(false);
    expect(matchesLocation('ch01.html', '')).toBe(false);
  });

  it('handles deeply nested paths with same fragment', () => {
    expect(
      matchesLocation('OEBPS/part1/subpart/chapter01.html#section3', '/some/cfi/path#section3'),
    ).toBe(true);
  });

  it('fails when one has fragment and other does not', () => {
    expect(matchesLocation('ch01.html#s1', 'ch01.html')).toBe(false);
  });
});

// ── useKeyboardShortcuts ──────────────────────────────────────────────────

import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';

describe('useKeyboardShortcuts', () => {
  let goNext: ReturnType<typeof vi.fn>;
  let goPrev: ReturnType<typeof vi.fn>;
  let onClose: ReturnType<typeof vi.fn>;
  let setTocOpen: ReturnType<typeof vi.fn>;
  let setImmersive: ReturnType<typeof vi.fn>;
  let closeBubble: ReturnType<typeof vi.fn>;

  const bubbleDefaults = {
    showActionBar: false,
    visible: false,
    x: 0, y: 0, yBottom: 0,
    selectedText: '',
    cfiRange: '',
    contextSentence: '',
    result: null,
    loading: false,
    error: null,
    savedId: null,
  };

  beforeEach(() => {
    goNext = vi.fn();
    goPrev = vi.fn();
    onClose = vi.fn();
    setTocOpen = vi.fn();
    setImmersive = vi.fn();
    closeBubble = vi.fn();
  });

  function renderWith(overrides: Record<string, unknown> = {}) {
    return renderHook(() =>
      useKeyboardShortcuts({
        goNext, goPrev, onClose,
        tocOpen: false,
        setTocOpen,
        immersive: false,
        setImmersive,
        bubble: bubbleDefaults as any,
        closeBubble,
        ...overrides,
      } as any),
    );
  }

  /** Dispatch a keydown event that bubbles from the given element. */
  function fireKey(key: string, opts: { shiftKey?: boolean; target?: Element } = {}) {
    const event = new KeyboardEvent('keydown', {
      key,
      shiftKey: opts.shiftKey ?? false,
      bubbles: true,
      cancelable: true,
    });
    (opts.target ?? document.body).dispatchEvent(event);
    return event;
  }

  // ── Navigation keys ──────────────────────────────────────────────────

  it('ArrowRight calls goNext', () => {
    renderWith();
    fireKey('ArrowRight');
    expect(goNext).toHaveBeenCalledOnce();
  });

  it('ArrowDown calls goNext', () => {
    renderWith();
    fireKey('ArrowDown');
    expect(goNext).toHaveBeenCalledOnce();
  });

  it('PageDown calls goNext', () => {
    renderWith();
    fireKey('PageDown');
    expect(goNext).toHaveBeenCalledOnce();
  });

  it('Space calls goNext', () => {
    renderWith();
    fireKey(' ');
    expect(goNext).toHaveBeenCalledOnce();
  });

  it('Shift+Space calls goPrev', () => {
    renderWith();
    fireKey(' ', { shiftKey: true });
    expect(goPrev).toHaveBeenCalledOnce();
  });

  it('ArrowLeft calls goPrev', () => {
    renderWith();
    fireKey('ArrowLeft');
    expect(goPrev).toHaveBeenCalledOnce();
  });

  it('ArrowUp calls goPrev', () => {
    renderWith();
    fireKey('ArrowUp');
    expect(goPrev).toHaveBeenCalledOnce();
  });

  it('PageUp calls goPrev', () => {
    renderWith();
    fireKey('PageUp');
    expect(goPrev).toHaveBeenCalledOnce();
  });

  // ── Escape chain ─────────────────────────────────────────────────────

  it('Escape with visible bubble calls closeBubble', () => {
    renderWith({ bubble: { ...bubbleDefaults, visible: true } });
    fireKey('Escape');
    expect(closeBubble).toHaveBeenCalledOnce();
  });

  it('Escape with action bar calls closeBubble', () => {
    renderWith({ bubble: { ...bubbleDefaults, showActionBar: true } });
    fireKey('Escape');
    expect(closeBubble).toHaveBeenCalledOnce();
  });

  it('Escape in immersive mode exits immersive', () => {
    renderWith({ immersive: true });
    fireKey('Escape');
    expect(setImmersive).toHaveBeenCalledWith(false);
  });

  it('Escape with TOC open closes TOC', () => {
    renderWith({ tocOpen: true });
    fireKey('Escape');
    expect(setTocOpen).toHaveBeenCalledWith(false);
  });

  it('Escape with nothing open calls onClose', () => {
    renderWith();
    fireKey('Escape');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('正文不是当前那一页时 Esc 整条链让路（归标签页关标签）', () => {
    renderWith({ active: false, tocOpen: true, immersive: true });
    fireKey('Escape');
    expect(setImmersive).not.toHaveBeenCalled();
    expect(setTocOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('正文不是当前那一页时翻页键也让路（否则会翻背后那本看不见的书）', () => {
    renderWith({ active: false });
    fireKey('ArrowRight');
    fireKey('ArrowLeft');
    fireKey(' ');
    expect(goNext).not.toHaveBeenCalled();
    expect(goPrev).not.toHaveBeenCalled();
  });

  it('嵌入模式：什么都没开时 Esc 不离开这一屏', () => {
    renderWith({ embedded: true });
    fireKey('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('嵌入模式：Esc 仍会关气泡、关目录，但不走退沉浸', () => {
    renderWith({ embedded: true, immersive: true, tocOpen: true });
    fireKey('Escape');
    expect(setImmersive).not.toHaveBeenCalled();
    expect(setTocOpen).toHaveBeenCalledWith(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('嵌入模式：选区条开着时 Esc 先关选区条', () => {
    renderWith({ embedded: true, bubble: { ...bubbleDefaults, showActionBar: true } });
    fireKey('Escape');
    expect(closeBubble).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
  });

  describe('嵌入模式：Esc 用掉了就截断传播，承载页（先注册的 window 监听）收不到', () => {
    let host: ReturnType<typeof vi.fn<(e: KeyboardEvent) => void>>;
    beforeEach(() => {
      host = vi.fn<(e: KeyboardEvent) => void>();
      window.addEventListener('keydown', host);
    });
    afterEach(() => window.removeEventListener('keydown', host));

    it('关了目录：承载页收不到这次 Esc', () => {
      renderWith({ embedded: true, tocOpen: true });
      const event = fireKey('Escape');
      expect(setTocOpen).toHaveBeenCalledWith(false);
      expect(host).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
    });

    it('关了气泡：同样截断', () => {
      renderWith({ embedded: true, bubble: { ...bubbleDefaults, visible: true } });
      fireKey('Escape');
      expect(closeBubble).toHaveBeenCalledOnce();
      expect(host).not.toHaveBeenCalled();
    });

    it('没东西可关：放行给承载页', () => {
      renderWith({ embedded: true });
      const event = fireKey('Escape');
      expect(host).toHaveBeenCalledOnce();
      expect(event.defaultPrevented).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    });

    it('不是当前标签：什么都不关，照样放行', () => {
      renderWith({ embedded: true, active: false, tocOpen: true });
      fireKey('Escape');
      expect(setTocOpen).not.toHaveBeenCalled();
      expect(host).toHaveBeenCalledOnce();
    });

    it('整屏不受影响：关目录后 Esc 照常往下传', () => {
      renderWith({ tocOpen: true });
      fireKey('Escape');
      expect(setTocOpen).toHaveBeenCalledWith(false);
      expect(host).toHaveBeenCalledOnce();
    });
  });

  it('Escape priority: bubble > immersive > toc > close', () => {
    renderWith({ tocOpen: true, immersive: true, bubble: { ...bubbleDefaults, visible: true } });
    fireKey('Escape');
    expect(closeBubble).toHaveBeenCalledOnce();
    expect(setImmersive).not.toHaveBeenCalled();
    expect(setTocOpen).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  // ── Guards ───────────────────────────────────────────────────────────

  it('suppresses page navigation when TOC is open', () => {
    renderWith({ tocOpen: true });
    fireKey('ArrowRight');
    expect(goNext).not.toHaveBeenCalled();
  });

  it('suppresses page navigation for editable targets', () => {
    renderWith();
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireKey('ArrowRight', { target: input });
    expect(goNext).not.toHaveBeenCalled();
    document.body.removeChild(input);
  });

  it('suppresses page navigation for textarea targets', () => {
    renderWith();
    const ta = document.createElement('textarea');
    document.body.appendChild(ta);
    fireKey('ArrowRight', { target: ta });
    expect(goNext).not.toHaveBeenCalled();
    document.body.removeChild(ta);
  });

  // ── Cleanup ──────────────────────────────────────────────────────────

  it('cleans up event listener on unmount', () => {
    const { unmount } = renderWith();
    unmount();
    // After unmount, the listener should be removed — dispatching should not trigger callbacks
    fireKey('ArrowRight');
    expect(goNext).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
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

// ── useMindmapPanel ────────────────────────────────────────────────────────

import { useMindmapPanel } from '@/hooks/useMindmapPanel';

vi.mock('@/stores/mindmapStore', () => ({
  useMindmapStore: (selector: any) => {
    const state = {
      panelOpen: false,
      loadMindmap: vi.fn().mockResolvedValue(undefined),
      setPanelOpen: vi.fn(),
      markChapterRead: vi.fn(),
    };
    return selector(state);
  },
}));

vi.mock('@/stores/translationStore', () => ({
  useTranslationStore: (selector: any) => {
    const state = {
      setBubble: vi.fn(),
    };
    return selector(state);
  },
}));

vi.mock('@/hooks/useBookImportPipeline', () => ({
  useBookImportPipeline: vi.fn(),
}));

describe('useMindmapPanel', () => {
  it('returns initial state with mindmap as default panel', () => {
    const { result } = renderHook(() =>
      useMindmapPanel({ book: null, getBook: () => null, ready: false }),
    );

    expect(result.current.activeRightPanel).toBe('mindmap');
    expect(result.current.panelOpen).toBe(false);
  });

  it('showRightPanel sets active panel', () => {
    const { result } = renderHook(() =>
      useMindmapPanel({ book: null, getBook: () => null, ready: false }),
    );

    act(() => { result.current.showRightPanel('chat'); });
    expect(result.current.activeRightPanel).toBe('chat');
  });

  it('handleReaderMindmapClick opens mindmap when panel is closed', () => {
    const { result } = renderHook(() =>
      useMindmapPanel({ book: null, getBook: () => null, ready: false }),
    );

    act(() => { result.current.handleReaderMindmapClick(); });
    expect(result.current.activeRightPanel).toBe('mindmap');
  });

  it('handleActionBarInspire records inspired text without changing the right panel', () => {
    // AI 对话已搬到左栏 ChatPanel，handleActionBarInspire 不再切换右栏面板；
    // 它只负责记下选中文字（inspiredText），左栏开启由调用方处理 (BEV-138)
    const { result } = renderHook(() =>
      useMindmapPanel({ book: null, getBook: () => null, ready: false }),
    );

    act(() => { result.current.handleActionBarInspire('选中文字'); });
    expect(result.current.inspiredText).toBe('选中文字');
    expect(result.current.activeRightPanel).toBe('mindmap');
  });
});

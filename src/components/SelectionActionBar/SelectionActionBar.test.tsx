/**
 * SelectionActionBar.test — 操作条按给了哪些回调出哪些格，顺序固定：引用 → 高亮 → 笔记 → 翻译 → 摘录 → 复制
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SelectionActionBar } from './index';

const base = { x: 200, y: 200, yBottom: 220, containerWidth: 800, onTranslate: vi.fn() };
const labels = () => screen.getAllByRole('button').map(button => button.getAttribute('title'));

describe('SelectionActionBar', () => {
  it('能画高亮的阅读器：引用、高亮、笔记、翻译、复制，没有摘录', () => {
    const onHighlight = vi.fn();
    const onNote = vi.fn();
    render(<SelectionActionBar {...base} onCite={vi.fn()} onHighlight={onHighlight} onNote={onNote} onCopy={vi.fn()} />);
    expect(labels()).toEqual(['引用', '高亮', '笔记', '翻译', '复制']);
    fireEvent.click(screen.getByTitle('高亮'));
    fireEvent.click(screen.getByTitle('笔记'));
    expect(onHighlight).toHaveBeenCalledOnce();
    expect(onNote).toHaveBeenCalledOnce();
  });

  it('画不了高亮的（PDF、收件箱）照旧给摘录', () => {
    render(<SelectionActionBar {...base} onSave={vi.fn()} />);
    expect(labels()).toEqual(['翻译', '摘录']);
  });

  it('关掉后停在原处淡出 100ms、不接点击，再卸；退场途中又选了一段就在新位置重新进场', () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(<SelectionActionBar {...base} open onSave={vi.fn()} />);
      const shell = () => container.querySelector<HTMLElement>('div[style]');
      // 关的时候外面的坐标已经清掉了，操作条仍停在原来的 200
      rerender(<SelectionActionBar {...base} x={0} y={0} yBottom={0} open={false} onSave={vi.fn()} />);
      expect(shell()?.style.left).toBe('200px');
      expect(shell()?.style.pointerEvents).toBe('none');
      expect(shell()?.style.animation).toContain('motion-fade-out');
      expect(screen.getByTitle('翻译').style.pointerEvents).toBe('none');

      rerender(<SelectionActionBar {...base} x={300} open onSave={vi.fn()} />);
      expect(shell()?.style.left).toBe('300px');
      expect(shell()?.style.pointerEvents).toBe('');
      expect(shell()?.style.animation).toContain('actionBarInAbove');

      rerender(<SelectionActionBar {...base} open={false} onSave={vi.fn()} />);
      act(() => { vi.advanceTimersByTime(100); });
      expect(shell()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

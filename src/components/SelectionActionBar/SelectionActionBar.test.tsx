/**
 * SelectionActionBar.test — 操作条按给了哪些回调出哪些格，顺序固定：引用 → 高亮 → 笔记 → 翻译 → 摘录 → 复制
 */
import { fireEvent, render, screen } from '@testing-library/react';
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
});

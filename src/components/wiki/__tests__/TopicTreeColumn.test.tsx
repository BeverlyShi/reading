/**
 * TopicTreeColumn — 文件树那一列是独立的岛：开合只重渲这一列，树本身与外壳不动；
 * 宽度变量写在白纸上，外壳据此把内容区定成「树开着时的宽度」。
 */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTopicTreeOpen, resetTopicTreeOpenForTests, setTopicTreeOpen, TopicTreeColumn, useTopicTreeOpen } from '../TopicTreeColumn';

beforeEach(() => {
  localStorage.clear();
  resetTopicTreeOpenForTests();
});

const treeRenders = vi.fn();
function Tree() {
  treeRenders();
  return <div>树</div>;
}

const shellRenders = vi.fn();
function Shell({ rel }: { rel: string }) {
  shellRenders();
  return (
    <div data-tree-paper="" data-testid="paper">
      <TopicTreeColumn rel={rel}><Tree /></TopicTreeColumn>
    </div>
  );
}

function OpenProbe({ rel }: { rel: string | null }) {
  return <span data-testid="probe">{String(useTopicTreeOpen(rel))}</span>;
}

describe('TopicTreeColumn', () => {
  it('⌘\\ 开合只动这一列：外壳与树都不重渲，收起后 inert，并记到本机', () => {
    render(<Shell rel="主题/甲" />);
    shellRenders.mockClear();
    treeRenders.mockClear();
    const column = document.querySelector('[data-topic-tree]')!;
    expect(column.hasAttribute('inert')).toBe(false);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\', metaKey: true })); });
    expect(column.hasAttribute('inert')).toBe(true);
    expect(shellRenders).not.toHaveBeenCalled();
    expect(treeRenders).not.toHaveBeenCalled();
    expect(localStorage.getItem('wiki.topicTreeCollapsed')).toContain('主题/甲');
    resetTopicTreeOpenForTests();
    expect(getTopicTreeOpen('主题/甲')).toBe(false);
  });

  it('宽度变量写在白纸上（右边内容区按它定宽）', () => {
    render(<Shell rel="主题/甲" />);
    const paper = screen.getByTestId('paper');
    expect(paper.style.getPropertyValue('--tree-w')).toBe('264px');
    expect(paper.style.getPropertyValue('--paper-w')).toMatch(/px$/);
  });

  it('各主题各记各的；没有树（rel 为 null）恒为展开', () => {
    render(<><OpenProbe rel="主题/甲" /><OpenProbe rel={null} /></>);
    act(() => { setTopicTreeOpen('主题/乙', false); });
    const [a, none] = screen.getAllByTestId('probe');
    expect(a.textContent).toBe('true');
    expect(none.textContent).toBe('true');
    act(() => { setTopicTreeOpen('主题/甲', false); });
    expect(screen.getAllByTestId('probe')[0].textContent).toBe('false');
  });
});

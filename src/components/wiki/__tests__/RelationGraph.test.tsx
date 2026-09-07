import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RelationGraph } from '@/components/wiki/RelationGraph';

describe('RelationGraph · 统一地图占位窗口', () => {
  it('将挂载目标交给页面外壳，收起时移交空目标而非持有另一份图状态', () => {
    const onContainer = vi.fn();
    const { unmount } = render(<RelationGraph onContainer={onContainer} />);
    expect(onContainer).toHaveBeenLastCalledWith(screen.getByTestId('relation-map-container'));
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
    expect(onContainer.mock.calls[onContainer.mock.calls.length - 1]?.[0]).toBeNull();
  });

  it('收纳浮层的关闭动作由外层处理', () => {
    const onClose = vi.fn();
    render(<RelationGraph onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});

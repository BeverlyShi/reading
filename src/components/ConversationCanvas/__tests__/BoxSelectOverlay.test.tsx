import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BoxSelectOverlay } from '../BoxSelectOverlay';

describe('BoxSelectOverlay · 方案 A 工具条', () => {
  it('贴在选区锚点并提供计数、成簇、删除和取消', () => {
    const confirmFormCluster = vi.fn();
    const confirmBatchDelete = vi.fn();
    const clearResult = vi.fn();

    render(
      <BoxSelectOverlay
        enabled
        armed={false}
        setArmed={vi.fn()}
        marquee={null}
        result={{
          noteClusterIds: ['cluster-a', 'cluster-b'],
          islandIds: new Set(['island-a', 'island-b']),
          hasClusterIsland: false,
          menuX: 320,
          menuY: 120,
          originX: 20,
          originY: 30,
        }}
        clearResult={clearResult}
        confirmFormCluster={confirmFormCluster}
        confirmBatchDelete={confirmBatchDelete}
      />,
    );

    const toolbar = screen.getByRole('toolbar', { name: '选中项操作' });
    expect(toolbar).toHaveStyle({ left: '320px', top: '120px' });
    expect(toolbar).toHaveClass('w-max', 'flex-nowrap', 'whitespace-nowrap');
    expect(screen.getByText('已选 2 项')).toBeInTheDocument();

    const formClusterButton = screen.getByRole('button', { name: '成簇' });
    const deleteButton = screen.getByRole('button', { name: '删除' });
    const cancelButton = screen.getByRole('button', { name: '取消' });
    expect(formClusterButton).toHaveClass('shrink-0', 'whitespace-nowrap');
    expect(deleteButton).toHaveClass('shrink-0', 'whitespace-nowrap');
    expect(cancelButton).toHaveClass('shrink-0', 'whitespace-nowrap');

    fireEvent.click(formClusterButton);
    fireEvent.click(deleteButton);
    fireEvent.click(cancelButton);

    expect(confirmFormCluster).toHaveBeenCalledOnce();
    expect(confirmBatchDelete).toHaveBeenCalledOnce();
    expect(clearResult).toHaveBeenCalledOnce();
  });
});

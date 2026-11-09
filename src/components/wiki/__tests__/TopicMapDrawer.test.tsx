import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { TopicHome, TopicMapDrawer } from '../TopicMapDrawer';

describe('TopicMapDrawer', () => {
  it('头部只有「地图」、放大和关闭；焦点在抽屉里按 Esc 关', () => {
    const onClose = vi.fn();
    const onExpand = vi.fn();
    render(<TopicMapDrawer open onClose={onClose} onExpand={onExpand} graph={<div data-testid="graph" />}><button>里面</button></TopicMapDrawer>);
    const drawer = screen.getByRole('dialog', { name: '地图' });
    expect(within(drawer).getByRole('heading', { name: '地图' })).toBeInTheDocument();
    expect(within(drawer).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual(['在全库地图中查看', '关闭地图', '里面']);
    fireEvent.click(screen.getByRole('button', { name: '在全库地图中查看' }));
    expect(onExpand).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole('button', { name: '里面' }), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '关闭地图' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('TopicHome 空主题', () => {
  it('给了动作：地图换成「这个主题还是空的」+「新建页面」「导入文件」，点了各走各的；没有说明小字', () => {
    const onNewSummary = vi.fn();
    const onImport = vi.fn();
    render(<TopicHome title="新主题" empty graph={<div>地图</div>} onExpand={() => {}} emptyActions={{ onNewSummary, onImport }} />);
    const guide = screen.getByRole('region', { name: '这个主题还是空的' });
    expect(within(guide).getByRole('heading', { name: '这个主题还是空的' })).toBeInTheDocument();
    expect(screen.queryByText('地图')).toBeNull();
    expect(screen.queryByText('还没有内容')).toBeNull();
    expect(guide.querySelectorAll('p')).toHaveLength(0);
    fireEvent.click(within(guide).getByRole('button', { name: '新建页面' }));
    fireEvent.click(within(guide).getByRole('button', { name: '导入文件' }));
    expect(onNewSummary).toHaveBeenCalledTimes(1);
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it('没有导入入口时「导入文件」禁用；只读（不给动作）照旧写「还没有内容」；不空就是地图', () => {
    const { rerender } = render(<TopicHome title="新主题" empty graph={<div>地图</div>} onExpand={() => {}} emptyActions={{ onNewSummary: () => {} }} />);
    expect(screen.getByRole('button', { name: '导入文件' })).toBeDisabled();
    rerender(<TopicHome title="新主题" empty graph={<div>地图</div>} onExpand={() => {}} />);
    expect(screen.getByText('还没有内容')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '新建页面' })).toBeNull();
    rerender(<TopicHome title="新主题" empty={false} graph={<div>地图</div>} onExpand={() => {}} emptyActions={{ onNewSummary: () => {} }} />);
    expect(screen.getByText('地图')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '这个主题还是空的' })).toBeNull();
  });
});

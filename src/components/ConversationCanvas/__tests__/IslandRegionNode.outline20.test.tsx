import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { IslandRegionNodeComp, type IslandRegionData } from '../IslandRegionNode';

function renderIsland(data: IslandRegionData) {
  return render(<IslandRegionNodeComp {...({ id: `island:${data.islandId}`, data } as any)} />);
}

describe('IslandRegionNode · 章节交互', () => {
  it('正式章节显示章序和显式调序，不暴露旧解散/删除动作', () => {
    const onMoveChapter = vi.fn();
    const view = renderIsland({
      islandId: 'chapter-1',
      title: '研究方法',
      clusterCount: 2,
      cardCount: 3,
      totalClusterCount: 2,
      editable: true,
      chapterNumber: 1,
      chapterCount: 2,
      onMoveChapter,
      onDisband: vi.fn(),
      onDeleteEmpty: vi.fn(),
    });

    expect(screen.getByText('第 1 章 · 2 项')).toBeTruthy();
    fireEvent.mouseEnter(view.container.firstElementChild!);
    expect(screen.getByTitle('上移一章（不改变画布位置）').hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByTitle('下移一章（不改变画布位置）'));
    expect(onMoveChapter).toHaveBeenCalledWith('chapter-1', 'down');
    expect(screen.queryByTitle('解散簇（节点保留）')).toBeNull();
    expect(screen.queryByTitle('删除这个空簇')).toBeNull();
  });

  it('非大纲群岛仍保留原有统计和解散能力', () => {
    const view = renderIsland({
      islandId: 'legacy',
      title: '语义分组',
      clusterCount: 2,
      cardCount: 3,
      totalClusterCount: 2,
      editable: true,
      onDisband: vi.fn(),
    });

    expect(screen.getByText('2 簇 · 3 卡')).toBeTruthy();
    fireEvent.mouseEnter(view.container.firstElementChild!);
    expect(screen.getByTitle('解散簇（节点保留）')).toBeTruthy();
  });
});

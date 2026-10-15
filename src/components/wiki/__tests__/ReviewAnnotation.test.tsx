/**
 * ReviewAnnotation.test.tsx — 审查零件（问题导向知识库 · 批 4b）
 *
 * 组件本身只管画，动作的方向（保留落快照 / 撤销写盘）钉在 WikiReadingView.test.tsx。
 * 这里盯三类条目各自的样子。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { ReviewAnnotation } from '@/components/wiki/ReviewAnnotation';
import type { ReviewChange } from '@/services/wiki/reviewDiff';

function change(over: Partial<ReviewChange> = {}): ReviewChange {
  return {
    id: 'c1',
    kind: 'rewritten',
    oldText: '旧的一段',
    newText: '新的一段',
    anchorIndex: 1,
    snapshotIndex: 1,
    isFrontmatter: false,
    ...over,
  };
}

describe('ReviewAnnotation', () => {
  it('原生节点批注展示可读正文，属性变化也有提示', () => {
    const node = { type: 'image', attrs: { src: 'picture.png', alt: '图片', width: 200 } };
    const { container } = render(<ReviewAnnotation
      change={change({
        isTiptap: true,
        oldText: JSON.stringify(node),
        newText: JSON.stringify({ ...node, attrs: { ...node.attrs, width: 400 } }),
      })}
      busy={false}
      onAccept={vi.fn()}
      onRevert={vi.fn()}
    />);
    expect(screen.getByText('格式或属性已更新')).toBeTruthy();
    expect(screen.getAllByText('![图片](picture.png)')).toHaveLength(2);
    expect(container.textContent).not.toContain('"attrs"');
  });

  it('改写：原来与现在都出，两枚按钮各触发各的动作', () => {
    const onAccept = vi.fn();
    const onRevert = vi.fn();
    render(<ReviewAnnotation change={change()} busy={false} onAccept={onAccept} onRevert={onRevert} />);
    expect(screen.getByText('原来')).toBeTruthy();
    expect(screen.getByText('现在')).toBeTruthy();
    fireEvent.click(screen.getByText('✓ 保留'));
    fireEvent.click(screen.getByText('✗ 撤销'));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onRevert).toHaveBeenCalledTimes(1);
  });

  it('新增只有现在，删除只有原来', () => {
    const { unmount } = render(
      <ReviewAnnotation
        change={change({ kind: 'added', oldText: undefined })}
        busy={false}
        onAccept={vi.fn()}
        onRevert={vi.fn()}
      />,
    );
    expect(screen.getByText('新增')).toBeTruthy();
    expect(screen.queryByText('原来')).toBeNull();
    unmount();

    render(
      <ReviewAnnotation
        change={change({ kind: 'removed', newText: undefined })}
        busy={false}
        onAccept={vi.fn()}
        onRevert={vi.fn()}
      />,
    );
    expect(screen.getByText('删除')).toBeTruthy();
    expect(screen.queryByText('现在')).toBeNull();
  });

  it('处理中两枚按钮都禁用，防重复点', () => {
    render(<ReviewAnnotation change={change()} busy onAccept={vi.fn()} onRevert={vi.fn()} />);
    expect(screen.getByText('✓ 保留').hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('✗ 撤销').hasAttribute('disabled')).toBe(true);
  });
});

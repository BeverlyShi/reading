/**
 * ReviewAnnotation.test.tsx — 右栏批注卡（AI 改动批注改版）
 *
 * 组件本身只管画，动作的方向（保留落快照 / 撤销写盘）钉在 WikiReadingView.test.tsx。
 * 这里盯三类条目各自的样子：标签、一句话摘要、对号 / X 两枚按钮。
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { ReviewNoteCard } from '@/components/wiki/ReviewAnnotation';
import type { ReviewChange } from '@/services/wiki/reviewDiff';

function change(over: Partial<ReviewChange> = {}): ReviewChange {
  return {
    id: 'c1',
    kind: 'rewritten',
    oldText: '支持 equb 格式',
    newText: '支持 epub 格式',
    anchorIndex: 1,
    snapshotIndex: 1,
    isFrontmatter: false,
    ...over,
  };
}

function card(over: Partial<ReviewChange> = {}, props: Partial<Parameters<typeof ReviewNoteCard>[0]> = {}) {
  return render(
    <ReviewNoteCard change={change(over)} busy={false} active={false} onActivate={vi.fn()} onAccept={vi.fn()} onRevert={vi.fn()} {...props} />,
  );
}

describe('ReviewNoteCard', () => {
  it('改写：摘要只出改了的那几个字，不再整段重抄', () => {
    const { container } = card();
    expect(screen.getByText('AI 改写')).toBeTruthy();
    expect(container.querySelector('.review-del')?.textContent).toBe('equb');
    expect(container.querySelector('.review-ins')?.textContent).toBe('epub');
    expect(container.textContent).not.toContain('支持 equb 格式');
  });

  it('原生节点只改了属性：提示格式已更新，不露 JSON', () => {
    const node = { type: 'image', attrs: { src: 'picture.png', alt: '图片', width: 200 } };
    const { container } = card({
      isTiptap: true,
      oldText: JSON.stringify(node),
      newText: JSON.stringify({ ...node, attrs: { ...node.attrs, width: 400 } }),
    });
    expect(screen.getByText('格式或属性已更新')).toBeTruthy();
    expect(container.textContent).not.toContain('"attrs"');
  });

  it('新增与删除各有自己的标签和摘要', () => {
    const { unmount } = card({ kind: 'added', oldText: undefined, newText: '附件的样式要统一' });
    expect(screen.getByText('AI 新增')).toBeTruthy();
    expect(screen.getByText('新加：附件的样式要统一')).toBeTruthy();
    unmount();

    card({ kind: 'removed', newText: undefined, oldText: '后面再考虑自定义模型。' });
    expect(screen.getByText('AI 删除')).toBeTruthy();
    expect(screen.getByText('删去「后面再考虑自定义模型。」')).toBeTruthy();
  });

  it('对号是保留、X 是撤销，点摘要是定位', () => {
    const onAccept = vi.fn();
    const onRevert = vi.fn();
    const onActivate = vi.fn();
    card({}, { onAccept, onRevert, onActivate });
    fireEvent.click(screen.getByRole('button', { name: '保留' }));
    fireEvent.click(screen.getByRole('button', { name: '撤销' }));
    fireEvent.click(screen.getByRole('button', { pressed: false }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onRevert).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('处理中两枚按钮都禁用，防重复点', () => {
    card({}, { busy: true });
    expect(screen.getByRole('button', { name: '保留' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: '撤销' }).hasAttribute('disabled')).toBe(true);
  });
});

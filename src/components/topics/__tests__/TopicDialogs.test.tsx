/**
 * TopicDialogs.test.tsx — 删除文档确认框：标题、有反链时的「N 个页面链接到它」、确认与取消、执行中按钮禁用。
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeleteOutputDialog } from '../TopicDialogs';

describe('DeleteOutputDialog', () => {
  it('有页面链接到它时，说明里追加 N 句', () => {
    render(<DeleteOutputDialog target={{ title: '稿一', backlinks: 2 }} busy={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('删除主题页「稿一」？')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('删除后无法在应用里恢复。有 2 个页面链接到它，删除后这些链接会失效。');
  });

  it('没有反链时不出那一句；删除、取消各走各的回调', () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    render(<DeleteOutputDialog target={{ title: '稿一', backlinks: 0 }} busy={false} onOpenChange={onOpenChange} onConfirm={onConfirm} />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('删除后无法在应用里恢复。');
    expect(dialog).not.toHaveTextContent('链接到它');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('执行中两个按钮都禁用', () => {
    render(<DeleteOutputDialog target={{ title: '稿一', backlinks: 0 }} busy onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '删除中…' })).toBeDisabled();
  });
});

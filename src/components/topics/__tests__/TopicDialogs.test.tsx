/**
 * TopicDialogs.test.tsx — 删除产出确认框：标题、有反链时的「N 个页面链接到它」、确认与取消、执行中按钮禁用；
 * 删除研究笔记确认框：保留说明、有未审查改动时追加一句。
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeleteNoteDialog, DeleteOutputDialog } from '../TopicDialogs';

describe('DeleteOutputDialog', () => {
  it('有页面链接到它时，说明里追加 N 句', () => {
    render(<DeleteOutputDialog target={{ title: '稿一', backlinks: 2 }} busy={false} onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('删除产出「稿一」？')).toBeInTheDocument();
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

describe('DeleteNoteDialog', () => {
  it('标题与保留说明；删除、取消各走各的回调', () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    render(<DeleteNoteDialog open unreviewed={false} busy={false} onOpenChange={onOpenChange} onConfirm={onConfirm} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('删除研究笔记？')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('笔记里写的内容会被删除，无法在应用里恢复。主题、资料和产出都会保留。');
    expect(dialog).not.toHaveTextContent('未审查');

    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('有未审查改动时追加一句；执行中两个按钮都禁用', () => {
    render(<DeleteNoteDialog open unreviewed busy onOpenChange={vi.fn()} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('主题、资料和产出都会保留。笔记里还有未审查的改动，也会一起删除。');
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '删除中…' })).toBeDisabled();
  });
});

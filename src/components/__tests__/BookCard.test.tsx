import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { BookCard } from '../BookCard';

const state = vi.hoisted(() => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }), writeText: vi.fn() }));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children, ...props }: { children: React.ReactNode }) => <button {...props}>{children}</button>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const sampleBook: Book = {
  id: 'book-1', filePath: '/book-1.epub', title: '一本书', author: '作者', language: 'zh',
  format: 'epub', createdAt: 100,
};

beforeEach(() => {
  vi.clearAllMocks();
  state.writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: state.writeText } });
});

describe('BookCard', () => {
  it('保留阅读、摘要、复制 ID 与移除动作，并移除旧主题菜单', () => {
    const onRead = vi.fn();
    const onOpenSummary = vi.fn();
    const onRemove = vi.fn();
    render(
      <BookCard
        book={sampleBook}
        sourceRel="sources/book-1.md"
        onRead={onRead}
        onOpenSummary={onOpenSummary}
        onRemove={onRemove}
      />,
    );

    fireEvent.click(screen.getByText('一'));
    expect(onRead).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '看摘要' }));
    expect(onOpenSummary).toHaveBeenCalledWith('sources/book-1.md');
    fireEvent.click(screen.getByRole('button', { name: '复制书籍 ID' }));
    expect(state.writeText).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(onRemove).toHaveBeenCalledWith(sampleBook);
    expect(screen.queryByText('移动到主题…')).not.toBeInTheDocument();
  });

  it('没有来源页时禁用摘要动作', () => {
    const onOpenSummary = vi.fn();
    render(
      <BookCard
        book={sampleBook}
        sourceRel={null}
        onRead={vi.fn()}
        onOpenSummary={onOpenSummary}
        onRemove={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: '暂无摘要' })).toBeDisabled();
    expect(onOpenSummary).not.toHaveBeenCalled();
  });
});

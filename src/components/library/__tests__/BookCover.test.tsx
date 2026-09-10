import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { BookCover, bookColorFromId } from '../BookCover';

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

const actions = () => ({ onOpen: vi.fn(), onRead: vi.fn(), onOpenSummary: vi.fn(), onRemove: vi.fn() });

beforeEach(() => {
  vi.clearAllMocks();
  state.writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: state.writeText } });
});

describe('BookCover', () => {
  it('点封面进阅读器，菜单里是资料空间、来源页、复制 ID 与移除', () => {
    const props = actions();
    render(<BookCover book={sampleBook} sourceRel="sources/book-1.md" {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '阅读：一本书' }));
    expect(props.onRead).toHaveBeenCalledExactlyOnceWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '资料空间' }));
    expect(props.onOpen).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '来源页' }));
    expect(props.onOpenSummary).toHaveBeenCalledWith('sources/book-1.md');
    fireEvent.click(screen.getByRole('button', { name: '复制书籍 ID' }));
    expect(state.writeText).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(props.onRemove).toHaveBeenCalledWith(sampleBook);
  });

  it('没有来源页时菜单里不出这一项', () => {
    render(<BookCover book={sampleBook} sourceRel={null} {...actions()} />);
    expect(screen.queryByRole('button', { name: '来源页' })).not.toBeInTheDocument();
  });

  it('未读的资料亮钴蓝点，点开过的不亮', () => {
    const props = { sourceRel: null, ...actions() };
    const { rerender } = render(<BookCover {...props} book={sampleBook} />);
    expect(screen.getByRole('img', { name: '未读' })).toBeInTheDocument();

    rerender(<BookCover {...props} book={{ ...sampleBook, firstOpenedAt: 200 }} />);
    expect(screen.queryByRole('img', { name: '未读' })).not.toBeInTheDocument();
  });

  it('有封面铺封面图，加载失败退回书名，换新封面后再试', () => {
    const props = { sourceRel: null, ...actions() };
    const { container, rerender } = render(<BookCover {...props} book={{ ...sampleBook, coverData: '/broken.jpg' }} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/broken.jpg');
    expect(screen.queryByText('一本书')).not.toBeInTheDocument();

    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('heading', { name: '一本书' })).toBeInTheDocument();

    rerender(<BookCover {...props} book={{ ...sampleBook, coverData: '/new.jpg' }} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/new.jpg');
  });

  it('取色按 id 稳定，不同 id 各取各的', () => {
    expect(bookColorFromId('book-1')).toBe(bookColorFromId('book-1'));
    expect(bookColorFromId('book-1')).not.toBe(bookColorFromId('book-2'));
  });
});

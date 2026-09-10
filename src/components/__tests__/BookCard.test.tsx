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
  it('文件夹直接进入空间，阅读、来源、菜单动作不误触主入口', () => {
    const onOpen = vi.fn();
    const onRead = vi.fn();
    const onOpenSummary = vi.fn();
    const onRemove = vi.fn();
    render(
      <BookCard
        book={sampleBook}
        sourceRel="sources/book-1.md"
        onOpen={onOpen}
        onRead={onRead}
        onOpenSummary={onOpenSummary}
        onRemove={onRemove}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '打开资料空间：一本书' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('book-1');
    expect(onRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '阅读' }));
    expect(onRead).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '来源页' }));
    expect(onOpenSummary).toHaveBeenCalledWith('sources/book-1.md');
    fireEvent.click(screen.getByRole('button', { name: '复制书籍 ID' }));
    expect(state.writeText).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(onRemove).toHaveBeenCalledWith(sampleBook);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '打开资料空间：一本书' }).querySelector('button')).toBeNull();
    expect(screen.queryByText('移动到主题…')).not.toBeInTheDocument();
  });

  it('未读的资料亮红点，点开过的不亮', () => {
    const props = {
      sourceRel: null, onOpen: vi.fn(), onRead: vi.fn(), onOpenSummary: vi.fn(), onRemove: vi.fn(),
    };
    const { rerender } = render(<BookCard {...props} book={sampleBook} />);
    expect(screen.getByRole('img', { name: '未读' })).toBeInTheDocument();

    rerender(<BookCard {...props} book={{ ...sampleBook, firstOpenedAt: 200 }} />);
    expect(screen.queryByRole('img', { name: '未读' })).not.toBeInTheDocument();
  });

  it('没有来源页时禁用来源页动作', () => {
    const onOpenSummary = vi.fn();
    render(
      <BookCard
        book={sampleBook}
        sourceRel={null}
        onOpen={vi.fn()}
        onRead={vi.fn()}
        onOpenSummary={onOpenSummary}
        onRemove={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: '来源页' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '来源页' }));
    expect(onOpenSummary).not.toHaveBeenCalled();
  });

  it('封面加载失败后显示标题兜底，更新封面后可重新显示', () => {
    const props = {
      sourceRel: null, onOpen: vi.fn(), onRead: vi.fn(), onOpenSummary: vi.fn(), onRemove: vi.fn(),
    };
    const { container, rerender } = render(<BookCard {...props} book={{ ...sampleBook, coverData: '/broken.jpg' }} />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.library-folder__cover-title')).toHaveTextContent(sampleBook.title);

    rerender(<BookCard {...props} book={{ ...sampleBook, coverData: '/new.jpg' }} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/new.jpg');
  });
});

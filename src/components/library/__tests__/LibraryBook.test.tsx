import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { LibraryBook, sourceHost } from '../LibraryBook';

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

const sampleArticle: Book = {
  id: 'article-1', filePath: '/article-1.html', title: '一篇文章', author: '', language: 'zh',
  format: 'article', sourceUrl: 'https://www.example.com/posts/1', createdAt: 200,
};

const actions = () => ({ onOpen: vi.fn(), onRead: vi.fn(), onOpenSummary: vi.fn(), onRemove: vi.fn() });

beforeEach(() => {
  vi.clearAllMocks();
  state.writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: state.writeText } });
});

describe('LibraryBook', () => {
  it('点封面进阅读器，菜单里是资料空间、内容总结、复制 ID 与移除', () => {
    const props = actions();
    render(<LibraryBook book={sampleBook} sourceRel="sources/book-1.md" {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '阅读：一本书' }));
    expect(props.onRead).toHaveBeenCalledExactlyOnceWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '资料空间' }));
    expect(props.onOpen).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '内容总结' }));
    expect(props.onOpenSummary).toHaveBeenCalledWith('sources/book-1.md');
    fireEvent.click(screen.getByRole('button', { name: '复制书籍 ID' }));
    expect(state.writeText).toHaveBeenCalledWith('book-1');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(props.onRemove).toHaveBeenCalledWith(sampleBook);
  });

  it('没有内容总结时菜单里不出这一项', () => {
    render(<LibraryBook book={sampleBook} sourceRel={null} {...actions()} />);
    expect(screen.queryByRole('button', { name: '内容总结' })).not.toBeInTheDocument();
  });

  it('文章也是一本书：整块点击进阅读器', () => {
    const props = actions();
    render(<LibraryBook book={sampleArticle} sourceRel={null} {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '阅读：一篇文章' }));
    expect(props.onRead).toHaveBeenCalledExactlyOnceWith('article-1');
  });

  it('没有封面就是浅灰纸色的书，印深色标题加一行来源域名', () => {
    const { container } = render(<LibraryBook book={sampleArticle} sourceRel={null} {...actions()} />);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.from-neutral-300.to-neutral-100')).not.toBeNull();
    expect(container.querySelector('.from-neutral-900')).toBeNull();
    expect(screen.getByRole('heading', { name: '一篇文章' })).toHaveClass('text-neutral-900');
    expect(screen.getByText('example.com')).toHaveClass('text-neutral-500');
  });

  it('没有 sourceUrl 就不出来源域名那一行', () => {
    const { container } = render(<LibraryBook book={sampleBook} sourceRel={null} {...actions()} />);
    expect(screen.getByRole('heading', { name: '一本书' })).toBeInTheDocument();
    expect(container.querySelector('p')).toBeNull();
  });

  it('书有封面时不叠任何文字', () => {
    const { container } = render(<LibraryBook book={{ ...sampleBook, coverData: '/cover.jpg' }} sourceRel={null} {...actions()} />);

    expect(container.querySelector('img')).toHaveAttribute('src', '/cover.jpg');
    expect(screen.queryByText('一本书')).not.toBeInTheDocument();
  });

  it('文章有封面时底部压渐变叠两行标题，但不叠来源域名', () => {
    const { container } = render(<LibraryBook book={{ ...sampleArticle, coverData: '/cover.jpg' }} sourceRel={null} {...actions()} />);

    expect(container.querySelector('img')).toHaveAttribute('src', '/cover.jpg');
    expect(screen.getByText('一篇文章')).toHaveClass('line-clamp-2');
    expect(container.querySelector('.from-black\\/70')).not.toBeNull();
    expect(screen.queryByText('example.com')).not.toBeInTheDocument();
  });

  it('封面加载失败退回无封面形态，换新封面后再试', () => {
    const props = { sourceRel: null, ...actions() };
    const { container, rerender } = render(<LibraryBook {...props} book={{ ...sampleBook, coverData: '/broken.jpg' }} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/broken.jpg');

    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('heading', { name: '一本书' })).toBeInTheDocument();

    rerender(<LibraryBook {...props} book={{ ...sampleBook, coverData: '/new.jpg' }} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/new.jpg');
  });

  it('音视频转写右下角叠播放角标，有没有封面都在，其他格式没有', () => {
    const props = { sourceRel: null, ...actions() };
    const transcript: Book = { ...sampleArticle, format: 'transcript' };
    const { rerender } = render(<LibraryBook {...props} book={sampleArticle} />);
    expect(screen.queryByRole('img', { name: '音视频' })).not.toBeInTheDocument();

    rerender(<LibraryBook {...props} book={transcript} />);
    expect(screen.getByRole('img', { name: '音视频' })).toBeInTheDocument();

    rerender(<LibraryBook {...props} book={{ ...transcript, coverData: '/cover.jpg' }} />);
    expect(screen.getByRole('img', { name: '音视频' })).toBeInTheDocument();

    rerender(<LibraryBook {...props} book={{ ...sampleBook, coverData: '/cover.jpg' }} />);
    expect(screen.queryByRole('img', { name: '音视频' })).not.toBeInTheDocument();
  });

  it('未读的资料亮钴蓝点，点开过的不亮', () => {
    const props = { sourceRel: null, ...actions() };
    const { rerender } = render(<LibraryBook {...props} book={sampleBook} />);
    expect(screen.getByRole('img', { name: '未读' })).toBeInTheDocument();

    rerender(<LibraryBook {...props} book={{ ...sampleBook, firstOpenedAt: 200 }} />);
    expect(screen.queryByRole('img', { name: '未读' })).not.toBeInTheDocument();
  });

  it('来源域名去掉 www 前缀，取不到就不显示', () => {
    expect(sourceHost('https://www.example.com/a')).toBe('example.com');
    expect(sourceHost('不是链接')).toBeNull();
    expect(sourceHost(undefined)).toBeNull();
  });
});

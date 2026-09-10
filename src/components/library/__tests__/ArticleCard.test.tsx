import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { ArticleCard, sourceHost } from '../ArticleCard';

const state = vi.hoisted(() => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }), writeText: vi.fn() }));

vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children, ...props }: { children: React.ReactNode }) => <button {...props}>{children}</button>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const sampleArticle: Book = {
  id: 'article-1', filePath: '/article-1.html', title: '一篇文章', author: '', language: 'zh',
  format: 'article', sourceUrl: 'https://www.example.com/posts/1', createdAt: new Date(2026, 8, 10).getTime(),
};

const actions = () => ({ onOpen: vi.fn(), onRead: vi.fn(), onOpenSummary: vi.fn(), onRemove: vi.fn() });

beforeEach(() => {
  vi.clearAllMocks();
  state.writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: state.writeText } });
});

describe('ArticleCard', () => {
  it('整卡点击进阅读器，菜单动作各归各位', () => {
    const props = actions();
    render(<ArticleCard book={sampleArticle} sourceRel="sources/article-1.md" {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '阅读：一篇文章' }));
    expect(props.onRead).toHaveBeenCalledExactlyOnceWith('article-1');
    fireEvent.click(screen.getByRole('button', { name: '资料空间' }));
    expect(props.onOpen).toHaveBeenCalledWith('article-1');
    fireEvent.click(screen.getByRole('button', { name: '来源页' }));
    expect(props.onOpenSummary).toHaveBeenCalledWith('sources/article-1.md');
    fireEvent.click(screen.getByRole('button', { name: '复制书籍 ID' }));
    expect(state.writeText).toHaveBeenCalledWith('article-1');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(props.onRemove).toHaveBeenCalledWith(sampleArticle);
  });

  it('没有封面就是一张黑卡：白字标题加一行来源域名', () => {
    const { container } = render(<ArticleCard book={sampleArticle} sourceRel={null} {...actions()} />);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.bg-zinc-900')).not.toBeNull();
    expect(screen.getByText('一篇文章')).toBeInTheDocument();
    expect(screen.getByText('example.com')).toBeInTheDocument();
  });

  it('有封面铺封面图与标题，加载失败退回黑卡', () => {
    const props = { sourceRel: null, ...actions() };
    const { container } = render(<ArticleCard {...props} book={{ ...sampleArticle, coverData: '/cover.jpg' }} />);

    expect(container.querySelector('img')).toHaveAttribute('src', '/cover.jpg');
    expect(screen.getByText('一篇文章')).toBeInTheDocument();
    // 封面上不重复来源域名，域名只在无封面的黑卡上出
    expect(screen.queryByText('example.com')).not.toBeInTheDocument();

    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('example.com')).toBeInTheDocument();
  });

  it('音视频转写右下角叠播放角标，纯文章没有', () => {
    const props = { sourceRel: null, ...actions() };
    const { rerender } = render(<ArticleCard {...props} book={sampleArticle} />);
    expect(screen.queryByRole('img', { name: '音视频' })).not.toBeInTheDocument();

    rerender(<ArticleCard {...props} book={{ ...sampleArticle, format: 'transcript' }} />);
    expect(screen.getByRole('img', { name: '音视频' })).toBeInTheDocument();
  });

  it('未读的资料亮钴蓝点，点开过的不亮', () => {
    const props = { sourceRel: null, ...actions() };
    const { rerender } = render(<ArticleCard {...props} book={sampleArticle} />);
    expect(screen.getByRole('img', { name: '未读' })).toBeInTheDocument();

    rerender(<ArticleCard {...props} book={{ ...sampleArticle, firstOpenedAt: 200 }} />);
    expect(screen.queryByRole('img', { name: '未读' })).not.toBeInTheDocument();
  });

  it('来源域名去掉 www 前缀，取不到就不显示', () => {
    expect(sourceHost('https://www.example.com/a')).toBe('example.com');
    expect(sourceHost('不是链接')).toBeNull();
    expect(sourceHost(undefined)).toBeNull();
  });
});

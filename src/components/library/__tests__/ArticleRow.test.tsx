import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { ArticleRow, importDate, sourceHost } from '../ArticleRow';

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

describe('ArticleRow', () => {
  it('整行与阅读按钮都进阅读器，菜单动作各归各位', () => {
    const props = actions();
    render(<ArticleRow book={sampleArticle} sourceRel="sources/article-1.md" {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '阅读：一篇文章' }));
    fireEvent.click(screen.getByRole('button', { name: '阅读' }));
    expect(props.onRead).toHaveBeenCalledTimes(2);
    expect(props.onRead).toHaveBeenCalledWith('article-1');
    fireEvent.click(screen.getByRole('button', { name: '资料空间' }));
    expect(props.onOpen).toHaveBeenCalledWith('article-1');
    fireEvent.click(screen.getByRole('button', { name: '来源页' }));
    expect(props.onOpenSummary).toHaveBeenCalledWith('sources/article-1.md');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    expect(props.onRemove).toHaveBeenCalledWith(sampleArticle);
  });

  it('副行显示去掉 www 的来源域名与导入日期，未读亮点', () => {
    render(<ArticleRow book={sampleArticle} sourceRel={null} {...actions()} />);
    expect(screen.getByText('example.com · 2026-09-10')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '未读' })).toBeInTheDocument();
  });

  it('没有来源链接就只留日期', () => {
    render(<ArticleRow book={{ ...sampleArticle, sourceUrl: undefined, firstOpenedAt: 1 }} sourceRel={null} {...actions()} />);
    expect(screen.getByText('2026-09-10')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: '未读' })).not.toBeInTheDocument();
  });

  it('来源域名与导入日期的取值口径', () => {
    expect(sourceHost('https://www.example.com/a')).toBe('example.com');
    expect(sourceHost('不是链接')).toBeNull();
    expect(sourceHost(undefined)).toBeNull();
    expect(importDate(new Date(2026, 0, 5).getTime())).toBe('2026-01-05');
  });
});

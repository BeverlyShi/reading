import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

// 正文由 html prop 直接给，这两条服务都不会跑；桩掉只为切断 pdfjs 的传递依赖（jsdom 没有 DOMMatrix）
vi.mock('@/services/contentRawService', () => ({ getContentRawText: vi.fn() }));
vi.mock('@/services/articleImageService', () => ({
  hasRemoteImages: () => false,
  localizeArticleImages: vi.fn(),
}));
import { ArticleReader } from '@/components/ArticleReader';
import type { Book } from '@/types/book';

// 阅读器挂 IntersectionObserver 数段落，jsdom 没有这玩意儿
beforeAll(() => {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
    root = null;
    rootMargin = '';
    thresholds = [];
  } as unknown as typeof IntersectionObserver;
});

const book: Book = {
  id: 'book-1',
  filePath: '',
  title: '文章',
  author: '',
  language: 'zh',
  format: 'article',
  createdAt: Date.now(),
};

/** 造一份选区：选中文字 + 指定的视口矩形 */
function stubSelection(rect: { left: number; top: number; bottom: number; width: number }) {
  const range = { getBoundingClientRect: () => rect };
  vi.spyOn(window, 'getSelection').mockReturnValue({
    rangeCount: 1,
    isCollapsed: false,
    toString: () => '被选中的一句话',
    getRangeAt: () => range,
  } as unknown as Selection);
}

afterEach(() => { vi.restoreAllMocks(); });

describe('ArticleReader 选区坐标', () => {
  it('上报容器坐标（减去根元素原点），而不是视口坐标', async () => {
    const onSelect = vi.fn();
    render(
      <ArticleReader
        book={book}
        onProgress={vi.fn()}
        onSelect={onSelect}
        html="<p>正文一段</p>"
      />,
    );

    const article = await screen.findByText('正文一段');
    const root = article.closest('div.overflow-y-auto') as HTMLElement;
    // 阅读器嵌在 400px 侧栏 + 90px 页头之后
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({
      left: 400, top: 90, right: 1200, bottom: 800, width: 800, height: 710, x: 400, y: 90,
      toJSON: () => ({}),
    });
    stubSelection({ left: 1000, top: 500, bottom: 520, width: 200 });

    fireEvent.mouseUp(root);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toMatchObject({
      selectedText: '被选中的一句话',
      x: 700,
      y: 410,
      yBottom: 430,
    });
  });

  it('正文带 contain:paint——多行选区只贴着文字画，不铺满阅读区', async () => {
    render(
      <ArticleReader book={book} onProgress={vi.fn()} html="<p>正文一段</p>" />,
    );

    const article = (await screen.findByText('正文一段')).closest('article') as HTMLElement;
    expect(article).toHaveClass('[contain:paint]');
  });
});

describe('ArticleReader 正文不随重渲染重建', () => {
  it('父组件重渲染后正文 DOM 节点保持原样，选区不丢', async () => {
    const { rerender } = render(
      <ArticleReader
        book={book}
        onProgress={vi.fn()}
        onSelect={vi.fn()}
        html="<p>正文一段</p><p>正文二段</p>"
      />,
    );

    const first = await screen.findByText('正文一段');
    const article = first.closest('article') as HTMLElement;

    // 在正文里拖一段真选区（松开鼠标弹工具栏那一下就会带来一次重渲染）
    const range = document.createRange();
    range.selectNodeContents(first.firstChild as Text);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe('正文一段');

    // 换一个 onSelect：props 变了，组件重渲染，但正文 html 没变
    rerender(
      <ArticleReader
        book={book}
        onProgress={vi.fn()}
        onSelect={vi.fn()}
        html="<p>正文一段</p><p>正文二段</p>"
      />,
    );

    expect(first.isConnected).toBe(true);
    expect(article.querySelector('p')).toBe(first);
    expect(window.getSelection()!.toString()).toBe('正文一段');
  });
});

describe('ArticleReader 页面外观', () => {
  it('页面名与元信息在 <article> 外面：正文排版同总结页，段落编号不把页头算进去', async () => {
    render(
      <ArticleReader
        book={book}
        title="一篇文章"
        meta={<span>某作者</span>}
        onProgress={vi.fn()}
        html="<h1>正文标题</h1><p>第一段</p>"
      />,
    );

    const heading = screen.getByRole('heading', { level: 1, name: '一篇文章' });
    const article = (await screen.findByText('第一段')).closest('article') as HTMLElement;
    expect(article.contains(heading)).toBe(false);
    expect(screen.getByText('某作者')).toBeInTheDocument();
    expect(article).toHaveClass('prose-sm', 'wiki-headings');
    expect(article.getAttribute('style')).toBeNull();
    // 正文自己的 h1 是第 0 段，页面名不占号
    expect(screen.getByText('正文标题').getAttribute('data-para-index')).toBe('0');
    expect(screen.getByText('第一段').getAttribute('data-para-index')).toBe('1');
  });
});

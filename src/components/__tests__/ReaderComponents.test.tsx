import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { CoverLoading } from '@/components/CoverLoading';
import { TocPanel } from '@/components/TocPanel';
import { ResizeOverlay } from '@/components/ResizeOverlay';
import { PlainTextReader } from '@/components/PlainTextReader';

vi.mock('@/services/contentRawService', () => ({
  getContentRawText: vi.fn(),
}));

import { getContentRawText } from '@/services/contentRawService';

// ── CoverLoading ───────────────────────────────────────────────────────────

describe('CoverLoading', () => {
  it('renders title and author', () => {
    render(<CoverLoading title="Test Book" author="Test Author" phase="show" />);

    const titles = screen.getAllByText('Test Book');
    expect(titles.length).toBeGreaterThanOrEqual(1);
    expect(titles[0]).toBeInTheDocument();
    expect(screen.getByText('Test Author')).toBeInTheDocument();
  });

  it('renders without author', () => {
    render(<CoverLoading title="Solo Book" author="" phase="show" />);

    const titles = screen.getAllByText('Solo Book');
    expect(titles.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/author/i)).toBeNull();
  });

  it('shows cover image when coverData is provided', () => {
    const dataUrl = 'data:image/png;base64,fake';
    render(<CoverLoading title="Image Book" author="" coverData={dataUrl} phase="show" />);

    const img = screen.getByAltText('Image Book');
    expect(img).toBeInTheDocument();
    expect(img).toHaveAttribute('src', dataUrl);
  });

  it('shows placeholder when no coverData', () => {
    render(<CoverLoading title="No Cover" author="" phase="show" />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('is visible in show phase', () => {
    const { container } = render(<CoverLoading title="T" author="" phase="show" />);
    const root = container.firstChild as HTMLElement;
    expect(root.className).toContain('opacity-100');
  });

  it('is fading in fade phase', () => {
    const { container } = render(<CoverLoading title="T" author="" phase="fade" />);
    const root = container.firstChild as HTMLElement;
    expect(root.className).toContain('opacity-0');
    expect(root.className).toContain('pointer-events-none');
  });
});

// ── PlainTextReader ─────────────────────────────────────────────────────────

describe('PlainTextReader', () => {
  const book = {
    id: 'book-1',
    filePath: '/tmp/book.pdf',
    title: 'PDF Book',
    author: 'Author',
    language: 'zh',
    format: 'pdf' as const,
    createdAt: Date.now(),
  };

  it('renders raw text paragraphs', async () => {
    vi.mocked(getContentRawText).mockResolvedValueOnce('第一段正文。\n\n第二段正文。');

    render(<PlainTextReader book={book} />);

    expect(await screen.findByText('第一段正文。')).toBeInTheDocument();
    expect(screen.getByText('第二段正文。')).toBeInTheDocument();
  });

  it('renders empty state when no raw text is available', async () => {
    vi.mocked(getContentRawText).mockResolvedValueOnce('');

    render(<PlainTextReader book={book} />);

    expect(await screen.findByText('暂无可显示正文')).toBeInTheDocument();
  });
});

// ── TocPanel ───────────────────────────────────────────────────────────────

describe('TocPanel', () => {
  const sampleToc = [
    { id: '1', label: 'Chapter 1', href: 'ch01.html', subitems: [
      { id: '1a', label: 'Section 1.1', href: 'ch01.html#s1', subitems: [] },
    ]},
    { id: '2', label: 'Chapter 2', href: 'ch02.html', subitems: [] },
  ];

  it('renders TOC items', () => {
    render(<TocPanel toc={sampleToc} activeHref={null} onSelect={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByText('Chapter 1')).toBeInTheDocument();
    expect(screen.getByText('Section 1.1')).toBeInTheDocument();
    expect(screen.getByText('Chapter 2')).toBeInTheDocument();
  });

  it('renders empty state when no TOC items', () => {
    render(<TocPanel toc={[]} activeHref={null} onSelect={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('暂无目录')).toBeInTheDocument();
  });

  it('calls onSelect and onClose when clicking an item', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(<TocPanel toc={sampleToc} activeHref={null} onSelect={onSelect} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Chapter 2' }));
    expect(onSelect).toHaveBeenCalledWith('ch02.html');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('calls onClose when clicking outside the panel', () => {
    const onClose = vi.fn();
    render(<TocPanel toc={sampleToc} activeHref={null} onSelect={vi.fn()} onClose={onClose} />);

    // 无遮罩浮层：点击面板外部（document.body）应触发关闭
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not close when clicking inside the panel', () => {
    const onClose = vi.fn();
    render(<TocPanel toc={sampleToc} activeHref={null} onSelect={vi.fn()} onClose={onClose} />);

    fireEvent.mouseDown(screen.getByText('目录'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('calls onClose when pressing Escape', () => {
    const onClose = vi.fn();
    render(<TocPanel toc={sampleToc} activeHref={null} onSelect={vi.fn()} onClose={onClose} />);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('calls onClose when clicking close button', () => {
    const onClose = vi.fn();
    render(<TocPanel toc={sampleToc} activeHref={null} onSelect={vi.fn()} onClose={onClose} />);

    const allButtons = screen.getAllByRole('button');
    const closeBtn = allButtons.find(b => within(b).queryByText(/./) === null || b.querySelector('svg'));
    if (closeBtn) fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('highlights active item', () => {
    render(<TocPanel toc={sampleToc} activeHref="ch02.html" onSelect={vi.fn()} onClose={vi.fn()} />);

    const chapter2 = screen.getByRole('button', { name: 'Chapter 2' });
    expect(chapter2.className).toContain('text-primary');
  });
});

// ── ResizeOverlay ──────────────────────────────────────────────────────────

describe('ResizeOverlay', () => {
  const sampleStyle = {
    backdrop: 'blur(18px)',
    bg: 'rgba(220,222,228,0.38)',
    pillColor: 'rgba(30,30,40,0.68)',
    pillBg: 'rgba(255,255,255,0.52)',
    pillBorder: 'rgba(200,200,210,0.45)',
  };

  it('renders the overlay text', () => {
    render(<ResizeOverlay isResizing={true} style={sampleStyle} />);
    expect(screen.getByText('正在重新排版…')).toBeInTheDocument();
  });

  it('is visible when resizing', () => {
    const { container } = render(<ResizeOverlay isResizing={true} style={sampleStyle} />);
    const root = container.firstChild as HTMLElement;
    expect(root.style.opacity).toBe('1');
    // 显形时不写 visibility（继承祖先）：写死 'visible' 会反盖研究侧栏切 Tab 的 visibility:hidden
    expect(root.style.visibility).toBe('');
  });

  it('is hidden when not resizing', () => {
    const { container } = render(<ResizeOverlay isResizing={false} style={sampleStyle} />);
    const root = container.firstChild as HTMLElement;
    expect(root.style.opacity).toBe('0');
    expect(root.style.visibility).toBe('hidden');
  });
});

/**
 * 原文标签里的嵌入阅读器外壳：传给 ReaderPage 的参数稳定、专注开关回调、焦点上报（含 iframe 内按下）。
 * ReaderPage 整个桩掉，只记下每次渲染拿到的 props。
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReaderEmbedded } from '@/types/reader';

const readerStub = vi.hoisted(() => ({
  calls: [] as Array<{ bookId: string; active?: boolean; embedded: ReaderEmbedded }>,
}));

vi.mock('@/pages/ReaderPage', () => ({
  ReaderPage: (props: { bookId: string; active?: boolean; embedded: ReaderEmbedded }) => {
    readerStub.calls.push(props);
    return (
      <div data-testid="reader" data-active={String(props.active)}>
        <iframe title="正文" />
      </div>
    );
  },
}));

// bookStore 连着解析器与 pdfjs（jsdom 里没有 DOMMatrix）；这里用不到书，桩成空
vi.mock('@/stores/bookStore', () => ({ useBookStore: () => undefined }));

import { canReadInTab, EmbeddedBookReader } from '../EmbeddedBookReader';

afterEach(() => {
  cleanup();
  readerStub.calls = [];
});

/** jsdom 的 iframe 文档在 load 之后才定下来，等一拍再取 */
async function settle() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

describe('EmbeddedBookReader', () => {
  it('只有文章 / PDF / EPUB 在标签里读', () => {
    expect(canReadInTab('article')).toBe(true);
    expect(canReadInTab('pdf')).toBe(true);
    expect(canReadInTab('epub')).toBe(true);
    expect(canReadInTab('transcript')).toBe(false);
  });

  it('沿用原文卡片的标记，嵌入模式挂阅读器；embedded 跨渲染是同一个引用，⤢ 调最新的 onToggleFocus', () => {
    const first = vi.fn();
    const { rerender } = render(<EmbeddedBookReader bookId="b1" active onFocusIn={vi.fn()} onToggleFocus={first} />);
    const article = screen.getByRole('article', { name: '原文' });
    expect(article).toHaveAttribute('data-peek', 'book:b1');
    expect(screen.getByTestId('reader')).toHaveAttribute('data-active', 'true');

    const latest = vi.fn();
    rerender(<EmbeddedBookReader bookId="b1" active={false} onFocusIn={vi.fn()} onToggleFocus={latest} />);
    expect(screen.getByTestId('reader')).toHaveAttribute('data-active', 'false');

    const [a, b] = [readerStub.calls[0], readerStub.calls[readerStub.calls.length - 1]];
    expect(a.bookId).toBe('b1');
    expect(b.embedded).toBe(a.embedded);
    expect(b.embedded.focused).toBeFalsy();

    b.embedded.onToggleFocus();
    expect(latest).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it('专注态透传给阅读器（文档头的 ⤢ 是按下态）', () => {
    render(<EmbeddedBookReader bookId="b1" active focused onFocusIn={vi.fn()} onToggleFocus={vi.fn()} />);
    expect(readerStub.calls[readerStub.calls.length - 1].embedded.focused).toBe(true);
  });

  it('阅读器区域里按下或焦点进来：让所在栏获得焦点', () => {
    const onFocusIn = vi.fn();
    render(<EmbeddedBookReader bookId="b1" active onFocusIn={onFocusIn} onToggleFocus={vi.fn()} />);
    fireEvent.mouseDown(screen.getByTestId('reader'));
    expect(onFocusIn).toHaveBeenCalledTimes(1);
    fireEvent.focus(screen.getByTestId('reader'));
    expect(onFocusIn).toHaveBeenCalledTimes(2);
  });

  it('EPUB 正文 iframe 里按下（事件冒不出 iframe）同样上报焦点，翻章换上的新 iframe 也认', async () => {
    const onFocusIn = vi.fn();
    render(<EmbeddedBookReader bookId="b1" active onFocusIn={onFocusIn} onToggleFocus={vi.fn()} />);
    await settle();

    const frame = screen.getByTitle('正文') as HTMLIFrameElement;
    frame.contentDocument!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(onFocusIn).toHaveBeenCalledTimes(1);

    const next = document.createElement('iframe');
    screen.getByRole('article', { name: '原文' }).appendChild(next);
    await settle();
    next.contentDocument!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(onFocusIn).toHaveBeenCalledTimes(2);
  });

  it('卸载后 iframe 里的按下不再上报', async () => {
    const onFocusIn = vi.fn();
    const { unmount } = render(<EmbeddedBookReader bookId="b1" active onFocusIn={onFocusIn} onToggleFocus={vi.fn()} />);
    await settle();
    const doc = (screen.getByTitle('正文') as HTMLIFrameElement).contentDocument!;
    unmount();
    doc.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(onFocusIn).not.toHaveBeenCalled();
  });
});

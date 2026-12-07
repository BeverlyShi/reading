import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { serializePhotoFence } from '@reading/core/wikiPhotoFence';
import type { WikiPage } from '@/services/wiki/wikiIndex';

const books = vi.hoisted(() => [
  { id: 'alb1', title: '京都', format: 'photos' },
  { id: 'b1', title: '思考快与慢', format: 'epub' },
]);
// 窄订阅 hook 向本文件 mock 的 store 取数据（见 hooks/data/testing）
vi.mock('@/hooks/data', async () => (await import('@/hooks/data/testing')).fromMockedStores());
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (sel: (s: { books: typeof books }) => unknown) => sel({ books }),
}));

const { PageReferences } = await import('../PageReferences');

const page = (type: WikiPage['type']) => ({ rel: 'outputs/a.md', type, title: 'a', linkNames: [] }) as unknown as WikiPage;

describe('PageReferences', () => {
  const markdown = [
    '见 [[book:b1]]。',
    '',
    serializePhotoFence({ version: 1, album: 'alb1', since: 0, photos: ['p1', 'p2'], groups: null, keep: [], layout: 'block', width: 100 }),
    '',
    serializePhotoFence({ version: 1, album: 'alb1', since: 0, photos: ['p2', 'p3'], groups: null, keep: [], layout: 'block', width: 100 }),
    '',
    '[[book:gone]]',
  ].join('\n');

  it('总结页列出引用的原文：照片集按张数、书按书名，点了开原文；资料库里没有的不列', () => {
    const onOpenBook = vi.fn();
    render(<PageReferences page={page('output')} markdown={markdown} onOpenBook={onOpenBook} />);
    const rows = screen.getAllByRole('button');
    expect(rows.map(row => row.textContent)).toEqual(['《思考快与慢》', '「京都」里的 3 张照片']);
    fireEvent.click(rows[1]);
    expect(onOpenBook).toHaveBeenCalledWith('alb1');
  });

  it('不是总结页、或没有引用时整块不出', () => {
    const { container, rerender } = render(<PageReferences page={page('excerpt')} markdown={markdown} />);
    expect(container.querySelector('[data-page-references]')).toBeNull();
    rerender(<PageReferences page={page('output')} markdown="没有引用的一段。" />);
    expect(container.querySelector('[data-page-references]')).toBeNull();
  });
});

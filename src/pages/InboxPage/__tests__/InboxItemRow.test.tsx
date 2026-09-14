/**
 * InboxItemRow.test.tsx — 条目行的未看蓝点：只有 unseen 亮，其余状态不亮；状态一变蓝点跟着消失。
 *
 * 收录控件依赖的 store 打桩，这里只看行本身。
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FeedItem, FeedItemStatus } from '@/services/feed/types';
import { InboxItemRow } from '../InboxItemRow';

vi.mock('@/stores/inboxStore', () => ({
  useInboxStore: Object.assign((select: (s: unknown) => unknown) => select({}), { getState: () => ({}) }),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: Object.assign((select: (s: unknown) => unknown) => select({ books: [] }), { getState: () => ({}) }),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: Object.assign((select: (s: unknown) => unknown) => select({ index: null }), { getState: () => ({}) }),
}));
vi.mock('@/components/topics/AssignTopicsDialog', () => ({ AssignTopicsDialog: () => null }));

function item(status: FeedItemStatus): FeedItem {
  return {
    id: 'i1', feedId: 'f1', guid: 'g1', title: '一篇文章', link: 'https://example.com/1', summary: null,
    contentHtml: null, publishedAt: 1000, fetchedAt: 1000, status, savedBookId: null,
  };
}

function renderRow(status: FeedItemStatus) {
  const handlers = { onOpen: vi.fn(), onCollect: vi.fn(), onCollectTo: vi.fn(), onOpenBookSpace: vi.fn() };
  return render(<InboxItemRow item={item(status)} savedLabel="未归类" {...handlers} />);
}

describe('InboxItemRow · 未看蓝点', () => {
  it('unseen 亮蓝点', () => {
    renderRow('unseen');
    expect(screen.getByRole('img', { name: '未看' })).toBeInTheDocument();
  });

  it.each(['seen', 'saved', 'ignored'] as const)('%s 不亮', status => {
    renderRow(status);
    expect(screen.queryByRole('img', { name: '未看' })).not.toBeInTheDocument();
  });

  it('状态从 unseen 变成 seen，蓝点即时消失', () => {
    const handlers = { onOpen: vi.fn(), onCollect: vi.fn(), onCollectTo: vi.fn(), onOpenBookSpace: vi.fn() };
    const { rerender } = render(<InboxItemRow item={item('unseen')} savedLabel="未归类" {...handlers} />);
    expect(screen.getByRole('img', { name: '未看' })).toBeInTheDocument();
    rerender(<InboxItemRow item={item('seen')} savedLabel="未归类" {...handlers} />);
    expect(screen.queryByRole('img', { name: '未看' })).not.toBeInTheDocument();
  });
});

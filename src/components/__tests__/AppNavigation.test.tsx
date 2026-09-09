/**
 * AppNavigation.test.tsx — 顶部导航的资料库未读红点（资料库未读提示）
 *
 * 只关心红点：wiki 两个 store 与 bookStore 全部 mock 成纯数据。
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { AppNavigation } from '../AppNavigation';

const state = vi.hoisted(() => ({
  books: [] as Book[],
  root: '/wiki',
  indexedRoot: '/wiki',
  loading: false,
  error: null as string | null,
  index: { byType: { question: [] as unknown[] }, readFailures: [] as string[] },
}));

vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (select: (s: { books: Book[] }) => unknown) => select({ books: state.books }),
}));

const book = (id: string, firstOpenedAt: number | null): Book => ({
  id, filePath: `/${id}.epub`, title: id, author: '作者', language: 'zh',
  format: 'epub', createdAt: 100, firstOpenedAt,
});

function renderNav() {
  render(<AppNavigation active="questions" onSelect={vi.fn()} onOpenSettings={vi.fn()} immersive={false} />);
}

beforeEach(() => {
  state.books = [];
});

describe('AppNavigation 未读红点', () => {
  it('有未读资料时资料库 tab 亮红点', () => {
    state.books = [book('read', 500), book('fresh', null)];
    renderNav();

    expect(screen.getByRole('img', { name: '有未读资料' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /资料库/ })).toContainElement(
      screen.getByRole('img', { name: '有未读资料' }),
    );
  });

  it('全部已读时不亮', () => {
    state.books = [book('read', 500)];
    renderNav();

    expect(screen.queryByRole('img', { name: '有未读资料' })).not.toBeInTheDocument();
  });
});

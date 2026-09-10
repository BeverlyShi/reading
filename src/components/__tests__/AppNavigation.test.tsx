/**
 * AppNavigation.test.tsx — 顶部导航的资料库未读红点（未读资料 / 新到订阅共用这一颗）
 *
 * 只关心红点：wiki 两个 store、bookStore 与 inboxStore 全部 mock 成纯数据。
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
  unseenTodayCount: 0,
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
vi.mock('@/stores/inboxStore', () => ({
  useInboxStore: (select: (s: { unseenTodayCount: number }) => unknown) =>
    select({ unseenTodayCount: state.unseenTodayCount }),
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
  state.unseenTodayCount = 0;
});

describe('AppNavigation 未读红点', () => {
  it('有未读资料时资料库 tab 亮红点', () => {
    state.books = [book('read', 500), book('fresh', null)];
    renderNav();

    expect(screen.getByRole('img', { name: '有未读内容' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /资料库/ })).toContainElement(
      screen.getByRole('img', { name: '有未读内容' }),
    );
  });

  // 订阅并进资料库之后，「今天新到没扫」也亮资料库这一颗（原来挂在收件箱那一项上）
  it('只有新到订阅时也亮同一颗红点', () => {
    state.books = [book('read', 500)];
    state.unseenTodayCount = 3;
    renderNav();

    expect(screen.getByRole('tab', { name: /资料库/ })).toContainElement(
      screen.getByRole('img', { name: '有未读内容' }),
    );
  });

  it('全部已读时不亮', () => {
    state.books = [book('read', 500)];
    renderNav();

    expect(screen.queryByRole('img', { name: '有未读内容' })).not.toBeInTheDocument();
  });
});

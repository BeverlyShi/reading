/**
 * AppSidebar.test.tsx — 左侧主导航：未读红点、主题角标、折叠态降级与子项点击。
 *
 * 只关心导航这一层：wiki 两个 store、bookStore 与 inboxStore 全部 mock 成纯数据，
 * 资料库档位用真 store（它就是个 localStorage 偏好）。
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';
import { SidebarProvider } from '@/components/ui/sidebar';
import { useLibrarySectionStore } from '@/stores/librarySectionStore';
import { AppSidebar, type TabKey } from '../AppSidebar';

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

const handlers = {
  selectLibrary: vi.fn(),
  selectTopics: vi.fn(),
  openSettings: vi.fn(),
};

function renderSidebar({ activeTab = 'library', open = true }: { activeTab?: TabKey; open?: boolean } = {}) {
  return render(
    <SidebarProvider open={open} onOpenChange={vi.fn()}>
      <AppSidebar
        activeTab={activeTab}
        onSelectLibrary={handlers.selectLibrary}
        onSelectTopics={handlers.selectTopics}
        onOpenSettings={handlers.openSettings}
      />
    </SidebarProvider>,
  );
}

beforeEach(() => {
  state.books = [];
  state.unseenTodayCount = 0;
  state.root = state.indexedRoot = '/wiki';
  state.loading = false;
  state.error = null;
  state.index.byType.question = [];
  state.index.readFailures = [];
  useLibrarySectionStore.setState({ section: 'shelf' });
  vi.clearAllMocks();
});

describe('AppSidebar 未读红点', () => {
  it('有未读资料时订阅子项亮红点', () => {
    state.books = [book('read', 500), book('fresh', null)];
    renderSidebar();

    expect(screen.getByRole('button', { name: /订阅/ })).toContainElement(
      screen.getByRole('img', { name: '有未读内容' }),
    );
  });

  // 订阅并进资料库之后，「今天新到没扫」也亮同一颗红点（原来挂在顶栏资料库那一项上）
  it('只有新到订阅时也亮同一颗红点', () => {
    state.books = [book('read', 500)];
    state.unseenTodayCount = 3;
    renderSidebar();

    expect(screen.getByRole('img', { name: '有未读内容' })).toBeInTheDocument();
  });

  it('全部已读时不亮', () => {
    state.books = [book('read', 500)];
    renderSidebar();

    expect(screen.queryByRole('img', { name: '有未读内容' })).not.toBeInTheDocument();
  });
});

describe('AppSidebar 主题角标', () => {
  it('索引可信时报数量', () => {
    state.index.byType.question = [{}, {}, {}];
    renderSidebar();

    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it.each(['old-root', 'loading', 'error', 'read-failure'])('索引 %s 时隐藏角标', kind => {
    state.index.byType.question = [{}, {}, {}];
    if (kind === 'old-root') state.indexedRoot = '/old';
    if (kind === 'loading') state.loading = true;
    if (kind === 'error') state.error = '读取失败';
    if (kind === 'read-failure') state.index.readFailures = ['questions/unreadable.md'];
    renderSidebar();

    expect(screen.queryByText('3')).not.toBeInTheDocument();
  });
});

describe('AppSidebar 折叠态', () => {
  it('红点与数字角标都降成图标上的小点', () => {
    state.books = [book('fresh', null)];
    state.index.byType.question = [{}, {}, {}];
    const { container } = renderSidebar({ open: false });

    // 数字角标收起来，换成一颗 primary 小点
    expect(screen.queryByText('3')).not.toBeInTheDocument();
    expect(container.querySelector('.bg-primary.rounded-full')).not.toBeNull();
    // 红点从订阅子项上浮到资料库图标右上角
    const dot = screen.getByRole('img', { name: '有未读内容' });
    expect(screen.getByRole('button', { name: /订阅/ })).not.toContainElement(dot);
    expect(screen.getByRole('button', { name: '资料库' }).closest('li')).toContainElement(dot);
  });
});

describe('AppSidebar 点击', () => {
  it('子项与主题各自落屏，设置开弹窗', () => {
    renderSidebar();

    fireEvent.click(screen.getByRole('button', { name: '书架' }));
    expect(handlers.selectLibrary).toHaveBeenCalledWith('shelf');
    fireEvent.click(screen.getByRole('button', { name: /订阅/ }));
    expect(handlers.selectLibrary).toHaveBeenCalledWith('subscriptions');
    fireEvent.click(screen.getByRole('button', { name: '主题' }));
    expect(handlers.selectTopics).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(handlers.openSettings).toHaveBeenCalledOnce();
  });

  it('当前那一项标成 aria-current，父项自己不高亮', () => {
    useLibrarySectionStore.setState({ section: 'subscriptions' });
    renderSidebar({ activeTab: 'library' });

    expect(screen.getByRole('button', { name: /订阅/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '书架' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: '资料库' })).not.toHaveAttribute('aria-current');
    // 停在主题上时资料库两个子项都不亮
    renderSidebar({ activeTab: 'questions' });
    expect(screen.getAllByRole('button', { name: '主题' })[1]).toHaveAttribute('aria-current', 'page');
  });
});

/**
 * FeedItemsWorkspace.test.tsx — 全部条目的列表 + 标签：没开标签是列表（宿主标签不画）、点一条开原文标签（同一条只开一个）、
 * 读原文时面包屑列表名可点回列表（标签留着）、页头 ‹ › 在当前标签里原地换篇、侧栏回列表的请求、条目删掉标签自动关、
 * 窄屏不开标签走整页。条目阅读换成桩，只看工作区本身。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../FeedItemReaderPane', () => ({
  FeedItemReaderPane: ({ itemId, onOpenInbox }: { itemId: string; onOpenInbox: () => void }) => (
    <div data-testid="item">原文 {itemId}<button onClick={onOpenInbox}>删掉</button></div>
  ),
}));

import type { FeedItem } from '@/services/feed/types';
import { showFeedList } from '@/stores/feedTabRequestStore';
import { useInboxStore } from '@/stores/inboxStore';
import { FeedItemsWorkspace } from '../FeedItemsWorkspace';

function setWide(wide: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: wide, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }) as unknown as typeof window.matchMedia;
}

const item = (id: string, title: string, status: FeedItem['status'] = 'unseen'): FeedItem => ({
  id, feedId: 'f', guid: id, title, link: null, summary: null, contentHtml: null,
  publishedAt: null, fetchedAt: 1, status, savedBookId: null,
});

const order = ['a', 'b', 'c'];
/** 没开标签时标签条整条不画 */
const tabs = () => {
  const strip = screen.queryByRole('tablist', { name: '页面标签' });
  return strip ? within(strip).queryAllByRole('tab') : [];
};

function renderWorkspace(onOpenItemPage = vi.fn()) {
  render(
    <FeedItemsWorkspace
      listLabel="AI科技"
      order={order}
      onOpenItemPage={onOpenItemPage}
      onOpenBook={vi.fn()}
      onOpenSavedBook={vi.fn()}
      list={openItem => (
        <div data-testid="list">
          {order.map(id => <button key={id} onClick={() => openItem(id)}>开 {id}</button>)}
        </div>
      )}
    />,
  );
  return onOpenItemPage;
}

beforeEach(() => {
  localStorage.clear();
  useInboxStore.setState({ items: [item('a', '第一条'), item('b', '第二条'), item('c', '第三条')] });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('FeedItemsWorkspace', () => {
  /** 列表是否亮着：保活藏起来的那份 data-kept-list=hidden；分屏栏里挂的那份没有标记，算亮着 */
  const listShown = () => screen.getByTestId('list').closest('[data-kept-list]')?.getAttribute('data-kept-list') !== 'hidden';

  it('停在列表上就是列表原样（没有页头与标签条）；点一条开原文标签、才出标签条，同一条只开一个；点面包屑列表名回列表，标签留着', () => {
    setWide(true);
    renderWorkspace();
    expect(screen.queryByRole('tablist', { name: '页面标签' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(listShown()).toBe(true);
    const firstList = screen.getByTestId('list');

    fireEvent.click(screen.getByRole('button', { name: '开 a' }));
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]).toHaveTextContent('第一条');
    expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('item')).toHaveTextContent('原文 a');
    expect(listShown()).toBe(false);
    // 读原文时列表不卸载，藏在后面保活（不可交互）；回列表是原样亮出，不重挂
    expect(screen.getByTestId('list')).toBe(firstList);
    expect(screen.getByTestId('list').closest('[inert]')).not.toBeNull();

    // 面包屑只到列表这一层，标题不进面包屑；列表名可点，回列表后标签条又藏起来
    fireEvent.click(within(screen.getByRole('heading', { level: 1 })).getByRole('button', { name: 'AI科技' }));
    expect(listShown()).toBe(true);
    expect(screen.getByTestId('list')).toBe(firstList);
    expect(screen.getByTestId('list').closest('[inert]')).toBeNull();
    expect(screen.queryByRole('tablist', { name: '页面标签' })).toBeNull();

    // 标签还在：再点 a 只是切回去，点 b 开第二个
    fireEvent.click(screen.getByRole('button', { name: '开 a' }));
    expect(tabs()).toHaveLength(1);
    // 页头最左的 ‹ 也回列表，标签同样留着
    fireEvent.click(screen.getByRole('button', { name: '返回列表' }));
    expect(listShown()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '开 a' }));
    expect(tabs()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'AI科技' }));
    fireEvent.click(screen.getByRole('button', { name: '开 b' }));
    expect(tabs()).toHaveLength(2);

    // 关掉一个落到另一个原文；全关掉回列表
    fireEvent.click(screen.getByRole('button', { name: '删掉' }));
    expect(tabs()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '删掉' }));
    expect(screen.queryByRole('tablist', { name: '页面标签' })).toBeNull();
    expect(listShown()).toBe(true);
  });

  it('页头 ‹ › 在当前标签里原地换篇，不另开标签；到头禁用', () => {
    setWide(true);
    renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开 a' }));
    expect(screen.getByRole('button', { name: '上一篇' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '下一篇' }));
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0]).toHaveTextContent('第二条');
    expect(screen.getByTestId('item')).toHaveTextContent('原文 b');
    fireEvent.click(screen.getByRole('button', { name: '下一篇' }));
    expect(screen.getByRole('button', { name: '下一篇' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '上一篇' }));
    expect(screen.getByTestId('item')).toHaveTextContent('原文 b');
    expect(tabs()).toHaveLength(1);
  });

  it('侧栏回列表的请求切回列表；条目删掉（置 ignored）它的标签自动关', async () => {
    setWide(true);
    renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开 a' }));
    act(() => showFeedList());
    await waitFor(() => expect(listShown()).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: '开 b' }));
    expect(tabs()).toHaveLength(2);

    act(() => useInboxStore.setState({ items: [item('a', '第一条'), item('b', '第二条', 'ignored'), item('c', '第三条')] }));
    await waitFor(() => expect(tabs()).toHaveLength(1));
    expect(tabs()[0]).toHaveTextContent('第一条');
  });

  it('窄屏不开标签：点一条走整页条目阅读', () => {
    setWide(false);
    const onOpenItemPage = renderWorkspace();
    expect(screen.queryByRole('tablist', { name: '页面标签' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '开 a' }));
    expect(onOpenItemPage).toHaveBeenCalledWith('a');
    expect(listShown()).toBe(true);
  });
});

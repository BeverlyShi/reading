/**
 * 订阅条目角标 `[[feed:<id>]]`：画成按顺序编号的上标、不出裸文本；点了发「开原文标签」请求（⌘ 点后台开）；
 * 条目已删除（ignored）置灰、点了不开；不和页面出处角标的序号混在一起数。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/services/feed/feedRepo', () => ({ findItemsByIdPrefix: async () => [] }));

import { WikiEditor } from '@/components/wiki/WikiEditor';
import { useFeedTabRequestStore } from '@/stores/feedTabRequestStore';
import { useInboxStore } from '@/stores/inboxStore';
import type { FeedItem } from '@/services/feed/types';

const item = (id: string, status: FeedItem['status'] = 'unseen'): FeedItem => ({
  id, feedId: 'f', guid: id, title: `标题${id}`, link: null, summary: '一段摘要', contentHtml: null,
  publishedAt: 1, fetchedAt: 1, status, savedBookId: null,
});

function renderBody(body: string) {
  render(<WikiEditor body={body} names={new Map()} rel="digests/2026-10-09.md" onOpenPage={vi.fn()} />);
}

const marks = () => [...document.querySelectorAll<HTMLElement>('[data-feed-citation]')];

beforeEach(() => {
  useFeedTabRequestStore.setState({ request: null });
  useInboxStore.setState({ items: [item('aaa'), item('bbb'), item('ccc', 'ignored')], feeds: [] });
});

describe('订阅条目角标', () => {
  it('按文档顺序编号的上标，不出裸文本；页面出处角标单独计数', async () => {
    renderBody('今天 [[feed:aaa]] 又一条 [[某页#^aaa111]] 还有 [[feed:bbb]]');
    await waitFor(() => expect(marks()).toHaveLength(2));
    expect(marks().map(el => [el.tagName, el.textContent])).toEqual([['SUP', '1'], ['SUP', '2']]);
    expect(screen.queryByText(/\[\[feed:/)).not.toBeInTheDocument();
  });

  it('点了发开原文请求；⌘ 点后台开', async () => {
    renderBody('一条 [[feed:aaa]]');
    await waitFor(() => expect(marks()).toHaveLength(1));
    fireEvent.click(marks()[0]);
    expect(useFeedTabRequestStore.getState().request).toMatchObject({ itemId: 'aaa', background: false });
    fireEvent.click(marks()[0], { metaKey: true });
    expect(useFeedTabRequestStore.getState().request).toMatchObject({ itemId: 'aaa', background: true });
  });

  it('已删除的条目：置灰，点了不开', async () => {
    renderBody('一条 [[feed:ccc]]');
    await waitFor(() => expect(marks()).toHaveLength(1));
    expect(marks()[0]).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(marks()[0]);
    expect(useFeedTabRequestStore.getState().request).toBeNull();
  });
});


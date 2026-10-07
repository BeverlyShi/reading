/**
 * feedSidebarStore.test.ts — 侧栏「订阅」子树开合：落 localStorage，读回一致。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFeedsOpen, useFeedSidebarStore } from '../feedSidebarStore';

beforeEach(() => {
  localStorage.clear();
  useFeedSidebarStore.setState({ feedsOpen: true });
});

describe('feedsOpen', () => {
  it('默认展开，只有显式 false 才算收起', () => {
    expect(readFeedsOpen()).toBe(true);
    localStorage.setItem('wenji.sidebar.feedsOpen', 'false');
    expect(readFeedsOpen()).toBe(false);
  });

  it('setFeedsOpen 同步写 localStorage，读回一致', () => {
    useFeedSidebarStore.getState().setFeedsOpen(false);
    expect(useFeedSidebarStore.getState().feedsOpen).toBe(false);
    expect(readFeedsOpen()).toBe(false);
    useFeedSidebarStore.getState().setFeedsOpen(true);
    expect(readFeedsOpen()).toBe(true);
  });
});

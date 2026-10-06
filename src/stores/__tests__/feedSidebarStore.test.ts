/**
 * feedSidebarStore.test.ts — 侧栏「订阅」子树与文件夹开合：落 localStorage，读回一致，脏值兜底。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readClosedFolderIds, readFeedsOpen, useFeedSidebarStore } from '../feedSidebarStore';

beforeEach(() => {
  localStorage.clear();
  useFeedSidebarStore.setState({ feedsOpen: true, closedFolderIds: [] });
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

describe('closedFolderIds', () => {
  it('默认空；脏值（非数组、非字符串项、坏 JSON）兜底', () => {
    expect(readClosedFolderIds()).toEqual([]);
    localStorage.setItem('wenji.sidebar.feedFoldersClosed', '{"a":1}');
    expect(readClosedFolderIds()).toEqual([]);
    localStorage.setItem('wenji.sidebar.feedFoldersClosed', '["d1", 2, null]');
    expect(readClosedFolderIds()).toEqual(['d1']);
    localStorage.setItem('wenji.sidebar.feedFoldersClosed', '不是 JSON');
    expect(readClosedFolderIds()).toEqual([]);
  });

  it('toggleFolder 收起 / 再展开，每次都落 localStorage', () => {
    const s = useFeedSidebarStore.getState;
    s().toggleFolder('d1');
    s().toggleFolder('d2');
    expect(s().closedFolderIds).toEqual(['d1', 'd2']);
    expect(readClosedFolderIds()).toEqual(['d1', 'd2']);

    s().toggleFolder('d1');
    expect(s().closedFolderIds).toEqual(['d2']);
    expect(readClosedFolderIds()).toEqual(['d2']);
  });

  it('openFolder 只展开，已展开的不动', () => {
    const s = useFeedSidebarStore.getState;
    s().toggleFolder('d1');
    s().openFolder('d1');
    s().openFolder('d1');
    expect(s().closedFolderIds).toEqual([]);
    expect(readClosedFolderIds()).toEqual([]);
  });
});

/**
 * feedSidebarStore — 侧栏「订阅」子树与其中「全部条目」下分类列表的展开 / 收起。
 *
 * 全靠用户手动开合并记住，不随选中自动收起（跟「工作台」一致）。单机偏好，落 localStorage
 * （与 topicPinsStore 的侧栏开合同一口径），丢了只是回到默认：都展开。
 */
import { create } from 'zustand';

/** 「订阅」子树收起/展开 */
export const FEEDS_OPEN_KEY = 'wenji.sidebar.feedsOpen';
/** 「全部条目」下的分类列表收起/展开 */
export const FEED_ITEMS_OPEN_KEY = 'wenji.sidebar.feedItemsOpen';

function readOpen(key: string): boolean {
  try {
    return localStorage.getItem(key) !== 'false';
  } catch {
    return true;
  }
}

function writeOpen(key: string, open: boolean) {
  try {
    localStorage.setItem(key, String(open));
  } catch {
    // 写不进去就只记这一程
  }
}

export function readFeedsOpen(): boolean {
  return readOpen(FEEDS_OPEN_KEY);
}

interface FeedSidebarStore {
  /** 「订阅」子树是否展开 */
  feedsOpen: boolean;
  setFeedsOpen: (open: boolean) => void;
  /** 「全部条目」下的分类列表是否展开 */
  itemsOpen: boolean;
  setItemsOpen: (open: boolean) => void;
}

export const useFeedSidebarStore = create<FeedSidebarStore>(set => ({
  feedsOpen: readFeedsOpen(),
  itemsOpen: readOpen(FEED_ITEMS_OPEN_KEY),

  setFeedsOpen: open => {
    writeOpen(FEEDS_OPEN_KEY, open);
    set({ feedsOpen: open });
  },

  setItemsOpen: open => {
    writeOpen(FEED_ITEMS_OPEN_KEY, open);
    set({ itemsOpen: open });
  },
}));

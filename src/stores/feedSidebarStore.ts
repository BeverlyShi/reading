/**
 * feedSidebarStore — 侧栏「订阅」子树的展开 / 收起。
 *
 * 全靠用户手动开合并记住，不随选中自动收起（跟「工作台」一致）。单机偏好，落 localStorage
 * （与 topicPinsStore 的侧栏开合同一口径），丢了只是回到默认：子树展开。
 * 子树里的订阅主题只有一层、没有展开箭头，不记开合。
 */
import { create } from 'zustand';

/** 「订阅」子树收起/展开 */
export const FEEDS_OPEN_KEY = 'wenji.sidebar.feedsOpen';

export function readFeedsOpen(): boolean {
  try {
    return localStorage.getItem(FEEDS_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeFeedsOpen(open: boolean) {
  try {
    localStorage.setItem(FEEDS_OPEN_KEY, String(open));
  } catch {
    // 写不进去就只记这一程
  }
}

interface FeedSidebarStore {
  /** 「订阅」子树是否展开 */
  feedsOpen: boolean;
  setFeedsOpen: (open: boolean) => void;
}

export const useFeedSidebarStore = create<FeedSidebarStore>(set => ({
  feedsOpen: readFeedsOpen(),

  setFeedsOpen: open => {
    writeFeedsOpen(open);
    set({ feedsOpen: open });
  },
}));

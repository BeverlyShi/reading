/**
 * feedSidebarStore — 侧栏「订阅」子树与各订阅文件夹的展开 / 收起。
 *
 * 全靠用户手动开合并记住，不随选中自动收起（跟「工作台」一致）。单机偏好，落 localStorage
 * （与 topicPinsStore 的侧栏开合同一口径），丢了只是回到默认：子树展开、文件夹全展开。
 *
 * 只记「收起了哪些文件夹」而不记「展开了哪些」：新建的文件夹天然展开，删掉的文件夹残留在
 * 列表里也无害（渲染时按现有文件夹查），不必回写清理。
 */
import { create } from 'zustand';

/** 「订阅」子树收起/展开 */
export const FEEDS_OPEN_KEY = 'wenji.sidebar.feedsOpen';

/** 收起的订阅文件夹 id 列表（JSON 数组） */
export const FEED_FOLDERS_CLOSED_KEY = 'wenji.sidebar.feedFoldersClosed';

export function readFeedsOpen(): boolean {
  try {
    return localStorage.getItem(FEEDS_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function readClosedFolderIds(): string[] {
  try {
    const raw = localStorage.getItem(FEED_FOLDERS_CLOSED_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function writeFeedsOpen(open: boolean) {
  try {
    localStorage.setItem(FEEDS_OPEN_KEY, String(open));
  } catch {
    // 写不进去就只记这一程
  }
}

function writeClosedFolderIds(ids: string[]) {
  try {
    localStorage.setItem(FEED_FOLDERS_CLOSED_KEY, JSON.stringify(ids));
  } catch {
    // 写不进去就只记这一程
  }
}

interface FeedSidebarStore {
  /** 「订阅」子树是否展开 */
  feedsOpen: boolean;
  setFeedsOpen: (open: boolean) => void;
  /** 收起的文件夹；不在里面的都算展开 */
  closedFolderIds: string[];
  /** 点箭头：收起的展开、展开的收起 */
  toggleFolder: (folderId: string) => void;
  /** 确保展开（比如源刚被拖进这个文件夹） */
  openFolder: (folderId: string) => void;
}

export const useFeedSidebarStore = create<FeedSidebarStore>((set, get) => {
  const setClosed = (ids: string[]) => {
    writeClosedFolderIds(ids);
    set({ closedFolderIds: ids });
  };

  return {
    feedsOpen: readFeedsOpen(),

    setFeedsOpen: open => {
      writeFeedsOpen(open);
      set({ feedsOpen: open });
    },

    closedFolderIds: readClosedFolderIds(),

    toggleFolder: folderId => {
      const ids = get().closedFolderIds;
      setClosed(ids.includes(folderId) ? ids.filter(id => id !== folderId) : [...ids, folderId]);
    },

    openFolder: folderId => {
      const ids = get().closedFolderIds;
      if (!ids.includes(folderId)) return;
      setClosed(ids.filter(id => id !== folderId));
    },
  };
});

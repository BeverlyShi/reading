/**
 * librarySectionStore — 资料库内容区停在哪一档（书架 / 订阅）。
 *
 * 资料库页会随导航反复卸载重挂（进书籍空间、读条目正文都会），档位只能放在组件外面，
 * 否则一离开就弹回书架。顺手落 localStorage：这是单机偏好，settings 表没有通用 kv，
 * 丢了退回书架即可（与 rsshub 实例地址同口径，见 services/feed/rsshub.ts）。
 */
import { create } from 'zustand';

export type LibrarySection = 'shelf' | 'subscriptions';

const STORAGE_KEY = 'wenji.library.section';

function readSection(): LibrarySection {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'subscriptions' ? 'subscriptions' : 'shelf';
  } catch {
    return 'shelf';
  }
}

interface LibrarySectionStore {
  section: LibrarySection;
  setSection: (section: LibrarySection) => void;
}

export const useLibrarySectionStore = create<LibrarySectionStore>(set => ({
  section: readSection(),

  setSection(section) {
    try {
      localStorage.setItem(STORAGE_KEY, section);
    } catch {
      // 写不进去（隐私模式、配额满）就只记这一程，不影响切换本身
    }
    set({ section });
  },
}));

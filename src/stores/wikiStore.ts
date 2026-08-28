import { create } from 'zustand';
import * as svc from '@/services/wiki/wikiService';
import type { WikiEntry } from '@/services/wiki/wikiService';

/**
 * wikiStore — wiki 区域的根目录与文件树（wiki 区域 · 批 1）
 *
 * 根目录持久在 settings 表（服务层负责），这里只做内存态：侧栏挂载时 loadRoot，
 * 选目录 / 新建页面后 refreshTree 重列。树是扁平数组，层级由 relPath 表达。
 */
interface WikiStore {
  root: string | null;
  tree: WikiEntry[];
  /** 当前 wiki 页有未保存的编辑：侧栏换文件前要拿它弹一次确认（页面自身的返回按钮自查） */
  dirty: boolean;
  loadRoot: () => Promise<void>;
  chooseRoot: () => Promise<void>;
  refreshTree: () => Promise<void>;
  setDirty: (v: boolean) => void;
}

export const useWikiStore = create<WikiStore>((set, get) => ({
  root: null,
  tree: [],
  dirty: false,

  loadRoot: async () => {
    const root = await svc.getWikiRoot().catch(() => null);
    set({ root });
    if (root) await get().refreshTree();
  },

  chooseRoot: async () => {
    const root = await svc.pickWikiRoot();
    if (!root) return; // 用户取消
    set({ root });
    await get().refreshTree();
  },

  refreshTree: async () => {
    const root = get().root;
    if (!root) { set({ tree: [] }); return; }
    const tree = await svc.listTree(root).catch(() => []);
    set({ tree });
  },

  setDirty: (v) => set({ dirty: v }),
}));

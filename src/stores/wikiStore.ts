import { create } from 'zustand';
import * as svc from '@/services/wiki/wikiService';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { loadWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';

/**
 * wikiStore — wiki 区域的根目录与文件树（wiki 区域 · 批 1）
 *
 * 根目录持久在 settings 表（服务层负责），这里只做内存态：侧栏挂载时 loadRoot，
 * 选目录 / 新建页面后 refreshTree 重列。树是扁平数组，层级由 relPath 表达。
 */
interface WikiStore {
  root: string | null;
  /** loadRoot 已读过一次设置（root 为 null 也算读过）：启动页据此判断「有没有知识库」已经定下来 */
  rootLoaded: boolean;
  tree: WikiEntry[];
  /** 当前 wiki 页有未保存的编辑：侧栏换文件前要拿它弹一次确认（页面自身的返回按钮自查） */
  dirty: boolean;
  /** 应用自己在别处改写了某一页（追加摘录）：正开着这一页的编辑器据此重读磁盘，免得被旧正文盖回去 */
  lastExternalWrite: { rel: string; at: number } | null;
  /** 应用把一批页面挪了路径（内容总结迁成总结）：开着的标签与导航栈据此把旧 rel 换成新 rel */
  lastRelMoves: { root: string; moves: Array<{ from: string; to: string }>; at: number } | null;
  loadRoot: () => Promise<void>;
  chooseRoot: () => Promise<void>;
  refreshTree: () => Promise<void>;
  setDirty: (v: boolean) => void;
  noteExternalWrite: (rel: string) => void;
  noteRelMoves: (root: string, moves: Array<{ from: string; to: string }>) => void;
}

export const useWikiStore = create<WikiStore>((set, get) => ({
  root: null,
  rootLoaded: false,
  tree: [],
  dirty: false,
  lastExternalWrite: null,
  lastRelMoves: null,

  loadRoot: async () => {
    const root = await svc.getWikiRoot().catch(() => null);
    // 布局标记先进缓存再放出根：拼新主题路径的同步调用点从根一就绪就能问对
    if (root) await loadWikiLayoutV2(root).catch(() => false);
    set({ root, rootLoaded: true });
    if (root) await get().refreshTree();
  },

  chooseRoot: async () => {
    const root = await svc.pickWikiRoot();
    if (!root) return; // 用户取消
    await loadWikiLayoutV2(root).catch(() => false);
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

  noteExternalWrite: (rel) => set({ lastExternalWrite: { rel, at: Date.now() } }),

  noteRelMoves: (root, moves) => {
    if (moves.length > 0) set({ lastRelMoves: { root, moves, at: Date.now() } });
  },
}));

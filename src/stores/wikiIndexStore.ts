import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { buildWikiIndex, createWikiIndexPorts, emptyWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useWikiStore } from './wikiStore';

/**
 * wikiIndexStore — 全库索引的内存态（问题导向知识库 · 批 2a）
 *
 * 索引全量重建，根变化或用户从外部工具切回来时重来一次（wiki 文件常被外部 agent 直接改）。
 * 只存内存，不落库；页面通过 useWikiIndex() 消费。
 */
interface WikiIndexStore {
  index: WikiIndex;
  loading: boolean;
  warnings: string[];
  refresh: () => Promise<void>;
}

/** 并发/迟到的重建结果按序号丢弃，避免旧结果盖掉新索引 */
let buildSeq = 0;

export const useWikiIndexStore = create<WikiIndexStore>((set) => ({
  index: emptyWikiIndex(),
  loading: false,
  warnings: [],

  refresh: async () => {
    const root = useWikiStore.getState().root;
    const seq = ++buildSeq;
    if (!root) {
      set({ index: emptyWikiIndex(), warnings: [], loading: false });
      return;
    }
    set({ loading: true });
    const index = await buildWikiIndex(createWikiIndexPorts(root)).catch(() => null);
    if (seq !== buildSeq) return; // 已有更新的一次重建在跑
    if (!index) { set({ loading: false }); return; }
    set({ index, warnings: index.warnings, loading: false });
  },
}));

/**
 * 索引消费口：根变化时重建，窗口重新聚焦时也重建一次（2 秒内不重复刷，
 * 与 WikiTabShared 的 useWikiTree 同一套节流口径）。
 */
export function useWikiIndex() {
  const index = useWikiIndexStore(s => s.index);
  const loading = useWikiIndexStore(s => s.loading);
  const warnings = useWikiIndexStore(s => s.warnings);
  const refresh = useWikiIndexStore(s => s.refresh);
  const root = useWikiStore(s => s.root);
  const lastRefreshAt = useRef(0);

  useEffect(() => {
    lastRefreshAt.current = Date.now();
    void refresh();
  }, [root, refresh]);

  useEffect(() => {
    const onFocus = () => {
      const now = Date.now();
      if (now - lastRefreshAt.current < 2000) return;
      lastRefreshAt.current = now;
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  return { index, loading, warnings, refresh };
}

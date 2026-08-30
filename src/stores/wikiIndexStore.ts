import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { reconcile, type WikiAttribution } from '@/services/wiki/pageAttribution';
import { buildWikiIndex, createWikiIndexPorts, emptyWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { useWikiStore } from './wikiStore';

/**
 * wikiIndexStore — 全库索引的内存态（问题导向知识库 · 批 2a）
 *
 * 索引全量重建，根变化或用户从外部工具切回来时重来一次（wiki 文件常被外部 agent 直接改）。
 * 只存内存，不落库；页面通过 useWikiIndex() 消费。
 *
 * 重建这一趟顺手把编辑者归属对账了（批 2d）：正文本来就要全读一遍，对账只是多比一次指纹。
 * 对账落库，所以不挡在索引展示前面——索引先上屏，归属算完再补上头像。
 */
interface WikiIndexStore {
  index: WikiIndex;
  loading: boolean;
  warnings: string[];
  /** rel → 被谁编辑过；对账完成前是空的（页面上就是不出头像） */
  attribution: WikiAttribution;
  refresh: () => Promise<void>;
}

/** 并发/迟到的重建结果按序号丢弃，避免旧结果盖掉新索引 */
let buildSeq = 0;

export const useWikiIndexStore = create<WikiIndexStore>((set) => ({
  index: emptyWikiIndex(),
  loading: false,
  warnings: [],
  attribution: new Map(),

  refresh: async () => {
    const root = useWikiStore.getState().root;
    const seq = ++buildSeq;
    if (!root) {
      set({ index: emptyWikiIndex(), warnings: [], attribution: new Map(), loading: false });
      return;
    }
    set({ loading: true });
    // 建索引读到的正文顺手留一份给归属对账，不为此再读一遍盘
    const ports = createWikiIndexPorts(root);
    const texts = new Map<string, string>();
    const index = await buildWikiIndex({
      listTree: ports.listTree,
      readFile: async rel => {
        const text = await ports.readFile(rel);
        texts.set(rel, text);
        return text;
      },
    }).catch(() => null);
    if (seq !== buildSeq) return; // 已有更新的一次重建在跑
    if (!index) { set({ loading: false }); return; }
    set({ index, warnings: index.warnings, loading: false });

    // 归属对账落库，不挡索引上屏；迟到的结果同样按序号丢弃
    const pages = [...texts].map(([rel, content]) => ({ rel, content }));
    void reconcile(root, pages)
      .then(attribution => { if (seq === buildSeq) set({ attribution }); })
      .catch(() => { /* 归属只是锦上添花，对账失败就维持现状 */ });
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
  const attribution = useWikiIndexStore(s => s.attribution);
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

  return { index, loading, warnings, attribution, refresh };
}

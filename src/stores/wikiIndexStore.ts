import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { reconcile, type WikiAttribution } from '@/services/wiki/pageAttribution';
import {
  collectReviewStates,
  isReviewable,
  loadReviewRows,
  type PageReviewState,
} from '@/services/wiki/reviewEngine';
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
 * 审查三态（批 4b）吃同一份正文：读一次审查行就能把整库的三态算出来，与对账并行，同样不挡索引。
 */
interface WikiIndexStore {
  index: WikiIndex;
  loading: boolean;
  warnings: string[];
  /** rel → 被谁编辑过；对账完成前是空的（页面上就是不出头像） */
  attribution: WikiAttribution;
  /** rel → 审查三态；只含 question/concept/entity 三类，算完之前是空的 */
  reviewStates: Map<string, PageReviewState>;
  refresh: () => Promise<void>;
  /** 攒一会儿再重建：自动保存那种连发的触发点走这条，免得每敲几个字就全量扫一遍盘 */
  refreshSoon: () => void;
  /** 单页局部更新：保留/撤销/我看过了 之后徽标要马上跟着变，不必等下一次全量重建 */
  setReviewState: (rel: string, state: PageReviewState) => void;
}

/** 并发/迟到的重建结果按序号丢弃，避免旧结果盖掉新索引 */
let buildSeq = 0;

/** refreshSoon 的合并窗口：停笔落盘后再等这么久，期间又存了就从头计时 */
const REFRESH_SOON_DELAY = 1500;
let soonTimer: ReturnType<typeof setTimeout> | null = null;

export const useWikiIndexStore = create<WikiIndexStore>((set, get) => ({
  index: emptyWikiIndex(),
  loading: false,
  warnings: [],
  attribution: new Map(),
  reviewStates: new Map(),

  refreshSoon: () => {
    if (soonTimer) clearTimeout(soonTimer);
    soonTimer = setTimeout(() => {
      soonTimer = null;
      // 正在重建的那一趟读的是改动落盘前的盘面，等它跑完再排一轮，别跟它抢
      if (get().loading) { get().refreshSoon(); return; }
      void get().refresh();
    }, REFRESH_SOON_DELAY);
  },

  setReviewState: (rel, state) => set(s => {
    const next = new Map(s.reviewStates);
    next.set(rel, state);
    return { reviewStates: next };
  }),

  refresh: async () => {
    const root = useWikiStore.getState().root;
    const seq = ++buildSeq;
    if (!root) {
      set({
        index: emptyWikiIndex(),
        warnings: [],
        attribution: new Map(),
        reviewStates: new Map(),
        loading: false,
      });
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

    // 审查三态：只对参与审查的三类页面算（来源页与索引外的页不进审查）
    const reviewPages = [...texts]
      .map(([rel, content]) => ({ rel, type: index.byRel.get(rel)?.type, content }))
      .filter((p): p is { rel: string; type: NonNullable<typeof p.type>; content: string } =>
        p.type !== undefined && isReviewable(p.type));
    void loadReviewRows(root)
      .then(rows => { if (seq === buildSeq) set({ reviewStates: collectReviewStates(reviewPages, rows) }); })
      .catch(() => { /* 读不到审查行就整块静默，不出徽标 */ });
  },
}));

/**
 * 索引消费口：根变化时重建，窗口重新聚焦时也重建一次（2 秒内不重复刷，
 * 与 WikiTabShared 的 useWikiTree 同一套节流口径）。
 * 页面自己写盘的改动不必等失焦：落盘后调 refreshSoon()，攒一下再重建。
 */
export function useWikiIndex() {
  const index = useWikiIndexStore(s => s.index);
  const loading = useWikiIndexStore(s => s.loading);
  const warnings = useWikiIndexStore(s => s.warnings);
  const attribution = useWikiIndexStore(s => s.attribution);
  const reviewStates = useWikiIndexStore(s => s.reviewStates);
  const refresh = useWikiIndexStore(s => s.refresh);
  const refreshSoon = useWikiIndexStore(s => s.refreshSoon);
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

  return { index, loading, warnings, attribution, reviewStates, refresh, refreshSoon };
}

/**
 * assetReviewStore.ts — 「我的资产」面板的内存层（画布资产 V2.2 · 批 6，面板合并后扩为面板状态）
 *
 * AI 生成的资产一律由用户过目：preview_canvas_asset_draft 把草稿置成 needs_user_review
 * 之后（三类资产同此一道闸门），就只剩「等用户在面板上裁定」这一步。这份 store 是
 * 那道闸门的 UI 状态：待审清单 + 面板开关 + 当前 tab。
 *
 * 面板由谁唤起：送审那一刻（services/presentation/assetDrafts）直接 openForReview()，
 * 用户此刻没开着画布视图也不丢——open 留在内存里，画布挂载时入口读到就把面板浮出来。
 * 面板合并之后 open 的语义是「打开我的资产面板」，openForReview 多一步：切到审核 tab。
 * 库是全局的，不分 scope，所以没有 loadedScopeKey 那套防串场（同 componentLibraryStore）。
 */
import { create } from 'zustand';
import { listDraftsForReview, type AssetReviewDraft } from '@/services/presentation/assetDrafts';

/** 面板的四个 tab：三类资产各一个，末位是审核队列 */
export type AssetPanelTab = 'style_preset' | 'component' | 'template' | 'review';

interface AssetReviewStore {
  drafts: AssetReviewDraft[];
  /** 面板是否开着；送审会把它掀开 */
  open: boolean;
  /** 当前 tab；重开面板停在上次那一页 */
  tab: AssetPanelTab;
  setOpen: (open: boolean) => void;
  setTab: (tab: AssetPanelTab) => void;
  /** 重读待审清单（入口挂载、裁定之后各一次） */
  refresh: () => Promise<void>;
  /** 送审：拉起面板、切到审核 tab 并刷新清单 */
  openForReview: () => Promise<void>;
}

export const useAssetReviewStore = create<AssetReviewStore>(set => ({
  drafts: [],
  open: false,
  tab: 'style_preset',

  setOpen: (open) => { set({ open }); },

  setTab: (tab) => { set({ tab }); },

  refresh: async () => {
    const drafts = await listDraftsForReview().catch(() => [] as AssetReviewDraft[]);
    set({ drafts });
  },

  openForReview: async () => {
    const drafts = await listDraftsForReview().catch(() => [] as AssetReviewDraft[]);
    set({ drafts, open: true, tab: 'review' });
  },
}));

/**
 * assetReviewStore.ts — 待审代码资产的内存层（画布资产 V2.2 · 批 6）
 *
 * 代码资产（模板 / 组件）要在用户机器上真执行，AI 说了不算：preview_canvas_asset_draft
 * 把草稿置成 needs_user_review 之后，就只剩「等用户在面板上裁定」这一步。这份 store 是
 * 那道闸门的 UI 状态：待审清单 + 面板开关。
 *
 * 面板由谁唤起：送审那一刻（services/presentation/assetDrafts）直接 openForReview()，
 * 用户此刻没开着画布视图也不丢——open 留在内存里，画布挂载时入口读到就把面板浮出来。
 * 库是全局的，不分 scope，所以没有 loadedScopeKey 那套防串场（同 componentLibraryStore）。
 */
import { create } from 'zustand';
import { listDraftsForReview, type AssetReviewDraft } from '@/services/presentation/assetDrafts';

interface AssetReviewStore {
  drafts: AssetReviewDraft[];
  /** 面板是否开着；送审会把它掀开 */
  open: boolean;
  setOpen: (open: boolean) => void;
  /** 重读待审清单（入口挂载、裁定之后各一次） */
  refresh: () => Promise<void>;
  /** 送审：拉起面板并刷新清单 */
  openForReview: () => Promise<void>;
}

export const useAssetReviewStore = create<AssetReviewStore>(set => ({
  drafts: [],
  open: false,

  setOpen: (open) => { set({ open }); },

  refresh: async () => {
    const drafts = await listDraftsForReview().catch(() => [] as AssetReviewDraft[]);
    set({ drafts });
  },

  openForReview: async () => {
    const drafts = await listDraftsForReview().catch(() => [] as AssetReviewDraft[]);
    set({ drafts, open: true });
  },
}));

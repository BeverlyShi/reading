/**
 * panelWidthStore.ts — 可调面板宽度（全局持久化）
 *
 * 覆盖：左栏 AI 对话面板（leftWidth）、右侧画布/知识图谱面板（rightWidth，右侧共用一个宽度）。
 * 拖拽过程中只改内存（set），松手时再 persist 落库，避免每次 mousemove 都写 SQLite。
 */

import { create } from 'zustand';
import { getPanelWidthByKey, savePanelWidthByKey } from '@/services/bookService';

const LEFT_KEY = 'chat_panel_width';
const RIGHT_KEY = 'right_panel_width';

export const PANEL_MIN = 280;
export const PANEL_MAX = 560;
export const PANEL_DEFAULT = 320;
/** 同时限制不超过窗口宽度的比例，防止把阅读区挤没 */
export const PANEL_MAX_RATIO = 0.45;

/** 把宽度夹到 [MIN, min(MAX, 窗口*比例)] 区间 */
export function clampPanelWidth(w: number): number {
  const cap = Math.min(PANEL_MAX, Math.round(window.innerWidth * PANEL_MAX_RATIO));
  return Math.max(PANEL_MIN, Math.min(cap, Math.round(w)));
}

interface PanelWidthStore {
  leftWidth: number;
  rightWidth: number;
  loaded: boolean;
  load: () => Promise<void>;
  setLeftWidth: (w: number) => void;   // 内存，用于拖拽实时更新
  setRightWidth: (w: number) => void;
  persist: () => Promise<void>;        // 落库（松手时调用）
}

export const usePanelWidthStore = create<PanelWidthStore>((set, get) => ({
  leftWidth: PANEL_DEFAULT,
  rightWidth: PANEL_DEFAULT,
  loaded: false,

  load: async () => {
    const [l, r] = await Promise.all([
      getPanelWidthByKey(LEFT_KEY, PANEL_DEFAULT),
      getPanelWidthByKey(RIGHT_KEY, PANEL_DEFAULT),
    ]);
    set({ leftWidth: l, rightWidth: r, loaded: true });
  },

  setLeftWidth: (w) => set({ leftWidth: w }),
  setRightWidth: (w) => set({ rightWidth: w }),

  persist: async () => {
    const { leftWidth, rightWidth } = get();
    await Promise.all([
      savePanelWidthByKey(LEFT_KEY, leftWidth),
      savePanelWidthByKey(RIGHT_KEY, rightWidth),
    ]);
  },
}));

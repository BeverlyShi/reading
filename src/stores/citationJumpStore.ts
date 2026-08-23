/**
 * citationJumpStore.ts — AI 引用「进原书这一处」的跳转信号（BEV-244）
 *
 * 对话面板点引用 → 这里落一条待跳转的 Citation；嵌入阅读面板（ReaderPage）ready 后消费并清空。
 * 属于对话问答链路，与画布无关，故单独成 store（原先寄在 canvasStore 里）。
 */
import { create } from 'zustand';
import type { Citation } from '@/services/aiChatService';

interface CitationJumpStore {
  /** 待嵌入阅读面板执行的引用跳转。null = 无待办 */
  pendingCitationJump: Citation | null;
  requestCitationJump: (citation: Citation) => void;
  consumeCitationJump: () => void;
}

export const useCitationJumpStore = create<CitationJumpStore>((set) => ({
  pendingCitationJump: null,
  requestCitationJump: (citation) => set({ pendingCitationJump: citation }),
  consumeCitationJump: () => set({ pendingCitationJump: null }),
}));

/** canvasStore/signals.ts — 纯 UI 信号动作（set/get 一行流：聚焦/滚动/追问/引用跳转/去重计数/落位标记）。 */
import type { CanvasSlice, CanvasStore } from './types';

type SignalsSlice = Pick<CanvasStore,
  | 'consumeFocus' | 'requestFocusCluster' | 'clearRecentCluster'
  | 'requestScrollToMessage' | 'consumeScrollToMessage'
  | 'requestFollowup' | 'consumeFollowup'
  | 'requestAgentMessage' | 'consumeAgentMessage'
  | 'requestCitationJump' | 'consumeCitationJump'
  | 'beginDedup' | 'endDedup' | 'markPlacing' | 'unmarkPlacing'
  | 'showCanvasNotice' | 'dismissCanvasNotice'>;

export const createSignalsSlice: CanvasSlice<SignalsSlice> = (set) => ({
  consumeFocus: () => set({ pendingFocusClusterId: null }),
  requestFocusCluster: (clusterId) => set({ pendingFocusClusterId: clusterId }),

  clearRecentCluster: () => set({ recentClusterId: null }),

  requestScrollToMessage: (messageId) => set({ pendingScrollMessageId: messageId }),
  consumeScrollToMessage: () => set({ pendingScrollMessageId: null }),

  requestFollowup: (nodeId, label) => set({ pendingFollowup: { nodeId, label } }),
  consumeFollowup: () => set({ pendingFollowup: null }),

  requestAgentMessage: (text) => set({ pendingAgentMessage: { text } }),
  consumeAgentMessage: () => set({ pendingAgentMessage: null }),

  requestCitationJump: (citation) => set({ pendingCitationJump: citation }),
  consumeCitationJump: () => set({ pendingCitationJump: null }),
  beginDedup: () => set(s => ({ dedupRunning: s.dedupRunning + 1 })),
  endDedup: () => set(s => ({ dedupRunning: Math.max(0, s.dedupRunning - 1) })),

  markPlacing: (clusterId) => set(s => {
    if (s.pendingPlacementIds.has(clusterId)) return {};
    const next = new Set(s.pendingPlacementIds); next.add(clusterId);
    return { pendingPlacementIds: next };
  }),
  unmarkPlacing: (clusterId) => set(s => {
    if (!s.pendingPlacementIds.has(clusterId)) return {};
    const next = new Set(s.pendingPlacementIds); next.delete(clusterId);
    return { pendingPlacementIds: next };
  }),

  showCanvasNotice: (text, opts) => {
    const id = crypto.randomUUID();
    set({ canvasNotice: { id, text, tone: opts?.tone, action: opts?.action } });
    const duration = opts?.duration ?? 3000;
    if (duration > 0) {
      setTimeout(() => set(s => (s.canvasNotice?.id === id ? { canvasNotice: null } : {})), duration);
    }
  },
  dismissCanvasNotice: () => set({ canvasNotice: null }),
});

/**
 * canvasStore/changeMarks.ts — Agent 变更标记与运行信号（大纲 2.0 · 阶段 4）
 *
 * 画布绿标与大纲侧栏的小绿点吃**同一份**数据（services/canvas/changeMarks 查 ChangeSet 两表），
 * 所以两处永远一致，不存在「画布标了大纲没标」。
 *
 * 运行信号：新链路跑提炼任务期间画布顶部出一条「Agent 正在整理大纲…」。旧的
 * dedupRunning / pendingPlacementIds / recentClusterId 三个 store 位一律**不碰**——它们属于
 * 旧提炼链路（阶段 5 随链路一起删），新链路自带信号，不去借旧的壳。
 */
import { acknowledgeClusterMark, loadOutlineChangeMarks } from '@/services/canvas/changeMarks';
import { undoChangeSet } from '@/services/canvasService';
import type { CanvasSlice, CanvasStore } from './types';

type ChangeMarksSlice = Pick<CanvasStore,
  | 'refreshChangeMarks' | 'acknowledgeChangeMark' | 'undoLatestOutlineChange'
  | 'beginOutlineAgentRun' | 'endOutlineAgentRun'>;

/** 当前镜头对应的研究主题 id（book 镜头没有大纲，也就没有变更标记）。 */
function topicOf(store: CanvasStore): string | null {
  return store.scope?.kind === 'project' ? store.scope.id : null;
}

export const createChangeMarksSlice: CanvasSlice<ChangeMarksSlice> = (set, get) => ({
  refreshChangeMarks: async () => {
    const topicId = topicOf(get());
    if (!topicId) {
      set({ changeMarkClusterIds: new Set<string>(), latestOutlineChange: null });
      return;
    }
    try {
      const marks = await loadOutlineChangeMarks(topicId);
      // 查询期间用户切走了镜头：迟到的结果不许盖到别的主题上
      if (topicOf(get()) !== topicId) return;
      set({
        changeMarkClusterIds: new Set(marks.clusterIds),
        latestOutlineChange: marks.latest,
      });
    } catch (e) {
      console.warn('[outline] 读取变更标记失败:', e);
    }
  },

  acknowledgeChangeMark: (clusterId) => {
    const state = get();
    if (!state.changeMarkClusterIds.has(clusterId)) return;
    const topicId = topicOf(state);
    if (topicId) acknowledgeClusterMark(topicId, clusterId);
    const next = new Set(state.changeMarkClusterIds);
    next.delete(clusterId);
    set({ changeMarkClusterIds: next });
  },

  undoLatestOutlineChange: async () => {
    const latest = get().latestOutlineChange;
    if (!latest) return;
    // 与结果卡同一条确定性命令（不调模型）；撤销后重读镜头，标记随 loadScope 一并刷新
    await undoChangeSet(latest.changeSetId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope);
    else await get().refreshChangeMarks();
  },

  beginOutlineAgentRun: () => set(s => ({ outlineAgentRunning: s.outlineAgentRunning + 1 })),
  endOutlineAgentRun: () => set(s => ({ outlineAgentRunning: Math.max(0, s.outlineAgentRunning - 1) })),
});

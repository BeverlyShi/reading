/** canvasStore/merge.ts — 软合并建议：拆出/设主/应用/忽略/撤销静默合并（落库 + 重读对齐）。 */
import * as svc from '@/services/canvasService';
import type { CanvasSlice, CanvasStore } from './types';

type MergeSlice = Pick<CanvasStore,
  | 'unmergeMember' | 'setMergePrimary' | 'applyMergeSuggestion' | 'dismissSuggestion' | 'undoAutoMerge'>;

export const createMergeSlice: CanvasSlice<MergeSlice> = (_set, get) => ({
  unmergeMember: async (nodeId) => {
    await svc.unmergeNode(nodeId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：组重算（剩 ≤1 自动解散）+ ×N / 融合刷新
  },

  setMergePrimary: async (nodeId) => {
    await svc.setMergePrimary(nodeId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：主切换后标题/摘要/位置改取新主
  },

  applyMergeSuggestion: async (suggestionId) => {
    await svc.applyMergeSuggestion(suggestionId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：合并落地 + 建议出列
  },

  dismissSuggestion: async (suggestionId) => {
    await svc.dismissSuggestion(suggestionId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：建议出列
  },

  undoAutoMerge: async (suggestionId) => {
    await svc.undoAutoMerge(suggestionId);
    const scope = get().scope;
    if (scope) await get().loadScope(scope); // 重读对齐：拆开 + 建议出列
  },

});

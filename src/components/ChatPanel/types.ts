import type { ClusterSnapshot } from '@/services/canvas/clusterSnapshot';

/** S5 BEV-132：追问锚点（来自画布节点「深入追问」）；带节点 id + 展示 label */
export type Anchor = { nodeId: string; label: string };

export interface ExtractUndo {
  messageId: string;
  newClusterId: string;
  replaced: ClusterSnapshot | null;
  // BEV-262 same_as：候选被并入了 target（候选簇已删）→ 存 target/候选并前快照，撤销时整体还原
  merge?: { targetClusterId: string; targetBefore: ClusterSnapshot; candidateBefore: ClusterSnapshot } | null;
  // BEV-277 independent：候选独立成新岛 → 记新岛 id，撤销删候选后一并清掉空岛
  createdIslandId?: string | null;
}

// 多卡总结的「撤销此次」令牌（单槽，与 ExtractUndo 互斥——任何新落地清掉对方）。
// 撤销语义 = 回到总结前：新簇净删、被并入的 target 复原并前快照（候选不复活）。
// 与单条撤销同哲学：不精确复原岛面貌（regroup 已重建过岛），只清理因撤销变空的非保留岛。
export interface SummarizeUndo {
  /** 本次新建且存活的簇 id（被 same_as 并入的已从中移除；含被 child_of reparent 的） */
  newClusterIds: string[];
  /** same_as 并入记录；同一 targetClusterId 只保留最早一次的快照 */
  merges: { targetClusterId: string; targetBefore: ClusterSnapshot }[];
  /** 本次标记「已提炼」的 AI 消息 id，撤销时回退 extractedIds */
  messageIds: string[];
}

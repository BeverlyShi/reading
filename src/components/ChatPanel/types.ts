import type { CanvasCluster, CanvasNode, CanvasEdge } from '@/services/canvasService';

/** S5 BEV-132：追问锚点（来自画布节点「深入追问」）；带节点 id + 展示 label */
export type Anchor = { nodeId: string; label: string };

// BEV-174：提炼即落地——取消对话内「试衣间草图」，提炼结果直接进画布。
// 一次「撤销此次」所需的内存快照（单槽，仅记最近一次提炼）：
// replaced 非空 = 这次提炼覆盖了同源消息的旧簇，撤销时把旧簇连节点带边复原；为空则撤销即净删新簇。
// 注意：快照只带 cluster.islandId 链，不带岛对象——原岛若已被「空岛回收」删掉，还原簇按未分组
// 渲染（useIslandLayout 对悬空 island_id 安全降级），撤销时复建原岛属后续增强、不在本层。
export type ClusterSnapshot = { cluster: CanvasCluster; nodes: CanvasNode[]; edges: CanvasEdge[] };

export interface ExtractUndo {
  messageId: string;
  newClusterId: string;
  replaced: ClusterSnapshot | null;
  // BEV-262 same_as：候选被并入了 target（候选簇已删）→ 存 target/候选并前快照，撤销时整体还原
  merge?: { targetClusterId: string; targetBefore: ClusterSnapshot; candidateBefore: ClusterSnapshot } | null;
  // BEV-277 independent：候选独立成新岛 → 记新岛 id，撤销删候选后一并清掉空岛
  createdIslandId?: string | null;
}

/**
 * ConversationCanvas 模块级常量与纯工具 —— 从 index.tsx 抽出（结构重构，零行为改动）。
 * React Flow 节点类型表、边类型表、合成岛 id、连线翻边判定。
 */
import type { NodeTypes, EdgeTypes } from '@xyflow/react';
import { CanvasNodeComp } from './CanvasNode';
import { ClusterGroupNodeComp } from './ClusterGroupNode';
import { ConclusionCardNodeComp } from './ConclusionCardNode';
import { ClusterTitleNodeComp } from './HierarchyNodes';
import { IslandRegionNodeComp } from './IslandRegionNode';
import { TreeStationNode } from './TreeStationNode';
import { EmptyClusterNodeComp } from './EmptyClusterNode';
import { ArticleNodeComp } from './ArticleNode';
import { ArticleScopeFrameNodeComp } from './ArticleScopeFrameNode';
import { WritingCardNodeComp } from './WritingCardNode';
import { SpineElbowEdge } from './SpineElbowEdge';
import type { HandleSide } from './canvasLayout';

export const NODE_TYPES: NodeTypes = {
  clusterGroup: ClusterGroupNodeComp as NodeTypes[string],
  canvasNode: CanvasNodeComp as NodeTypes[string],
  conclusionCard: ConclusionCardNodeComp as NodeTypes[string],
  // BEV-260 簇标题 pill（钻入聚焦的直接子簇入口）
  clusterTitleNode: ClusterTitleNodeComp as NodeTypes[string],
  // BEV-274 群岛软轮廓区
  islandRegion: IslandRegionNodeComp as NodeTypes[string],
  // BEV-305 树形干支脉络站点
  treeStation: TreeStationNode as NodeTypes[string],
  // BEV-333 空簇底板（右键新建簇：草稿命名态 + 0 成员空态）
  emptyCluster: EmptyClusterNodeComp as NodeTypes[string],
  // 生成文章：产出物的范围框 + 产出物节点
  articleScopeFrame: ArticleScopeFrameNodeComp as NodeTypes[string],
  articleNode: ArticleNodeComp as NodeTypes[string],
  // 画布交互重构 批1：写作卡片（文档流卡，与岛/簇共存的新一等公民）
  writingCard: WritingCardNodeComp as NodeTypes[string],
};

export const EDGE_TYPES: EdgeTypes = {
  // BEV-305 树形支线：电梯井 elbow 曲线（垂直干道 → 水平拐入）
  spineElbow: SpineElbowEdge as EdgeTypes[string],
};

/** 合成「未分组」岛的 id（容纳尚未分到任何岛的顶层主题簇，保证 islandMode 下不丢簇） */
export const UNASSIGNED_ISLAND = '__unassigned__';

// BEV-213：连线翻边判定。facingSide / HandleSide 提到 canvasLayout 共享（画布与提炼共用）。
const OPPOSITE: Record<HandleSide, HandleSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
// 翻边判定（BEV-213）：仅当锚点贴在「正背面」（线必穿卡）才翻到朝向边；
// 垂直相邻的边保留用户选择；老边/未锚定（null）不干预（RF 默认就近已不穿卡）。
export function reanchor(stored: string | null, facing: HandleSide): string | null {
  if (!stored) return stored;
  return stored === OPPOSITE[facing] ? facing : stored;
}

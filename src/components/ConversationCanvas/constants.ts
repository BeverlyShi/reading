/**
 * ConversationCanvas 模块级常量 —— React Flow 节点 / 边类型表。
 */
import type { EdgeTypes, NodeTypes } from '@xyflow/react';
import { WritingCardNodeComp } from './WritingCardNode';
import { LayoutRegionNodeComp } from './LayoutRegionNode';
import { RefEdge } from './RefEdge';

export const NODE_TYPES: NodeTypes = {
  // 写作卡片：画布上的一等公民（文档流卡），自由摆放或落在模板区域的槽位里
  writingCard: WritingCardNodeComp as NodeTypes[string],
  // 模板区域：槽内卡片的父节点（parentId），本体只有标题条 / 皮肤 / 槽位框
  layoutRegion: LayoutRegionNodeComp as NodeTypes[string],
};

export const EDGE_TYPES: EdgeTypes = {
  // 引用连线：唯一一种边，从卡片正文里的 cardRef mark 派生，只读不可拖
  refEdge: RefEdge as EdgeTypes[string],
};

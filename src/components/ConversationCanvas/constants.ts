/**
 * ConversationCanvas 模块级常量 —— React Flow 节点类型表。
 */
import type { NodeTypes } from '@xyflow/react';
import { WritingCardNodeComp } from './WritingCardNode';

export const NODE_TYPES: NodeTypes = {
  // 写作卡片：画布上唯一的节点类型（文档流卡）
  writingCard: WritingCardNodeComp as NodeTypes[string],
};

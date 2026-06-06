/**
 * CanvasNode.tsx — 画布上的只读簇内节点（C2-S1 BEV-122）
 *
 * 复用 C1 CanvasClusterPreview 中 PreviewNode 的视觉风格，但本期为只读：
 * 无 inline 编辑、无删除按钮。固定宽度（w-28）以便 computeClusterBox 用常量
 * 估值算包围盒、且为 S2 拖拽后的 bbox 重算铺路。
 */

import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';

export interface CanvasNodeData {
  label: string;
  [key: string]: unknown;
}
export type CanvasRFNode = Node<CanvasNodeData, 'canvasNode'>;

// 手柄：默认淡色小点，hover 到节点时放大 + 高亮为主色，便于抓取拖线建边（C3）
const HANDLE_CLS =
  '!w-2 !h-2 !bg-muted-foreground/30 !border !border-background transition-all ' +
  'group-hover:!w-3 group-hover:!h-3 group-hover:!bg-primary hover:!w-3.5 hover:!h-3.5 hover:!bg-primary';

export function CanvasNodeComp({ data }: NodeProps<CanvasRFNode>) {
  return (
    <div className="group relative w-28 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground shadow-sm">
      <Handle type="target" position={Position.Top} className={HANDLE_CLS} />
      <span className="block truncate" title={data.label}>{data.label}</span>
      <Handle type="source" position={Position.Bottom} className={HANDLE_CLS} />
    </div>
  );
}

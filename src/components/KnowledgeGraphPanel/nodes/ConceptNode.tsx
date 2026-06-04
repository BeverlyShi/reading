import { Handle, Position } from '@xyflow/react';
import type { Node, NodeProps } from '@xyflow/react';
import type { KGNodeData } from '@/services/kgRender/rfAdapter';
import { NODE_COLORS } from '@/services/kgRender/rfAdapter';

export function ConceptNode({ data, selected }: NodeProps<Node<KGNodeData>>) {
  const colors = NODE_COLORS.concept;
  return (
    <div
      style={{
        background: colors.bg,
        border: `${selected ? 2 : 1.5}px solid ${colors.border}`,
        color: colors.text,
        borderRadius: 20,
        padding: '4px 14px',
        fontSize: 12,
        fontWeight: 500,
        minWidth: 80,
        maxWidth: 240,
        textAlign: 'center',
        boxShadow: selected ? `0 0 0 2px ${colors.border}40` : undefined,
      }}
    >
      <Handle type="target" position={Position.Top} style={{ opacity: 0 }} />
      <span style={{ wordBreak: 'keep-all', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block' }}>
        {data.label}
      </span>
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0 }} />
    </div>
  );
}

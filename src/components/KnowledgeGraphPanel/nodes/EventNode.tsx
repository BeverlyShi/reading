import { Handle, Position } from '@xyflow/react';
import type { Node, NodeProps } from '@xyflow/react';
import type { KGNodeData } from '@/services/kgRender/rfAdapter';
import { NODE_COLORS } from '@/services/kgRender/rfAdapter';

// 六边形通过 clip-path 实现
const HEX_CLIP = 'polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)';

export function EventNode({ data, selected }: NodeProps<Node<KGNodeData>>) {
  const colors = NODE_COLORS.event;
  return (
    <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
      <Handle type="target" position={Position.Top} style={{ opacity: 0 }} />
      {/* 选中时外层光晕 */}
      {selected && (
        <div
          style={{
            position: 'absolute',
            inset: -3,
            background: `${colors.border}30`,
            clipPath: HEX_CLIP,
          }}
        />
      )}
      <div
        style={{
          background: colors.bg,
          border: `${selected ? 2 : 1.5}px solid ${colors.border}`,
          color: colors.text,
          clipPath: HEX_CLIP,
          padding: '8px 20px',
          fontSize: 12,
          fontWeight: 500,
          minWidth: 80,
          maxWidth: 200,
          textAlign: 'center',
        }}
      >
        <span style={{ wordBreak: 'keep-all', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', display: 'block' }}>
          {data.label}
        </span>
      </div>
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0 }} />
    </div>
  );
}

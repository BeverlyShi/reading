import { Handle, Position } from '@xyflow/react';
import type { Node, NodeProps } from '@xyflow/react';
import type { KGNodeData } from '@/services/kgRender/rfAdapter';
import { NODE_COLORS } from '@/services/kgRender/rfAdapter';

export function ClaimNode({ data, selected }: NodeProps<Node<KGNodeData>>) {
  const colors = NODE_COLORS.claim;
  const strength = Math.max(0, Math.min(1, data.argumentStrength ?? 0));
  const borderWidth = 1 + Math.round(strength * 4);          // 1px - 5px
  const borderOpacity = 0.4 + strength * 0.6;                // 0.4 - 1.0

  // 将十六进制颜色转为 rgba（边框透明度随 strength 变化）
  const borderColor = `color-mix(in srgb, ${colors.border} ${Math.round(borderOpacity * 100)}%, transparent)`;

  return (
    <div
      style={{
        background: colors.bg,
        border: `${selected ? borderWidth + 1 : borderWidth}px solid ${borderColor}`,
        color: colors.text,
        borderRadius: 12,
        padding: '5px 14px',
        fontSize: 12,
        fontWeight: 600,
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

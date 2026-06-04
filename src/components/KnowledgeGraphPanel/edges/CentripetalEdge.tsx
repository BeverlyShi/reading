import { BaseEdge, EdgeLabelRenderer, getStraightPath, type Edge, type EdgeProps } from '@xyflow/react';
import type { KGEdgeData } from '@/services/kgRender/rfAdapter';
import { EDGE_STYLES } from '@/services/kgRender/rfAdapter';

export function CentripetalEdge({
  id, sourceX, sourceY, targetX, targetY, data, style,
}: EdgeProps<Edge<KGEdgeData>>) {
  const [edgePath, labelX, labelY] = getStraightPath({ sourceX, sourceY, targetX, targetY });
  const relType = data?.relType ?? '属于';
  const edgeStyle = EDGE_STYLES[relType] ?? EDGE_STYLES['属于'];

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: edgeStyle.stroke,
          strokeWidth: 1.5,
          strokeDasharray: edgeStyle.strokeDasharray,
          ...style,
        }}
      />
      {/* 关系标签（鼠标悬停时显示，通过 CSS hover 实现）*/}
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            fontSize: 10,
            color: edgeStyle.stroke,
            background: 'white',
            padding: '1px 4px',
            borderRadius: 3,
            pointerEvents: 'none',
            opacity: 0,
          }}
          className="kg-edge-label"
        >
          {relType}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

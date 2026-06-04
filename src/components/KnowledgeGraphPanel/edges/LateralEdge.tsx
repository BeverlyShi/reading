import { BaseEdge, getStraightPath, type Edge, type EdgeProps } from '@xyflow/react';
import type { KGEdgeData } from '@/services/kgRender/rfAdapter';
import { EDGE_STYLES } from '@/services/kgRender/rfAdapter';

// 横向关系（导致/对立）默认隐藏，hover 时通过父组件 style.opacity 浮现
export function LateralEdge({
  id, sourceX, sourceY, targetX, targetY, data, style,
}: EdgeProps<Edge<KGEdgeData>>) {
  const [edgePath] = getStraightPath({ sourceX, sourceY, targetX, targetY });
  const relType = data?.relType ?? '导致';
  const edgeStyle = EDGE_STYLES[relType] ?? EDGE_STYLES['导致'];

  return (
    <BaseEdge
      id={id}
      path={edgePath}
      style={{
        stroke: edgeStyle.stroke,
        strokeWidth: 1.5,
        strokeDasharray: edgeStyle.strokeDasharray,
        ...style, // opacity 和 transition 由 rfAdapter.toRFEdges 注入
      }}
    />
  );
}

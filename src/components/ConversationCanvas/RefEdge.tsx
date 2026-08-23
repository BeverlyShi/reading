/**
 * RefEdge.tsx — 引用连线（卡片引用与关联卡 · 批 3）
 *
 * 画布上唯一的一种边：A 卡正文里引用了 B 卡、两张卡又都摊在画布上时，从 A 画一根细线到 B。
 * 边是从 doc_json 里的 mark 现算出来的（见 services/canvas/cardRefs.ts），没有边表、不接
 * RF 的连线交互——用户拖不出边，也删不掉边，删的只能是引用文字本身。
 *
 * 端点走 floating edge：不吃卡片上那两个隐藏 handle 的位置，而是按两张卡此刻的矩形现算
 * （`computeRefAnchors`）。隐藏 handle 只是为了满足 RF「没有 handle 就不渲染边」的前置条件。
 */
import { BaseEdge, Position, getBezierPath, useInternalNode, type EdgeProps } from '@xyflow/react';
import { computeRefAnchors, type RefAnchorSide, type RefRect } from '@/services/canvas/refEdgeGeometry';
import { WRITING_CARD_HEIGHT, WRITING_CARD_WIDTH } from './WritingCardNode';

const SIDE_TO_POSITION: Record<RefAnchorSide, Position> = {
  left: Position.Left,
  right: Position.Right,
  top: Position.Top,
  bottom: Position.Bottom,
};

/** 末端那颗小圆点的半径：比箭头轻，指向仍读得出来 */
const END_DOT_R = 3;

const EDGE_STYLE = { stroke: 'var(--canvas-accent)', strokeWidth: 1.5, opacity: 0.55 };

type InternalNodeLike = {
  internals: { positionAbsolute: { x: number; y: number } };
  measured: { width?: number | null; height?: number | null };
};

/** 卡片此刻的绝对盒子。测量值还没回来时用固定卡尺兜底——卡片尺寸本就是定值。 */
function rectOf(node: InternalNodeLike): RefRect {
  return {
    x: node.internals.positionAbsolute.x,
    y: node.internals.positionAbsolute.y,
    width: node.measured.width ?? WRITING_CARD_WIDTH,
    height: node.measured.height ?? WRITING_CARD_HEIGHT,
  };
}

export function RefEdge({ id, source, target, style }: EdgeProps) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  // 卡片刚被收起 / 删掉的那一帧，边可能比节点晚一步消失
  if (!sourceNode || !targetNode) return null;

  const anchors = computeRefAnchors(rectOf(sourceNode), rectOf(targetNode));
  const [path] = getBezierPath({
    sourceX: anchors.sourceX,
    sourceY: anchors.sourceY,
    sourcePosition: SIDE_TO_POSITION[anchors.sourceSide],
    targetX: anchors.targetX,
    targetY: anchors.targetY,
    targetPosition: SIDE_TO_POSITION[anchors.targetSide],
  });

  return (
    <>
      <BaseEdge id={id} path={path} style={{ ...EDGE_STYLE, ...style }} />
      <circle
        cx={anchors.targetX}
        cy={anchors.targetY}
        r={END_DOT_R}
        fill="var(--canvas-accent)"
        opacity={0.55}
      />
    </>
  );
}

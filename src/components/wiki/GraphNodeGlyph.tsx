import { useId, type PointerEvent } from 'react';
import type { RelationMapNode } from '@/services/wiki/relationMapTypes';
import { TYPE_META } from './wikiVisuals';
import { GRAPH_NODE_WIDTH } from '@/services/wiki/graphNodeMetrics';

export { GRAPH_NODE_WIDTH, GRAPH_NODE_HEIGHT } from '@/services/wiki/graphNodeMetrics';

const TYPE_COLOR = {
  question: 'var(--warning)',
  source: 'var(--type-epub)',
  excerpt: 'var(--type-epub)',
  concept: 'var(--type-article)',
  entity: 'var(--type-video)',
  output: 'var(--primary)',
  book: 'var(--type-epub)',
};

/** SVG text has no text-overflow: reserve the final character for the ellipsis. */
function shortLabel(title: string): string {
  let width = 0;
  const chars = Array.from(title);
  for (let i = 0; i < chars.length; i += 1) {
    width += chars[i].codePointAt(0)! < 256 ? 7 : 12;
    if (width > GRAPH_NODE_WIDTH - 12 && i < chars.length - 1) return `${chars.slice(0, i).join('')}…`;
  }
  return title;
}

export function GraphNodeGlyph({ node, x, y, focused, previewed, cited, labelVisible = true, unconnected, dimmed, onClick, onDoubleClick, onPointerDown, onPointerEnter, onPointerLeave }: {
  node: RelationMapNode;
  x: number;
  y: number;
  focused?: boolean;
  previewed?: boolean;
  cited?: boolean;
  labelVisible?: boolean;
  unconnected?: boolean;
  dimmed?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onPointerDown?: (e: PointerEvent<SVGGElement>) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const clipId = useId();
  const color = node.available ? TYPE_COLOR[node.type] : 'var(--muted-foreground)';
  const label = node.type === 'book' ? '书' : TYPE_META[node.type].label;
  const radius = focused ? 7 : 5;
  const fill = cited === false ? 'var(--background)' : color;
  const interactive = !!(onClick || onDoubleClick);

  return (
    <g
      data-node={node.id}
      data-node-type={node.type}
      data-focused={focused || undefined}
      data-previewed={previewed || undefined}
      data-cited={cited}
      transform={`translate(${x} ${y})`}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={`${label}：${node.title}${node.available ? '' : '，原书不可用'}`}
      opacity={dimmed ? 0.25 : node.available ? 1 : 0.55}
      className={interactive ? 'cursor-pointer outline-none focus-visible:[&>rect[data-focus]]:stroke-primary' : undefined}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onPointerDown={onPointerDown}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onKeyDown={event => {
        if (interactive && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          event.stopPropagation();
          (onClick ?? onDoubleClick)?.();
        }
      }}
    >
      <title>{`${label}：${node.title}${node.summary ? `\n${node.summary}` : ''}${node.available ? '' : '\n原书已不可用'}${unconnected ? '\n尚未关联其他知识页' : ''}`}</title>
      <rect data-focus x={-48} y={-20} width={96} height={40} rx={5} fill="transparent" stroke="transparent" />
      {unconnected && <circle data-unconnected cx={0} cy={-8} r={12} fill="none" stroke="var(--muted-foreground)" strokeDasharray="3 3" />}
      {previewed && <circle data-preview-ring cx={0} cy={-8} r={11} fill="none" stroke="var(--muted-foreground)" strokeWidth={1.5} />}
      {focused && <circle data-focus-ring cx={0} cy={-8} r={11} fill="none" stroke="var(--primary)" strokeWidth={2} />}
      {node.type === 'output' ? (
        <rect data-glyph x={-radius} y={-8 - radius} width={radius * 2} height={radius * 2} rx={1.5} fill={fill} stroke={color} strokeWidth={1.5} />
      ) : node.type === 'book' ? (
        <path data-glyph d={`M 0 ${-8 - radius - 1} L ${radius + 1} -8 L 0 ${-8 + radius + 1} L ${-radius - 1} -8 Z`} fill={fill} stroke={color} strokeWidth={1.5} />
      ) : (
        <circle data-glyph cx={0} cy={-8} r={radius} fill={fill} stroke={color} strokeWidth={1.5} />
      )}
      {labelVisible && (
        <>
          <defs><clipPath id={clipId}><rect x={-48} y={3} width={96} height={17} /></clipPath></defs>
          <text x={0} y={14} textAnchor="middle" fontSize={12} fill="var(--foreground)" clipPath={`url(#${clipId})`}>
            {shortLabel(node.title)}
          </text>
        </>
      )}
    </g>
  );
}

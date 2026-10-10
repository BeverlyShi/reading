import { useId, type PointerEvent } from 'react';
import type { RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import { mapCategoryOf, type MapCategoryKey } from './wikiVisuals';
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '@/services/wiki/graphNodeMetrics';

export { GRAPH_NODE_WIDTH, GRAPH_NODE_HEIGHT } from '@/services/wiki/graphNodeMetrics';

/** 地图刻意单色，深浅表示层级；design-token-exception: 自绘图形的灰阶，不是界面色板 */
export const INK = { 900: '#262626', 700: '#525252', 500: '#737373', 400: '#A3A3A3', 300: '#D4D4D4', 100: '#F2F2F0' } as const;

/** 图形半径：选中 / 预览圈按它外扩。方块与菱形取半边长 */
const RADIUS: Record<RelationMapNodeType, number> = { book: 8, source: 6.5, output: 6.5, concept: 4.5, entity: 6.5, excerpt: 3, question: 7 };

type Paint = { fill: string; stroke?: string; width?: number };

/** design-token-exception: SVG 图形描边粗细，不是 lucide 图标 */
const PAINT: Record<RelationMapNodeType, Paint> = {
  book: { fill: INK[900] },
  source: { fill: INK[700] },
  output: { fill: INK[700] },
  concept: { fill: INK[400] },
  entity: { fill: 'var(--background)', stroke: INK[500], width: 1.5 },
  excerpt: { fill: INK[300] },
  question: { fill: INK[100], stroke: INK[500], width: 1 },
};

const MINOR_LABEL = new Set<RelationMapNodeType>(['concept', 'entity', 'excerpt']);

/** 贴在原文旁的内容总结卫星：缩成浅灰小方块，大方块留给主题总结 */
const SATELLITE_SOURCE_RADIUS = 3.5;
const SATELLITE_SOURCE_PAINT: Paint = { fill: INK[400] };
/** 卫星的命中区：比整格节点小，免得盖住原文 */
const SATELLITE_HIT = 20;

const radiusOf = (type: RelationMapNodeType, satellite?: boolean) => satellite && type === 'source' ? SATELLITE_SOURCE_RADIUS : RADIUS[type];

function paintOf(type: RelationMapNodeType, available: boolean, cited?: boolean, satellite?: boolean): Paint {
  const base: Paint = !available ? { fill: INK[300] } : satellite && type === 'source' ? SATELLITE_SOURCE_PAINT : PAINT[type];
  if (cited !== false) return base;
  return { fill: 'var(--background)', stroke: base.stroke ?? base.fill, width: base.width ?? 1.5 };
}

/** 图形中心固定在 (0, -8)：连线端点与已保存的位置都按这个约定 */
function GlyphShape({ type, paint, glyph, satellite }: { type: RelationMapNodeType; paint: Paint; glyph?: boolean; satellite?: boolean }) {
  const r = radiusOf(type, satellite);
  // design-token-exception: SVG 图形描边，不是 lucide 图标
  const common = { 'data-glyph': glyph || undefined, fill: paint.fill, stroke: paint.stroke ?? 'none', strokeWidth: paint.width };
  if (type === 'source' || type === 'output') return <rect x={-r} y={-8 - r} width={r * 2} height={r * 2} rx={satellite ? 1.5 : 3} {...common} />;
  if (type === 'entity') return <rect x={-4.5} y={-12.5} width={9} height={9} transform="rotate(45 0 -8)" {...common} />;
  return <circle cx={0} cy={-8} r={r} {...common} />;
}

const SWATCH_TYPE: Record<MapCategoryKey, RelationMapNodeType> = { book: 'book', summary: 'source', concept: 'concept', entity: 'entity', excerpt: 'excerpt', question: 'question' };

/** 筛选 chip 前的小图形：与地图节点同形同比例；关掉时整体褪成最浅灰 */
export function MapCategorySwatch({ category, on }: { category: MapCategoryKey; on: boolean }) {
  const type = SWATCH_TYPE[category];
  const paint = PAINT[type];
  const mute = (color?: string) => color && color !== 'var(--background)' ? INK[300] : color;
  return (
    <svg aria-hidden="true" className="size-2.5 shrink-0" viewBox="-9 -17 18 18">
      <GlyphShape type={type} paint={on ? paint : { ...paint, fill: mute(paint.fill)!, stroke: mute(paint.stroke) }} />
    </svg>
  );
}

/** SVG text has no text-overflow: reserve the final character for the ellipsis. 字宽按 12px 字号估 */
export function fitLabel(title: string, maxWidth: number): string {
  let width = 0;
  const chars = Array.from(title);
  for (let i = 0; i < chars.length; i += 1) {
    width += chars[i].codePointAt(0)! < 256 ? 7 : 12;
    if (width > maxWidth && i < chars.length - 1) return `${chars.slice(0, i).join('')}…`;
  }
  return title;
}

const shortLabel = (title: string) => fitLabel(title, GRAPH_NODE_WIDTH - 12);

export function GraphNodeGlyph({ node, x, y, focused, previewed, cited, labelVisible = true, labelScale, satellite, dimmed, onClick, onDoubleClick, onPointerDown, onPointerEnter, onPointerLeave }: {
  node: RelationMapNode;
  x: number;
  y: number;
  focused?: boolean;
  previewed?: boolean;
  cited?: boolean;
  labelVisible?: boolean;
  /**
   * 名字反向放大的倍数（地图抽屉缩到 0.75 倍时传 1/0.75，屏幕上仍是原字号），同时给字加一圈底色描边，
   * 压在线与区域上也读得清。不传 = 原样
   */
  labelScale?: number;
  /** 贴在原文旁的内容总结 / 摘录：图形更小、命中区缩成 20×20 */
  satellite?: boolean;
  dimmed?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onPointerDown?: (e: PointerEvent<SVGGElement>) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const clipId = useId();
  const label = mapCategoryOf(node.type).label;
  const radius = radiusOf(node.type, satellite);
  const minor = MINOR_LABEL.has(node.type);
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
      opacity={dimmed ? 0.38 : node.available ? 1 : 0.55}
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
      <title>{`${label}：${node.title}${node.summary ? `\n${node.summary}` : ''}${node.available ? '' : '\n原书已不可用'}`}</title>
      {satellite
        ? <rect data-focus x={-SATELLITE_HIT / 2} y={-8 - SATELLITE_HIT / 2} width={SATELLITE_HIT} height={SATELLITE_HIT} rx={5} fill="transparent" stroke="transparent" />
        : <rect data-focus x={-GRAPH_NODE_WIDTH / 2} y={-GRAPH_NODE_HEIGHT / 2} width={GRAPH_NODE_WIDTH} height={GRAPH_NODE_HEIGHT} rx={5} fill="transparent" stroke="transparent" />}
      {/* design-token-exception: 预览圈的 SVG 描边，不是 lucide 图标 */}
      {previewed && <circle data-preview-ring cx={0} cy={-8} r={radius + 4} fill="none" stroke={INK[400]} strokeWidth={1} />}
      {focused && <>
        {/* design-token-exception: 选中双圈的 SVG 描边（外圈前景色、内圈画成白色间隙） */}
        <circle data-focus-ring cx={0} cy={-8} r={radius + 5} fill="none" stroke="var(--foreground)" strokeWidth={1.5} />
        {/* design-token-exception: 同上 */}
        <circle data-focus-gap cx={0} cy={-8} r={radius + 3} fill="none" stroke="var(--background)" strokeWidth={2.5} />
      </>}
      <GlyphShape type={node.type} paint={paintOf(node.type, node.available, cited, satellite)} glyph satellite={satellite} />
      {labelVisible && (
        <>
          <defs><clipPath id={clipId}><rect x={-GRAPH_NODE_WIDTH / 2} y={3} width={GRAPH_NODE_WIDTH} height={17} /></clipPath></defs>
          <g transform={labelScale ? `translate(0 3) scale(${labelScale}) translate(0 -3)` : undefined}>
            {/* design-token-exception: 字的底色描边（halo），SVG 文字描边不是 lucide 图标 */}
            <text x={0} y={14} textAnchor="middle" fontSize={minor ? 11 : 12} fontWeight={node.type === 'book' ? 600 : undefined} fill={minor ? 'var(--muted-foreground)' : 'var(--foreground)'} stroke={labelScale ? '#fafafa' : undefined} strokeWidth={labelScale ? 3 : undefined} strokeLinejoin="round" paintOrder="stroke" clipPath={`url(#${clipId})`}>
              {shortLabel(node.title)}
            </text>
          </g>
        </>
      )}
    </g>
  );
}

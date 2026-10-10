import { useId, type PointerEvent } from 'react';
import type { RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import { mapCategoryOf, type MapCategoryKey } from './wikiVisuals';
import { GRAPH_MINOR_NODE_SIZE, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '@/services/wiki/graphNodeMetrics';

export { GRAPH_NODE_WIDTH, GRAPH_NODE_HEIGHT } from '@/services/wiki/graphNodeMetrics';

/** 地图刻意单色，深浅表示层级；design-token-exception: 自绘图形的灰阶，不是界面色板 */
export const INK = { 900: '#262626', 700: '#525252', 500: '#737373', 400: '#A3A3A3', 300: '#D4D4D4', 100: '#F2F2F0' } as const;

/**
 * 节点分三档：一级原文（最大、永远带名字）；二级总结 / 摘录（贴在原文旁的卫星，主题总结是自由的方块）；
 * 三级概念 / 实体（空心小图形，默认不出名字）。
 */
export type NodeTier = 1 | 2 | 3;
export function nodeTier(type: RelationMapNodeType): NodeTier {
  if (type === 'book') return 1;
  if (type === 'source' || type === 'output' || type === 'excerpt') return 2;
  return 3;
}

/** 图形半径：选中圈按它外扩。方块与菱形取半边长 */
const RADIUS: Record<RelationMapNodeType, number> = { book: 8, source: 6.5, output: 6.5, concept: 4.5, entity: 5, excerpt: 3, question: 7 };

type Paint = { fill: string; stroke?: string; width?: number };

/** design-token-exception: SVG 图形描边粗细，不是 lucide 图标 */
const PAINT: Record<RelationMapNodeType, Paint> = {
  book: { fill: INK[900] },
  source: { fill: INK[700] },
  output: { fill: INK[700] },
  concept: { fill: 'var(--background)', stroke: INK[400], width: 1.25 },
  entity: { fill: 'var(--background)', stroke: INK[500], width: 1.5 },
  excerpt: { fill: INK[300] },
  question: { fill: INK[100], stroke: INK[500], width: 1 },
};

/** 三级节点被点亮（悬停 / 选中的邻居）：描边加深 */
const LIT_STROKE = INK[900];

/** 贴在原文旁的内容总结卫星：缩成小方块，大方块留给主题总结 */
const SATELLITE_SOURCE_RADIUS = 3.5;
const SATELLITE_SOURCE_PAINT: Paint = { fill: INK[700] };
/** 卫星的命中区：比整格节点小，免得盖住原文 */
const SATELLITE_HIT = 20;
/** 名字：11px、最多两行、带底色描边 */
const LABEL_SIZE = 11;
const LABEL_LINE = 13;
const LABEL_LINES = 2;

const radiusOf = (type: RelationMapNodeType, satellite?: boolean) => satellite && type === 'source' ? SATELLITE_SOURCE_RADIUS : RADIUS[type];

function paintOf(type: RelationMapNodeType, available: boolean, cited?: boolean, satellite?: boolean, lit?: boolean): Paint {
  const base: Paint = !available ? { fill: INK[300] } : satellite && type === 'source' ? SATELLITE_SOURCE_PAINT : PAINT[type];
  if (cited === false) return { fill: 'var(--background)', stroke: base.stroke ?? base.fill, width: base.width ?? 1.5 };
  if (lit && base.stroke && available) return { ...base, stroke: LIT_STROKE };
  return base;
}

/** 图形中心固定在 (0, -8)：连线端点与已保存的位置都按这个约定 */
function GlyphShape({ type, paint, glyph, satellite }: { type: RelationMapNodeType; paint: Paint; glyph?: boolean; satellite?: boolean }) {
  const r = radiusOf(type, satellite);
  // design-token-exception: SVG 图形描边，不是 lucide 图标
  const common = { 'data-glyph': glyph || undefined, fill: paint.fill, stroke: paint.stroke ?? 'none', strokeWidth: paint.width };
  if (type === 'source' || type === 'output') return <rect x={-r} y={-8 - r} width={r * 2} height={r * 2} rx={satellite ? 1.5 : 3} {...common} />;
  if (type === 'entity') return <rect x={-r} y={-8 - r} width={r * 2} height={r * 2} transform="rotate(45 0 -8)" {...common} />;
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

/** 图例只讲三档，不再逐一列六种形状 */
export function MapLegend({ className = '' }: { className?: string }) {
  const item = (label: string, shapes: Array<{ type: RelationMapNodeType; satellite?: boolean }>) => (
    <span key={label} className="flex items-center gap-1">
      <svg aria-hidden="true" className="h-2.5 shrink-0" style={{ width: shapes.length * 12 }} viewBox={`-9 -17 ${shapes.length * 18} 18`}>
        {shapes.map((shape, i) => <g key={i} transform={`translate(${i * 18} 0)`}><GlyphShape type={shape.type} paint={shape.type === 'source' && shape.satellite ? SATELLITE_SOURCE_PAINT : PAINT[shape.type]} satellite={shape.satellite} /></g>)}
      </svg>
      {label}
    </span>
  );
  return (
    <div aria-label="图例" className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground ${className}`}>
      {item('原文', [{ type: 'book' }])}
      {item('总结 · 摘录', [{ type: 'source', satellite: true }, { type: 'excerpt' }])}
      {item('概念 · 实体', [{ type: 'concept' }, { type: 'entity' }])}
    </div>
  );
}

/** 字宽估算：按 12px 字号，中文 12、西文 7 */
const charWidth = (ch: string, size = 12) => (ch.codePointAt(0)! < 256 ? 7 : 12) * size / 12;

/** SVG text has no text-overflow: reserve the final character for the ellipsis. 字宽按 12px 字号估 */
export function fitLabel(title: string, maxWidth: number): string {
  let width = 0;
  const chars = Array.from(title);
  for (let i = 0; i < chars.length; i += 1) {
    width += charWidth(chars[i]);
    if (width > maxWidth && i < chars.length - 1) return `${chars.slice(0, i).join('')}…`;
  }
  return title;
}

/** 名字切成可换行的单元：西文单词（连同后面的空格）整个算一个，中文逐字 */
function labelTokens(title: string): string[] {
  return title.trim().match(/[\p{L}\p{N}\p{P}]*[A-Za-z0-9][\p{L}\p{N}\p{P}]*\s*|\S\s*/gu) ?? [];
}
const textWidth = (text: string, size: number) => Array.from(text).reduce((sum, ch) => sum + charWidth(ch, size), 0);

/** 名字折成最多 lines 行：西文按单词换行不拦腰切断，装不下的最后一行以省略号收尾 */
export function wrapLabel(title: string, maxWidth: number, lines = LABEL_LINES, size = LABEL_SIZE): string[] {
  const tokens = labelTokens(title);
  const result: string[] = [];
  let line = '';
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (textWidth((line + token).trimEnd(), size) <= maxWidth) { line += token; i += 1; continue; }
    if (!line) {
      // 单个超宽的词：按字符切开塞满本行，剩下的留给下一行
      const chars = Array.from(token);
      let fit = '';
      for (const ch of chars) { if (fit && textWidth(fit + ch, size) > maxWidth) break; fit += ch; }
      line = fit;
      tokens[i] = token.slice(fit.length);
      if (!tokens[i].trim()) i += 1;
    }
    if (result.length === lines - 1) return [...result, fitLabel((line + tokens.slice(i).join('')).trimEnd(), maxWidth * 12 / size)];
    result.push(line.trimEnd());
    line = '';
  }
  if (line.trimEnd()) result.push(line.trimEnd());
  return result;
}

export function GraphNodeGlyph({ node, x, y, focused, previewed, cited, labelVisible = true, labelScale, satellite, dimmed, lit, onClick, onDoubleClick, onPointerDown, onPointerEnter, onPointerLeave }: {
  node: RelationMapNode;
  x: number;
  y: number;
  focused?: boolean;
  previewed?: boolean;
  cited?: boolean;
  labelVisible?: boolean;
  /**
   * 名字反向放大的倍数（地图抽屉缩到 0.75 倍时传 1/0.75，屏幕上仍是原字号）。不传 = 原样
   */
  labelScale?: number;
  /** 贴在原文旁的内容总结 / 摘录：图形更小、命中区缩成 20×20 */
  satellite?: boolean;
  dimmed?: boolean;
  /** 悬停 / 选中节点的邻居：三级空心图形描边加深 */
  lit?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onPointerDown?: (e: PointerEvent<SVGGElement>) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const clipId = useId();
  const label = mapCategoryOf(node.type).label;
  const radius = radiusOf(node.type, satellite);
  const tier = nodeTier(node.type);
  const minor = tier === 3 || (tier === 2 && !satellite && node.type !== 'output') || satellite;
  const interactive = !!(onClick || onDoubleClick);
  const hit = satellite
    ? { x: -SATELLITE_HIT / 2, y: -8 - SATELLITE_HIT / 2, width: SATELLITE_HIT, height: SATELLITE_HIT }
    : tier === 3
      ? { x: -GRAPH_MINOR_NODE_SIZE / 2, y: -8 - GRAPH_MINOR_NODE_SIZE / 2, width: GRAPH_MINOR_NODE_SIZE, height: GRAPH_MINOR_NODE_SIZE }
      : { x: -GRAPH_NODE_WIDTH / 2, y: -GRAPH_NODE_HEIGHT / 2, width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT };
  const lines = labelVisible ? wrapLabel(node.title, GRAPH_NODE_WIDTH - 8) : [];

  return (
    <g
      data-node={node.id}
      data-node-type={node.type}
      data-tier={tier}
      data-focused={focused || undefined}
      data-previewed={previewed || undefined}
      data-cited={cited}
      data-lit={lit || undefined}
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
      <title>{`${label}：${node.title}${node.summary ? `\n${node.summary}` : ''}${node.available ? '' : '\n原书已不可用'}`}</title>
      <rect data-focus x={hit.x} y={hit.y} width={hit.width} height={hit.height} rx={5} fill="transparent" stroke="transparent" />
      {/* design-token-exception: 预览圈的 SVG 描边，不是 lucide 图标 */}
      {previewed && !focused && <circle data-preview-ring cx={0} cy={-8} r={radius + 4} fill="none" stroke={INK[400]} strokeWidth={1} />}
      {/* design-token-exception: 选中一圈细环的 SVG 描边 */}
      {focused && <circle data-focus-ring cx={0} cy={-8} r={radius + 4.5} fill="none" stroke={INK[900]} strokeWidth={1} />}
      <GlyphShape type={node.type} paint={paintOf(node.type, node.available, cited, satellite, lit)} glyph satellite={satellite} />
      {labelVisible && (
        <>
          <defs><clipPath id={clipId}><rect x={-GRAPH_NODE_WIDTH / 2} y={3} width={GRAPH_NODE_WIDTH} height={LABEL_LINE * LABEL_LINES + 4} /></clipPath></defs>
          <g transform={labelScale ? `translate(0 3) scale(${labelScale}) translate(0 -3)` : undefined}>
            {/* design-token-exception: 字的底色描边（halo），压在线与区域上也读得清；SVG 文字描边不是 lucide 图标 */}
            <text x={0} y={14} textAnchor="middle" fontSize={LABEL_SIZE} fill={minor ? INK[500] : INK[700]} stroke="var(--background)" strokeWidth={3} strokeLinejoin="round" paintOrder="stroke" clipPath={`url(#${clipId})`}>
              {lines.map((line, i) => <tspan key={i} x={0} dy={i ? LABEL_LINE : 0}>{line}</tspan>)}
            </text>
          </g>
        </>
      )}
    </g>
  );
}

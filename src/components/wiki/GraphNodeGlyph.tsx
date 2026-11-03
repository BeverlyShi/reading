import { memo, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import { mapCategoryOf, type MapCategoryKey } from './wikiVisuals';
import { GRAPH_MINOR_NODE_SIZE } from '@/services/wiki/graphNodeMetrics';

export { GRAPH_NODE_WIDTH, GRAPH_NODE_HEIGHT } from '@/services/wiki/graphNodeMetrics';

/** 地图刻意单色，深浅表示层级；design-token-exception: 自绘图形的灰阶，不是界面色板 */
export const INK = { 900: '#262626', 700: '#525252', 500: '#737373', 400: '#A3A3A3', 300: '#D4D4D4', 100: '#F2F2F0' } as const;

/**
 * 节点分三档：一级原文（最大、永远带名字）；二级主题总结（自由的方块）/ 摘录（贴在原文旁的卫星）；
 * 三级概念 / 实体（空心小图形，默认不出名字）。
 */
export type NodeTier = 1 | 2 | 3;
export function nodeTier(type: RelationMapNodeType): NodeTier {
  if (type === 'book') return 1;
  if (type === 'output' || type === 'excerpt') return 2;
  return 3;
}

/** 卫星的命中区：比整格节点小，免得盖住原文 */
const SATELLITE_HIT = 20;
/** wrapLabel 的默认字号与行数 */
const LABEL_SIZE = 11;
const LABEL_LINES = 2;

/**
 * 胶囊尺寸（照原型）：普通 22 高、11px 字、左 6 右 8、标记与字隔 5；当前页 26 高、12px 字、左 8 右 10。
 * 最宽 104：布局格子 96 + 间距 8，再宽会和邻格压在一起，名字装不下以省略号收尾、悬停看全名
 */
type PillSize = { height: number; font: number; padLeft: number; padRight: number; gap: number; max: number };
const PILL: PillSize = { height: 22, font: 11, padLeft: 6, padRight: 8, gap: 5, max: 104 };
const PILL_CURRENT: PillSize = { height: 26, font: 12, padLeft: 8, padRight: 10, gap: 5, max: 150 };
/** 普通胶囊的发丝边；当前页的黑底。design-token-exception: 自绘图形的灰阶 */
const PILL_RING = 'rgb(0 0 0 / 0.07)';
const INK_CURRENT = '#1a1a1a'; // design-token-exception: 自绘 SVG 图形的颜色与描边
/** 标记 6 宽 */
const MARK_WIDTH = 6;

/**
 * 节点前的小类型标记（照原型「主题首页」地图：白色胶囊里一个小色点 + 名字），中心在 (0, 0)。
 * 原文按格式取类型色（与类型图标同一套：PDF 橙、网页紫、视频青、EPUB 蓝），照片集是一个小相框；
 * 总结实心小方块、摘录浅灰小点；概念空心圆、实体空心菱形（紫 / 青描边）；问题页是主题粉。
 * design-token-exception: 自绘 SVG 图形的颜色与描边，不是 lucide 图标
 */
const BOOK_COLOR: Partial<Record<NonNullable<RelationMapNode['bookFormat']>, string>> = {
  pdf: 'var(--type-pdf)', article: 'var(--type-article)', epub: 'var(--type-epub)', transcript: 'var(--type-video)',
};
function NodeMark({ type, bookFormat, available = true, glyph }: {
  type: RelationMapNodeType;
  bookFormat?: RelationMapNode['bookFormat'];
  available?: boolean;
  glyph?: boolean;
}) {
  const g = glyph || undefined;
  const off = !available;
  if (type === 'book' && bookFormat === 'photos') {
    // design-token-exception: 自绘 SVG 图形的颜色与描边
    return <rect data-glyph={g} data-photo-glyph="" x={-3.5} y={-3} width={7} height={6} rx={1} fill="none" stroke={off ? INK[300] : INK[700]} strokeWidth={1.25} />;
  }
  if (type === 'book') return <circle data-glyph={g} r={3} fill={off ? INK[300] : BOOK_COLOR[bookFormat ?? 'article'] ?? INK[900]} />;
  if (type === 'output') return <rect data-glyph={g} x={-3} y={-3} width={6} height={6} rx={1.5} fill={INK[500]} />;
  if (type === 'excerpt') return <circle data-glyph={g} r={2.5} fill={INK[400]} />;
  // design-token-exception: 自绘 SVG 图形的颜色与描边
  if (type === 'concept') return <circle data-glyph={g} r={2.75} fill="none" stroke="var(--type-article)" strokeWidth={1.25} />;
  // design-token-exception: 自绘 SVG 图形的颜色与描边
  if (type === 'entity') return <rect data-glyph={g} x={-2.5} y={-2.5} width={5} height={5} transform="rotate(45)" fill="none" stroke="var(--type-video)" strokeWidth={1.25} />;
  return <circle data-glyph={g} r={3} fill="var(--type-topic)" />;
}

const SWATCH_TYPE: Record<MapCategoryKey, RelationMapNodeType> = { book: 'book', summary: 'output', concept: 'concept', entity: 'entity', excerpt: 'excerpt', question: 'question' };

/** 筛选 chip 前的小图形：与地图节点里的标记同形同色；关掉时整体褪成最浅灰 */
export function MapCategorySwatch({ category, on }: { category: MapCategoryKey; on: boolean }) {
  return (
    <svg aria-hidden="true" className={`size-2.5 shrink-0 ${on ? '' : 'opacity-30 grayscale'}`} viewBox="-5 -5 10 10">
      <NodeMark type={SWATCH_TYPE[category]} />
    </svg>
  );
}

/** 图例只讲三档：原文（按格式着色）、照片集、总结 · 摘录、概念 · 实体 */
export function MapLegend({ className = '' }: { className?: string }) {
  const { t } = useTranslation('map');
  const item = (label: string, marks: { type: RelationMapNodeType; bookFormat?: RelationMapNode['bookFormat'] }[]) => (
    <span key={label} className="flex items-center gap-1">
      <svg aria-hidden="true" className="h-2.5 shrink-0" style={{ width: marks.length * 10 }} viewBox={`-5 -5 ${marks.length * 10} 10`}>
        {marks.map((mark, i) => <g key={i} transform={`translate(${i * 10} 0)`}><NodeMark {...mark} /></g>)}
      </svg>
      {label}
    </span>
  );
  return (
    <div aria-label={t('legend.label')} className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground ${className}`}>
      {item(t('legend.book'), [{ type: 'book', bookFormat: 'pdf' }, { type: 'book', bookFormat: 'article' }, { type: 'book', bookFormat: 'transcript' }])}
      {item(t('legend.photos'), [{ type: 'book', bookFormat: 'photos' }])}
      {item(t('legend.summaryExcerpt'), [{ type: 'output' }, { type: 'excerpt' }])}
      {item(t('legend.conceptEntity'), [{ type: 'concept' }, { type: 'entity' }])}
    </div>
  );
}

/** 字宽估算：按 12px 字号，中文 12、西文 7 */
const charWidth = (ch: string, size = 12) => (ch.codePointAt(0)! < 256 ? 7 : 12) * size / 12;

const pillChrome = (size: PillSize) => size.padLeft + MARK_WIDTH + size.gap + size.padRight;
/** 胶囊里放得下的名字（按字号估宽，超出以省略号收尾） */
function fitPillLabel(title: string, size: PillSize): string {
  // fitLabel 按 12px 字号估宽、省略号另占一个字宽：先换算到 12px，再把省略号那一格让出来
  return fitLabel(title, (size.max - pillChrome(size)) * 12 / size.font - 12);
}
function pillWidth(text: string, size: PillSize): number {
  return Math.ceil(pillChrome(size) + textWidth(text, size.font));
}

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

/**
 * 地图上的一个节点。用 memo 包着：拖动、缩放、悬停时只有自己的样子变了的节点才重画——
 * 调用方要传身份不变的回调（KnowledgeMap 按节点建好一份）
 */
export const GraphNodeGlyph = memo(function GraphNodeGlyph({ node, x, y, current, focused, previewed, cited, labelVisible = true, labelScale, satellite, dimmed, lit, onClick, onDoubleClick, onPointerDown, onPointerEnter, onPointerLeave }: {
  node: RelationMapNode;
  x: number;
  y: number;
  /** 正开着的那一页（地图抽屉的中心）：黑色胶囊、白字，比别的大一号（大图里选中的那一个同样） */
  current?: boolean;
  focused?: boolean;
  previewed?: boolean;
  cited?: boolean;
  labelVisible?: boolean;
  /**
   * 名字反向放大的倍数（地图抽屉缩到 0.75 倍时传 1/0.75，屏幕上仍是原字号）。不传 = 原样
   */
  labelScale?: number;
  /** 贴在原文旁的摘录：只画一个小点，命中区缩成 20×20 */
  satellite?: boolean;
  dimmed?: boolean;
  /** 悬停 / 选中节点的邻居：胶囊描边加深 */
  lit?: boolean;
  onClick?: () => void;
  onDoubleClick?: () => void;
  onPointerDown?: (e: PointerEvent<SVGGElement>) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const { t } = useTranslation('map');
  const label = mapCategoryOf(node.type).label;
  const tier = nodeTier(node.type);
  const interactive = !!(onClick || onDoubleClick);
  // 照原型只有一种强调：正开着的那一页、或在大图里选中的那一个画成黑色胶囊；其余一律白底发丝边
  const dark = !!(current || focused);
  const pill = !satellite && (labelVisible || dark);
  const size = dark ? PILL_CURRENT : PILL;
  const text = pill ? fitPillLabel(node.title, size) : '';
  const width = pill ? pillWidth(text, size) : 0;
  const hit = satellite
    ? { x: -SATELLITE_HIT / 2, y: -8 - SATELLITE_HIT / 2, width: SATELLITE_HIT, height: SATELLITE_HIT }
    : pill
      ? { x: -width / 2, y: -8 - size.height / 2, width, height: size.height }
      : { x: -GRAPH_MINOR_NODE_SIZE / 2, y: -8 - GRAPH_MINOR_NODE_SIZE / 2, width: GRAPH_MINOR_NODE_SIZE, height: GRAPH_MINOR_NODE_SIZE };
  // 胶囊只有发丝边；未引用（只在产出地图里）画虚线空心。已开着 / 被点亮不再加深边框（原型没有这些外框）
  const ring = cited === false ? INK[400] : PILL_RING;
  const scale = labelScale && labelScale !== 1 ? labelScale : undefined;

  return (
    <g
      data-node={node.id}
      data-node-type={node.type}
      data-tier={tier}
      data-current={current || undefined}
      data-focused={focused || undefined}
      data-previewed={previewed || undefined}
      data-cited={cited}
      data-lit={lit || undefined}
      transform={`translate(${x} ${y})`}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={t(node.available ? 'node.label' : 'node.labelUnavailable', { type: label, title: node.title })}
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
      <title>{`${t('node.label', { type: label, title: node.title })}${node.summary ? `\n${node.summary}` : ''}${node.available ? '' : `\n${t('node.bookGone')}`}`}</title>
      <rect data-focus x={hit.x} y={hit.y} width={hit.width} height={hit.height} rx={hit.height / 2} fill="transparent" stroke="transparent" />
      <g transform={scale ? `translate(0 -8) scale(${scale})` : 'translate(0 -8)'}>
        {pill ? (
          <>
            {/* design-token-exception: 自绘胶囊的底色、发丝边与投影 */}
            <rect
              data-pill=""
              x={-width / 2}
              y={-size.height / 2}
              width={width}
              height={size.height}
              rx={size.height / 2}
              fill={dark ? INK_CURRENT : cited === false ? 'transparent' : 'var(--background)'}
              stroke={dark ? 'none' : ring}
              /* design-token-exception: 自绘 SVG 图形的颜色与描边 */
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
              strokeDasharray={cited === false && !focused ? '3 2' : undefined}
              /* design-token-exception: 自绘 SVG 图形的颜色与描边 */
              style={{ filter: dark ? 'drop-shadow(0 4px 12px rgb(0 0 0 / 0.18))' : 'drop-shadow(0 1px 2px rgb(0 0 0 / 0.06))' }}
            />
            <g transform={`translate(${-width / 2 + size.padLeft + 3} 0)`}>
              <NodeMark type={node.type} bookFormat={node.bookFormat} available={node.available} glyph />
            </g>
            <text
              x={-width / 2 + size.padLeft + 6 + size.gap}
              y={0}
              dominantBaseline="central"
              fontSize={size.font}
              /* design-token-exception: 自绘 SVG 图形的颜色与描边 */
              fill={dark ? '#ffffff' : INK[900]}
            >
              {text}
            </text>
          </>
        ) : satellite ? (
          <NodeMark type={node.type} bookFormat={node.bookFormat} available={node.available} glyph />
        ) : (
          <>
            {/* 名字收起时（远一点的概念 / 实体）：一颗白色小圆点里放类型标记 ；design-token-exception: 自绘 SVG 图形的颜色与描边 */}
            <circle r={6} fill={dark ? INK_CURRENT : 'var(--background)'} stroke={dark ? 'none' : ring} strokeWidth={1} vectorEffect="non-scaling-stroke" style={{ filter: 'drop-shadow(0 1px 2px rgb(0 0 0 / 0.06))' }} />
            <NodeMark type={node.type} bookFormat={node.bookFormat} available={node.available} glyph />
          </>
        )}
      </g>
    </g>
  );
});

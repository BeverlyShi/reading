/**
 * wikiVisuals — wiki 各屏共用的色点与类型文案（问题导向知识库 · 批 2b）
 *
 * 状态色取功能色（design-spec 1.3），类型色与资料 tab 的分组色点同一套（1.4）。
 * 色点只做识别：一律「彩点 + 灰字」，文字不上色。
 */

import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { RelationKind } from '@/services/wiki/localGraph';
import type { RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import type { WikiPageType } from '@/services/wiki/wikiIndex';

/** 三态色点：待研究=待处理暖金，研究中=中性灰蓝，阶段完成=成功绿 */
export const STATUS_DOT: Record<QuestionStatus, string> = {
  '未解答': 'bg-warning',
  '部分回答': 'bg-type-epub',
  '已回答': 'bg-success',
};

/** 磁盘页头沿用旧状态值，界面按学习主题语义展示。 */
export const STATUS_LABEL: Record<QuestionStatus, string> = {
  '未解答': '待研究',
  '部分回答': '研究中',
  '已回答': '阶段完成',
};

/** 审查三态色点（批 4b）：从未审查=中性灰，有未审查改动=待处理暖金，已审查=成功绿 */
export const REVIEW_DOT: Record<PageReviewState, string> = {
  never: 'bg-muted-foreground/40',
  dirty: 'bg-warning',
  clean: 'bg-success',
};

/** 三态文案，色点的 title 与右栏那行共用 */
export const REVIEW_LABEL: Record<PageReviewState, string> = {
  never: '从未审查',
  dirty: '有未审查改动',
  clean: '已审查',
};

/**
 * 非学习主题页的类型标识（学习主题页的身份由三态承担，不再另出类型点）。
 * 输出页是自己写出来的东西，不是收进来的素材：色点走品牌色、形状换成方块，
 * 与四类知识页一眼分得开（形状差异比第五种颜色可靠，色板也不必再扩）。
 * `tile` 是同一颜色的图标色块（12% 淡底 + 主色图标，品牌色按淡底 10%），工作台「最近」等处用；类名写全，Tailwind 才扫得到。
 */
export const TYPE_META: Record<WikiPageType, { label: string; dot: string; tile: string; square?: boolean }> = {
  question: { label: '学习主题', dot: 'bg-warning', tile: 'bg-warning/12 text-warning' },
  source: { label: '内容总结', dot: 'bg-type-epub', tile: 'bg-type-epub/12 text-type-epub' },
  excerpt: { label: '摘录', dot: 'bg-type-epub', tile: 'bg-type-epub/12 text-type-epub' },
  concept: { label: '概念', dot: 'bg-type-article', tile: 'bg-type-article/12 text-type-article' },
  entity: { label: '实体', dot: 'bg-type-video', tile: 'bg-type-video/12 text-type-video' },
  output: { label: '主题总结', dot: 'bg-primary', tile: 'bg-primary/10 text-primary', square: true },
};

/** 类型色点的完整类名：四类知识页是圆点，输出页是方块。各屏的色点都从这里取 */
export function typeDotClass(type: WikiPageType): string {
  const meta = TYPE_META[type];
  return `size-1.5 shrink-0 ${meta.dot} ${meta.square ? 'rounded-[1px]' : 'rounded-full'}`;
}

/** 关系仅合并视觉编码：冲突红线，其余关联同一种线。 */
export const EDGE_STYLE: Record<RelationKind, { stroke: string; width: number; dash?: string }> = {
  parent: { stroke: 'var(--canvas-edge)', width: 1 },
  related: { stroke: 'var(--canvas-edge)', width: 1 },
  depends: { stroke: 'var(--canvas-edge)', width: 1 },
  conflict: { stroke: 'var(--danger)', width: 1.5 },
  link: { stroke: 'var(--canvas-edge)', width: 1 },
};

export type MapCategoryKey = 'book' | 'summary' | 'concept' | 'entity' | 'excerpt' | 'question';

/** 知识库地图里用户看到的六类：内容总结与主题总结合成「总结」，其余一一对应。顺序即筛选 chip 的顺序 */
export const MAP_CATEGORIES: { key: MapCategoryKey; label: string; types: RelationMapNodeType[] }[] = [
  { key: 'book', label: '原文', types: ['book'] },
  { key: 'summary', label: '总结', types: ['source', 'output'] },
  { key: 'concept', label: '概念', types: ['concept'] },
  { key: 'entity', label: '实体', types: ['entity'] },
  { key: 'excerpt', label: '摘录', types: ['excerpt'] },
  { key: 'question', label: '主题', types: ['question'] },
];

export function mapCategoryOf(type: RelationMapNodeType): (typeof MAP_CATEGORIES)[number] {
  return MAP_CATEGORIES.find(category => category.types.includes(type))!;
}

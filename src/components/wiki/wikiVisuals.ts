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
import i18n from '@/i18n';

/** 三态色点：待研究=待处理暖金，研究中=中性灰蓝，阶段完成=成功绿 */
export const STATUS_DOT: Record<QuestionStatus, string> = {
  '未解答': 'bg-warning', // i18n-exception: 页头 status 的落盘值
  '部分回答': 'bg-type-epub', // i18n-exception: 页头 status 的落盘值
  '已回答': 'bg-success', // i18n-exception: 页头 status 的落盘值
};

/** 磁盘页头沿用旧状态值，界面按学习主题语义展示。取值时按当前界面语言翻（getter），调用方照旧 STATUS_LABEL[status] */
export const STATUS_LABEL: Record<QuestionStatus, string> = {
  get '未解答'() { return i18n.t('page:status.open'); }, // i18n-exception: 页头 status 的落盘值
  get '部分回答'() { return i18n.t('page:status.partial'); }, // i18n-exception: 页头 status 的落盘值
  get '已回答'() { return i18n.t('page:status.answered'); }, // i18n-exception: 页头 status 的落盘值
};

/** 审查三态色点（批 4b）：从未审查=中性灰，有未审查改动=待处理暖金，已审查=成功绿 */
export const REVIEW_DOT: Record<PageReviewState, string> = {
  never: 'bg-muted-foreground/40',
  dirty: 'bg-warning',
  clean: 'bg-success',
};

/** 三态文案，色点的 title 与右栏那行共用 */
export const REVIEW_LABEL: Record<PageReviewState, string> = {
  get never() { return i18n.t('page:review.never'); },
  get dirty() { return i18n.t('page:review.dirty'); },
  get clean() { return i18n.t('page:review.clean'); },
};

/**
 * 非学习主题页的类型标识（学习主题页的身份由三态承担，不再另出类型点）。
 * 输出页是自己写出来的东西，不是收进来的素材：色点走品牌色、形状换成方块，
 * 与四类知识页一眼分得开（形状差异比第五种颜色可靠，色板也不必再扩）。
 * `tile` 是同一颜色的图标色块（12% 淡底 + 主色图标，品牌色按淡底 10%），工作台「最近」等处用；类名写全，Tailwind 才扫得到。
 */
export const TYPE_META: Record<WikiPageType, { readonly label: string; dot: string; tile: string; square?: boolean }> = {
  question: { get label() { return i18n.t('page:types.question'); }, dot: 'bg-warning', tile: 'bg-warning/12 text-warning' },
  excerpt: { get label() { return i18n.t('page:types.excerpt'); }, dot: 'bg-type-epub', tile: 'bg-type-epub/12 text-type-epub' },
  concept: { get label() { return i18n.t('page:types.concept'); }, dot: 'bg-type-article', tile: 'bg-type-article/12 text-type-article' },
  entity: { get label() { return i18n.t('page:types.entity'); }, dot: 'bg-type-video', tile: 'bg-type-video/12 text-type-video' },
  output: { get label() { return i18n.t('page:types.output'); }, dot: 'bg-primary', tile: 'bg-primary/10 text-primary', square: true },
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

const mapCategory = (key: MapCategoryKey, types: RelationMapNodeType[]) => ({
  key,
  get label() { return i18n.t(`map:categories.${key}`); },
  types,
});

/** 知识库地图里用户看到的六类：主题总结叫「总结」，其余一一对应。顺序即筛选 chip 的顺序；label 按当前界面语言取 */
export const MAP_CATEGORIES: { key: MapCategoryKey; readonly label: string; types: RelationMapNodeType[] }[] = [
  mapCategory('book', ['book']),
  mapCategory('summary', ['output']),
  mapCategory('concept', ['concept']),
  mapCategory('entity', ['entity']),
  mapCategory('excerpt', ['excerpt']),
  mapCategory('question', ['question']),
];

export function mapCategoryOf(type: RelationMapNodeType): (typeof MAP_CATEGORIES)[number] {
  return MAP_CATEGORIES.find(category => category.types.includes(type))!;
}

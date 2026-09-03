/**
 * wikiVisuals — wiki 各屏共用的色点与类型文案（问题导向知识库 · 批 2b）
 *
 * 状态色取功能色（design-spec 1.3），类型色与资料 tab 的分组色点同一套（1.4）。
 * 色点只做识别：一律「彩点 + 灰字」，文字不上色。
 */

import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { RelationKind } from '@/services/wiki/localGraph';
import type { PageReviewState } from '@/services/wiki/reviewEngine';
import type { WikiPageType } from '@/services/wiki/wikiIndex';

/** 三态色点：未解答=待处理暖金，部分回答=中性灰蓝，已回答=成功绿 */
export const STATUS_DOT: Record<QuestionStatus, string> = {
  '未解答': 'bg-warning',
  '部分回答': 'bg-type-epub',
  '已回答': 'bg-success',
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
 * 非问题页的类型标识（问题页的身份由三态承担，不再另出类型点）。
 * 输出页是自己写出来的东西，不是收进来的素材：色点走品牌色、形状换成方块，
 * 与四类知识页一眼分得开（形状差异比第五种颜色可靠，色板也不必再扩）。
 */
export const TYPE_META: Record<WikiPageType, { label: string; dot: string; square?: boolean }> = {
  question: { label: '问题', dot: 'bg-warning' },
  source: { label: '来源', dot: 'bg-type-epub' },
  concept: { label: '概念', dot: 'bg-type-article' },
  entity: { label: '实体', dot: 'bg-type-video' },
  output: { label: '输出', dot: 'bg-primary', square: true },
};

/** 类型色点的完整类名：四类知识页是圆点，输出页是方块。各屏的色点都从这里取 */
export function typeDotClass(type: WikiPageType): string {
  const meta = TYPE_META[type];
  return `w-1.5 h-1.5 shrink-0 ${meta.dot} ${meta.square ? 'rounded-[1px]' : 'rounded-full'}`;
}

/**
 * 关系图里挂在来源节点下的「原文书籍」chip：书是书库里的真实原文，不是 wiki 页面类型，
 * 所以不进 TYPE_META。视觉上明显弱于页面节点——它是节点的随行标注，不是同级节点。
 */
export const BOOK_CHIP = {
  /** 书名还没查回来时的占位 */
  label: '原文',
  /** 书已从书库删掉：灰态、不可点 */
  missingLabel: '原文（已不在书库）',
  base: 'inline-flex items-center gap-1 max-w-full rounded-md border border-dashed border-border bg-muted/30 px-1.5 text-muted-foreground',
  interactive: 'hover:border-primary/40 hover:text-primary transition-colors',
  missing: 'opacity-60 cursor-default',
};

/** 五种线型：色值取画布同一套中性灰蓝，冲突用功能色 danger。关系图与线索面板共用 */
export const EDGE_STYLE: Record<RelationKind, { stroke: string; width: number; dash?: string }> = {
  parent: { stroke: 'var(--canvas-sum)', width: 2 },
  related: { stroke: 'var(--canvas-edge)', width: 1 },
  depends: { stroke: 'var(--canvas-edge)', width: 1, dash: '5 4' },
  conflict: { stroke: 'var(--danger)', width: 1.5 },
  link: { stroke: 'var(--canvas-handle)', width: 1 },
};

/**
 * 一端是输出页的边：不分关系类型，一律主色虚线。
 * 「这条线通向我自己写的东西」比「这是哪种关系」更该一眼看出来——输出页只会以正文链接
 * 相连，原本的五种线型在这儿也分不出名堂。
 */
export const OUTPUT_EDGE_STYLE = { stroke: 'var(--primary)', width: 1, dash: '2 3' };

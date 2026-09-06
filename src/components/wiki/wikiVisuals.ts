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
 * 关系图节点里的类型 chip：节点尺寸统一后层级只靠填充色，类型改由文字说清楚（原来的小色点撤了）。
 * 三档态与节点三档态一一对应：普通 / 已在右栏打开 / 当前页（蓝底上）。
 */
export const TYPE_CHIP = {
  base: 'inline-block shrink-0 rounded-sm px-[5px] py-[3px] text-[10px] leading-[10px] tracking-[0.02em] align-[1px]',
  normal: 'bg-muted text-muted-foreground',
  opened: 'bg-primary/10 text-[color:var(--canvas-accent-title)]',
  center: 'bg-white/20 text-primary-foreground',
};

/**
 * 关系图上的类型名：来源页在图上叫「总结」——图是「我读完沉淀了什么」的一张网，
 * 「来源」是别处（页头、链接补全）说「这一页从哪来」时的口径，两边不共用一份文案。
 */
export const GRAPH_TYPE_LABEL: Record<WikiPageType, string> = {
  question: '问题',
  source: '总结',
  concept: '概念',
  entity: '实体',
  output: '输出',
};

/**
 * 来源节点里那行「原文书籍」：书是书库里的真实原文，不是 wiki 页面类型，所以不进 TYPE_META。
 * 它是节点内标题下的副行，比标题弱一号——不是同级节点，也不再是外挂 chip。
 */
export const BOOK_CHIP = {
  /** 书名还没查回来时的占位 */
  label: '原文',
  /** 书已从书库删掉：灰态、不可点 */
  missingLabel: '原文（已不在书库）',
  base: 'flex min-w-0 max-w-full items-center gap-1 text-[10px]',
  interactive: 'hover:text-primary transition-colors',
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

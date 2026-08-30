/**
 * wikiVisuals — wiki 各屏共用的色点与类型文案（问题导向知识库 · 批 2b）
 *
 * 状态色取功能色（design-spec 1.3），类型色与资料 tab 的分组色点同一套（1.4）。
 * 色点只做识别：一律「彩点 + 灰字」，文字不上色。
 */

import type { QuestionStatus } from '@/services/wiki/frontmatter';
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
  never: 'bg-neutral-300',
  dirty: 'bg-warning',
  clean: 'bg-success',
};

/** 三态文案，色点的 title 与右栏那行共用 */
export const REVIEW_LABEL: Record<PageReviewState, string> = {
  never: '从未审查',
  dirty: '有未审查改动',
  clean: '已审查',
};

/** 非问题页的类型标识（问题页的身份由三态承担，不再另出类型点） */
export const TYPE_META: Record<WikiPageType, { label: string; dot: string }> = {
  question: { label: '问题', dot: 'bg-warning' },
  source: { label: '来源', dot: 'bg-type-epub' },
  concept: { label: '概念', dot: 'bg-type-article' },
  entity: { label: '实体', dot: 'bg-type-video' },
};

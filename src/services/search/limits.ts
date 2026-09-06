/**
 * search/limits.ts — 书内检索的上限常量。
 *
 * 原在内置 agent 的 research/limits.ts（那份还压着一堆研究环预算），agent 退役后只把检索链路
 * 真正在用的两条搬过来。
 */

/** 单条书内检索取回的段数上限 */
export const BOOK_SEARCH_TOP_K = 6;

/**
 * 单条候选 contextNote 的截断上限，出结果时即裁剪（searchBooks.ts toResult）。
 * contextAnnotationService.ts 的真实产出目标是 50~100 字（中文），异常输出上限 500（中文）/
 * 800（英文）——本常量只是协议边界的保守上限，不是常态长度：宁短勿长，防止个别异常长注释
 * 单条吃穿交付预算。截断按码点（不保证完整句，见 sliceByCodePoints）。
 */
export const NOTE_MAX_CHARS_PER_CANDIDATE = 200;

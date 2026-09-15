/**
 * 导航状态里跨模块共享的类型
 *
 * ReaderFrom = 整屏阅读「从哪进来的」：资料列表的那一档，或某个主题页（rel）。
 * 阅读屏的面包屑第二段与返回都看它，所以 App（写）、AppTopBar（读）、peekContext
 * （各页面把来处一路带给 App）三边共用一份定义，免得互相 import 成环。
 */

export type ReaderFrom = 'unclassified' | 'all' | { topic: string };

/** 来处是主题页时取它的 rel，否则 null */
export function topicOf(from: ReaderFrom | undefined): string | null {
  return from && typeof from === 'object' ? from.topic : null;
}

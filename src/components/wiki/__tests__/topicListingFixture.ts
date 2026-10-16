/**
 * 地图抽屉列表（topicListing / TopicMapList）测试共用的小库：
 *   主题「美债」收 b1 b2，正文链到「外部主题」与 [[book:b9]]；
 *   入门笔记 / SGOV 操作是美债的总结；b1 有两条摘录；久期、美联储属于美债（页头 parent），美联储正文引了 b2；
 *   利率没有主题、两个主题的总结都链它；外部主题收 b5（带一条摘录），它的总结反向链回入门笔记；反向概念也只是链进来。
 */

import type { Book } from '@/types/book';
import { buildWikiIndex, type WikiIndex } from '@/services/wiki/wikiIndex';
import { buildRelationMap } from '@/services/wiki/relationMap';
import type { WikiEntry } from '@/services/wiki/wikiService';

export const TOPIC = 'questions/美债.md';
export const OTHER_TOPIC = 'questions/外部主题.md';
export const NOTE = '输出/入门笔记.md';
export const SGOV = '输出/SGOV 操作.md';
export const OTHER_OUT = '输出/别的总结.md';
export const SUMMARY = 'excerpts/收益率摘抄.md';
export const EXCERPT = 'excerpts/一段话.md';
export const OTHER_EXCERPT = 'excerpts/外面摘录.md';
export const DURATION = 'concepts/久期.md';
export const RATE = 'concepts/利率.md';
export const BACKLINKER = 'concepts/反向.md';
export const FED = 'entities/美联储.md';

export const FILES: Record<string, [string, number]> = {
  [TOPIC]: ['---\nbook_ids: [b1, b2]\n---\n\n见 [[外部主题]] 与 [[book:b9]]\n', 1],
  [OTHER_TOPIC]: ['---\nbook_ids: [b5]\n---\n\n正文\n', 1],
  [NOTE]: ['---\nrelations:\n  parent: [美债]\n---\n\n[[book:b1]] [[久期]] [[利率]] [[别的总结]] [[book:b5]] [[收益率摘抄]]\n', 30],
  [SGOV]: ['---\nrelations:\n  parent: [美债]\n---\n\n[[久期]] [[book:b2]] [[book:b5]] [[外面摘录]]\n', 20],
  [OTHER_OUT]: ['---\nrelations:\n  parent: [外部主题]\n---\n\n[[利率]] [[入门笔记]]\n', 10],
  [SUMMARY]: ['---\nbook_id: b1\n---\n\n摘抄\n', 5],
  [EXCERPT]: ['---\nbook_id: b1\n---\n\n一段\n', 9],
  [OTHER_EXCERPT]: ['---\nbook_id: b5\n---\n\n一段\n', 3],
  [DURATION]: ['---\nrelations:\n  parent: [美债]\n---\n\n久期\n', 4],
  [RATE]: ['利率\n', 4],
  [BACKLINKER]: ['链到 [[入门笔记]]\n', 4],
  [FED]: ['---\nrelations:\n  parent: [美债]\n---\n\n[[book:b2]]\n\n央行\n', 4],
};

export function fixtureBooks(): Book[] {
  return [
    { id: 'b1', title: '收益率推文', format: 'article', createdAt: 10 },
    { id: 'b2', title: 'SGOV 说明书', format: 'pdf', createdAt: 20 },
    { id: 'b5', title: '外部书', format: 'article', createdAt: 30 },
  ] as Book[];
}

export async function fixtureIndex(files: Record<string, [string, number]> = FILES): Promise<WikiIndex> {
  const tree: WikiEntry[] = Object.entries(files).map(([rel, [, mtimeMs]]) => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false, mtimeMs }));
  return buildWikiIndex({ listTree: async () => tree, readFile: async (rel: string) => files[rel]?.[0] ?? '' });
}

export function fixtureGraph(index: WikiIndex, books: Book[] = fixtureBooks()) {
  return buildRelationMap(index, books);
}

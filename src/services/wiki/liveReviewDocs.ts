/**
 * liveReviewDocs — 页面全文 ↔ 编辑器顶层节点（边看批注边编辑用）
 *
 * 比对要和编辑器里装的那一份完全同口径：主题走原生 JSON（迁移老 markdown），其余页剥页头后按 markdown 解析；
 * 开头同名一级标题照编辑器的处理（normalizeLeadingTitle）；最后过一遍 schema，补齐默认属性——
 * 编辑器 getJSON 吐出来的节点带全部属性，不过 schema 两边的键就对不上，满屏都是假改动。
 */

import type { JSONContent } from '@tiptap/react';
import { normalizeLeadingTitle, normalizeLeadingTitleDoc } from '@reading/core/wikiMarkup';
import { splitFrontmatter } from './frontmatter';
import { diffNodes, mergeSnapshot, type ReviewNodes } from './liveReview';
import { docToMarkdown, markdownToDoc, wikiMarkdownSchema } from './markdownRoundtrip';
import { parseNativeTopic, serializeNativeTopic } from './nativeTopic';
import { pageTitleFromRel } from './refClipboard';
import { migrateTopicMarkdown } from './topicDocument';

const isTopicRel = (rel: string) => rel.startsWith('questions/');

/** 页面全文 → 编辑器打开它时的顶层节点 */
export function reviewNodes(text: string, rel: string): ReviewNodes {
  const title = pageTitleFromRel(rel);
  const doc = isTopicRel(rel) || parseNativeTopic(text)
    ? normalizeLeadingTitleDoc(migrateTopicMarkdown(text).doc, title).doc
    : markdownToDoc(normalizeLeadingTitle(splitFrontmatter(text).body.replace(/\s+$/, ''), title).body);
  try {
    return (wikiMarkdownSchema().nodeFromJSON(doc).toJSON() as JSONContent).content ?? [];
  } catch {
    return doc.content ?? [];
  }
}

/** 顶层节点 → 一份快照全文：页头与文末照 current 拼（页头不审），正文换成这些节点 */
export function serializeSnapshot(nodes: ReviewNodes, current: string, rel: string): string {
  const doc: JSONContent = { type: 'doc', content: nodes.length ? nodes : [{ type: 'paragraph' }] };
  if (isTopicRel(rel) || parseNativeTopic(current)) return serializeNativeTopic({ ...migrateTopicMarkdown(current), doc });
  const { body } = splitFrontmatter(current);
  const head = current.slice(0, current.length - body.length);
  return `${head}${docToMarkdown(doc).replace(/\s+$/, '')}\n`;
}

/**
 * 用户存了盘之后的新快照：把用户这次的修改（base → next）并进快照，AI 的待审改动留着；
 * 合并完已经没有待审条目了，就直接用 next 全文（逐字节一致，页面立刻转「已审查」）。
 */
export function mergeOnSave(snapshot: string, base: string, next: string, rel: string): string {
  if (snapshot === base) return next;
  const nextNodes = reviewNodes(next, rel);
  const merged = mergeSnapshot(reviewNodes(base, rel), nextNodes, reviewNodes(snapshot, rel));
  return diffNodes(merged, nextNodes).length === 0 ? next : serializeSnapshot(merged, next, rel);
}

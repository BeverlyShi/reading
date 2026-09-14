/**
 * createTopic — 新建学习主题的落盘口径（主题首页新建、旧分组迁移共用）。
 *
 * 新建 = 在 questions/ 下落一个带页头的原生空文档，逻辑 .md 身份由 Rust 映射到 JSON。
 * 顺序有讲究：老 wiki 根可能还没有 questions/，先补播一次骨架（幂等，不动存量）；
 * 归属要赶在索引刷新（内含对账）之前落库，否则新建的页会被对账当成 AI 凭空写出来的。
 * 刷新文件树与索引留给调用方——批量新建时只刷一次。
 */

import type { JSONContent } from '@tiptap/react';
import { setQuestionBookIds, type QuestionStatus } from '@/services/wiki/frontmatter';
import { serializeNativeTopic, type NativeTopicDocument } from '@/services/wiki/nativeTopic';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { createFile, seedWiki } from '@/services/wiki/wikiService';

export const QUESTIONS_DIR = 'questions';

/** 文件名里不能出现的字符：路径分隔符与各平台保留符号 */
export const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;

export const TITLE_RULE_MESSAGE = '标题不能包含 / \\ : * ? " < > | ，也不能以 . 开头';

export function isValidTopicTitle(title: string): boolean {
  return title.trim() !== '' && !ILLEGAL_TITLE_CHARS.test(title) && !title.startsWith('.');
}

export function topicRelOf(title: string): string {
  return `${QUESTIONS_DIR}/${title}.md`;
}

/** 新学习主题页的初始正文：frontmatter 口径见 wiki 根的 CLAUDE.md */
export function questionTemplate(status: QuestionStatus): string {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `---
status: ${status}
created_at: ${today}
book_ids: []
relations:
  parent: []
  children: []
  related: []
  depends_on: []
  conflicts_with: []
---

`;
}

/** 新主题的原生信封：模板页头 + 初始正文 */
export function newTopicDocument(status: QuestionStatus): NativeTopicDocument {
  return migrateTopicMarkdown(questionTemplate(status));
}

/** 新主题的初始正文（模板没有正文就是一个空段落）；删掉研究笔记后再新建也用这一份 */
export function initialTopicDoc(): JSONContent {
  return newTopicDocument('未解答').doc;
}

/** 原生主题文档的完整文本；bookIds 非空时写进页头的 book_ids */
export function topicFileContent(status: QuestionStatus, bookIds: string[] = []): string {
  const content = serializeNativeTopic(newTopicDocument(status));
  return bookIds.length > 0 ? setQuestionBookIds(content, bookIds) : content;
}

/**
 * 落一个新主题文件，返回它的 rel。标题非法直接抛错；文件已存在由 Rust 侧报错。
 * `seed: false` 给批量调用：调用方已经补播过骨架，不必每个文件播一次。
 */
export async function createTopicFile(
  root: string,
  title: string,
  status: QuestionStatus,
  bookIds: string[] = [],
  opts?: { seed?: boolean },
): Promise<string> {
  if (!isValidTopicTitle(title)) throw new Error(TITLE_RULE_MESSAGE);
  const rel = topicRelOf(title);
  const content = topicFileContent(status, bookIds);
  if (opts?.seed !== false) await seedWiki(root);
  await createFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响新建 */ });
  return rel;
}

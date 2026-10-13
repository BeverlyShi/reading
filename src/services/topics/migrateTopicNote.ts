/**
 * migrateTopicNote — 存量主题正文（研究笔记）转成工作台里的一篇文档（主题不再是文档 · 批 2）。
 *
 * 主题从此只是容器：页头 + 资料树，没有正文。打开一个还没迁过的存量主题时跑一次——
 * 正文非空 → 转成 markdown 落成 `输出/研究笔记.md`（重名依次「研究笔记 2」「研究笔记 3」……），
 * 页头 relations.parent 写这个主题，于是它出现在这个主题的工作台里；正文为空 → 只打 `noResearchNote` 标记。
 *
 * 顺序是先建文档再清主题：中途失败主题正文还在，下次打开再迁一次，不会把正文迁丢。
 * 正文里 `[[book:…]]` 引用到的资料由 deleteResearchNote 并进页头 book_ids，转出去的正文里引用也还在，资料不会丢。
 */

import type { JSONContent } from '@tiptap/react';
import { docToMarkdown } from '@/services/wiki/markdownRoundtrip';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { readFile } from '@/services/wiki/wikiService';
import { currentUiLanguage, type UiLanguage } from '@/i18n';
import { createTopicOutput } from './createOutput';
import { deleteResearchNote } from './researchNote';

/** 迁出来的文档起名用它：按迁移当时的界面语言起，之后不随语言变 */
const RESEARCH_NOTE_TITLES: Record<UiLanguage, string> = {
  zh: '研究笔记', // i18n-exception: 落盘的文档名，中文界面迁移时用
  en: 'Research notes',
};

/** 迁出来的文档名，默认取当前界面语言 */
export function researchNoteTitle(lang: UiLanguage = currentUiLanguage()): string {
  return RESEARCH_NOTE_TITLES[lang];
}

/** 主题正文算不算空：只有空段落（没有文字，也没有图片 / 公式 / 引用之类的节点）就是空 */
export function isEmptyTopicDoc(doc: JSONContent | undefined): boolean {
  return (doc?.content ?? []).every(node => node.type === 'paragraph' && !node.content?.length);
}

export interface TopicNoteMigration {
  /** 迁出来的文档 rel；正文本来就是空的（只打了标记）就是 null */
  outputRel: string | null;
  /** 清空正文之后的主题全文：调用方拿它给打开中的文档换基线 */
  topic: string;
}

/**
 * 迁一个存量主题：正文非空就转成一篇文档挂在这个主题下，再清空主题正文并打标记；正文为空只打标记。
 * 这个主题已经迁过（信封带标记）返回 null，什么都不写。taken = 调用方已知占用的路径（索引 + 文件树）。
 */
export async function migrateTopicNote(
  root: string,
  rel: string,
  topicTitle: string,
  taken: Iterable<string>,
): Promise<TopicNoteMigration | null> {
  const native = migrateTopicMarkdown(await readFile(root, rel));
  if (native.noResearchNote) return null;
  const outputRel = isEmptyTopicDoc(native.doc)
    ? null
    : await createTopicOutput(root, topicTitle, taken, { name: researchNoteTitle(), body: docToMarkdown(native.doc) });
  return { outputRel, topic: await deleteResearchNote(root, rel) };
}

/**
 * createTopic — 新建学习主题的落盘口径（主题首页新建、旧分组迁移共用）。
 *
 * 新建 = 落一个带页头的原生空文档，逻辑 .md 身份由主进程映射到 JSON。老布局落 questions/ 下；
 * 主题即文件夹布局落 `<题>/主题.md`，并建好固定的 `<题>/概念与实体/`。
 * 顺序有讲究：老 wiki 根可能还没有 questions/，先补播一次骨架（幂等，不动存量）；
 * 归属要赶在索引刷新（内含对账）之前落库，否则新建的页会被对账当成 AI 凭空写出来的。
 * 刷新文件树与索引留给调用方——批量新建时只刷一次。
 */

import { setQuestionBookIds, type QuestionStatus } from '@/services/wiki/frontmatter';
import { serializeNativeTopic, type NativeTopicDocument } from '@/services/wiki/nativeTopic';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { createFile, ensureDir, seedWiki } from '@/services/wiki/wikiService';
import { isWikiLayoutV2, topicRelForRoot } from '@/services/wiki/wikiLayoutFlag';
import { isFolderTopicRel, KNOWLEDGE_SUBDIR } from '@/services/wiki/wikiLayout';
import { addTopicIntro } from './topicIntro';
import i18n from '@/i18n';

export const QUESTIONS_DIR = 'questions';

/** 文件名里不能出现的字符：路径分隔符与各平台保留符号 */
export const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;

/** 标题非法时给界面的提示，跟随界面语言 */
export function titleRuleMessage(): string {
  return i18n.t('topics:errors.titleRule');
}

export function isValidTopicTitle(title: string): boolean {
  return title.trim() !== '' && !ILLEGAL_TITLE_CHARS.test(title) && !title.startsWith('.');
}

/**
 * 新主题落在哪：按这个 wiki 根有没有迁到「主题即文件夹」决定（见 wikiLayoutFlag.topicRelForRoot）。
 * 迁移之前一律是老布局 `questions/<题>.md`。
 */
export function newTopicRel(root: string, title: string): string {
  return topicRelForRoot(root, title);
}

/** 新学习主题页的初始正文：frontmatter 口径见 wiki 根的 CLAUDE.md */
export function questionTemplate(status: QuestionStatus): string {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `---
status: ${status}
created_at: ${today}
book_ids: []
---

`;
}

/** 新主题的原生信封：模板页头 + 空正文。主题是容器、没有正文，信封开局就带 `noResearchNote` */
export function newTopicDocument(status: QuestionStatus): NativeTopicDocument {
  return {
    ...migrateTopicMarkdown(questionTemplate(status)),
    doc: { type: 'doc', content: [{ type: 'paragraph' }] },
    noResearchNote: true,
  };
}

/** 原生主题文档的完整文本；bookIds 非空时写进页头的 book_ids */
export function topicFileContent(status: QuestionStatus, bookIds: string[] = []): string {
  const content = serializeNativeTopic(newTopicDocument(status));
  return bookIds.length > 0 ? setQuestionBookIds(content, bookIds) : content;
}

/**
 * 落一个新主题文件，返回它的 rel。标题非法直接抛错；文件已存在由 Rust 侧报错。
 * `seed: false` 给批量调用：调用方已经补播过骨架，不必每个文件播一次。
 * `intro` = 主题简介，补进 wiki 根的「主题介绍.md」（新建弹窗与 manage_topics 必传；旧分组迁移没有）。
 * 简介写不进去不影响主题本身，只记一条警告。
 */
export async function createTopicFile(
  root: string,
  title: string,
  status: QuestionStatus,
  bookIds: string[] = [],
  opts?: { seed?: boolean; intro?: string },
): Promise<string> {
  if (!isValidTopicTitle(title)) throw new Error(titleRuleMessage());
  const rel = newTopicRel(root, title);
  // 新布局：主题就是根下的文件夹，老目录名、待整理这些保留名不能拿来当主题名
  if (isWikiLayoutV2(root) && !isFolderTopicRel(rel)) throw new Error(i18n.t('topics:errors.topicNameTaken', { title }));
  const content = topicFileContent(status, bookIds);
  if (opts?.seed !== false) await seedWiki(root);
  // 新布局：先建 `<题>/概念与实体/`（连带主题文件夹本身），空着也带 .gitkeep 进 git
  if (isWikiLayoutV2(root)) await ensureDir(root, `${title}/${KNOWLEDGE_SUBDIR}`, { keep: true });
  await createFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响新建 */ });
  if (opts?.intro?.trim()) {
    await addTopicIntro(root, title, opts.intro).catch(e => {
      console.warn('[createTopic] failed to add topic intro, skipped:', title, e);
    });
  }
  return rel;
}

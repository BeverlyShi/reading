/**
 * excerpts — 阅读器里划出来的原文，追加到这份资料专属的摘录页（阅读器摘录 · 批 2）
 *
 * 一份资料一页，落在 `excerpts/<资料标题>.md`，页头与内容总结同一副（`book_id` 就是接缝）。
 * 一条摘录 = 原文段（段尾一个回原文的角标 + 块 id，跨页引用要指得到它）+ 可选的「译：…」段，
 * 条目之间空一行，一律追加在文件末尾。格式是纯 markdown，编辑器往返、只读渲染都不必特殊照顾。
 *
 * 段尾角标写成指向这份资料的书链接（`[[book:<id>?pos=<位置>]]`，不带别名——带别名的书链接
 * 是普通链接文字），位置值是阅读器给的 cfiRange 原样（para: / page: / epubcfi(…)）；
 * 转写稿没有位置就只写 `[[book:<id>]]`。块 id 必须落在行尾，所以角标排在 ` ^blockId` 之前。
 */

import { newBlockId, BLOCK_ID_TAIL } from './blockIds';
import { markUserEdit } from './pageAttribution';
import { readFile, writeFile } from './wikiService';
import { createExcerptPage } from '@/services/topics/createKnowledge';
import type { WikiIndex } from './wikiIndex';

export interface ExcerptEntry {
  /** 选中的原文；跨段选区压成一段 */
  text: string;
  /** 译文（在翻译气泡里点「存为摘录」才有） */
  translation?: string;
  bookId: string;
  /** 阅读器的 cfiRange 原样；空 = 这一条没有位置（转写稿） */
  position?: string;
}

/** 多段选区压成一段，并去掉行尾可能被误认成块 id 的 ` ^xxx` */
function flattenText(text: string): string {
  const one = text.replace(/\s*\r?\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return BLOCK_ID_TAIL.test(one) ? one.replace(BLOCK_ID_TAIL, '') : one;
}

/** 段尾的原文角标：与出处角标同一套渲染，点了跳回划这条时的位置 */
function excerptCitation(bookId: string, position?: string): string {
  return position ? `[[book:${bookId}?pos=${encodeURIComponent(position)}]]` : `[[book:${bookId}]]`;
}

/** 一条摘录的 markdown 片段（不带前后空行，拼接由 appendExcerpt 负责） */
export function formatExcerptEntry({ text, translation, bookId, position }: ExcerptEntry, blockId: string): string {
  const lines = [`${flattenText(text)} ${excerptCitation(bookId, position)} ^${blockId}`];
  const translated = translation?.trim();
  if (translated) lines.push(`译：${flattenText(translated)}`);
  return lines.join('\n\n');
}

/**
 * 追加一条摘录：索引里找这份资料的摘录页（没有就现建一页）→ 读全文 → 末尾追加 → 写盘 → 记归属。
 * 返回落到哪一页、这一条的块 id（EPUB 拿它当高亮 id，当页立刻有线）。
 */
export async function appendExcerpt(root: string, index: WikiIndex, { bookId, bookTitle, takenTitles, ...entry }: {
  bookId: string;
  bookTitle: string;
  text: string;
  translation?: string;
  position?: string;
  takenTitles: Iterable<string>;
}): Promise<{ rel: string; blockId: string }> {
  const existing = (index.bookIdToExcerpts.get(bookId) ?? []).find(rel => index.byRel.has(rel));
  const rel = existing ?? await createExcerptPage(root, { bookId, bookTitle, takenTitles });
  const blockId = newBlockId();
  const current = await readFile(root, rel);
  // 追加前确保文件以空行结束：不然新条目会粘到上一段上，变成同一个块
  const head = current.replace(/\s*$/, '');
  const content = `${head}\n\n${formatExcerptEntry({ ...entry, bookId }, blockId)}\n`;
  await writeFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响摘录 */ });
  return { rel, blockId };
}

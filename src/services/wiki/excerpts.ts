/**
 * excerpts — 阅读器里划出来的原文，追加到这份资料专属的摘录页（阅读器摘录 · 批 2）
 *
 * 一份资料一页，落在 `excerpts/<资料标题>.md`，页头与内容总结同一副（`book_id` 就是接缝）。
 * 一条摘录 = 原文（选区跨几段就写几段，每段各带自己的块 id，跨页引用要指得到每一段）
 * + 可选的「译：…」段，条目之间空一行，一律追加在文件末尾。格式是纯 markdown，编辑器往返、
 * 只读渲染都不必特殊照顾。
 *
 * 段尾角标写成指向这份资料的书链接（`[[book:<id>?pos=<位置>]]`，不带别名——带别名的书链接
 * 是普通链接文字），位置值是阅读器给的 cfiRange 原样（para: / page: / epubcfi(…)）；
 * 转写稿没有位置就只写 `[[book:<id>]]`。一条摘录只有一个位置，所以角标只挂在最后一段的段尾。
 * 块 id 必须落在行尾，所以角标排在 ` ^blockId` 之前。
 */

import { newBlockId, BLOCK_ID_TAIL } from './blockIds';
import { markUserEdit } from './pageAttribution';
import { readFile, writeFile } from './wikiService';
import { createExcerptPage } from '@/services/topics/createKnowledge';
import type { WikiIndex } from './wikiIndex';

export interface ExcerptEntry {
  /** 选中的原文；跨段选区按段落切开（见 splitExcerptParagraphs） */
  text: string;
  /** 译文（在翻译气泡里点「存为摘录」才有） */
  translation?: string;
  bookId: string;
  /** 阅读器的 cfiRange 原样；空 = 这一条没有位置（转写稿） */
  position?: string;
}

/** 一段之内的换行压成空格，并去掉行尾可能被误认成块 id 的 ` ^xxx` */
function flattenText(text: string): string {
  const one = text.replace(/\s*\r?\n\s*/g, ' ').replace(/[ \t]+/g, ' ').trim();
  return BLOCK_ID_TAIL.test(one) ? one.replace(BLOCK_ID_TAIL, '') : one;
}

/**
 * 选区文本切成段落：`sel.toString()` 在段落之间给的是 `\n` 或 `\n\n`，两种都当段界，
 * 首尾空白去掉、空段丢掉。
 *
 * 例外是 PDF：它每个文字行都给一个 `\n`，照段界切会碎成十几段，所以位置是 `page:` 时
 * 沿用老口径，整段选区合并成一段。
 */
export function splitExcerptParagraphs(text: string, position?: string): string[] {
  if (position?.startsWith('page:')) return [flattenText(text)].filter(Boolean);
  return text.split(/\r?\n/).map(flattenText).filter(Boolean);
}

/** 段尾的原文角标：与出处角标同一套渲染，点了跳回划这条时的位置 */
function excerptCitation(bookId: string, position?: string): string {
  return position ? `[[book:${bookId}?pos=${encodeURIComponent(position)}]]` : `[[book:${bookId}]]`;
}

/**
 * 一条摘录的 markdown 片段（不带前后空行，拼接由 appendExcerpt 负责）。
 * `blockIds` 与原文段一一对应，不够时就地补——段落没有块 id 会被跨页引用漏掉。
 */
export function formatExcerptEntry({ text, translation, bookId, position }: ExcerptEntry, blockIds: string[]): string {
  const paragraphs = splitExcerptParagraphs(text, position);
  const lines = (paragraphs.length ? paragraphs : ['']).map((paragraph, i, all) => {
    const citation = i === all.length - 1 ? excerptCitation(bookId, position) : '';
    return [paragraph, citation, `^${blockIds[i] ?? newBlockId()}`].filter(Boolean).join(' ');
  });
  const translated = translation?.trim();
  if (translated) lines.push(`译：${flattenText(translated)}`);
  return lines.join('\n\n');
}

/**
 * 追加一条摘录：索引里找这份资料的摘录页（没有就现建一页）→ 读全文 → 末尾追加 → 写盘 → 记归属。
 * 返回落到哪一页、每一段的块 id（`blockId` 是最后一段那个，EPUB 拿它当高亮 id，当页立刻有线）。
 */
export async function appendExcerpt(root: string, index: WikiIndex, { bookId, bookTitle, takenTitles, ...entry }: {
  bookId: string;
  bookTitle: string;
  text: string;
  translation?: string;
  position?: string;
  takenTitles: Iterable<string>;
}): Promise<{ rel: string; blockId: string; blockIds: string[] }> {
  const existing = (index.bookIdToExcerpts.get(bookId) ?? []).find(rel => index.byRel.has(rel));
  const rel = existing ?? await createExcerptPage(root, { bookId, bookTitle, takenTitles });
  const paragraphs = splitExcerptParagraphs(entry.text, entry.position);
  const blockIds = (paragraphs.length ? paragraphs : ['']).map(() => newBlockId());
  const current = await readFile(root, rel);
  // 追加前确保文件以空行结束：不然新条目会粘到上一段上，变成同一个块
  const head = current.replace(/\s*$/, '');
  const content = `${head}\n\n${formatExcerptEntry({ ...entry, bookId }, blockIds)}\n`;
  await writeFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响摘录 */ });
  return { rel, blockId: blockIds[blockIds.length - 1], blockIds };
}

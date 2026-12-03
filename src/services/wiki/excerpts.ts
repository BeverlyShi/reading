/**
 * excerpts — 阅读器里划出来的原文，追加到这份资料专属的摘录页（阅读器摘录 · 批 2）
 *
 * 一份资料一页，落在 `excerpts/<资料标题>.md`，页头写 `book_id`（就是接缝）。
 * 一条摘录 = 原文（选区跨几段就写几段，每段各带自己的块 id，跨页引用要指得到每一段）
 * + 可选的「译：…」段 + 可选的「笔记：…」段（阅读页高亮，见 highlights.ts），条目之间空一行，一律追加在文件末尾。格式是纯 markdown，编辑器往返、
 * 只读渲染都不必特殊照顾。
 *
 * 段尾角标写成指向这份资料的书链接（`[[book:<id>?pos=<位置>]]`，不带别名——带别名的书链接
 * 是普通链接文字），位置值是阅读器给的 cfiRange 原样（para: / page: / epubcfi(…)）；
 * 转写稿没有位置就只写 `[[book:<id>]]`。一条摘录只有一个位置，所以角标只挂在最后一段的段尾。
 * 块 id 必须落在行尾，所以角标排在 ` ^blockId` 之前。
 *
 * 主题即文件夹布局：摘录页落在原文文件旁边，叫 `<原文名> 摘录.md`，页头加 `type: excerpt`；
 * 原文还没落盘（没有 rel_path）的退回它所在主题的根（没有主题落 `待整理/`）。
 */

import { bookCitationRaw } from './bookReference';
import { newBlockId, BLOCK_ID_TAIL } from './blockIds';
import { markUserEdit } from './pageAttribution';
import { createFile, ensureDir, readFile, writeFile } from './wikiService';
import { safeFileName } from '@/services/sources/sourceFiles';
import { setFrontmatterScalar } from './frontmatter';
import { buildBookTopicIndex } from './topicBookIndex';
import { EXCERPT_FILE_SUFFIX, excerptRelForSource, INBOX_DIR, topicDirOf } from './wikiLayout';
import { isWikiLayoutV2 } from './wikiLayoutFlag';
import { createExcerptPage, excerptPageContent } from '@/services/topics/createKnowledge';
import { citationColor, normalizeNote, NOTE_PREFIX, type HighlightColor } from './highlights';
import type { WikiIndex } from './wikiIndex';

export interface ExcerptEntry {
  /** 选中的原文；跨段选区按段落切开（见 splitExcerptParagraphs） */
  text: string;
  /** 译文（在翻译气泡里点「存为摘录」才有） */
  translation?: string;
  bookId: string;
  /** 阅读器的 cfiRange 原样；空 = 这一条没有位置（转写稿） */
  position?: string;
  /** 高亮颜色（见 highlights.ts）；不给 = 默认黄 */
  color?: HighlightColor;
  /** 随手写的笔记，接在条目后面一段「笔记：」 */
  note?: string;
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

/**
 * 一条摘录的 markdown 片段（不带前后空行，拼接由 appendExcerpt 负责）。
 * `blockIds` 与原文段一一对应，不够时就地补——段落没有块 id 会被跨页引用漏掉。
 */
export function formatExcerptEntry({ text, translation, bookId, position, color, note }: ExcerptEntry, blockIds: string[]): string {
  const paragraphs = splitExcerptParagraphs(text, position);
  const lines = (paragraphs.length ? paragraphs : ['']).map((paragraph, i, all) => {
    const citation = i === all.length - 1 ? bookCitationRaw(bookId, position, { color: citationColor(color) }) : '';
    return [paragraph, citation, `^${blockIds[i] ?? newBlockId()}`].filter(Boolean).join(' ');
  });
  const translated = translation?.trim();
  // i18n-exception: 写进摘录页正文的固定前缀（落盘数据）
  if (translated) lines.push(`译：${flattenText(translated)}`);
  const noted = note ? normalizeNote(note) : '';
  if (noted) lines.push(`${NOTE_PREFIX}${noted}`);
  return lines.join('\n\n');
}

/** 新布局：一份资料的摘录页该落在哪（同名不论，见 createFolderExcerptPage） */
export function folderExcerptRel(index: Pick<WikiIndex, 'bookLocations' | 'byType' | 'byRel'>, bookId: string, bookTitle: string): string {
  const location = index.bookLocations?.get(bookId);
  if (location) return excerptRelForSource(location);
  const topicRel = buildBookTopicIndex(index).get(bookId)?.[0];
  const dir = (topicRel ? topicDirOf(topicRel) : null) ?? INBOX_DIR;
  return `${dir}/${safeFileName(bookTitle)}${EXCERPT_FILE_SUFFIX}.md`;
}

/** 摘录页撞上同名文件时最多往后试几个序号 */
const EXCERPT_NAME_TRIES = 20;

/** 新布局落一份资料的摘录页（原文旁边），同名依次试「… 摘录 2.md」；返回 rel */
async function createFolderExcerptPage(root: string, index: WikiIndex, bookId: string, bookTitle: string): Promise<string> {
  const target = folderExcerptRel(index, bookId, bookTitle);
  const dir = target.slice(0, target.lastIndexOf('/'));
  const base = target.slice(dir.length + 1, -'.md'.length);
  const content = setFrontmatterScalar(excerptPageContent(bookId), 'type', 'excerpt');
  await ensureDir(root, dir);
  let lastError: unknown;
  for (let n = 1; n <= EXCERPT_NAME_TRIES; n++) {
    const rel = `${dir}/${n === 1 ? base : `${base} ${n}`}.md`;
    try {
      await createFile(root, rel, content);
    } catch (e) {
      lastError = e;
      continue;
    }
    await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响新建 */ });
    return rel;
  }
  throw lastError instanceof Error ? lastError : new Error(`failed to create ${target}`);
}

/**
 * 追加一条摘录：索引里找这份资料的摘录页（没有就现建一页）→ 读全文 → 末尾追加 → 写盘 → 记归属。
 * 返回落到哪一页、每一段的块 id（`blockId` 是最后一段那个，阅读页拿它当高亮 id）。
 * `blockId` 给了就用它当最后一段的块 id：阅读页先把高亮画上、再在后台写盘，id 得事先定好。
 */
export async function appendExcerpt(root: string, index: WikiIndex, { bookId, bookTitle, takenTitles, blockId, ...entry }: {
  bookId: string;
  bookTitle: string;
  text: string;
  translation?: string;
  position?: string;
  color?: HighlightColor;
  note?: string;
  blockId?: string;
  takenTitles: Iterable<string>;
}): Promise<{ rel: string; blockId: string; blockIds: string[] }> {
  const existing = (index.bookIdToExcerpts.get(bookId) ?? []).find(rel => index.byRel.has(rel));
  const rel = existing ?? (isWikiLayoutV2(root)
    ? await createFolderExcerptPage(root, index, bookId, bookTitle)
    : await createExcerptPage(root, { bookId, bookTitle, takenTitles }));
  const paragraphs = splitExcerptParagraphs(entry.text, entry.position);
  const blockIds = (paragraphs.length ? paragraphs : ['']).map(() => newBlockId());
  if (blockId) blockIds[blockIds.length - 1] = blockId;
  const current = await readFile(root, rel);
  // 追加前确保文件以空行结束：不然新条目会粘到上一段上，变成同一个块
  const head = current.replace(/\s*$/, '');
  const content = `${head}\n\n${formatExcerptEntry({ ...entry, bookId }, blockIds)}\n`;
  await writeFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响摘录 */ });
  return { rel, blockId: blockIds[blockIds.length - 1], blockIds };
}

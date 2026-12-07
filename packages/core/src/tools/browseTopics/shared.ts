/** browse_topics · 共用零件：对外说法（页面类型 / 资料 / 主题三态）、资料短 ID、正文处理、关键词匹配、
 * 路径与类型筛选的小工具、PDF 页码标记。别的工具（manage_files、edit_page 等）也从这里取。 */

import { bookTextFromChapters, type BookToc } from '../bookChapters.js';
import { collapseModules } from '../moduleFold.js';
import { pick, type Bilingual } from '../lang.js';
import { stripCode } from '../pickNamed.js';
import { toPlainText } from '../plainText.js';
import { wikiLinkText, WIKI_LINK_INNER } from '../../wikiMarkup.js';
import {
  McpToolError, type McpUiLanguage, type McpWikiPageType, type McpBook, type McpWikiPage, type McpBookPage,
  type McpToolDeps,
} from '../types.js';

/** 第 4 档读资料的字符上限：与 browse_library 第 3 档同一档位，模型已经会用那套分页字段 */
export const RAW_DEFAULT_CHARS = 20_000;
export const RAW_MAX_CHARS = 50_000;
/** 搜索单次最多几个命中（PRD：默认 20，超出尾行说怎么缩小范围） */
export const SEARCH_LIMIT = 20;
/** 一个命中最多给几段片段，每段命中词前后各留多少字 */
const SNIPPET_MAX = 3;
const SNIPPET_PAD = 40;
/** 详细档里每张页面那一句摘要的长度 */
const SUMMARY_MAX = 80;
/** 少于这个字数的 query 拒绝：一个字的子串会把整库都命中，答案等于没答 */
export const MIN_QUERY_CHARS = 2;

/** 「待整理」那一档：还没放进主题的那些资料（app 里侧栏「待整理」那张列表），用字面值传 */
export const UNCATEGORIZED = '待整理';
/** 「待整理」的英文显示名；入参旧名「未归类」与 To sort / Unsorted / Uncategorized（不分大小写）也认 */
const UNCATEGORIZED_EN = 'To sort';

/** topic 入参是不是「待整理」 */
export function isUncategorized(name: string): boolean {
  const text = name.trim();
  return text === UNCATEGORIZED || ['未归类', 'to sort', 'unsorted', 'uncategorized'].includes(text.toLowerCase());
}

/** 主题名的显示：内部一律用中文值，只有「待整理」按界面语言换说法 */
export const topicLabel = (name: string, lang: McpUiLanguage) =>
  (name === UNCATEGORIZED ? pick(lang, { zh: UNCATEGORIZED, en: UNCATEGORIZED_EN }) : name);

/**
 * 页头的三态 → 对外文案（同 app 的 wikiVisuals.STATUS_LABEL，工具面统一说界面那套话）。
 * 中文文案也是 status 参数的枚举值；英文界面下出参换成术语表的英文说法（与 manage_topics 一致），入参两种都认。
 */
const STATUS_LABEL: Record<string, string> = {
  '未解答': '待研究',
  '部分回答': '研究中',
  '已回答': '阶段完成',
};

/** 三态的英文说法（术语表）：英文界面下的出参文案，也是 status 入参的别名 */
const STATUS_LABEL_EN: Record<string, string> = {
  '未解答': 'To research',
  '部分回答': 'In progress',
  '已回答': 'Done for now',
};

/** 总览的分组顺序：手头在做的排最前，做完的沉底 */
export const STATUS_ORDER = ['部分回答', '未解答', '已回答'];

/** 页面类型 → 对外说法（术语表那张表，全工具按它说话）：output 与遗留的 source 页都叫「页面」 */
export const PAGE_TYPE_LABEL: Record<McpWikiPageType, string> = {
  question: '主题',
  source: '页面',
  excerpt: '摘录',
  output: '页面',
};

/** 资料（书库里的一份）的对外说法 */
export const BOOK_KIND = '资料';

/** kind 的旧值与老说法 → 现行枚举值：原文当资料；总结、概念、实体及更早的「主题总结」「总结页」「主题页」「文档」当页面 */
const LEGACY_KIND_ALIASES: Record<string, string> = {
  '原文': BOOK_KIND,
  '总结': '页面',
  '概念': '页面',
  '实体': '页面',
  '主题总结': '页面',
  '总结页': '页面',
  '概念页': '页面',
  '实体页': '页面',
  '主题页': '页面',
  '文档': '页面',
};

/** kind 的英文说法（术语表，不分大小写）→ 枚举值；kind 的枚举值本身仍是中文 */
const KIND_ALIASES_EN: Record<string, string> = {
  'topic': '主题',
  'source': BOOK_KIND,
  'book': BOOK_KIND,
  'page': '页面',
  'summary': '页面',
  'summary page': '页面',
  'source summary page': '页面',
  'topic summary': '页面',
  'concept': '页面',
  'entity': '页面',
  'excerpt': '摘录',
};

/** kind 入参的旧值、老说法与英文说法换成现行的枚举值，其余原样返回 */
export function canonicalKind(text: string): string {
  return LEGACY_KIND_ALIASES[text.trim()] ?? KIND_ALIASES_EN[text.trim().toLowerCase()] ?? text;
}

/** kind 的四个固定值 */
const KINDS = ['主题', BOOK_KIND, '页面', '摘录'];

/** 页面那两类 kind → 页面类型；「页面」包含 output 与遗留的 source 页。「主题」「资料」不在这张表里 */
export const KIND_TYPES: Record<string, McpWikiPageType[]> = {
  '页面': ['output', 'source'],
  '摘录': ['excerpt'],
};

/** 不传 kind 时搜的全部页面类型（主题没有正文，不在其中） */
export const ALL_PAGE_TYPES: McpWikiPageType[] = ['output', 'source', 'excerpt'];

/** 资料格式 → 对外说法；表外的格式原样透出（core 不枚举 books.format） */
export const BOOK_TYPE_LABEL: Record<string, Bilingual> = {
  article: { zh: '网页', en: 'Web page' },
  transcript: { zh: '音视频', en: 'Audio/video' },
  epub: { zh: 'EPUB', en: 'EPUB' },
  pdf: { zh: 'PDF', en: 'PDF' },
  image: { zh: '图片', en: 'Image' },
  // 照片集是一个装着照片的文件夹，对外和单张图片同一种格式
  photos: { zh: '图片', en: 'Image' },
  file: { zh: '文件', en: 'File' },
};

/** 没有正文的资料格式：图片（含照片集）与 app 解析不了的「文件」，搜索只按文件名命中，read 只给文件卡片 */
export const NO_TEXT_FORMATS = ['image', 'photos', 'file'];

/** 资料读不到正文的状态（音视频的四种转写状态见 tools/transcript） */
export const NO_RAW_TEXT: Bilingual = { zh: '无可读正文', en: 'No readable text' };

/** 并列项的分隔：中文顿号，英文逗号 */
export const listSep = (lang: McpUiLanguage) => pick(lang, { zh: '、', en: ', ' });

// ── 小零件 ──────────────────────────────────────────────────────────────────

/** 资料短 ID：模型抄一遍不容易抄错，前缀唯一就够定位（同 check_feeds 的条目短 ID 的思路） */
export function bookShortId(id: string): string {
  return `b_${id.slice(0, 6)}`;
}

export const bookTypeLabel = (book: McpBook, lang: McpUiLanguage) => {
  const label = BOOK_TYPE_LABEL[book.format];
  return label ? pick(lang, label) : book.format;
};

/** 音视频还没有文字稿（转写中 / 转写失败 / 未转写）：读不到正文，也不进资料搜索 */
export const transcriptPending = (book: McpBook) => book.format === 'transcript' && !book.transcriptReady;

/** 页头值 → 对外文案（manage_topics 的出参也用它，三态只翻译一遍） */
export const topicStatusLabel = (raw?: string, lang: McpUiLanguage = 'zh') => {
  const value = STATUS_LABEL[raw ?? ''] ? raw ?? '' : '未解答';
  return lang === 'en' ? STATUS_LABEL_EN[value] : STATUS_LABEL[value];
};

/**
 * status 入参 → 页头值；界面文案与页头值都收（模型会照返回里的文案原样传回来），
 * 英文说法（To research / In progress / Done for now，不分大小写）也认。lang 只管报错用哪种语言。
 */
export function topicStatusValue(raw: string, lang: McpUiLanguage = 'zh'): string {
  const text = raw.trim();
  if (!text) return '';
  const found = Object.entries(STATUS_LABEL)
    .find(([value, label]) => label === text || value === text
      || STATUS_LABEL_EN[value].toLowerCase() === text.toLowerCase());
  if (found) return found[0];
  throw new McpToolError(pick(lang, {
    zh: `status「${raw}」认不出来。接受的写法：${Object.values(STATUS_LABEL).join(' / ')}。`,
    en: `Unrecognized status "${raw}". Accepted values: ${Object.values(STATUS_LABEL).join(' / ')} `
      + `(the fixed values meaning ${Object.values(STATUS_LABEL_EN).join(' / ')}).`,
  }));
}

/** 一张页面挂在哪几份资料上：来源页 / 摘录写 book_id，老页面页头的 book_ids 也算 */
export function pageBookIds(page: McpWikiPage): string[] {
  return [...new Set([...(page.bookId ? [page.bookId] : []), ...(page.bookIds ?? [])])];
}

/**
 * 正文里 `[[book:<id>]]` 指到的资料 id，按出现顺序去重（代码里的是字面量，不算）。
 * 总结与资料的关系靠它：总结的页头没有 book 字段（同 app 迁移 migrateSourcePages 的口径）。
 */
export function bookLinkIds(body: string): string[] {
  const ids: string[] = [];
  for (const matched of stripCode(body).matchAll(/\[\[book:([^\]|#?\s]+)/gi)) {
    if (!ids.includes(matched[1])) ids.push(matched[1]);
  }
  return ids;
}

/** 去页头：wiki 页面的正文从第二个 `---` 之后开始（同前端 splitFrontmatter 的口径） */
export function wikiBody(markdown: string): string {
  const matched = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(markdown);
  return (matched ? markdown.slice(matched[0].length) : markdown).trim();
}

/** 段尾的块 id `^xxxx`（同前端 blockIds.BLOCK_ID_TAIL），精简档去掉、搜索前也要去掉 */
const BLOCK_ID_TAIL = /[ \t]\^[a-z0-9]{4,12}[ \t]*$/gm;

export function stripBlockIds(body: string): string {
  return body.replace(BLOCK_ID_TAIL, '');
}

/** 正文首段的一句摘要（详细档每张页加一句），已去掉标题行与 wiki 链接语法；模块占位、资料链接行不算一段 */
export function firstParagraph(body: string): string {
  const para = stripBlockIds(collapseModules(body).text)
    .split(/\n{2,}/)
    .map(block => block.trim())
    // 总结开头那一行资料链接 `[[book:…]]` 不算一段
    .find(block => block && !block.startsWith('#') && !/^\[reading-module m\d+/.test(block)
      && !/^(\[\[book:[^\]]*\]\]\s*)+$/.test(block)) ?? '';
  const text = para.replace(new RegExp(String.raw`\[\[(${wikiLinkText('|')})(\|${WIKI_LINK_INNER})?\]\]`, 'g'), '$1').replace(/\s+/g, ' ').trim();
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX)}…` : text;
}

// ── 关键词匹配 ──────────────────────────────────────────────────────────────

/**
 * query → 要命中的词。空格分隔的多个词是 AND，引号（中英文都收）括起的按整句算一个词。
 * 字面子串匹配，中英文同一套，不分词、不做语义——PRD 决策 11。
 */
export function parseTerms(query: string): string[] {
  const terms: string[] = [];
  for (const matched of query.matchAll(/"([^"]*)"|“([^”]*)”|「([^」]*)」|(\S+)/g)) {
    const term = (matched[1] ?? matched[2] ?? matched[3] ?? matched[4] ?? '').trim();
    if (term) terms.push(term);
  }
  return terms;
}

export interface Snippet {
  text: string;
  /** 只有资料的片段带偏移：接着读正文时填进 offset 直接跳到这一段 */
  offset?: number;
  /** 只有存了逐页文字的 PDF 带：片段在第几页 */
  page?: number;
}

interface TextMatch {
  count: number;
  snippets: Snippet[];
}

/** 一个词在文本里的全部起点（大小写不敏感，偏移按原文算） */
function positionsOf(haystack: string, term: string): number[] {
  const found: number[] = [];
  if (!term) return found;
  let at = haystack.indexOf(term);
  while (at >= 0) {
    found.push(at);
    at = haystack.indexOf(term, at + term.length);
  }
  return found;
}

/**
 * 文本 × 词表 → 命中。**一个词没命中就整体不算命中**（多词 AND）。
 * 片段按命中位置排序取前三段，命中词用【】括起来，模型一眼看得出命中的是哪一处。
 */
export function matchText(text: string, terms: readonly string[], withOffset = false): TextMatch | null {
  if (!text || terms.length === 0) return null;
  const haystack = text.toLowerCase();
  const spots: Array<{ at: number; len: number }> = [];
  let count = 0;
  for (const term of terms) {
    const found = positionsOf(haystack, term.toLowerCase());
    if (found.length === 0) return null;
    count += found.length;
    for (const at of found) spots.push({ at, len: term.length });
  }
  const snippets = spots
    .sort((a, b) => a.at - b.at)
    .slice(0, SNIPPET_MAX)
    .map(spot => {
      const from = Math.max(0, spot.at - SNIPPET_PAD);
      const to = Math.min(text.length, spot.at + spot.len + SNIPPET_PAD);
      const body = `${from > 0 ? '…' : ''}${text.slice(from, spot.at)}`
        + `【${text.slice(spot.at, spot.at + spot.len)}】`
        + `${text.slice(spot.at + spot.len, to)}${to < text.length ? '…' : ''}`;
      return { text: body.replace(/\s+/g, ' ').trim(), ...(withOffset ? { offset: spot.at } : {}) };
    });
  return { count, snippets };
}

// ── 取数与作用域 ────────────────────────────────────────────────────────────

const APP_OFF_NOTE: Bilingual = {
  zh: 'Reading app 未在运行，wiki 页面读不到，下面只有资料库那一侧的信息。',
  en: 'The Reading app is not running, so wiki pages cannot be read; below is only what the library side has. ',
};
/** 降级那一侧的主题是合并前的旧分组，用户后来新建的主题根本不在表里，别让模型当成全部 */
const LEGACY_NOTE: Bilingual = {
  zh: '主题按旧的分组表列出，可能与用户在 app 里看到的主题不一致。',
  en: 'Topics are listed from the old grouping table and may differ from what the user sees in the app. ',
};

/** app 没开时的 data_note：两句固定说明 + 这一档自己的那句（可无） */
export function appOffNote(lang: McpUiLanguage, extra?: Bilingual): string {
  return `${pick(lang, APP_OFF_NOTE)}${pick(lang, LEGACY_NOTE)}${extra ? pick(lang, extra) : ''}`.trim();
}

// ── 路径（助手工具改版批 2）：list 按路径列、search 限定位置、read 的文件卡片 ──────────

/** type 入参：三种文件类型之一，或一种资料格式（格式的中文说法与 BOOK_TYPE_LABEL 对齐） */
interface TypeFilter {
  /** 资料 / 页面 / 摘录 */
  kind?: string;
  /** 资料格式的中文说法：网页 / PDF / EPUB / 音视频 / 图片 / 文件 */
  format?: string;
  /** 回显用：入参归一后的值 */
  label: string;
}

/** 三种文件类型（type 入参 / list 每行的 type） */
const FILE_KINDS = [BOOK_KIND, '页面', '摘录'];
/** list 每行的 type：文件夹 */
export const FOLDER_KIND = '文件夹';
/** 资料格式的中文说法，顺序即报错里列的顺序 */
const FORMAT_LABELS = ['网页', 'PDF', 'EPUB', '音视频', '图片', '文件'];
/** 格式的英文与 books.format 原值 → 中文说法（不分大小写） */
const FORMAT_ALIASES: Record<string, string> = {
  'web page': '网页', 'webpage': '网页', 'web': '网页', 'article': '网页',
  'pdf': 'PDF', 'epub': 'EPUB',
  'audio/video': '音视频', 'audio': '音视频', 'video': '音视频', 'transcript': '音视频',
  'image': '图片', 'images': '图片', 'photo': '图片', 'photos': '图片',
  'file': '文件', 'files': '文件',
};

export function typeArg(raw: string, lang: McpUiLanguage): TypeFilter | null {
  const text = raw.trim();
  if (!text) return null;
  const kind = canonicalKind(text);
  if (FILE_KINDS.includes(kind)) return { kind, label: kind };
  const format = FORMAT_LABELS.find(label => label.toLowerCase() === text.toLowerCase()) ?? FORMAT_ALIASES[text.toLowerCase()];
  if (format) return { format, label: format };
  throw new McpToolError(pick(lang, {
    zh: `type「${raw}」认不出来。可选：${[...FILE_KINDS, ...FORMAT_LABELS].join(' / ')}。`,
    en: `Unrecognized type "${raw}". Options: ${[...FILE_KINDS, ...FORMAT_LABELS].join(' / ')} `
      + '(Source / Page / Excerpt, or a Source format: web page / PDF / EPUB / audio-video / image / file).',
  }));
}

/** 资料格式的中文说法（筛选按它比）；表外的格式原样 */
export const formatZh = (format: string) => BOOK_TYPE_LABEL[format]?.zh ?? format;

/** 人话的文件大小：2.1 MB */
export function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`;
}

/** 文件夹的「大小」：里面有几项 */
export const folderSize = (count: number, lang: McpUiLanguage) =>
  pick(lang, { zh: `${count} 项`, en: `${count} item${count === 1 ? '' : 's'}` });

/** 本机时区的日期 YYYY-MM-DD；没有时间返回 undefined */
export function localDay(ms: number | null | undefined): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined;
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** PDF 一次最多读几页 */
export const PDF_PAGES_MAX = 20;

/** 页码 → 区间文字：[1, 5, 6, 7] → "1, 5-7" */
export function pageRanges(pages: readonly number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1;
    parts.push(j === i ? String(sorted[i]) : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return parts.join(', ');
}

/** pages 参数 → 要读的页码（升序去重）：认 "5"、"30-40"、"1,3,5-7"；超过页数的页码另报 */
export function parsePagesArg(
  raw: string,
  pageCount: number,
  lang: McpUiLanguage,
): { pages: number[]; rest: number[]; outside: boolean } {
  const text = raw
    .replace(/[，、；;]/g, ',')
    .replace(/[–—~～]|至|到/g, '-')
    .replace(/第|页|pages?|p\./gi, '')
    .replace(/\s+/g, '');
  const parts = text.split(',').filter(Boolean);
  const bad = () => new McpToolError(pick(lang, {
    zh: `pages「${raw}」认不出来。写一页如 "5"，一段如 "30-40"，几段用逗号隔开如 "1,3,5-7"。`,
    en: `Unrecognized pages "${raw}". Write one page as "5", a range as "30-40", several with commas as "1,3,5-7".`,
  }));
  if (parts.length === 0) throw bad();
  const wanted = new Set<number>();
  let outside = false;
  for (const part of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) throw bad();
    let from = Number(m[1]);
    let to = m[2] ? Number(m[2]) : from;
    if (from > to) [from, to] = [to, from];
    if (from < 1 || to > pageCount) outside = true;
    for (let n = Math.max(1, from); n <= Math.min(to, pageCount); n += 1) wanted.add(n);
  }
  const all = [...wanted].sort((a, b) => a - b);
  if (all.length === 0) {
    throw new McpToolError(pick(lang, {
      zh: `这份 PDF 只有 ${pageCount} 页，pages「${raw}」不在里面。`,
      en: `This PDF has only ${pageCount} pages; pages "${raw}" is outside it.`,
    }));
  }
  return { pages: all.slice(0, PDF_PAGES_MAX), rest: all.slice(PDF_PAGES_MAX), outside };
}

/** 每页文字前面的页码标记 */
export const pageMark = (page: number, lang: McpUiLanguage) => pick(lang, { zh: `[第 ${page} 页]`, en: `[Page ${page}]` });

/** 带页码标记的全文：每页前面一行标记，没字的页也留标记；starts 是每页标记在全文里的起点（读和搜共用这把尺子） */
interface PagedText {
  text: string;
  pages: number[];
  starts: number[];
}

export function pagedText(pages: readonly McpBookPage[], lang: McpUiLanguage): PagedText {
  const blank = pick(lang, { zh: '（这一页没有文字）', en: '(no text on this page)' });
  let text = '';
  const starts: number[] = [];
  pages.forEach((page, i) => {
    if (i > 0) text += '\n\n';
    starts.push(text.length);
    text += `${pageMark(page.page, lang)}\n${page.hasText ? page.text : blank}`;
  });
  return { text, pages: pages.map(page => page.page), starts };
}

/** 全文里某个位置落在第几页 */
export function pageAt(paged: PagedText, offset: number): number | undefined {
  let found: number | undefined;
  for (let i = 0; i < paged.starts.length && paged.starts[i] <= offset; i += 1) found = paged.pages[i];
  return found;
}

/** PDF 的逐页文字（取不到 / 没存 = 空数组） */
export async function bookPages(book: McpBook, deps: McpToolDeps): Promise<McpBookPage[]> {
  if (book.format !== 'pdf' || !deps.listBookPages) return [];
  return deps.listBookPages(book.id).catch(() => []);
}

/** 搜索用：有字的 PDF 按带页码标记的全文搜（片段能报页码，偏移与 read 同一把尺子）；没存逐页文字或全书没字返回 null */
export async function searchablePdf(book: McpBook, deps: McpToolDeps, lang: McpUiLanguage): Promise<PagedText | null> {
  const pages = await bookPages(book, deps);
  if (!pages.some(page => page.hasText)) return null;
  return pagedText(pages, lang);
}

export function kindArg(raw: string, lang: McpUiLanguage): string {
  const text = canonicalKind(raw.trim());
  if (!text) return '';
  if (!KINDS.includes(text)) {
    throw new McpToolError(pick(lang, {
      zh: `kind「${raw}」认不出来。可选：${KINDS.join(' / ')}。`,
      en: `Unrecognized kind "${raw}". Options: ${KINDS.join(' / ')}.`,
    }));
  }
  return text;
}

/** 资料的短 ID / 完整 id 前缀直接认（`b_` 可省）；认不出返回 null，交给按标题匹配 */
export function bookById(ref: string, books: readonly McpBook[], lang: McpUiLanguage): McpBook | null {
  const needle = ref.trim().replace(/^b_/i, '').toLowerCase();
  if (!/^[a-z0-9-]{4,}$/i.test(needle)) return null;
  const byId = books.filter(book => book.id.toLowerCase().startsWith(needle));
  if (byId.length === 1) return byId[0];
  if (byId.length > 1) {
    throw new McpToolError(pick(lang, {
      zh: `短 ID「${ref}」匹配到多份资料：${byId.map(book => `${bookShortId(book.id)}（${book.title}）`).join('、')}。`
        + '照清单里的完整短 ID 再传一次。',
      en: `The short ID "${ref}" matches several sources: `
        + `${byId.map(book => `${bookShortId(book.id)} (${book.title})`).join(', ')}. `
        + 'Pass the full short ID from the list again.',
    }));
  }
  return null;
}

/** 资料的纯文本：content_raw / 转写；都没有（EPUB）就用切好的章节拼，带上目录 */
export async function bookPlainText(
  bookId: string,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<{ text: string; toc?: BookToc[] }> {
  const raw = toPlainText(await deps.getBookRawText(bookId, lang));
  if (raw || !deps.listBookChapters) return { text: raw };
  const chapters = await deps.listBookChapters(bookId).catch(() => []);
  if (chapters.length === 0) return { text: '' };
  return bookTextFromChapters(chapters);
}

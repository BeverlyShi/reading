/**
 * tools/browseTopics.ts — browse_topics 的工具语义层：主题 tab 的唯一读入口。
 *
 * action 必传、四选一（工具面 V3 批 4）：list = 列清单（什么都不传 = 主题清单）、search = 关键词找、
 * read = 读一篇（资料与页面同一入口）、map = 以一篇为中心的关系图（原 get_relation_map，见 topicMap.ts）。
 * 模块写作规范已从这里下架，改成「交互模块写作规范」skill。这个 action 用不上的参数传了就忽略，
 * 并在返回里说清忽略了谁——模型偶尔会把上一轮的参数原样带上，静默忽略它只会让它以为答的是另一个问题。
 *
 * kind 四个固定值：主题 / 资料 / 页面 / 摘录。core 里的页面类型不变，对外 output / concept / entity
 * 与遗留的 source 页一律叫「页面」；旧值「原文」当资料、「总结」「概念」「实体」当页面，静默照认。
 *
 * 取数分两侧：**主题的真源是 wiki 里的主题文件**（question 页：新布局是主题文件夹里的 `主题.tiptap.json`，老布局在 questions/ 下），一个主题名下的
 * 资料 = 主题页头 book_ids（app 侧算好的 materialBookIds）。单一归属：一份资料只属于一个主题，
 * 正文里的 `[[book:…]]` 只是引用、不算归属；资料来自 books 表（两个宿主都读得到）。
 * wiki 页面来自 McpToolDeps 里带 `?` 的 listWikiPages / readWikiPage，那是 **app 独有的能力**
 * （wiki 业务代码全在前端）。字段缺席 = app 没开，四档各自降级并在返回里注明，不当故障报：
 * 降级时主题只能按合并前的旧分组表（topics + books.topic_id）列，用户后来新建的主题不在里面，
 * 所以返回里必须说清「可能与 app 里的主题不一致」。
 *
 * 纯函数，取数一律走 deps。
 */

import {
  asString, boolArg, ignoredArgsText, isoTime, missingArgError, readActionArg, spanArg, unusedArgs, withIgnored, type ReadAction,
} from './args.js';
import { formatArg } from './format.js';
import { bookTextFromChapters, type BookToc } from './bookChapters.js';
import { matchByName } from './fuzzy.js';
import { collapseModules, moduleId, moduleListText } from './moduleFold.js';
import { pick, type Bilingual } from './lang.js';
import {
  INBOX_DIR, TOPIC_FILE, baseName, entryTypeLabel, parentDir, resolveEntry, topicOfRel,
  type EntrySources, type ResolvedEntry,
} from './resolveEntry.js';
import {
  localMinute, ownedByTopic, pickNamed, stripCode, topicOwnerText, unmatchedText, wikiPageFacts, type CandidateFacts,
} from './pickNamed.js';
import { toPlainText } from './plainText.js';
import { listTier, paginateText, truncateList } from './truncate.js';
import { topicMap } from './topicMap.js';
import {
  formatClock, transcriptDurationMs, transcriptPendingNote, transcriptStatus, withTranscribeStates, TRANSCRIPT_STATUS_LABEL,
} from './transcript.js';
import { WIKI_LINK_INNER, wikiLinkText } from '../wikiMarkup.js';
import { parseIndentedModuleFence } from '../wikiModuleFence.js';
import {
  McpToolError,
  type McpBook,
  type McpBookPage,
  type McpToolImage,
  type McpTopic,
  type McpToolDeps,
  type McpAlias,
  type McpUiLanguage,
  type McpWikiEntry,
  type McpWikiPage,
  type McpWikiPageType,
} from './types.js';

/** 第 4 档读资料的字符上限：与 browse_library 第 3 档同一档位，模型已经会用那套分页字段 */
const RAW_DEFAULT_CHARS = 20_000;
const RAW_MAX_CHARS = 50_000;
/** 搜索单次最多几个命中（PRD：默认 20，超出尾行说怎么缩小范围） */
const SEARCH_LIMIT = 20;
/** 一个命中最多给几段片段，每段命中词前后各留多少字 */
const SNIPPET_MAX = 3;
const SNIPPET_PAD = 40;
/** 详细档里每张页面那一句摘要的长度 */
const SUMMARY_MAX = 80;
/** 少于这个字数的 query 拒绝：一个字的子串会把整库都命中，答案等于没答 */
const MIN_QUERY_CHARS = 2;

/** 「待整理」那一档：还没放进主题的那些资料（app 里侧栏「待整理」那张列表），用字面值传 */
const UNCATEGORIZED = '待整理';
/** 「待整理」的英文显示名；入参旧名「未归类」与 To sort / Unsorted / Uncategorized（不分大小写）也认 */
const UNCATEGORIZED_EN = 'To sort';

/** topic 入参是不是「待整理」 */
export function isUncategorized(name: string): boolean {
  const text = name.trim();
  return text === UNCATEGORIZED || ['未归类', 'to sort', 'unsorted', 'uncategorized'].includes(text.toLowerCase());
}

/** 主题名的显示：内部一律用中文值，只有「待整理」按界面语言换说法 */
const topicLabel = (name: string, lang: McpUiLanguage) =>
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
const STATUS_ORDER = ['部分回答', '未解答', '已回答'];

/** 页面类型 → 对外说法（术语表那张表，全工具按它说话）：output / concept / entity 与遗留的 source 页都叫「页面」 */
export const PAGE_TYPE_LABEL: Record<McpWikiPageType, string> = {
  question: '主题',
  source: '页面',
  excerpt: '摘录',
  concept: '页面',
  entity: '页面',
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

/** 页面那两类 kind → 页面类型；「页面」包含 output / concept / entity 与遗留的 source 页。「主题」「资料」不在这张表里 */
const KIND_TYPES: Record<string, McpWikiPageType[]> = {
  '页面': ['output', 'source', 'concept', 'entity'],
  '摘录': ['excerpt'],
};

/** 不传 kind 时搜的全部页面类型（主题没有正文，不在其中） */
const ALL_PAGE_TYPES: McpWikiPageType[] = ['output', 'source', 'concept', 'entity', 'excerpt'];

/** 资料格式 → 对外说法；表外的格式原样透出（core 不枚举 books.format） */
const BOOK_TYPE_LABEL: Record<string, Bilingual> = {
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
const NO_TEXT_FORMATS = ['image', 'photos', 'file'];

/** 资料读不到正文的状态（音视频的四种转写状态见 tools/transcript） */
const NO_RAW_TEXT: Bilingual = { zh: '无可读正文', en: 'No readable text' };

/** 并列项的分隔：中文顿号，英文逗号 */
const listSep = (lang: McpUiLanguage) => pick(lang, { zh: '、', en: ', ' });

// ── 小零件 ──────────────────────────────────────────────────────────────────

/** 资料短 ID：模型抄一遍不容易抄错，前缀唯一就够定位（同 check_feeds 的条目短 ID 的思路） */
export function bookShortId(id: string): string {
  return `b_${id.slice(0, 6)}`;
}

const bookTypeLabel = (book: McpBook, lang: McpUiLanguage) => {
  const label = BOOK_TYPE_LABEL[book.format];
  return label ? pick(lang, label) : book.format;
};

/** 音视频还没有文字稿（转写中 / 转写失败 / 未转写）：读不到正文，也不进资料搜索 */
const transcriptPending = (book: McpBook) => book.format === 'transcript' && !book.transcriptReady;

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

/** 一张页面挂在哪几份资料上：来源页 / 摘录写 book_id，概念页 / 实体页写 book_ids */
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
function firstParagraph(body: string): string {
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
function appOffNote(lang: McpUiLanguage, extra?: Bilingual): string {
  return `${pick(lang, APP_OFF_NOTE)}${pick(lang, LEGACY_NOTE)}${extra ? pick(lang, extra) : ''}`.trim();
}

/**
 * 一次调用要用的全套取数。**pages 在场 = app 在跑**：主题一律取 question 页（真源），
 * 归属读主题文件算出来的 materialBookIds；pages 缺席才回落到 topics 表 + books.topic_id。
 */
interface TopicWorld {
  books: McpBook[];
  /** 全库 wiki 页面；null = app 没开 */
  pages: McpWikiPage[] | null;
  /** 主题 = question 页；app 没开时是空的 */
  questions: McpWikiPage[];
  /** 旧分组表，只有 app 没开时才当主题用 */
  topics: McpTopic[];
}

async function loadWorld(deps: McpToolDeps): Promise<TopicWorld> {
  const [books, topics, pages] = await Promise.all([
    deps.listBooks().then(list => withTranscribeStates(list, deps)),
    deps.listTopics(),
    deps.listWikiPages ? deps.listWikiPages() : Promise.resolve(null),
  ]);
  return { books, topics, pages, questions: (pages ?? []).filter(page => page.type === 'question') };
}

/** 一个主题名下的资料，顺序照书库 */
function booksOfQuestion(question: McpWikiPage, books: readonly McpBook[]): McpBook[] {
  const ids = new Set(question.materialBookIds ?? []);
  return books.filter(book => ids.has(book.id));
}

/** 一份资料属于哪个主题：单一归属，正常至多一个（数组只为容错存量脏数据）；一个都不属于就是未归类 */
function bookTopics(book: McpBook, world: TopicWorld): string[] {
  if (world.pages) {
    const names = world.questions
      .filter(page => (page.materialBookIds ?? []).includes(book.id))
      .map(page => page.title);
    return names.length > 0 ? names : [UNCATEGORIZED];
  }
  return [world.topics.find(topic => topic.id === book.topicId)?.name ?? UNCATEGORIZED];
}

/** 不属于任何主题的资料 */
function uncategorizedBooks(world: TopicWorld): McpBook[] {
  if (!world.pages) return world.books.filter(book => !book.topicId);
  const owned = new Set(world.questions.flatMap(page => page.materialBookIds ?? []));
  return world.books.filter(book => !owned.has(book.id));
}

/** 一个主题的取值域：主题本身 + 它名下的资料；未归类没有主题 */
interface TopicScope {
  name: string;
  /** 主题文件那一行；未归类与降级时为 null */
  question: McpWikiPage | null;
  /** 旧分组表那一行，只有降级时才有 */
  legacy: McpTopic | null;
  books: McpBook[];
  /** 未归类是个伪主题：只有资料清单，没有「以主题为中心」那一层 */
  uncategorized: boolean;
}

/** 主题（或旧分组）那一行 → 作用域 */
function scopeOfQuestion(question: McpWikiPage, world: TopicWorld): TopicScope {
  return {
    name: question.title,
    question,
    legacy: null,
    books: booksOfQuestion(question, world.books),
    uncategorized: false,
  };
}

function scopeOfLegacy(legacy: McpTopic, world: TopicWorld): TopicScope {
  return {
    name: legacy.name,
    question: null,
    legacy,
    books: world.books.filter(book => book.topicId === legacy.id),
    uncategorized: false,
  };
}

/** 全部主题的作用域，按总览的顺序 */
function allScopes(world: TopicWorld): TopicScope[] {
  return world.pages
    ? world.questions.map(question => scopeOfQuestion(question, world))
    : world.topics.map(legacy => scopeOfLegacy(legacy, world));
}

/** topic 入参 → 作用域。未归类是字面值（英文说法也认），其余按主题名模糊匹配，不命中给候选不乱选 */
function resolveTopic(name: string, world: TopicWorld, lang: McpUiLanguage): TopicScope {
  const noun = pick(lang, { zh: '主题', en: 'topic' });
  if (isUncategorized(name)) {
    return {
      name: UNCATEGORIZED,
      question: null,
      legacy: null,
      books: uncategorizedBooks(world),
      uncategorized: true,
    };
  }
  if (world.pages) {
    const match = matchByName(name, world.questions, page => page.title);
    if (!match.hit) throw new McpToolError(unmatchedText(lang, noun, name, match, page => page.title));
    return scopeOfQuestion(match.hit, world);
  }
  const match = matchByName(name, world.topics, item => item.name);
  if (!match.hit) throw new McpToolError(unmatchedText(lang, noun, name, match, item => item.name));
  return scopeOfLegacy(match.hit, world);
}

/** 一个主题下的 wiki 页面：挂在它名下资料上的摘录 / 遗留 source 页 + 属于它的页面（output / concept / entity） */
function pagesOfTopic(scope: TopicScope, pages: readonly McpWikiPage[]): McpWikiPage[] {
  const bookIds = new Set(scope.books.map(book => book.id));
  return pages.filter(page => {
    if (page.type === 'question') return false;
    if (ownedByTopic(page)) return (page.topicNames ?? []).includes(scope.name);
    return pageBookIds(page).some(id => bookIds.has(id));
  });
}

// ── 归属与简介 ──────────────────────────────────────────────────────────────

/**
 * 一张页面在哪个主题下：页面（output / concept / entity）读它自己的归属（topicNames），摘录跟着资料走
 * （可能不止一个），主题就是它自己。一个都没有就是未归类。
 */
function pageTopics(page: McpWikiPage, world: TopicWorld): string[] {
  if (page.type === 'question') return [page.title];
  if (ownedByTopic(page)) return page.topicNames?.length ? page.topicNames : [UNCATEGORIZED];
  const names = pageBookIds(page)
    .map(id => world.books.find(book => book.id === id))
    .filter((book): book is McpBook => Boolean(book))
    .flatMap(book => bookTopics(book, world));
  const unique = [...new Set(names)];
  const real = unique.filter(name => name !== UNCATEGORIZED);
  return real.length ? real : [UNCATEGORIZED];
}

const pageTopicsText = (page: McpWikiPage, world: TopicWorld, lang: McpUiLanguage) =>
  pageTopics(page, world).map(name => topicLabel(name, lang)).join(listSep(lang));

/**
 * 「主题介绍.md」里一个主题一行：`- [[主题名]]（研究中）：简介`（同 app 的 topicIntro）。括号里是研究状态，
 * 老格式没有；简介不带它（状态以主题页页头为准，见 STATUS_LABEL）。
 */
const INTRO_LINE = /^[ \t]*[-*+][ \t]+\[\[([^[\]\n|#]+)(?:[|#][^[\]\n]*)?\]\](?:[ \t]*[（(](?:待研究|研究中|阶段完成|未解答|部分回答|已回答|To research|In progress|Done for now)[）)])?[ \t]*[：:]?[ \t]*(.*)$/i;
const INTRO_FENCE = /^[ \t]*(`{3,}|~{3,})/;

/** 主题名 → 简介；读不到「主题介绍.md」就是空表 */
async function topicIntros(deps: McpToolDeps): Promise<Map<string, string>> {
  const intros = new Map<string, string>();
  const text = typeof deps.readTopicIntro === 'function'
    ? await Promise.resolve().then(() => deps.readTopicIntro()).catch(() => null)
    : null;
  if (!text) return intros;
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const opened = INTRO_FENCE.exec(line);
    if (opened) {
      if (fence === null) fence = opened[1][0];
      else if (opened[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const matched = INTRO_LINE.exec(line);
    if (!matched) continue;
    const name = (matched[1].trim().split('/').pop() ?? '').replace(/\.md$/i, '');
    const intro = matched[2].trim();
    if (name && intro && !intros.has(name)) intros.set(name, intro);
  }
  return intros;
}

/** 一个主题的简介：主题介绍里那一行，没有就退回旧分组表的摘要 */
function introOf(scope: TopicScope, intros: ReadonlyMap<string, string>, world: TopicWorld): string | undefined {
  return intros.get(scope.name)
    || scope.legacy?.summary
    || world.topics.find(topic => topic.name === scope.name)?.summary
    || undefined;
}

/** 主题与它名下页面里最新的那个修改时间 */
function scopeUpdatedAt(scope: TopicScope, pages: readonly McpWikiPage[] | null): number {
  return Math.max(
    scope.question?.updatedAt ?? 0,
    ...(pages ? pagesOfTopic(scope, pages).map(page => page.updatedAt ?? 0) : []),
    0,
  );
}

// ── list(kind=主题)：有哪些主题 ─────────────────────────────────────────────

/** 列清单一次最多几行（也是 offset 翻页的页长），超出给分组概况或翻页 */
const LIST_LIMIT = 100;
/** 主题清单与一个主题下的资料：不超过这个数平铺详情 */
const TOPIC_LIST_FULL = 30;
/** 分组概况里「最新几篇」的配额：每组最多几篇、全部最多几篇 */
const LATEST_PER_GROUP = 3;
const LATEST_TOTAL = 60;

async function listTopicKinds(
  args: Record<string, unknown>,
  world: TopicWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const wanted = topicStatusValue(asString(args.status), lang);
  const { books, pages } = world;
  const intros = await topicIntros(deps);

  const rows = allScopes(world).map(scope => {
    const owned = pages ? pagesOfTopic(scope, pages) : [];
    const updated = scopeUpdatedAt(scope, pages);
    const intro = introOf(scope, intros, world);
    return {
      status: scope.question?.status ?? '未解答',
      view: {
        kind: '主题',
        topic: scope.name,
        ...(intro ? { intro } : {}),
        books: scope.books.length,
        ...(pages ? { pages: owned.length } : {}),
        ...(isoTime(updated) ? { updated_at: isoTime(updated) } : {}),
      },
    };
  });

  // app 没开就没有状态可分组：一组装下全部，并说清为什么
  const buckets = pages
    ? STATUS_ORDER
      .filter(status => !wanted || status === wanted)
      .map(status => ({ status: topicStatusLabel(status, lang), rows: rows.filter(row => row.status === status) }))
    : [{ status: pick(lang, { zh: '状态不可用', en: 'Status unavailable' }), rows }];

  // 主题多又没点状态：只给每组的主题名，详情按组或按主题展开
  const summary = !wanted && rows.length > TOPIC_LIST_FULL;
  // 点了状态但那一组仍很多：只给名字
  const namesOnly = summary || buckets.some(bucket => bucket.rows.length > LIST_LIMIT);
  const groups = buckets.map(bucket => ({
    status: bucket.status,
    count: bucket.rows.length,
    topics: namesOnly ? bucket.rows.map(row => row.view.topic) : bucket.rows.map(row => row.view),
  }));

  const head = {
    kind: '主题',
    ...(wanted && pages ? { filter: { status: topicStatusLabel(wanted, lang) } } : {}),
    ...(summary ? { mode: 'summary' } : namesOnly ? { mode: 'compact' } : {}),
    groups,
    uncategorized: uncategorizedBooks(world).length,
    total_topics: rows.length,
    total_books: books.length,
    ...(pages
      ? {}
      : {
        data_note: appOffNote(lang, {
          zh: '主题状态、页面数与按状态筛选这一次都不可用。',
          en: 'Topic status, page counts and filtering by status are unavailable this time.',
        }),
      }),
  };

  if (summary) {
    return {
      ...head,
      note: pages
        ? pick(lang, {
          zh: `主题有 ${rows.length} 个，这里每组只给主题名。要看某一组的详情传 status，要看某个主题传 topic。`,
          en: `There are ${rows.length} topics, so each group lists names only. For details of one group pass status; to see one topic pass topic.`,
        })
        : pick(lang, {
          zh: `主题有 ${rows.length} 个，这里只给主题名。要看某个主题传 topic。`,
          en: `There are ${rows.length} topics, so only names are listed. To see one topic pass topic.`,
        }),
    };
  }
  if (namesOnly) {
    return {
      ...head,
      note: pick(lang, {
        zh: `这一组超过 ${LIST_LIMIT} 个，只给主题名。要看某个主题传 topic；不知道在哪就用 action=search 传 query 搜。`,
        en: `This group has more than ${LIST_LIMIT} topics, so only names are listed. To see one topic pass topic; if you don't know where something is, use action=search with query.`,
      }),
    };
  }

  return {
    ...head,
    note: pick(lang, {
      zh: '要看某个主题里有什么，用 action=list 把主题名传给 topic；不知道东西在哪就用 action=search 传 query 搜。'
        + '只想看某一组主题就传 status（待研究 / 研究中 / 阶段完成）。',
      en: 'To see what is in a topic, use action=list and pass its name to topic; if you don\'t know where something is, search with action=search and query. '
        + 'To see only one group of topics, pass status (待研究 / 研究中 / 阶段完成, i.e. to research / in progress / done for now).',
    }),
  };
}

// ── list(topic=X)：一个主题的全貌 ───────────────────────────────────────────

interface PageItem {
  kind: string;
  title: string;
  summary?: string;
}

/** 一张页面的清单视图；详细档多读一次盘，给正文首段那一句摘要 */
async function pageItem(page: McpWikiPage, deps: McpToolDeps, detailed: boolean): Promise<PageItem> {
  let summary = '';
  if (detailed && deps.readWikiPage) {
    const raw = await deps.readWikiPage(page.rel).catch(() => '');
    summary = firstParagraph(wikiBody(raw));
  }
  return { kind: PAGE_TYPE_LABEL[page.type], title: page.title, ...(summary ? { summary } : {}) };
}

async function pageItems(pages: readonly McpWikiPage[], deps: McpToolDeps, detailed: boolean): Promise<PageItem[]> {
  const items: PageItem[] = [];
  for (const page of pages) items.push(await pageItem(page, deps, detailed));
  return items;
}

/** 一份资料的清单行头（list 与 list(topic) 共用） */
function bookHead(book: McpBook, lang: McpUiLanguage): Record<string, unknown> {
  const status = transcriptStatus(book);
  return {
    kind: BOOK_KIND,
    title: book.title,
    short_id: bookShortId(book.id),
    type: bookTypeLabel(book, lang),
    ...(status && status !== 'ready' ? { status: pick(lang, TRANSCRIPT_STATUS_LABEL[status]) } : {}),
  };
}

/** 一份资料 + 挂在它上面的摘录；app 没开时只有行头。页面属于主题，正文引用资料不算挂在资料上 */
async function sourceView(
  book: McpBook,
  pages: readonly McpWikiPage[] | null,
  deps: McpToolDeps,
  detailed: boolean,
  lang: McpUiLanguage,
): Promise<Record<string, unknown>> {
  const head = {
    ...bookHead(book, lang),
    ...(isoTime(book.createdAt) ? { updated_at: isoTime(book.createdAt) } : {}),
  };
  if (!pages) return head;
  const mine = (type: McpWikiPageType) =>
    pages.filter(page => page.type === type && pageBookIds(page).includes(book.id));
  return {
    ...head,
    excerpts: await pageItems(mine('excerpt'), deps, detailed),
  };
}

/**
 * 主题下的页面：归属于它的 output / concept / entity 页，外加挂在它名下资料上的遗留 source 页。
 * books = 正文里 `[[book:…]]` 指到、书库里还在的资料标题（遗留页读页头 book_id）；读不到正文就不给这一项。
 */
async function pageViews(
  scope: TopicScope,
  world: TopicWorld,
  deps: McpToolDeps,
  detailed: boolean,
): Promise<{ views: Array<Record<string, unknown>>; total: number }> {
  const pages = world.pages ?? [];
  const bookIds = new Set(scope.books.map(book => book.id));
  const titleOf = (id: string) => world.books.find(book => book.id === id)?.title;
  const list = pages.filter(page =>
    (ownedByTopic(page) && (page.topicNames ?? []).includes(scope.name))
    || (page.type === 'source' && pageBookIds(page).some(id => bookIds.has(id))));

  const views: Array<Record<string, unknown>> = [];
  // 超出上限的那些不读盘，只算个数
  for (const page of list.slice(0, LIST_LIMIT)) {
    let titles: string[] | undefined;
    let summary = '';
    const raw = deps.readWikiPage && (page.type !== 'source' || detailed)
      ? await deps.readWikiPage(page.rel).catch(() => null)
      : null;
    const body = raw === null ? null : wikiBody(raw);
    const ids = page.type === 'source' ? pageBookIds(page) : body === null ? null : bookLinkIds(body);
    if (ids) titles = ids.map(titleOf).filter((title): title is string => Boolean(title));
    if (detailed && body !== null) summary = firstParagraph(body);
    views.push({
      kind: PAGE_TYPE_LABEL[page.type],
      title: page.title,
      ...(isoTime(page.updatedAt ?? undefined) ? { updated_at: isoTime(page.updatedAt ?? undefined) } : {}),
      ...(titles ? { books: titles } : {}),
      ...(summary ? { summary } : {}),
    });
  }
  return { views, total: list.length };
}

/**
 * 一个主题下的资料清单，按份数降级：≤30 平铺（带摘录）；31–100 精简行（标题、短 ID、类型）；
 * 更多只给前 100 条精简行，并说清怎么翻页。
 */
async function sourcesOfScope(
  scope: TopicScope,
  pages: readonly McpWikiPage[] | null,
  deps: McpToolDeps,
  detailed: boolean,
  lang: McpUiLanguage,
): Promise<Record<string, unknown>> {
  const total = scope.books.length;
  const tier = listTier(total, { full: TOPIC_LIST_FULL, compact: LIST_LIMIT });
  if (tier === 'full') {
    const sources: Array<Record<string, unknown>> = [];
    for (const book of scope.books) sources.push(await sourceView(book, pages, deps, detailed, lang));
    return { sources };
  }
  const sources = scope.books.slice(0, LIST_LIMIT).map(book => ({
    title: book.title,
    short_id: bookShortId(book.id),
    type: bookTypeLabel(book, lang),
  }));
  const call = JSON.stringify({ action: 'list', kind: BOOK_KIND, topic: topicLabel(scope.name, lang), offset: LIST_LIMIT });
  return {
    sources_mode: 'compact',
    sources_count: total,
    sources,
    ...(tier === 'summary'
      ? {
        sources_note: pick(lang, {
          zh: `资料有 ${total} 份，这里只给前 ${LIST_LIMIT} 份的精简行。用 kind=资料 配 topic 和 offset 翻页（如 ${call}），或用 search 找。`,
          en: `There are ${total} sources; only the first ${LIST_LIMIT} are listed as compact rows. Page with kind=资料 plus topic and offset (e.g. ${call}), or use search.`,
        }),
      }
      : {
        sources_note: pick(lang, {
          zh: `资料有 ${total} 份，精简清单不带摘录与时间。`,
          en: `There are ${total} sources; the compact list carries no excerpts or times.`,
        }),
      }),
  };
}

/** 主题下某一类页面超过上限：只留前 100 篇，并给总数与一句说明 */
function cappedPages(
  key: string,
  items: readonly unknown[],
  total: number,
  kind: string,
  scope: TopicScope,
  lang: McpUiLanguage,
): Record<string, unknown> {
  if (total <= LIST_LIMIT) return { [key]: items };
  const call = JSON.stringify({ action: 'list', kind, topic: topicLabel(scope.name, lang), offset: LIST_LIMIT });
  return {
    [key]: items.slice(0, LIST_LIMIT),
    [`${key}_count`]: total,
    [`${key}_note`]: pick(lang, {
      zh: `${kind}有 ${total} 篇，只给前 ${LIST_LIMIT} 篇。用 ${call} 翻页，或用 search 找。`,
      en: `There are ${total} ${key}; only the first ${LIST_LIMIT} are listed. Page with ${call}, or use search.`,
    }),
  };
}

/** 主题名下的页面，超过上限截断 */
async function ownedViews(
  scope: TopicScope,
  world: TopicWorld,
  deps: McpToolDeps,
  detailed: boolean,
  lang: McpUiLanguage,
): Promise<Record<string, unknown>> {
  const owned = await pageViews(scope, world, deps, detailed);
  return cappedPages('pages', owned.views, owned.total, '页面', scope, lang);
}

async function topicContents(
  scope: TopicScope,
  args: Record<string, unknown>,
  world: TopicWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const { pages } = world;
  const detailed = formatArg(args) === 'detailed';
  const sources = await sourcesOfScope(scope, pages, deps, detailed, lang);

  // 未归类没有「以主题为中心」那一层，只有资料清单
  if (scope.uncategorized) {
    return {
      topic: topicLabel(UNCATEGORIZED, lang),
      ...sources,
      ...(pages ? {} : { data_note: appOffNote(lang) }),
      note: pick(lang, {
        zh: '这些资料还没归类。要把它们收进主题用 manage_files 的 move（from="待整理" 可以一次挪完）。',
        en: 'These sources are not sorted into a topic yet. To move them into a topic, use manage_files move (from="待整理" moves them all at once).',
      }),
    };
  }

  const intro = introOf(scope, await topicIntros(deps), world);
  const updated = scopeUpdatedAt(scope, pages);
  return {
    kind: '主题',
    topic: scope.name,
    ...(pages ? { status: topicStatusLabel(scope.question?.status, lang) } : {}),
    ...(intro ? { intro } : {}),
    ...(isoTime(updated) ? { updated_at: isoTime(updated) } : {}),
    ...sources,
    ...(pages ? await ownedViews(scope, world, deps, detailed, lang) : {}),
    ...(pages ? {} : { data_note: appOffNote(lang) }),
    note: pick(lang, {
      zh: '摘录挂在某一份资料上；页面属于主题（books 是正文引用的资料，引用不算归属）。'
        + '要读其中一篇用 action=read 把标题传给 title（资料也认 short_id），可带上 topic 限定范围。',
      en: 'Excerpts are attached to a source; pages belong to the topic (books lists the sources cited in the body; citing is not ownership). '
        + 'To read one, use action=read with its title as title (a source also accepts its short_id); you can add topic to narrow the scope.',
    }),
  };
}

// ── list(kind=资料 / 页面 / 摘录) ──────────────────────────────────────────

/** 清单里的一条：先只算归属与时间，决定了形态再按需读盘 */
interface KindEntry {
  title: string;
  topics: string[];
  at: number;
  book?: McpBook;
  page?: McpWikiPage;
}

/**
 * 全库某一类、命中又多：按主题分组给分布（个数降序），每组附最新几篇标题（全部最多 LATEST_TOTAL 篇），
 * 外加照抄就能展开某个主题的调用。
 */
function kindSummary(
  kind: string,
  entries: readonly KindEntry[],
  lang: McpUiLanguage,
): Record<string, unknown> {
  const byTopic = new Map<string, KindEntry[]>();
  for (const entry of entries) {
    for (const name of entry.topics) {
      const list = byTopic.get(name);
      if (list) list.push(entry);
      else byTopic.set(name, [entry]);
    }
  }
  let left = LATEST_TOTAL;
  const groups = [...byTopic.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([name, list]) => {
      const latest = [...list]
        .sort((a, b) => b.at - a.at)
        .slice(0, Math.min(LATEST_PER_GROUP, left))
        .map(entry => entry.title);
      left -= latest.length;
      return { topic: topicLabel(name, lang), count: list.length, ...(latest.length ? { latest } : {}) };
    });
  const call = JSON.stringify({ action: 'list', kind, topic: pick(lang, { zh: '<主题名>', en: '<topic name>' }) });
  return {
    count: entries.length,
    mode: 'summary',
    groups,
    expand: pick(lang, {
      zh: `${kind}有 ${entries.length} 篇，太多不平铺，这里是按主题的分布，每组附最新几篇标题（全部最多 ${LATEST_TOTAL} 篇）。`
        + `要看某个主题的清单照抄 ${call}，换上主题名；一页 ${LIST_LIMIT} 条，用 offset 翻页。`,
      en: `There are ${entries.length} items of kind ${kind}, too many to list flat; here is the spread by topic, each group with its newest few titles (at most ${LATEST_TOTAL} in all). `
        + `To list one topic, copy ${call} with the topic name filled in; ${LIST_LIMIT} per page, page with offset.`,
    }),
  };
}

async function listByKind(
  kind: string,
  scope: TopicScope | null,
  args: Record<string, unknown>,
  world: TopicWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const { pages } = world;
  const detailed = formatArg(args) === 'detailed';
  const head = { kind, ...(scope ? { topic: topicLabel(scope.name, lang) } : {}) };
  const note = pick(lang, {
    zh: '要读其中一篇用 action=read 把标题传给 title（资料也认 short_id）；看某个主题的全貌用 action=list 只传 topic。',
    en: 'To read one, use action=read with its title as title (a source also accepts its short_id); '
      + 'for everything in one topic, use action=list with only topic.',
  });

  let entries: KindEntry[];
  if (kind === BOOK_KIND) {
    entries = (scope ? scope.books : world.books).map(book => ({
      title: book.title,
      topics: bookTopics(book, world),
      at: book.createdAt ?? 0,
      book,
    }));
  } else {
    if (!pages) {
      return {
        ...head,
        count: 0,
        items: [],
        data_note: appOffNote(lang, {
          zh: '页面清单这一次列不出来，不代表没有。',
          en: 'Pages cannot be listed this time, which does not mean there are none.',
        }),
        note,
      };
    }
    const types = KIND_TYPES[kind] ?? [];
    entries = pages
      .filter(page => types.includes(page.type))
      .map(page => ({ title: page.title, topics: pageTopics(page, world), at: page.updatedAt ?? 0, page }))
      .filter(entry => !scope || entry.topics.includes(scope.name))
      .sort((a, b) => b.at - a.at);
  }
  const offAppNote = kind === BOOK_KIND && !pages ? { data_note: appOffNote(lang) } : {};

  // 全库这一类太多：给按主题的分布，不平铺
  const paging = args.offset !== undefined && args.offset !== null && asString(args.offset).trim() !== '';
  if (!scope && !paging && entries.length > LIST_LIMIT) {
    return { ...head, ...kindSummary(kind, entries, lang), ...offAppNote, note };
  }

  const total = entries.length;
  const offset = Math.min(spanArg(args.offset, 0, Number.MAX_SAFE_INTEGER), total);
  const shown = entries.slice(offset, offset + LIST_LIMIT);
  const rows: Array<Record<string, unknown>> = [];
  for (const entry of shown) {
    if (entry.book) {
      rows.push({
        ...bookHead(entry.book, lang),
        topic: bookTopicsText(entry.book, world, lang),
        ...(isoTime(entry.book.createdAt) ? { updated_at: isoTime(entry.book.createdAt) } : {}),
      });
    } else if (entry.page) {
      const item = await pageItem(entry.page, deps, detailed);
      rows.push({
        kind: item.kind,
        title: item.title,
        topic: pageTopicsText(entry.page, world, lang),
        ...(isoTime(entry.page.updatedAt ?? undefined) ? { updated_at: isoTime(entry.page.updatedAt ?? undefined) } : {}),
        ...(item.summary ? { summary: item.summary } : {}),
      });
    }
  }
  const end = offset + shown.length;
  const nextOffset = end < total ? end : null;
  const pageNote = nextOffset !== null
    ? pick(lang, {
      zh: `返回第 ${offset + 1}–${end} 条，共 ${total} 条；把 next_offset=${nextOffset} 填进 offset 接着看，或用 action=search 按关键词找。`,
      en: `Showing ${offset + 1}–${end} of ${total}; pass next_offset=${nextOffset} as offset to continue, or use action=search to find by keyword.`,
    })
    : '';
  return {
    ...head,
    count: total,
    ...(offset > 0 ? { offset } : {}),
    items: rows,
    ...(nextOffset !== null ? { next_offset: nextOffset, truncated: pageNote } : {}),
    ...offAppNote,
    note,
  };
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
const FOLDER_KIND = '文件夹';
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

function typeArg(raw: string, lang: McpUiLanguage): TypeFilter | null {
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
const formatZh = (format: string) => BOOK_TYPE_LABEL[format]?.zh ?? format;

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
const folderSize = (count: number, lang: McpUiLanguage) =>
  pick(lang, { zh: `${count} 项`, en: `${count} item${count === 1 ? '' : 's'}` });

/** 本机时区的日期 YYYY-MM-DD；没有时间返回 undefined */
function localDay(ms: number | null | undefined): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined;
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 位置的显示：路径第一段是「待整理」时按界面语言换说法（路径本身照原样） */
const placeLabel = (topic: string, lang: McpUiLanguage) => topicLabel(topic === INBOX_DIR ? UNCATEGORIZED : topic, lang);

/** 一份资料存放在哪个主题：relPath 的第一段；没落盘的退回归属算法 */
function storedTopic(book: McpBook, world: TopicWorld, lang: McpUiLanguage): string {
  const topic = topicOfRel(book.relPath);
  return topic ? placeLabel(topic, lang) : bookTopicsText(book, world, lang);
}

/** 认路径要用的全套数据：书、页面、替身、主题名与列目录 */
async function pathSources(world: TopicWorld, deps: McpToolDeps): Promise<EntrySources> {
  const aliases: McpAlias[] = deps.listAliases ? await deps.listAliases().catch(() => []) : [];
  const topics = world.pages
    ? world.questions
      .map(page => page.rel.split('/'))
      .filter(segs => segs.length === 2 && segs[1] === TOPIC_FILE)
      .map(segs => segs[0])
    : await Promise.resolve().then(() => deps.listResearchTopics()).catch(() => [] as string[]);
  const list = deps.listWikiEntries;
  return {
    books: world.books,
    pages: world.pages,
    aliases,
    topics,
    ...(list ? { listDir: (dir: string) => list(dir, false) } : {}),
  };
}

/** 认路径并要求是文件夹（list 与 search 的 path）；是文件就说清该用 read */
async function resolveFolder(ref: string, sources: EntrySources, lang: McpUiLanguage): Promise<string> {
  const found = await resolveEntry(ref, sources, { lang, param: 'path', fuzzy: ['folder'] });
  if (found.entry === 'folder') return found.rel;
  const call = JSON.stringify({ action: 'read', path: found.rel || ref });
  throw new McpToolError(pick(lang, {
    zh: `「${ref}」是一个文件，不是文件夹。看它是什么样用 ${call}。`,
    en: `"${ref}" is a file, not a folder. To see what it is like, use ${call}.`,
  }));
}

/** list 的一行 */
interface PathRow {
  name: string;
  path: string;
  type: string;
  format?: string;
  size?: string;
  updated?: string;
  alias_of?: string;
  book_id?: string;
}

/** 排序与筛选要用、不往外带的东西 */
interface PathItem {
  row: PathRow;
  isDir: boolean;
  /** 资料格式的中文说法（筛选按它比） */
  formatZh?: string;
}

/** 文件夹在前，再按名字；递归时按层级排成一棵树（子文件夹的内容紧跟在它后面） */
function compareTree(a: PathItem, b: PathItem): number {
  const as = a.row.path.split('/');
  const bs = b.row.path.split('/');
  let i = 0;
  while (i < as.length && i < bs.length && as[i] === bs[i]) i += 1;
  if (i === as.length) return -1;
  if (i === bs.length) return 1;
  const aFolder = as.length > i + 1 || a.isDir;
  const bFolder = bs.length > i + 1 || b.isDir;
  if (aFolder !== bFolder) return aFolder ? -1 : 1;
  const aName = as.length === i + 1 ? a.row.name : as[i];
  const bName = bs.length === i + 1 ? b.row.name : bs[i];
  return aName.localeCompare(bName, undefined, { numeric: true }) || as[i].localeCompare(bs[i]);
}

/** list(path=…)：一个位置里有什么。文件夹与文件逐行列，一页 100 行 */
async function listPath(
  pathRef: string,
  args: Record<string, unknown>,
  world: TopicWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const filter = typeArg(asString(args.type), lang);
  const recursive = boolArg(args.recursive);
  const sources = await pathSources(world, deps);
  const base = await resolveFolder(pathRef, sources, lang);
  if (!deps.listWikiEntries) {
    throw new McpToolError(pick(lang, {
      zh: '这一次列不了文件夹（取不到 wiki 目录）。改用 action=list 传 topic 看主题里的资料与页面。',
      en: 'Folders cannot be listed this time (the wiki folder is unavailable). Use action=list with topic to see a Topic\'s Sources and pages instead.',
    }));
  }
  let entries: McpWikiEntry[];
  try {
    entries = await deps.listWikiEntries(base, recursive);
  } catch {
    throw new McpToolError(pick(lang, {
      zh: `路径「${base}」不存在。用 {"action":"list"} 看有哪些主题，再按主题往下列。`,
      en: `The path "${base}" does not exist. Use {"action":"list"} to see the Topics, then list down from one.`,
    }));
  }

  const booksByRel = new Map(world.books.filter(book => book.relPath).map(book => [book.relPath as string, book]));
  const booksById = new Map(world.books.map(book => [book.id, book]));
  const aliases = new Map(sources.aliases.map(alias => [alias.rel, alias.bookId]));
  const pagesByRel = new Map((world.pages ?? []).map(page => [page.rel, page]));
  // 照片集这类「资料就是一个文件夹」的：它本身算一份资料，里面的照片不单列
  const bookDirs = entries.filter(entry => entry.isDir && booksByRel.has(entry.rel)).map(entry => `${entry.rel}/`);

  const bookRow = (book: McpBook, entry: McpWikiEntry, extra: Partial<PathRow> = {}): PathItem => ({
    isDir: false,
    formatZh: formatZh(book.format),
    row: {
      name: book.title,
      path: entry.rel,
      type: BOOK_KIND,
      format: bookTypeLabel(book, lang),
      ...(entry.size !== null && !extra.alias_of
        ? { size: entry.isDir ? folderSize(entry.size, lang) : humanSize(entry.size) }
        : {}),
      ...(localDay(entry.mtimeMs) ? { updated: localDay(entry.mtimeMs) } : {}),
      ...extra,
      book_id: bookShortId(book.id),
    },
  });

  const items: PathItem[] = [];
  for (const entry of entries) {
    if (bookDirs.some(dir => entry.rel.startsWith(dir))) continue;
    const name = baseName(entry.rel);
    // 主题文件代表主题本身，不当文件列
    if (!entry.isDir && name === TOPIC_FILE) continue;
    const book = booksByRel.get(entry.rel);
    if (book) {
      items.push(bookRow(book, entry));
      continue;
    }
    if (entry.isDir) {
      items.push({
        isDir: true,
        row: {
          name,
          path: entry.rel,
          type: FOLDER_KIND,
          ...(entry.size !== null ? { size: folderSize(entry.size, lang) } : {}),
          ...(localDay(entry.mtimeMs) ? { updated: localDay(entry.mtimeMs) } : {}),
        },
      });
      continue;
    }
    const aliasOf = aliases.get(entry.rel);
    if (aliasOf) {
      const target = booksById.get(aliasOf);
      // 书已经不在了的替身不算（同 app 索引的口径）
      if (target) items.push(bookRow(target, entry, { alias_of: storedTopic(target, world, lang) }));
      continue;
    }
    if (/\.md$/i.test(name)) {
      const page = pagesByRel.get(entry.rel);
      if (page?.type === 'question') continue;
      items.push({
        isDir: false,
        row: {
          name: page?.title ?? name.replace(/\.md$/i, ''),
          path: entry.rel,
          type: page ? PAGE_TYPE_LABEL[page.type] : '页面',
          ...(entry.size !== null ? { size: humanSize(entry.size) } : {}),
          ...(localDay(entry.mtimeMs) ? { updated: localDay(entry.mtimeMs) } : {}),
        },
      });
      continue;
    }
    // 盘上有、库里没有的文件：按资料说，格式「文件」，没有短 ID
    items.push({
      isDir: false,
      formatZh: '文件',
      row: {
        name,
        path: entry.rel,
        type: BOOK_KIND,
        format: pick(lang, BOOK_TYPE_LABEL.file),
        ...(entry.size !== null ? { size: humanSize(entry.size) } : {}),
        ...(localDay(entry.mtimeMs) ? { updated: localDay(entry.mtimeMs) } : {}),
      },
    });
  }

  const hasSubfolders = items.some(item => item.isDir);
  const shown = items
    .filter(item => {
      if (!filter) return item.row.type !== '摘录';
      if (item.isDir) return false;
      if (filter.kind) return item.row.type === filter.kind;
      return item.row.type === BOOK_KIND && item.formatZh === filter.format;
    })
    .sort(compareTree);

  const total = shown.length;
  const offset = Math.min(spanArg(args.offset, 0, Number.MAX_SAFE_INTEGER), total);
  const page = shown.slice(offset, offset + LIST_LIMIT);
  const end = offset + page.length;
  const nextOffset = end < total ? end : null;
  const readCall = JSON.stringify({ action: 'read', path: '<path>' });
  const notes = [
    pick(lang, {
      zh: `要看一个文件是什么样，把它的 path 原样填进 ${readCall}；往子文件夹里看，把它的 path 传给 list 的 path；`
        + '找东西用 action=search（也可以带 path 限定范围）。摘录默认不列，传 type="摘录" 才列。',
      en: `To see what a file is like, pass its path unchanged in ${readCall}; to look inside a subfolder, pass its path to list's path; `
        + 'to find something use action=search (path can narrow it too). Excerpts are not listed unless you pass type="摘录".',
    }),
    ...(filter && !recursive && hasSubfolders
      ? [pick(lang, {
        zh: '子文件夹里的没算进来；要连子文件夹一起筛，传 recursive=true。',
        en: 'Subfolders were not searched; pass recursive=true to filter them too.',
      })]
      : []),
  ];
  return {
    path: base,
    ...(recursive ? { recursive: true } : {}),
    ...(filter ? { type: filter.label } : {}),
    count: total,
    ...(offset > 0 ? { offset } : {}),
    items: page.map(item => item.row),
    ...(nextOffset !== null
      ? {
        next_offset: nextOffset,
        truncated: pick(lang, {
          zh: `返回第 ${offset + 1}–${end} 行，共 ${total} 行；把 next_offset=${nextOffset} 填进 offset 接着看。`,
          en: `Showing ${offset + 1}–${end} of ${total}; pass next_offset=${nextOffset} as offset to continue.`,
        }),
      }
      : {}),
    ...(world.pages
      ? {}
      : {
        data_note: pick(lang, {
          zh: 'Reading app 未在运行：页面和摘录分不清，.md 文件一律报「页面」。',
          en: 'The Reading app is not running, so pages and excerpts cannot be told apart; every .md file is reported as "页面" (page).',
        }),
      }),
    note: notes.join(pick(lang, { zh: '', en: ' ' })),
  };
}

/**
 * 一份资料的文件卡片：名字、路径、类型、格式、大小、导入日期、来源与「还在哪些主题有替身」。
 * 大小读它所在目录的清单，拿不到就不给；替身读 listAliases，没有就不给 also_in。
 */
async function bookCard(
  book: McpBook,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<Record<string, unknown>> {
  let size: string | undefined;
  if (book.relPath && deps.listWikiEntries) {
    const listed = await deps.listWikiEntries(parentDir(book.relPath), false).catch(() => [] as McpWikiEntry[]);
    const hit = listed.find(entry => entry.rel === book.relPath);
    if (hit && hit.size !== null) size = hit.isDir ? folderSize(hit.size, lang) : humanSize(hit.size);
  }
  const aliases: McpAlias[] = deps.listAliases ? await deps.listAliases().catch(() => []) : [];
  const home = topicOfRel(book.relPath);
  const alsoIn = [...new Set(aliases
    .filter(alias => alias.bookId === book.id)
    .map(alias => topicOfRel(alias.rel))
    .filter((topic): topic is string => Boolean(topic) && topic !== home))]
    .map(topic => placeLabel(topic, lang));
  return {
    name: book.title,
    ...(book.relPath ? { path: book.relPath } : {}),
    type: BOOK_KIND,
    format: bookTypeLabel(book, lang),
    ...(size ? { size } : {}),
    ...(localDay(book.createdAt) ? { imported: localDay(book.createdAt) } : {}),
    ...(book.sourceUrl ? { source: book.sourceUrl } : {}),
    ...(alsoIn.length ? { also_in: alsoIn } : {}),
  };
}

/** 「文件」格式：只给卡片，说清为什么没有内容 */
const FILE_NO_TEXT_NOTE: Bilingual = {
  zh: 'app 读不了这种格式的内容，只有文件卡片。如实告诉用户，不要编内容。',
  en: 'The app cannot read the contents of this format; there is only the file card. Tell the user plainly; do not make up content.',
};

// ── read：图片与 PDF ───────────────────────────────────────────────────────

/** 给模型看的图一律缩到这个长边（约 1500 token 一张） */
const IMAGE_EDGE = 1024;
/** PDF 一次最多读几页 */
const PDF_PAGES_MAX = 20;
/** PDF 一次最多附几张无字页的图 */
const PDF_IMAGES_MAX = 4;

/** 本期不批量看图：用户要一次理解很多张时直接说明 */
const NO_BATCH_IMAGES: Bilingual = {
  zh: '一次 read 只看一张图；本期不支持一次理解很多张图片，用户要这样做时直接说明本期不支持，以后会有专门的工具。',
  en: 'One read views one image. Understanding many images at once is not supported in this version; if the user asks for that, '
    + 'say plainly that it is not supported yet and a dedicated tool will come later.',
};

/** 照片集里算作照片的文件 */
const PHOTO_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|heic|heif|tiff?|dng|cr2|cr3|nef|arw|raf|orf|rw2)$/i;

/** 读一张图片资料：卡片加宽高与拍摄时间，附一张长边 1024 的图；app 没开或转不出来只给卡片 */
async function readImageBook(
  book: McpBook,
  head: { card: Record<string, unknown> } & Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  if (!deps.readImagePreview) {
    return {
      ...head,
      note: pick(lang, {
        zh: '这是图片。看图要 Reading app 开着（图片由 app 转换），这一次只给文件卡片；请用户打开 app 后再读。不要编图片里的内容。',
        en: 'This is an image. Viewing it needs the Reading app running (the app converts the image); only the file card is given this time. '
          + 'Ask the user to open the app and read again. Do not make up what it shows.',
      }),
    };
  }
  const preview = await deps.readImagePreview(book.id, IMAGE_EDGE).catch(() => null);
  if (!preview) {
    return {
      ...head,
      note: pick(lang, {
        zh: '这张图片转换失败（文件可能不在了，或格式读不了），这一次只给文件卡片。如实告诉用户，不要编图片里的内容。',
        en: 'This image could not be converted (the file may be missing or the format unreadable); only the file card is given this time. '
          + 'Tell the user plainly; do not make up what it shows.',
      }),
    };
  }
  const card = {
    ...head.card,
    width: preview.width,
    height: preview.height,
    ...(preview.taken && Number.isFinite(preview.taken) ? { taken: localMinute(preview.taken) } : {}),
  };
  const images: McpToolImage[] = [{ mime: preview.mime, data: preview.data }];
  return {
    ...head,
    card,
    note: `${pick(lang, {
      zh: `附上了这张图（长边缩到 ${IMAGE_EDGE} 像素）。`,
      en: `The image is attached (long edge scaled to ${IMAGE_EDGE} px). `,
    })}${pick(lang, NO_BATCH_IMAGES)}`,
    images,
  };
}

/** 读照片集：本期只给卡片与里面有几张，不附图 */
async function readPhotosBook(
  book: McpBook,
  head: { card: Record<string, unknown> } & Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const entries = book.relPath && deps.listWikiEntries
    ? await deps.listWikiEntries(book.relPath, true).catch(() => null)
    : null;
  const count = entries ? entries.filter(entry => !entry.isDir && PHOTO_EXT.test(entry.rel)).length : null;
  return {
    ...head,
    card: { ...head.card, ...(count !== null ? { photo_count: count } : {}) },
    note: pick(lang, {
      zh: '这是照片集，这一次只给文件卡片和里面有几张照片。本期不支持一次理解很多张图片，用户要这样做时直接说明本期不支持，以后会有专门的工具。不要编照片里的内容。',
      en: 'This is a photo collection; only the file card and the number of photos are given. Understanding many images at once is not '
        + 'supported in this version; if the user asks for that, say plainly that it is not supported yet and a dedicated tool will come later. '
        + 'Do not make up what the photos show.',
    }),
  };
}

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

function pagedText(pages: readonly McpBookPage[], lang: McpUiLanguage): PagedText {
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
function pageAt(paged: PagedText, offset: number): number | undefined {
  let found: number | undefined;
  for (let i = 0; i < paged.starts.length && paged.starts[i] <= offset; i += 1) found = paged.pages[i];
  return found;
}

/** PDF 的逐页文字（取不到 / 没存 = 空数组） */
async function bookPages(book: McpBook, deps: McpToolDeps): Promise<McpBookPage[]> {
  if (book.format !== 'pdf' || !deps.listBookPages) return [];
  return deps.listBookPages(book.id).catch(() => []);
}

/** 搜索用：有字的 PDF 按带页码标记的全文搜（片段能报页码，偏移与 read 同一把尺子）；没存逐页文字或全书没字返回 null */
async function searchablePdf(book: McpBook, deps: McpToolDeps, lang: McpUiLanguage): Promise<PagedText | null> {
  const pages = await bookPages(book, deps);
  if (!pages.some(page => page.hasText)) return null;
  return pagedText(pages, lang);
}

/** read(pages) / 全文的「接着按页读」示例：有路径给路径，没有给短 ID（path 也认短 ID） */
const pagesCall = (book: McpBook, pages: string) =>
  JSON.stringify({ action: 'read', path: book.relPath || bookShortId(book.id), pages });

/**
 * 读 PDF：卡片加页数与没字的页；传了 pages 按页读（没字的页转成图附上，最多 4 张），没传按带页码标记的全文分页读。
 * 还没存逐页文字（存量还在补抽）返回 null，交回按 content_raw 读的老路
 */
async function readPdf(
  book: McpBook,
  head: { card: Record<string, unknown> } & Record<string, unknown>,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown | null> {
  const pagesArg = asString(args.pages).trim();
  const pages = await bookPages(book, deps);
  if (pages.length === 0) {
    if (!pagesArg) return null;
    throw new McpToolError(pick(lang, {
      zh: '这份 PDF 的逐页文字还没准备好（app 在后台给以前导入的 PDF 补抽），这一次按页读不了。先不传 pages 读全文，稍后再按页读。',
      en: 'The per-page text of this PDF is not ready yet (the app is re-extracting PDFs imported earlier in the background), so it cannot be '
        + 'read by page this time. Read it without pages for now, and read by page later.',
    }));
  }
  const blank = pages.filter(page => !page.hasText).map(page => page.page);
  const base = {
    ...head,
    card: { ...head.card, page_count: pages.length, ...(blank.length ? { pages_without_text: pageRanges(blank) } : {}) },
  };
  const sep = pick(lang, { zh: '', en: ' ' });
  const citeNote = pick(lang, {
    zh: `每页前面标着 ${pageMark(1, lang).replace('1', 'n')}；引用 PDF 的内容时写上页码。`,
    en: `Each page starts with ${pageMark(1, lang).replace('1', 'n')}; cite page numbers when quoting a PDF.`,
  });

  if (pagesArg) return readPdfPages(book, base, pages, pagesArg, deps, lang, citeNote);

  if (blank.length === pages.length) {
    return {
      ...base,
      status: pick(lang, { zh: '没有文字层', en: 'No text layer' }),
      note: pick(lang, {
        zh: `这份 PDF 全书没有文字层（多半是扫描版），读不到文字。用 pages 参数按页看图，每次最多 ${PDF_IMAGES_MAX} 页给图，例如 ${pagesCall(book, `1-${Math.min(PDF_IMAGES_MAX, pages.length)}`)}。`,
        en: `This PDF has no text layer at all (most likely a scan), so there is no text to read. Use the pages parameter to view pages as images, `
          + `up to ${PDF_IMAGES_MAX} images per call, e.g. ${pagesCall(book, `1-${Math.min(PDF_IMAGES_MAX, pages.length)}`)}.`,
      }),
    };
  }

  const paged = pagedText(pages, lang);
  const page = paginateText(
    paged.text,
    { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
    { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
    lang,
  );
  const blankNote = blank.length
    ? pick(lang, {
      zh: `第 ${pageRanges(blank)} 页没有文字；要看这几页用 pages 参数读，会附上页面图片，例如 ${pagesCall(book, String(blank[0]))}。`,
      en: `Pages ${pageRanges(blank)} have no text; to see them read with the pages parameter and the page images are attached, e.g. ${pagesCall(book, String(blank[0]))}.`,
    })
    : '';
  return { ...base, ...page, note: [citeNote, blankNote, page.note].filter(Boolean).join(sep) };
}

/** read(pages)：这些页的文字，每页带页码标记；没字的页转成图附上（最多 4 张），其余说清怎么接着要 */
async function readPdfPages(
  book: McpBook,
  base: Record<string, unknown>,
  pages: readonly McpBookPage[],
  pagesArg: string,
  deps: McpToolDeps,
  lang: McpUiLanguage,
  citeNote: string,
): Promise<unknown> {
  const wanted = parsePagesArg(pagesArg, pages.length, lang);
  const byNumber = new Map(pages.map(page => [page.page, page]));
  const sections: string[] = [];
  const images: McpToolImage[] = [];
  const imaged: number[] = [];
  const waiting: number[] = [];
  const failed: number[] = [];
  const appOff: number[] = [];
  for (const n of wanted.pages) {
    const page = byNumber.get(n);
    const mark = pageMark(n, lang);
    if (page?.hasText) {
      sections.push(`${mark}\n${page.text}`);
      continue;
    }
    let line: string;
    if (!deps.renderPdfPage) {
      appOff.push(n);
      line = pick(lang, { zh: '（这一页没有文字；转成图片要 app 开着）', en: '(no text on this page; turning it into an image needs the app)' });
    } else if (images.length >= PDF_IMAGES_MAX) {
      waiting.push(n);
      line = pick(lang, { zh: '（这一页没有文字，这次没给图，见 note）', en: '(no text on this page; no image this time, see note)' });
    } else {
      const image = await deps.renderPdfPage(book.id, n, IMAGE_EDGE).catch(() => null);
      if (image) {
        images.push({ mime: image.mime, data: image.data });
        imaged.push(n);
        line = pick(lang, { zh: `（这一页没有文字，见附图第 ${images.length} 张）`, en: `(no text on this page; see attached image ${images.length})` });
      } else {
        failed.push(n);
        line = pick(lang, { zh: '（这一页没有文字，转图片失败）', en: '(no text on this page; turning it into an image failed)' });
      }
    }
    sections.push(`${mark}\n${line}`);
  }

  const notes: string[] = [citeNote];
  if (imaged.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(imaged)} 页没有文字，按页码顺序附上了这几页的图片。`,
      en: `Pages ${pageRanges(imaged)} have no text; their images are attached in page order.`,
    }));
  }
  if (waiting.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(waiting)} 页也没有文字，一次最多给 ${PDF_IMAGES_MAX} 张图，这几页这次没给；接着看用 ${pagesCall(book, pageRanges(waiting).replace(/ /g, ''))}。`,
      en: `Pages ${pageRanges(waiting)} have no text either; at most ${PDF_IMAGES_MAX} images are given per call, so these got none this time. `
        + `To see them, call ${pagesCall(book, pageRanges(waiting).replace(/ /g, ''))}.`,
    }));
  }
  if (failed.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(failed)} 页转图片失败，看不到内容。如实告诉用户，不要编。`,
      en: `Pages ${pageRanges(failed)} could not be turned into images, so their content is unavailable. Tell the user plainly; do not make it up.`,
    }));
  }
  if (appOff.length) {
    notes.push(pick(lang, {
      zh: `第 ${pageRanges(appOff)} 页没有文字，转成图片要 Reading app 开着；请用户打开 app 后再读这几页。`,
      en: `Pages ${pageRanges(appOff)} have no text, and turning them into images needs the Reading app running; ask the user to open it and read these pages again.`,
    }));
  }
  if (wanted.rest.length) {
    const next = pageRanges(wanted.rest).replace(/ /g, '');
    notes.push(pick(lang, {
      zh: `一次最多读 ${PDF_PAGES_MAX} 页，这次读了第 ${pageRanges(wanted.pages)} 页；接着读用 ${pagesCall(book, next)}。`,
      en: `At most ${PDF_PAGES_MAX} pages per call; this time pages ${pageRanges(wanted.pages)} were read. To continue, call ${pagesCall(book, next)}.`,
    }));
  }
  if (wanted.outside) {
    notes.push(pick(lang, {
      zh: `这份 PDF 只有 ${pages.length} 页，超出的页码略过了。`,
      en: `This PDF has only ${pages.length} pages; page numbers outside that were skipped.`,
    }));
  }
  return {
    ...base,
    pages: pageRanges(wanted.pages),
    text: sections.join('\n\n'),
    note: notes.join(pick(lang, { zh: '', en: ' ' })),
    ...(images.length ? { images } : {}),
  };
}

/** 盘上有、库里没有的文件：只有卡片 */
async function fileCard(rel: string, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const listed = deps.listWikiEntries
    ? await deps.listWikiEntries(parentDir(rel), false).catch(() => [] as McpWikiEntry[])
    : [];
  const hit = listed.find(entry => entry.rel === rel);
  return {
    card: {
      name: baseName(rel),
      path: rel,
      type: BOOK_KIND,
      format: pick(lang, BOOK_TYPE_LABEL.file),
      ...(hit && hit.size !== null ? { size: humanSize(hit.size) } : {}),
      ...(localDay(hit?.mtimeMs) ? { updated: localDay(hit?.mtimeMs) } : {}),
    },
    note: pick(lang, {
      zh: '这个文件不在资料库里（没有短 ID），app 读不了它的内容，只有文件卡片。如实告诉用户，不要编内容。',
      en: 'This file is not in the library (it has no short ID) and the app cannot read its contents; there is only the file card. Tell the user plainly; do not make up content.',
    }),
  };
}

// ── search ──────────────────────────────────────────────────────────────────

interface Hit {
  kind: string;
  title: string;
  /** 所在主题：资料与页面给它所在的主题名（未归类写「未归类」），主题给它自己的名字 */
  topic: string;
  /** 资料的短 ID */
  id?: string;
  /** 路径：资料是它的 relPath，页面是 rel，主题是主题文件夹 */
  path?: string;
  /** 只按文件名命中的资料（图片、「文件」）给格式，说明为什么没有正文片段 */
  format?: string;
  hits: number;
  snippets: Snippet[];
}

function kindArg(raw: string, lang: McpUiLanguage): string {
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

/** 出参里「这份资料在哪个主题下」那一格（容错：万一有存量多归属就都列出来） */
const bookTopicsText = (book: McpBook, world: TopicWorld, lang: McpUiLanguage) =>
  bookTopics(book, world).map(name => topicLabel(name, lang)).join(listSep(lang));

/**
 * kind=主题 的取值域：app 在跑时主题就是那些主题文件，搜名字与「主题介绍」里那一行简介（主题没有正文）；
 * 降级时搜旧分组表的名字与摘要。
 */
function topicHaystacks(
  world: TopicWorld,
  scope: TopicScope | null,
  intros: ReadonlyMap<string, string>,
): Array<{ name: string; text: string; path?: string }> {
  if (world.pages) {
    const list = scope ? (scope.question ? [scope.question] : []) : world.questions;
    return list.map(page => {
      // 新布局的主题就是 `<题>/` 这个文件夹；老布局给主题文件的 rel
      const segs = page.rel.split('/');
      const path = segs.length === 2 && segs[1] === TOPIC_FILE ? segs[0] : page.rel;
      return { name: page.title, text: `${page.title}\n${intros.get(page.title) ?? ''}`, path };
    });
  }
  const list = scope ? (scope.legacy ? [scope.legacy] : []) : world.topics;
  return list.map(topic => ({ name: topic.name, text: `${topic.name}\n${topic.summary ?? ''}` }));
}

/** 搜索档 app 没开时补的那句 */
const SEARCHED_ONLY: Bilingual = {
  zh: '这一次只搜了资料与主题。',
  en: 'This search covered only source texts and topics.',
};

/** 按某个键计数，个数降序（同数按名字） */
function countBy<T>(items: readonly T[], key: (item: T) => string): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

async function search(
  query: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const terms = parseTerms(query);
  if (terms.join('').length < MIN_QUERY_CHARS) {
    throw new McpToolError(pick(lang, {
      zh: `query「${query}」太短了（至少 ${MIN_QUERY_CHARS} 个字符）：一个字的子串会把整库都命中。`
        + '换一个更具体的词再搜。',
      en: `query "${query}" is too short (at least ${MIN_QUERY_CHARS} characters): a one-character substring matches the whole library. `
        + 'Search again with a more specific word.',
    }));
  }
  const kind = kindArg(asString(args.kind), lang);
  const filter = typeArg(asString(args.type), lang);
  const topicName = asString(args.topic).trim();
  const pathRef = asString(args.path).trim();

  const world = await loadWorld(deps);
  const { books, pages } = world;
  const scope = topicName ? resolveTopic(topicName, world, lang) : null;
  // path：只在这个主题或文件夹里搜，资料按 relPath、页面按 rel 的前缀
  const base = pathRef ? await resolveFolder(pathRef, await pathSources(world, deps), lang) : null;
  const inBase = (rel: string | null | undefined) => base === null || Boolean(rel?.startsWith(`${base}/`));
  const hits: Hit[] = [];

  // 主题：搜主题名（主题没有正文），回答「有没有讲投资的主题」；限定了位置或文件类型就不搜主题
  if ((!kind || kind === '主题') && !filter && base === null) {
    for (const item of topicHaystacks(world, scope, await topicIntros(deps))) {
      const matched = matchText(item.text, terms);
      if (matched) {
        hits.push({
          kind: '主题',
          title: item.name,
          topic: item.name,
          ...(item.path ? { path: item.path } : {}),
          hits: matched.count,
          snippets: matched.snippets,
        });
      }
    }
  }

  // 资料：扫 content_raw 的纯文本，片段带字符偏移（与 read 读正文的偏移同一把尺子）。
  // 图片和「文件」没有正文，只按标题与文件名命中
  if ((!kind || kind === BOOK_KIND) && (!filter || filter.kind === BOOK_KIND || filter.format)) {
    const pool = (scope ? scope.books : books)
      .filter(book => inBase(book.relPath))
      .filter(book => !filter?.format || formatZh(book.format) === filter.format);
    for (const book of pool) {
      if (transcriptPending(book)) continue;
      const nameOnly = NO_TEXT_FORMATS.includes(book.format);
      // 存了逐页文字的 PDF 按带页码标记的全文搜：片段能报页码，偏移与 read 读全文同一把尺子
      const paged = nameOnly ? null : await searchablePdf(book, deps, lang);
      const text = nameOnly
        ? [book.title, book.relPath ? baseName(book.relPath) : ''].filter(Boolean).join('\n')
        : paged ? paged.text : (await bookPlainText(book.id, deps, lang)).text;
      const matched = matchText(text, terms, !nameOnly);
      if (matched && paged) {
        matched.snippets = matched.snippets.map(snippet => {
          const page = snippet.offset === undefined ? undefined : pageAt(paged, snippet.offset);
          return page === undefined ? snippet : { ...snippet, page };
        });
      }
      if (matched) {
        hits.push({
          kind: BOOK_KIND,
          title: book.title,
          topic: bookTopicsText(book, world, lang),
          id: bookShortId(book.id),
          ...(book.relPath ? { path: book.relPath } : {}),
          ...(nameOnly ? { format: bookTypeLabel(book, lang) } : {}),
          hits: matched.count,
          snippets: matched.snippets,
        });
      }
    }
  }

  // wiki 页面：去页头、去块 id、模块折成占位之后再匹配，否则会命中页头里的字段名、一串 ^xxxx 与组件源码
  const kindTypes = kind ? (KIND_TYPES[kind] ?? []) : ALL_PAGE_TYPES;
  const filterTypes = !filter ? ALL_PAGE_TYPES : filter.kind ? (KIND_TYPES[filter.kind] ?? []) : [];
  const wantedTypes = kindTypes.filter(type => filterTypes.includes(type));
  if (pages && deps.readWikiPage && wantedTypes.length > 0) {
    const inScope = (scope ? pagesOfTopic(scope, pages) : pages).filter(page => inBase(page.rel));
    for (const page of inScope.filter(item => wantedTypes.includes(item.type))) {
      const body = stripBlockIds(collapseModules(wikiBody(await deps.readWikiPage(page.rel).catch(() => ''))).text);
      const matched = matchText(`${page.title}\n${body}`, terms);
      if (!matched) continue;
      hits.push({
        kind: PAGE_TYPE_LABEL[page.type],
        title: page.title,
        topic: pageTopicsText(page, world, lang),
        path: page.rel,
        hits: matched.count,
        snippets: matched.snippets,
      });
    }
  }

  const echo = {
    query,
    ...(terms.length > 1 ? { terms } : {}),
    ...(kind ? { kind } : {}),
    ...(filter ? { type: filter.label } : {}),
    ...(scope ? { topic: topicLabel(scope.name, lang) } : {}),
    ...(base !== null ? { path: base } : {}),
  };
  const missingWiki = !pages && (!kind || kind !== '主题') && (!filter || Boolean(filter.kind && filter.kind !== BOOK_KIND));

  if (hits.length === 0) {
    return {
      ...echo,
      count: 0,
      hits: [],
      ...(missingWiki ? { data_note: appOffNote(lang, SEARCHED_ONLY) } : {}),
      note: pick(lang, {
        zh: `没找到「${query}」。换个说法（同义词、更短的词）再搜一次，`
          + '或者去掉 kind / type / topic / path 限定放宽范围，不要直接回用户「没有」。',
        en: `Nothing found for "${query}". Search again with different wording (synonyms, shorter words), `
          + 'or drop the kind / type / topic / path filter to widen the scope. Do not just tell the user there is nothing.',
      }),
    };
  }

  const page = truncateList(
    hits.sort((a, b) => b.hits - a.hits),
    SEARCH_LIMIT,
    pick(lang, { zh: '加 kind 或 topic 缩小范围', en: 'add kind or topic to narrow it down' }),
    lang,
  );
  const groups = [...new Set(page.items.map(hit => hit.kind))].map(group => ({
    kind: group,
    hits: page.items.filter(hit => hit.kind === group),
  }));
  // 截断了就给全部命中的分布：模型据此挑一个主题或一类缩小范围再搜
  const spread = page.note
    ? {
      by_topic: countBy(hits, hit => hit.topic).map(([topic, count]) => ({ topic, count })),
      by_kind: countBy(hits, hit => hit.kind).map(([group, count]) => ({ kind: group, count })),
    }
    : {};

  return {
    ...echo,
    count: page.total,
    groups,
    ...(page.note
      ? {
        truncated: `${page.note}${pick(lang, {
          zh: '。by_topic / by_kind 是全部命中的分布，按 topic 或 kind 缩小范围再搜。',
          en: '. by_topic / by_kind give the spread of all hits; narrow by topic or kind and search again.',
        })}`,
      }
      : {}),
    ...spread,
    ...(missingWiki ? { data_note: appOffNote(lang, SEARCHED_ONLY) } : {}),
    note: pick(lang, {
      zh: '资料的片段带 offset，接着读那一段就用 action=read 把命中的 path（没有 path 的用短 ID 传给 title）和 offset 一起传，不用从头读。'
        + 'PDF 的片段另带页码 page：引用时写上页码，也可以用 read 的 pages 读那几页。'
        + '页面用 action=read 把 path 原样传给 path 读全文。',
      en: 'Source snippets carry an offset: to read on from that spot, use action=read with the hit\'s path (or, without a path, its short ID as title) along with offset instead of reading from the start. '
        + 'PDF snippets also carry a page number (page): cite it when quoting, or read those pages with read\'s pages. '
        + 'Read pages in full with action=read and the path passed unchanged as path.',
    }),
  };
}

// ── read：资料与页面同一入口 ────────────────────────────────────────────────

/** read 要找的东西：一份资料或一张页面 */
type ReadTarget = { book: McpBook; page?: undefined } | { page: McpWikiPage; book?: undefined };

const targetTitle = (target: ReadTarget) => (target.book ? target.book.title : target.page.title);
const targetKind = (target: ReadTarget) => (target.book ? BOOK_KIND : PAGE_TYPE_LABEL[target.page.type]);

/** 读 wiki 页面要 app 在跑 */
const APP_OFF_READ: Bilingual = {
  zh: 'Reading app 未在运行，读 wiki 页面需要 app 在跑（页面在磁盘上，读取走 app 内的 wiki 服务）。'
    + '请用户打开 Reading 后再试；资料不受影响，照常读得到。',
  en: 'The Reading app is not running. Reading wiki pages needs the app (pages are on disk, read through the app\'s wiki service). '
    + 'Ask the user to open Reading and try again; source texts are unaffected and can still be read.',
};

/** 主题没有正文：指到主题就拒绝，让它去 list(topic=X) */
function topicHasNoBody(name: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `「${name}」是一个主题，主题没有正文（它只是个容器）。`
      + `改用 action="list"、topic="${name}" 看它里面有什么：哪些资料、哪些页面。`,
    en: `"${name}" is a topic, and topics have no body (a topic is only a container). `
      + `Use action="list", topic="${name}" instead to see what it holds: which sources and pages.`,
  }));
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

/**
 * title 入参 → 那份资料或那张页面：资料短 ID、页面路径直接认；其余在 topic 范围内（不传 = 全库）
 * 按标题模糊匹配，资料与各类页面一起找，传了 kind 只在那一类里找。重名走三件工具共用的规则（pickNamed）：
 * 类型不同列「标题（类型）」让模型传 kind，同类型列所属与关联、带路径（资料是短 ID）让它原样填回 title。
 */
async function pickTarget(
  ref: string,
  kind: string,
  scope: TopicScope | null,
  world: TopicWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<ReadTarget> {
  const pagesOn = Boolean(world.pages && deps.readWikiPage);
  if (!kind || kind === BOOK_KIND) {
    const book = bookById(ref, world.books, lang);
    if (book) return { book };
  }
  const byPath = (world.pages ?? []).find(page => page.rel === ref.trim());
  if (byPath && pagesOn) return { page: byPath };

  const books = !kind || kind === BOOK_KIND ? (scope ? scope.books : world.books) : [];
  const pages = !pagesOn || kind === BOOK_KIND
    ? []
    : scope ? pagesOfTopic(scope, world.pages ?? []) : world.pages ?? [];
  const items: ReadTarget[] = [...books.map(book => ({ book })), ...pages.map(page => ({ page }))];
  const read = deps.readWikiPage;
  const bookFacts = (book: McpBook): CandidateFacts => ({
    owner: topicOwnerText(bookTopics(book, world).filter(name => name !== UNCATEGORIZED), lang),
    related: [],
    updatedAt: book.createdAt,
    timeVerb: pick(lang, { zh: '导入', en: 'imported' }),
  });

  try {
    return await pickNamed(ref, items, {
      noun: pick(lang, { zh: '资料或页面', en: 'source or page' }),
      param: 'title',
      lang,
      kind: kind ? { value: kind, matches: target => targetKind(target) === kind } : undefined,
      title: targetTitle,
      typeLabel: targetKind,
      handle: target => (target.book ? bookShortId(target.book.id) : target.page.rel),
      handleName: target => (target.book
        ? pick(lang, { zh: '短 ID', en: 'short ID' })
        : pick(lang, { zh: '路径', en: 'path' })),
      facts: target => (target.book
        ? Promise.resolve(bookFacts(target.book))
        : wikiPageFacts(
          target.page, world.pages ?? [], world.books,
          read ? async page => collapseModules(wikiBody(await read(page.rel))).text : undefined,
          lang,
        )),
    });
  } catch (error) {
    // app 没开时只在资料里找了：资料里一个沾边的都没有，就把「页面读不到」一并说清，别让它以为库里没有
    const needle = ref.trim().toLowerCase();
    const nearBook = books.some(book => {
      const name = book.title.trim().toLowerCase();
      return name.includes(needle) || needle.includes(name);
    });
    if (!pagesOn && !nearBook && error instanceof McpToolError) {
      throw new McpToolError(`${pick(lang, APP_OFF_READ)}${pick(lang, {
        zh: '这一次只在资料里找了：',
        en: ' This time only sources were searched: ',
      })}${error.message}`);
    }
    throw error;
  }
}

/** 资料的纯文本：content_raw / 转写；都没有（EPUB）就用切好的章节拼，带上目录 */
async function bookPlainText(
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

async function readBook(
  book: McpBook,
  args: Record<string, unknown>,
  world: TopicWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  // 先给文件卡片，再给内容
  const head = {
    card: await bookCard(book, deps, lang),
    book_id: bookShortId(book.id),
    topic: bookTopicsText(book, world, lang),
    ...(book.author ? { author: book.author } : {}),
  };
  if (asString(args.pages).trim() && book.format !== 'pdf') {
    throw new McpToolError(pick(lang, {
      zh: `pages 只用于 PDF，「${book.title}」是${bookTypeLabel(book, lang)}。去掉 pages 再读；长正文用 offset 翻页。`,
      en: `pages only applies to PDFs; "${book.title}" is ${bookTypeLabel(book, lang)}. Read again without pages; page through long text with offset.`,
    }));
  }
  if (book.format === 'image') return readImageBook(book, head, deps, lang);
  if (book.format === 'photos') return readPhotosBook(book, head, deps, lang);
  if (NO_TEXT_FORMATS.includes(book.format)) return { ...head, note: pick(lang, FILE_NO_TEXT_NOTE) };
  if (book.format === 'pdf') {
    // 存了逐页文字就按页读；还没补抽完的存量 PDF 照旧读 content_raw
    const paged = await readPdf(book, head, args, deps, lang);
    if (paged) return paged;
  }

  const media = transcriptStatus(book);
  if (media && media !== 'ready') {
    return { ...head, status: pick(lang, TRANSCRIPT_STATUS_LABEL[media]), note: transcriptPendingNote(media, lang) };
  }

  const { text, toc } = await bookPlainText(book.id, deps, lang);
  if (!text) {
    return {
      ...head,
      status: pick(lang, NO_RAW_TEXT),
      note: pick(lang, {
        zh: '这份还没有可读的正文：没存纯文本，也还没切好章节（EPUB 要在 app 里建好索引后才读得到），本工具读不到它的正文。如实告诉用户，不要编内容。',
        en: 'This one has no readable text yet: no plain text is stored and it has not been split into chapters (an EPUB becomes '
          + 'readable once the app has indexed it), so this tool cannot read its text. Tell the user plainly; do not make up content.',
      }),
    };
  }

  const page = paginateText(
    text,
    { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
    { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
    lang,
  );
  if (media) return { ...(await transcriptHead(book, head, deps, lang)), ...page, note: transcriptReadNote(page.note, lang) };
  if (!toc) return { ...head, ...page };
  // 按章节拼出来的正文（EPUB）：带上目录，读某一章把它的 offset 原样填回来
  const tocNote = pick(lang, {
    zh: `这本书按章节存着，toc 是目录：每章从正文第几个字开始（offset）、有多少字（chars）。读某一章就把它的 offset 填进 offset 再调一次。`,
    en: 'This book is stored by chapter; toc is its table of contents: where each chapter starts in the text (offset) and how long it is (chars). To read a chapter, call again with its offset.',
  });
  return { ...head, toc, ...page, note: [tocNote, page.note].filter(Boolean).join(pick(lang, { zh: '', en: ' ' })) };
}

/** 已转写的音视频：行头带上状态与时长（最后一句的结束时间；宿主给不了逐句转写就不报时长） */
async function transcriptHead(
  book: McpBook,
  head: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<Record<string, unknown>> {
  const segments = deps.listTranscriptSegments ? await deps.listTranscriptSegments(book.id).catch(() => []) : [];
  const duration = transcriptDurationMs(segments);
  return {
    ...head,
    status: pick(lang, TRANSCRIPT_STATUS_LABEL.ready),
    ...(duration > 0 ? { duration: formatClock(duration) } : {}),
  };
}

/** 文字稿的读法提示，接在分页提示前面 */
function transcriptReadNote(pageNote: string | undefined, lang: McpUiLanguage): string {
  const tip = pick(lang, {
    zh: '这是音视频的文字稿，一句一行带时间点；时间点可用于引用；读长文字稿用 offset 分页。',
    en: 'This is the transcript of an audio / video, one sentence per line with its timestamp; timestamps can be used for '
      + 'citations; page through a long transcript with offset.',
  });
  return [tip, pageNote].filter(Boolean).join(pick(lang, { zh: '', en: ' ' }));
}

/** 「谁引用了它」最多列几条 */
const REFERENCED_MAX = 5;

/**
 * 指向这一页的关系（正文链接、相关、父子……都算），按来源去重；取不到关系图返回 null。
 * 图由 app 建（getRelationMap），与关系地图同一份。
 */
async function referencedBy(
  page: McpWikiPage,
  deps: McpToolDeps,
): Promise<{ count: number; items: Array<{ kind: string; title: string }> } | null> {
  if (!deps.getRelationMap) return null;
  const graph = await deps.getRelationMap().catch(() => null);
  if (!graph) return null;
  const self = `page:${page.rel}`;
  const sources: string[] = [];
  for (const edge of graph.edges) {
    for (const relation of edge.relations) {
      if (relation.target === self && relation.source !== self && !sources.includes(relation.source)) {
        sources.push(relation.source);
      }
    }
  }
  const nodes = sources
    .map(id => graph.nodes.find(node => node.id === id))
    .filter((node): node is NonNullable<typeof node> => Boolean(node));
  return {
    count: nodes.length,
    items: nodes.slice(0, REFERENCED_MAX).map(node => ({
      kind: node.type === 'book' ? BOOK_KIND : PAGE_TYPE_LABEL[node.type],
      title: node.title,
    })),
  };
}

async function readPage(
  page: McpWikiPage,
  args: Record<string, unknown>,
  world: TopicWorld,
  deps: McpToolDeps,
  read: (rel: string) => Promise<string>,
  lang: McpUiLanguage,
): Promise<unknown> {
  const detailed = formatArg(args) === 'detailed';
  const raw = await read(page.rel);
  // 模块源码动辄几百 KB，折成一行占位再分页（offset 也按折叠后的文本算）
  const body = collapseModules(wikiBody(raw)).text;
  const owners = pageBookIds(page)
    .map(id => world.books.find(book => book.id === id))
    .filter((book): book is McpBook => Boolean(book));
  const topicNames = pageTopics(page, world).filter(name => name !== UNCATEGORIZED);
  const refs = await referencedBy(page, deps);

  const notes = [
    detailed
      ? pick(lang, {
        zh: '正文里段尾的 ^xxxx 是块 id，引用某一段时原样带上它。',
        en: 'The ^xxxx at the end of a paragraph is its block id; keep it as is when citing that paragraph.',
      })
      : pick(lang, {
        zh: '精简档已去掉段尾的块 id；要引用某一段就用 format="detailed" 再读一次。'
          + '改这一页用 edit_page，精确替换要原样抄上面的正文片段。',
        en: 'Concise mode strips the block ids at paragraph ends; to cite a paragraph, read again with format="detailed". '
          + 'To change this page use edit_page; exact replacements must copy the text above verbatim.',
      }),
    ...(refs ? [] : [pick(lang, {
      zh: '这一次取不到关系图，没给「谁引用了它」；要看引用关系用 action="map"。',
      en: 'The relation map was unavailable this time, so referenced_by is missing; use action="map" for references.',
    })]),
  ];

  return {
    kind: PAGE_TYPE_LABEL[page.type],
    title: page.title,
    path: page.rel,
    ...(topicNames.length ? { topic: topicNames.map(name => topicLabel(name, lang)).join(listSep(lang)) } : {}),
    ...(owners.length
      ? { books: owners.map(book => ({ title: book.title, book_id: bookShortId(book.id) })) }
      : {}),
    ...(isoTime(page.updatedAt ?? undefined) ? { updated_at: isoTime(page.updatedAt ?? undefined) } : {}),
    ...paginateText(
      detailed ? body : stripBlockIds(body),
      { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
      { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
      lang,
    ),
    ...(refs ? { referenced_by: refs } : {}),
    note: notes.join(pick(lang, { zh: '', en: ' ' })),
  };
}

/** 读一个模块的完整属性与源码：源码沿用读正文的分页 */
async function readModule(
  page: McpWikiPage,
  rawId: string,
  args: Record<string, unknown>,
  read: (rel: string) => Promise<string>,
  lang: McpUiLanguage,
): Promise<unknown> {
  const { modules } = collapseModules(wikiBody(await read(page.rel)));
  const id = moduleId(rawId);
  const module = id ? modules.get(id) : undefined;
  if (!module) {
    throw new McpToolError(pick(lang, {
      zh: `「${page.title}」里没有模块「${rawId}」。`,
      en: `"${page.title}" has no module "${rawId}". `,
    }) + moduleListText(modules, lang) + pick(lang, {
      zh: 'module 填占位里的 id（如 m1）。',
      en: 'Pass the id from the placeholder (e.g. m1) as module.',
    }));
  }
  const attrs = parseIndentedModuleFence(module.raw)?.attrs;
  if (!attrs) {
    throw new McpToolError(pick(lang, {
      zh: `模块 ${id} 的代码块格式坏了（信息串不是合法的单行 JSON），读不出属性。可以用 edit 删掉它的占位行后重写一个。`,
      en: `The code block of module ${id} is malformed (its info string is not valid single-line JSON), so its attributes cannot be read. You can delete its placeholder line with edit and write a new one.`,
    }));
  }
  const format = attrs.format === 'react' ? 'react' : 'html';
  const source = String((format === 'react' ? attrs.code : attrs.html) ?? '');
  const { text, ...paging } = paginateText(
    source,
    { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
    { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
    lang,
  );
  return {
    page: page.title,
    path: page.rel,
    module: id,
    title: attrs.title,
    format,
    layout: attrs.layout,
    width: attrs.width,
    state: attrs.state ?? {},
    texts: attrs.texts ?? {},
    code: text,
    ...paging,
    note: [paging.note, pick(lang, {
      zh: `改这个模块用 edit_page(action="edit", title, module="${id}", code=…)，只传要改的字段；`
        + 'state 和 texts 默认保留。写法按「交互模块写作规范」skill 来。',
      en: `To change this module use edit_page(action="edit", title, module="${id}", code=…), passing only what changes; `
        + 'state and texts are kept by default. Follow the "interactive-modules" skill for how to write it.',
    })].filter(Boolean).join(pick(lang, { zh: '。', en: '. ' })),
  };
}

/** read(path=…)：路径 → 短 ID → 标题依次认（resolveEntry），认到什么读什么 */
async function readByPath(
  ref: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const kind = kindArg(asString(args.kind), lang);
  const module = asString(args.module).trim();
  const world = await loadWorld(deps);
  const read = deps.readWikiPage;
  const found: ResolvedEntry = await resolveEntry(ref, await pathSources(world, deps), {
    lang,
    param: 'path',
    fuzzy: ['book', 'page'],
    ...(kind ? { kind: { value: kind, matches: item => entryTypeLabel(item) === kind } } : {}),
    ...(read ? { readBody: async (page: McpWikiPage) => collapseModules(wikiBody(await read(page.rel))).text } : {}),
  });

  if (found.entry === 'folder') {
    throw new McpToolError(pick(lang, {
      zh: `「${found.rel}」是一个文件夹，read 一次只读一个文件。看里面有什么用 ${JSON.stringify({ action: 'list', path: found.rel })}。`,
      en: `"${found.rel}" is a folder; read reads one file at a time. To see what is inside, use ${JSON.stringify({ action: 'list', path: found.rel })}.`,
    }));
  }
  if (found.entry === 'file') return fileCard(found.rel, deps, lang);
  if (found.entry === 'book' || found.entry === 'alias') {
    if (!found.book) {
      throw new McpToolError(pick(lang, {
        zh: `「${found.rel}」是一个替身，但它指向的资料已经不在资料库里了。`,
        en: `"${found.rel}" is an alias, but the Source it points to is no longer in the library.`,
      }));
    }
    if (module) {
      throw new McpToolError(pick(lang, {
        zh: `「${found.book.title}」是资料，资料里没有自定义模块；module 只对页面有用。`,
        en: `"${found.book.title}" is a source, and sources have no custom modules; module only applies to pages.`,
      }));
    }
    return readBook(found.book, args, world, deps, lang);
  }
  // 页面：不在索引里（外部刚建的、或 app 没开）就按文件名当一张页面读
  const page: McpWikiPage = found.page ?? { rel: found.rel, type: 'output', title: baseName(found.rel).replace(/\.md$/i, '') };
  if (page.type === 'question') throw topicHasNoBody(page.title, lang);
  if (!read) throw new McpToolError(pick(lang, APP_OFF_READ));
  if (module) return readModule(page, module, args, read, lang);
  return readPage(page, args, world, deps, read, lang);
}

async function readOne(
  ref: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const kind = kindArg(asString(args.kind), lang);
  const module = asString(args.module).trim();
  if (module.toLowerCase() === 'guide') {
    throw new McpToolError(pick(lang, {
      zh: '模块写作规范已下架，改成「交互模块写作规范」skill。read 的 module 只填占位里的模块 id（如 m1）。',
      en: 'The module writing guide has moved into the "interactive-modules" skill. In read, module only takes a placeholder id such as m1.',
    }));
  }
  const world = await loadWorld(deps);
  if (kind === '主题') {
    const match = world.pages ? matchByName(ref, world.questions, page => page.title).hit : null;
    throw topicHasNoBody(match?.title ?? ref, lang);
  }
  const read = deps.readWikiPage;
  if (kind && kind !== BOOK_KIND && (!world.pages || !read)) throw new McpToolError(pick(lang, APP_OFF_READ));
  const topicName = asString(args.topic).trim();
  const scope = topicName ? resolveTopic(topicName, world, lang) : null;

  let target: Awaited<ReturnType<typeof pickTarget>>;
  try {
    target = await pickTarget(ref, kind, scope, world, deps, lang);
  } catch (e) {
    // 按别的类型找没找到、名字却正好是个主题（拿主题名当总结读）：直接说它是主题、该怎么看
    const topic = e instanceof McpToolError && kind && world.pages
      ? world.questions.find(page => page.title.trim().toLowerCase() === ref.trim().toLowerCase())
      : undefined;
    if (topic) throw topicHasNoBody(topic.title, lang);
    throw e;
  }
  if (target.book) {
    if (module) {
      throw new McpToolError(pick(lang, {
        zh: `「${target.book.title}」是资料，资料里没有自定义模块；module 只对页面有用。`,
        en: `"${target.book.title}" is a source, and sources have no custom modules; module only applies to pages.`,
      }));
    }
    return readBook(target.book, args, world, deps, lang);
  }
  const { page } = target;
  if (page.type === 'question') throw topicHasNoBody(page.title, lang);
  if (!read) throw new McpToolError(pick(lang, APP_OFF_READ));
  if (module) return readModule(page, module, args, read, lang);
  return readPage(page, args, world, deps, read, lang);
}

// ── list 的分派 ─────────────────────────────────────────────────────────────

async function list(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const pathRef = asString(args.path).trim();
  // 传了 path：列这个位置里的文件夹与文件（kind / topic / status 不看）
  if (pathRef) return listPath(pathRef, args, await loadWorld(deps), deps, lang);
  const kind = kindArg(asString(args.kind), lang);
  const topicName = asString(args.topic).trim();
  const world = await loadWorld(deps);
  // 什么都不传 = 主题清单（同 kind=主题）
  if (!kind && !topicName) return listTopicKinds(args, world, deps, lang);
  if (topicName && (!kind || kind === '主题')) {
    return topicContents(resolveTopic(topicName, world, lang), args, world, deps, lang);
  }
  if (kind === '主题') return listTopicKinds(args, world, deps, lang);
  const scope = topicName ? resolveTopic(topicName, world, lang) : null;
  return listByKind(kind, scope, args, world, deps, lang);
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 四个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  {
    action: 'list',
    usage: {
      zh: '列清单：什么都不传 = 主题清单（status 可选），path = 这个位置里的文件夹与文件（type / recursive / offset 可选），'
        + 'topic = 一个主题的全貌，kind = 全库这一类（offset 翻页）',
      en: 'list: nothing = all Topics (status optional), path = the folders and files at that location (type / recursive / offset optional), '
        + 'topic = everything in one Topic, kind = that kind across the library (page with offset)',
    },
  },
  {
    action: 'search',
    usage: { zh: '关键词找，必传 query，path / type / topic / kind 可选', en: 'keyword search; query required, path / type / topic / kind optional' },
  },
  {
    action: 'read',
    usage: {
      zh: '读一个文件（资料或页面），必传 path 或 title（二选一），topic / kind / module / offset / max_chars / pages（只用于 PDF）可选',
      en: 'read one file (source or page); path or title required (one of them), topic / kind / module / offset / max_chars / pages (PDF only) optional',
    },
  },
  {
    action: 'map',
    usage: { zh: '以一篇为中心的关系图，必传 title，kind / hops 可选', en: 'relation graph around one item; title required, kind / hops optional' },
  },
];

/** 每个 action 认哪些参数，其余传了就忽略并注明（camelCase 是模型偶尔抄错的写法，照收） */
const ACTION_ARGS: Record<string, readonly string[]> = {
  search: ['query', 'topic', 'kind', 'path', 'type'],
  // page / book 是改名前的旧参数，当 title 的别名照收
  read: ['path', 'title', 'page', 'book', 'kind', 'topic', 'module', 'offset', 'max_chars', 'maxChars', 'pages'],
  // center 是 get_relation_map 时代的旧参数，当 title 的别名照收
  map: ['title', 'center', 'kind', 'hops'],
};

/** list 认哪些参数：status 只对主题清单有用，看一个主题的全貌时传了就忽略；offset 只对按类型列有用 */
function listArgs(args: Record<string, unknown>): readonly string[] {
  if (asString(args.path).trim()) return ['path', 'type', 'recursive', 'offset'];
  const kind = canonicalKind(asString(args.kind).trim());
  const topicList = (!kind || kind === '主题') && !asString(args.topic).trim();
  if (topicList) return ['kind', 'status'];
  // offset 只对按类型列（listByKind）有用
  return kind && kind !== '主题' ? ['kind', 'topic', 'offset'] : ['kind', 'topic'];
}

/** 缺必传参数时附一条照着就能调对的示例 */
const EXAMPLES: Record<string, Record<string, string>> = {
  search: { query: '{"action":"search","query":"注意力机制"}' },
  read: { 'path / title': '{"action":"read","path":"大模型评测/论文/Attention.pdf"}' },
  map: { title: '{"action":"map","title":"Transformer"}' },
};

/**
 * 主题这一侧的四个 action：列清单 → 关键词找 → 读一篇（含读模块源码）→ 关系图。
 * action 必传、不猜；用不上的参数传了就忽略并注明。
 */
export async function browseTopics(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const action = readActionArg('browse_topics', args, ACTIONS, lang);
  const used = action === 'list' ? listArgs(args) : ACTION_ARGS[action];
  const note = ignoredArgsText(action, unusedArgs(args, used), lang);
  const missing = (name: string) => missingArgError(action, name, EXAMPLES[action]?.[name] ?? '', lang);
  const need = (name: string) => {
    const value = asString(args[name]).trim();
    if (!value) throw missing(name);
    return value;
  };

  switch (action) {
    case 'map': {
      const title = asString(args.title).trim() || asString(args.center).trim();
      if (!title) throw missing('title');
      return withIgnored(topicMap(title, args, deps, lang), note);
    }
    case 'read': {
      const pathRef = asString(args.path).trim();
      // path 与 title 二选一：都传了按 path 认，title 算忽略；path 自带位置，topic 也用不上
      if (pathRef) {
        const used = ACTION_ARGS.read.filter(name => !['title', 'page', 'book', 'topic'].includes(name));
        const ignored = ignoredArgsText(action, unusedArgs(args, used), lang);
        return withIgnored(readByPath(pathRef, args, deps, lang), ignored);
      }
      const title = asString(args.title).trim();
      // 中转缓存着旧的工具清单，老对话还会传 page / book：当 title 的别名收下，并在返回里说一句
      const legacy = asString(args.page).trim() || asString(args.book).trim();
      if (!title && !legacy) throw missing('path / title');
      const result = withIgnored(readOne(title || legacy, args, deps, lang), note);
      if (title || !legacy) return result;
      const value = await result;
      return {
        ...(value as Record<string, unknown>),
        renamed: pick(lang, {
          zh: 'page / book 参数已改名 title，下次直接传 title。',
          en: 'The page / book parameters have been renamed to title; pass title next time.',
        }),
      };
    }
    case 'search':
      return withIgnored(search(need('query'), args, deps, lang), note);
    default:
      return withIgnored(list(args, deps, lang), note);
  }
}

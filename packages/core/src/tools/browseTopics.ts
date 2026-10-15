/**
 * tools/browseTopics.ts — browse_topics 的工具语义层：主题 tab 的唯一读入口。
 *
 * action 必传、六选一：overview = 主题总览、topic = 主题详情、search = 关键词搜索、
 * read_book / read_page = 读正文、module_guide = 模块写作规范。这个 action 用不上的参数传了就忽略，
 * 并在返回里说清忽略了谁——模型偶尔会把上一轮的参数原样带上，静默忽略它只会让它以为答的是另一个问题。
 *
 * 取数分两侧：**主题的真源是 wiki 里的主题文件**（questions/ 下的 question 页），一个主题名下的
 * 资料 = 主题页头 book_ids（app 侧算好的 materialBookIds）。单一归属：一份资料只属于一个主题，
 * 正文里的 `[[book:…]]` 只是引用、不算归属；原文来自 books 表（两个宿主都读得到）。
 * wiki 页面来自 McpToolDeps 里带 `?` 的 listWikiPages / readWikiPage，那是 **app 独有的能力**
 * （wiki 业务代码全在前端）。字段缺席 = app 没开，四档各自降级并在返回里注明，不当故障报：
 * 降级时主题只能按合并前的旧分组表（topics + books.topic_id）列，用户后来新建的主题不在里面，
 * 所以返回里必须说清「可能与 app 里的主题不一致」。
 *
 * 纯函数，取数一律走 deps。
 */

import {
  asString, ignoredArgsText, isoTime, readActionArg, unusedArgs, withIgnored, type ReadAction,
} from './args.js';
import { formatArg } from './format.js';
import { matchByName } from './fuzzy.js';
import { collapseModules, moduleId, moduleListText } from './moduleFold.js';
import { moduleGuide } from './moduleGuide.js';
import { pick, type Bilingual } from './lang.js';
import { pickNamed, unmatchedText, wikiPageFacts } from './pickNamed.js';
import { toPlainText } from './plainText.js';
import { paginateText, truncateList } from './truncate.js';
import { WIKI_LINK_INNER, wikiLinkText } from '../wikiMarkup.js';
import { parseIndentedModuleFence } from '../wikiModuleFence.js';
import {
  McpToolError,
  type McpBook,
  type McpTopic,
  type McpToolDeps,
  type McpUiLanguage,
  type McpWikiPage,
  type McpWikiPageType,
} from './types.js';

/** 第 4 档读原文的字符上限：与 browse_library 第 3 档同一档位，模型已经会用那套分页字段 */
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

/** 未归类那一档：不属于任何主题的那些资料，用字面值传 */
const UNCATEGORIZED = '未归类';
/** 未归类的英文显示名；入参 Unsorted / Uncategorized（不分大小写）也认 */
const UNCATEGORIZED_EN = 'Unsorted';

/** topic 入参是不是「未归类」 */
function isUncategorized(name: string): boolean {
  const text = name.trim();
  return text === UNCATEGORIZED || ['unsorted', 'uncategorized'].includes(text.toLowerCase());
}

/** 主题名的显示：内部一律用中文值，只有「未归类」按界面语言换说法 */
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

/** 页面类型 → 对外说法（术语表那张表，全工具按它说话） */
export const PAGE_TYPE_LABEL: Record<McpWikiPageType, string> = {
  question: '主题',
  source: '总结页',
  excerpt: '摘录',
  concept: '概念',
  entity: '实体',
  output: '主题总结',
};

/** 主题总结的老说法：改名前的「主题页」「文档」照认（老调用、模型记忆里的叫法） */
const OUTPUT_KIND_ALIASES = ['主题页', '文档'];

/** kind 的英文说法（术语表，不分大小写）→ 枚举值；kind 的枚举值本身仍是中文 */
const KIND_ALIASES_EN: Record<string, string> = {
  'topic': '主题',
  'source': '原文',
  'summary': '总结页',
  'summary page': '总结页',
  'concept': '概念',
  'entity': '实体',
  'excerpt': '摘录',
  'topic summary': '主题总结',
};

/** kind 入参的老说法与英文说法换成现行的枚举值，其余原样返回 */
export function canonicalKind(text: string): string {
  if (OUTPUT_KIND_ALIASES.includes(text)) return PAGE_TYPE_LABEL.output;
  return KIND_ALIASES_EN[text.trim().toLowerCase()] ?? text;
}

/** 搜索的 kind 枚举 → 页面类型；「主题」搜主题名、「原文」搜资料正文，都不在这张表里 */
const KIND_TYPES: Record<string, McpWikiPageType> = {
  '总结页': 'source',
  '摘录': 'excerpt',
  '概念': 'concept',
  '实体': 'entity',
  '主题总结': 'output',
};

const SEARCH_KINDS = ['主题', '原文', ...Object.keys(KIND_TYPES)];

/** 挂在原文上的四类页面，不传 kind 时全搜 */
const SOURCE_PAGE_TYPES: McpWikiPageType[] = ['source', 'concept', 'entity', 'excerpt'];

/** 资料格式 → 对外说法；表外的格式原样透出（core 不枚举 books.format） */
const BOOK_TYPE_LABEL: Record<string, Bilingual> = {
  article: { zh: '网页', en: 'Web page' },
  transcript: { zh: '音视频', en: 'Audio/video' },
  epub: { zh: 'EPUB', en: 'EPUB' },
  pdf: { zh: 'PDF', en: 'PDF' },
};

/** 资料的两种读不到正文的状态 */
const TRANSCRIBING: Bilingual = { zh: '转写中', en: 'Transcribing' };
const NO_RAW_TEXT: Bilingual = { zh: '无可读原文', en: 'No readable text' };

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

/** 转写类的书没落转写句 = 还在转写，读不到正文（同书架卡片「待解析」的口径） */
const isTranscribing = (book: McpBook) => book.format === 'transcript' && !book.transcriptReady;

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

/** 一张页面挂在哪几份原文上：来源页 / 摘录写 book_id，概念页 / 实体页写 book_ids */
export function pageBookIds(page: McpWikiPage): string[] {
  return [...new Set([...(page.bookId ? [page.bookId] : []), ...(page.bookIds ?? [])])];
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

/** 正文首段的一句摘要（详细档每张页加一句），已去掉标题行与 wiki 链接语法；模块占位不算一段 */
function firstParagraph(body: string): string {
  const para = stripBlockIds(collapseModules(body).text)
    .split(/\n{2,}/)
    .map(block => block.trim())
    .find(block => block && !block.startsWith('#') && !/^\[reading-module m\d+/.test(block)) ?? '';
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
  /** 只有原文的片段带偏移：接着读正文时填进 offset 直接跳到这一段 */
  offset?: number;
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
    deps.listBooks(),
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

/** 一个主题下的 wiki 页面：挂在它名下资料上的四类原文页面 + 归属于它的主题页 */
function pagesOfTopic(scope: TopicScope, pages: readonly McpWikiPage[]): McpWikiPage[] {
  const bookIds = new Set(scope.books.map(book => book.id));
  return pages.filter(page => {
    if (page.type === 'question') return false;
    if (page.type === 'output') return (page.topicNames ?? []).includes(scope.name);
    return pageBookIds(page).some(id => bookIds.has(id));
  });
}

// ── 第 1 档：主题总览 ───────────────────────────────────────────────────────

async function overview(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const wanted = topicStatusValue(asString(args.status), lang);
  const world = await loadWorld(deps);
  const { books, pages } = world;

  const rows = allScopes(world).map(scope => {
    const owned = pages ? pagesOfTopic(scope, pages) : [];
    const updated = Math.max(
      scope.question?.updatedAt ?? 0,
      ...owned.map(page => page.updatedAt ?? 0),
      0,
    );
    return {
      status: scope.question?.status ?? '未解答',
      view: {
        topic: scope.name,
        books: scope.books.length,
        ...(pages ? { pages: owned.length } : {}),
        ...(isoTime(updated) ? { updated_at: isoTime(updated) } : {}),
      },
    };
  });

  // app 没开就没有状态可分组：一组装下全部，并说清为什么
  const groups = pages
    ? STATUS_ORDER
      .filter(status => !wanted || status === wanted)
      .map(status => ({
        status: topicStatusLabel(status, lang),
        count: rows.filter(row => row.status === status).length,
        topics: rows.filter(row => row.status === status).map(row => row.view),
      }))
    : [{
      status: pick(lang, { zh: '状态不可用', en: 'Status unavailable' }),
      count: rows.length,
      topics: rows.map(row => row.view),
    }];

  return {
    ...(wanted && pages ? { filter: { status: topicStatusLabel(wanted, lang) } } : {}),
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
    note: pick(lang, {
      zh: '要看某个主题里有什么，用 action=topic 把主题名传给 topic；不知道东西在哪就用 action=search 传 query 搜。'
        + '只想看某一组主题就传 status（待研究 / 研究中 / 阶段完成）。',
      en: 'To see what is in a topic, use action=topic and pass its name to topic; if you don\'t know where something is, search with action=search and query. '
        + 'To see only one group of topics, pass status (待研究 / 研究中 / 阶段完成, i.e. to research / in progress / done for now).',
    }),
  };
}

// ── 第 2 档：主题详情 ───────────────────────────────────────────────────────

interface PageView {
  title: string;
  /** 一张概念 / 实体页来自多份原文时，每份下面都列，标「也见于《B》」 */
  also_from?: string;
  summary?: string;
}

/** 一张页面的清单视图；详细档多读一次盘，给正文首段那一句摘要 */
async function pageView(
  page: McpWikiPage,
  deps: McpToolDeps,
  detailed: boolean,
  alsoFrom?: string,
): Promise<PageView> {
  let summary = '';
  if (detailed && deps.readWikiPage) {
    const raw = await deps.readWikiPage(page.rel).catch(() => '');
    summary = firstParagraph(wikiBody(raw));
  }
  return {
    title: page.title,
    ...(alsoFrom ? { also_from: alsoFrom } : {}),
    ...(summary ? { summary } : {}),
  };
}

async function pageViews(
  pages: readonly McpWikiPage[],
  deps: McpToolDeps,
  detailed: boolean,
): Promise<PageView[]> {
  const views: PageView[] = [];
  for (const page of pages) views.push(await pageView(page, deps, detailed));
  return views;
}

/**
 * 「以原文为中心」的一份原文：它自己 + 挂在它上面的四类页面。
 * 「总结页 ✗」「尚无页面」必须明写——那是「研究一篇」流程判断该干什么的依据。
 */
async function sourceView(
  book: McpBook,
  pages: readonly McpWikiPage[] | null,
  titleOf: (bookId: string) => string | undefined,
  deps: McpToolDeps,
  detailed: boolean,
  lang: McpUiLanguage,
): Promise<Record<string, unknown>> {
  const head = {
    title: book.title,
    book_id: bookShortId(book.id),
    type: bookTypeLabel(book, lang),
    ...(isTranscribing(book) ? { status: pick(lang, TRANSCRIBING) } : {}),
  };
  if (!pages) return head;

  const mine = (type: McpWikiPageType) =>
    pages.filter(page => page.type === type && pageBookIds(page).includes(book.id));
  const summaries = mine('source');
  const concepts = mine('concept');
  const entities = mine('entity');
  const excerpts = mine('excerpt');

  if (summaries.length === 0 && concepts.length === 0 && entities.length === 0 && excerpts.length === 0) {
    return { ...head, pages: pick(lang, { zh: '尚无页面', en: 'No pages yet' }) };
  }

  /** 这张页面还来自哪几份原文（PRD：标「也见于《B》」） */
  const alsoFrom = (page: McpWikiPage) => {
    const others = pageBookIds(page)
      .filter(id => id !== book.id)
      .map(titleOf)
      .filter((title): title is string => Boolean(title));
    if (!others.length) return undefined;
    return pick(lang, {
      zh: `也见于${others.map(title => `《${title}》`).join('、')}`,
      en: `Also in ${others.map(title => `"${title}"`).join(', ')}`,
    });
  };
  const withAlso = async (list: readonly McpWikiPage[]) => {
    const views: PageView[] = [];
    for (const page of list) views.push(await pageView(page, deps, detailed, alsoFrom(page)));
    return views;
  };

  return {
    ...head,
    pages: pick(lang, {
      zh: `总结页 ${summaries.length > 0 ? '✓' : '✗'} · 概念页 ${concepts.length}`
        + ` · 实体页 ${entities.length} · 摘录 ${excerpts.length}`,
      en: `Summary ${summaries.length > 0 ? '✓' : '✗'} · Concepts ${concepts.length}`
        + ` · Entities ${entities.length} · Excerpts ${excerpts.length}`,
    }),
    ...(summaries.length ? { summary_pages: await withAlso(summaries) } : {}),
    ...(concepts.length ? { concepts: await withAlso(concepts) } : {}),
    ...(entities.length ? { entities: await withAlso(entities) } : {}),
    ...(excerpts.length ? { excerpts: await withAlso(excerpts) } : {}),
  };
}

async function topicDetail(
  name: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const world = await loadWorld(deps);
  const { books, pages } = world;
  const scope = resolveTopic(name, world, lang);
  const detailed = formatArg(args) === 'detailed';
  const titleOf = (bookId: string) => books.find(book => book.id === bookId)?.title;

  const sources: Array<Record<string, unknown>> = [];
  for (const book of scope.books) sources.push(await sourceView(book, pages, titleOf, deps, detailed, lang));

  // 未归类没有「以主题为中心」那一层，只有资料清单
  if (scope.uncategorized) {
    return {
      topic: topicLabel(UNCATEGORIZED, lang),
      book_count: scope.books.length,
      sources,
      ...(pages ? {} : { data_note: appOffNote(lang) }),
      note: pick(lang, {
        zh: '这些资料还没归类。要把它们收进主题用 manage_topics 的 move。',
        en: 'These sources are not sorted into a topic yet. To move them into a topic, use manage_topics move.',
      }),
    };
  }

  const outputs = pages?.filter(
    page => page.type === 'output' && (page.topicNames ?? []).includes(scope.name),
  ) ?? [];
  const updated = Math.max(
    scope.question?.updatedAt ?? 0,
    ...(pages ? pagesOfTopic(scope, pages).map(page => page.updatedAt ?? 0) : []),
    0,
  );

  return {
    topic: scope.name,
    ...(pages ? { status: topicStatusLabel(scope.question?.status, lang) } : {}),
    book_count: scope.books.length,
    ...(isoTime(updated) ? { updated_at: isoTime(updated) } : {}),
    ...(pages
      ? {
        topic_pages: {
          note: pick(lang, {
            zh: '主题自己没有正文，只有挂在它下面的主题总结',
            en: 'A topic has no body of its own, only the topic summaries under it',
          }),
          count: outputs.length,
          pages: await pageViews(outputs, deps, detailed),
        },
      }
      : {}),
    sources,
    ...(pages ? {} : { data_note: appOffNote(lang) }),
    note: pick(lang, {
      zh: '总结页 / 概念页 / 实体页 / 摘录都挂在某一份原文上，主题总结挂在主题上。'
        + '要读某份原文用 action=read_book 把它的 book_id 传给 book，要读某张页面用 action=read_page 把标题传给 page。',
      en: 'Summary, concept and entity pages and excerpts are attached to a source; topic summaries are attached to a topic. '
        + 'To read a source, use action=read_book with its book_id as book; to read a page, use action=read_page with its title as page.',
    }),
  };
}

// ── 第 3 档：搜索 ───────────────────────────────────────────────────────────

interface Hit {
  kind: string;
  title: string;
  /** 所在位置：原文给所属主题，挂在原文上的页面给《原文名》，主题页给主题名 */
  location: string;
  id?: string;
  hits: number;
  snippets: Snippet[];
}

function kindArg(raw: string, lang: McpUiLanguage): string {
  const text = canonicalKind(raw.trim());
  if (!text) return '';
  if (!SEARCH_KINDS.includes(text)) {
    throw new McpToolError(pick(lang, {
      zh: `kind「${raw}」认不出来。可选：${SEARCH_KINDS.join(' / ')}。`,
      en: `Unrecognized kind "${raw}". Options: ${SEARCH_KINDS.join(' / ')}.`,
    }));
  }
  return text;
}

/** 出参里「这份资料在哪个主题下」那一格（容错：万一有存量多归属就都列出来） */
const bookTopicsText = (book: McpBook, world: TopicWorld, lang: McpUiLanguage) =>
  bookTopics(book, world).map(name => topicLabel(name, lang)).join(listSep(lang));

/**
 * kind=主题 的取值域：app 在跑时主题就是那些主题文件，只能搜名字（主题没有正文）；
 * 降级时搜旧分组表的名字与摘要。
 */
function topicHaystacks(world: TopicWorld, scope: TopicScope | null): Array<{ name: string; text: string }> {
  if (world.pages) {
    const list = scope ? (scope.question ? [scope.question] : []) : world.questions;
    return list.map(page => ({ name: page.title, text: page.title }));
  }
  const list = scope ? (scope.legacy ? [scope.legacy] : []) : world.topics;
  return list.map(topic => ({ name: topic.name, text: `${topic.name}\n${topic.summary ?? ''}` }));
}

/** 搜索档 app 没开时补的那句 */
const SEARCHED_ONLY: Bilingual = {
  zh: '这一次只搜了资料原文与主题。',
  en: 'This search covered only source texts and topics.',
};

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
  const topicName = asString(args.topic).trim();

  const world = await loadWorld(deps);
  const { books, pages } = world;
  const scope = topicName ? resolveTopic(topicName, world, lang) : null;
  const hits: Hit[] = [];

  // 主题：搜主题名（主题没有正文），回答「有没有讲投资的主题」
  if (!kind || kind === '主题') {
    for (const item of topicHaystacks(world, scope)) {
      const matched = matchText(item.text, terms);
      if (matched) {
        hits.push({
          kind: '主题',
          title: item.name,
          location: pick(lang, { zh: '主题', en: 'Topic' }),
          hits: matched.count,
          snippets: matched.snippets,
        });
      }
    }
  }

  // 原文：扫 content_raw 的纯文本，片段带字符偏移（与第 4 档读正文的偏移同一把尺子）
  if (!kind || kind === '原文') {
    for (const book of scope ? scope.books : books) {
      if (isTranscribing(book)) continue;
      const text = toPlainText(await deps.getBookRawText(book.id));
      const matched = matchText(text, terms, true);
      if (matched) {
        hits.push({
          kind: '原文',
          title: book.title,
          location: bookTopicsText(book, world, lang),
          id: bookShortId(book.id),
          hits: matched.count,
          snippets: matched.snippets,
        });
      }
    }
  }

  // wiki 页面：去页头、去块 id、模块折成占位之后再匹配，否则会命中页头里的字段名、一串 ^xxxx 与组件源码
  const wantedTypes = kind
    ? (KIND_TYPES[kind] ? [KIND_TYPES[kind]] : [])
    : [...SOURCE_PAGE_TYPES, 'output' as McpWikiPageType];
  if (pages && deps.readWikiPage && wantedTypes.length > 0) {
    const inScope = scope ? pagesOfTopic(scope, pages) : pages;
    for (const page of inScope.filter(item => wantedTypes.includes(item.type))) {
      const body = stripBlockIds(collapseModules(wikiBody(await deps.readWikiPage(page.rel).catch(() => ''))).text);
      const matched = matchText(`${page.title}\n${body}`, terms);
      if (!matched) continue;
      const owners = pageBookIds(page)
        .map(id => books.find(book => book.id === id)?.title)
        .filter((title): title is string => Boolean(title));
      hits.push({
        kind: PAGE_TYPE_LABEL[page.type],
        title: page.title,
        location: page.type === 'output'
          ? ((page.topicNames ?? []).join(listSep(lang)) || pick(lang, { zh: '未归属主题', en: 'Not in any topic' }))
          : (owners.length
            ? owners.map(title => pick(lang, { zh: `《${title}》`, en: `"${title}"` })).join(listSep(lang))
            : pick(lang, { zh: '未关联原文', en: 'No linked source' })),
        hits: matched.count,
        snippets: matched.snippets,
      });
    }
  }

  const filter = {
    query,
    ...(terms.length > 1 ? { terms } : {}),
    ...(kind ? { kind } : {}),
    ...(scope ? { topic: topicLabel(scope.name, lang) } : {}),
  };
  const missingWiki = !pages && (!kind || kind !== '主题');

  if (hits.length === 0) {
    return {
      ...filter,
      count: 0,
      hits: [],
      ...(missingWiki ? { data_note: appOffNote(lang, SEARCHED_ONLY) } : {}),
      note: pick(lang, {
        zh: `没找到「${query}」。换个说法（同义词、更短的词）再搜一次，`
          + '或者去掉 kind / topic 限定放宽范围，不要直接回用户「没有」。',
        en: `Nothing found for "${query}". Search again with different wording (synonyms, shorter words), `
          + 'or drop the kind / topic filter to widen the scope. Do not just tell the user there is nothing.',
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

  return {
    ...filter,
    count: page.total,
    groups,
    ...(page.note ? { truncated: page.note } : {}),
    ...(missingWiki ? { data_note: appOffNote(lang, SEARCHED_ONLY) } : {}),
    note: pick(lang, {
      zh: '原文的片段带 offset，接着读那一段就用 action=read_book 把它填进 offset 和 book 一起传，不用从头读。'
        + '页面用 action=read_page 读全文。',
      en: 'Source snippets carry an offset: to read on from that spot, use action=read_book and pass it as offset along with book instead of reading from the start. '
        + 'Read pages in full with action=read_page.',
    }),
  };
}

// ── 第 4 档：读正文 ─────────────────────────────────────────────────────────

/** book 入参 → 那份资料：先按短 ID / 完整 id 的前缀认，认不出再按标题模糊匹配 */
function pickBook(ref: string, books: readonly McpBook[], lang: McpUiLanguage): McpBook {
  const needle = ref.trim().replace(/^b_/i, '').toLowerCase();
  if (/^[a-z0-9-]{4,}$/i.test(needle)) {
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
  }
  const match = matchByName(ref, books, book => book.title);
  if (match.hit) return match.hit;
  throw new McpToolError(unmatchedText(
    lang, pick(lang, { zh: '资料', en: 'source' }), ref, match, book => book.title,
    book => pick(lang, { zh: `${book.title}（${bookShortId(book.id)}）`, en: `${book.title} (${bookShortId(book.id)})` }),
  ));
}

/**
 * page 入参 → 那张页面：走三件工具共用的定位规则（pickNamed）——先认页面路径，再按标题模糊匹配；
 * 传了 kind 就只在那一类里找。重名时类型不同让模型传 kind，同类型列所属与关联、带路径让它原样填回。
 */
function pickPage(
  ref: string,
  kind: string,
  world: TopicWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<McpWikiPage> {
  if (kind === '原文') {
    throw new McpToolError(pick(lang, {
      zh: 'kind=原文 指的是资料本身，读资料正文用 action=read_book 传 book（标题或短 ID），read_page 只读 wiki 页面。',
      en: 'kind=原文 means the source itself: read a source\'s text with action=read_book and book (title or short ID); read_page only reads wiki pages.',
    }));
  }
  const pages = world.pages ?? [];
  const read = deps.readWikiPage;
  return pickNamed(ref, pages, {
    noun: pick(lang, { zh: '页面', en: 'page' }),
    param: 'page',
    lang,
    kind: kind ? { value: kind, matches: page => PAGE_TYPE_LABEL[page.type] === kind } : undefined,
    title: page => page.title,
    typeLabel: page => PAGE_TYPE_LABEL[page.type],
    handle: page => page.rel,
    handleName: () => pick(lang, { zh: '路径', en: 'path' }),
    facts: page => wikiPageFacts(
      page, pages, world.books,
      read ? async target => collapseModules(wikiBody(await read(target.rel))).text : undefined,
      lang,
    ),
  });
}

async function readBook(
  ref: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const world = await loadWorld(deps);
  const book = pickBook(ref, world.books, lang);
  const head = {
    title: book.title,
    book_id: bookShortId(book.id),
    type: bookTypeLabel(book, lang),
    topic: bookTopicsText(book, world, lang),
    ...(book.author ? { author: book.author } : {}),
    ...(book.sourceUrl ? { source_url: book.sourceUrl } : {}),
  };

  if (isTranscribing(book)) {
    return {
      ...head,
      status: pick(lang, TRANSCRIBING),
      note: pick(lang, {
        zh: '这份还在转写中，现在读不到正文。如实告诉用户等转写完成后再试，不要编内容。',
        en: 'This one is still being transcribed, so its text cannot be read yet. Tell the user plainly to try again '
          + 'after transcription finishes; do not make up content.',
      }),
    };
  }

  const text = toPlainText(await deps.getBookRawText(book.id));
  if (!text) {
    return {
      ...head,
      status: pick(lang, NO_RAW_TEXT),
      note: pick(lang, {
        zh: '这份没有存成可直接读取的纯文本（EPUB 这类要在 app 内阅读），本工具读不到它的正文。',
        en: 'This one is not stored as directly readable plain text (EPUB and the like are read inside the app), '
          + 'so this tool cannot read its text.',
      }),
    };
  }

  return {
    ...head,
    ...paginateText(
      text,
      { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
      { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
      lang,
    ),
  };
}

/** page 入参 → 能读正文的那一页（app 没开、指到主题文件都拒绝） */
async function readablePage(
  ref: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<{ page: McpWikiPage; world: TopicWorld; read: (rel: string) => Promise<string> }> {
  if (!deps.listWikiPages || !deps.readWikiPage) {
    throw new McpToolError(pick(lang, {
      zh: 'Reading app 未在运行，读 wiki 页面需要 app 在跑（页面在磁盘上，读取走 app 内的 wiki 服务）。'
        + '请用户打开 Reading 后再试；资料原文（book）不受影响，照常读得到。',
      en: 'The Reading app is not running. Reading wiki pages needs the app (pages are on disk, read through the app\'s wiki service). '
        + 'Ask the user to open Reading and try again; source texts (book) are unaffected and can still be read.',
    }));
  }
  const kind = kindArg(asString(args.kind), lang);
  const world = await loadWorld(deps);
  const page = await pickPage(ref, kind, world, deps, lang);
  if (page.type === 'question') {
    throw new McpToolError(pick(lang, {
      zh: `「${page.title}」是一个主题，主题没有正文（它只是个容器）。`
        + `改用 action="topic"、topic="${page.title}" 看它的详情：里面有哪些资料、哪些页面。`,
      en: `"${page.title}" is a topic, and topics have no body (a topic is only a container). `
        + `Use action="topic", topic="${page.title}" instead to see its details: which sources and pages it holds.`,
    }));
  }
  return { page, world, read: deps.readWikiPage };
}

async function readPage(
  ref: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const { page, world, read } = await readablePage(ref, args, deps, lang);
  const detailed = formatArg(args) === 'detailed';
  const raw = await read(page.rel);
  // 模块源码动辄几百 KB，折成一行占位再分页（offset 也按折叠后的文本算）
  const body = collapseModules(wikiBody(raw)).text;
  const owners = pageBookIds(page)
    .map(id => world.books.find(book => book.id === id))
    .filter((book): book is McpBook => Boolean(book));
  // 主题页的归属写在它自己身上，挂在原文上的那四类页面跟着原文的归属走（可能不止一个主题）
  const topicNames = page.type === 'output'
    ? (page.topicNames ?? [])
    : [...new Set(owners.flatMap(book => bookTopics(book, world)))];

  return {
    title: page.title,
    type: PAGE_TYPE_LABEL[page.type],
    path: page.rel,
    ...(topicNames.length ? { topic: topicNames.map(name => topicLabel(name, lang)).join(listSep(lang)) } : {}),
    ...(owners.length
      ? { books: owners.map(book => ({ title: book.title, book_id: bookShortId(book.id) })) }
      : {}),
    relations: {
      parent: page.relations.parent,
      children: page.relations.children,
      related: page.relations.related,
      depends_on: page.relations.dependsOn,
      conflicts_with: page.relations.conflictsWith,
    },
    ...(isoTime(page.updatedAt ?? undefined) ? { updated_at: isoTime(page.updatedAt ?? undefined) } : {}),
    ...paginateText(
      detailed ? body : stripBlockIds(body),
      { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
      { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
      lang,
    ),
    note: detailed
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
  };
}

/** 读一个模块的完整属性与源码：源码沿用第 4 档的分页 */
async function readModule(
  ref: string,
  rawId: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const { page, read } = await readablePage(ref, args, deps, lang);
  const { modules } = collapseModules(wikiBody(await read(page.rel)));
  const id = moduleId(rawId);
  const module = id ? modules.get(id) : undefined;
  if (!module) {
    throw new McpToolError(pick(lang, {
      zh: `「${page.title}」里没有模块「${rawId}」。`,
      en: `"${page.title}" has no module "${rawId}". `,
    }) + moduleListText(modules, lang) + pick(lang, {
      zh: 'module 填占位里的 id（如 m1）；要看写法规范用 action="module_guide"。',
      en: 'Pass the id from the placeholder (e.g. m1) as module; for the writing guide use action="module_guide".',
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
      zh: `改这个模块用 edit_page(action="edit_module", page, module="${id}", code=…)，只传要改的字段；`
        + 'state 和 texts 默认保留。写法拿不准先读 browse_topics(action="module_guide")。',
      en: `To change this module use edit_page(action="edit_module", page, module="${id}", code=…), passing only what changes; `
        + 'state and texts are kept by default. If unsure how to write it, read browse_topics(action="module_guide") first.',
    })].filter(Boolean).join(pick(lang, { zh: '。', en: '. ' })),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 六个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  { action: 'overview', usage: { zh: '主题总览，status 可选', en: 'topic overview; status optional' } },
  { action: 'topic', usage: { zh: '主题详情，必传 topic', en: 'topic details; topic required' } },
  { action: 'search', usage: { zh: '关键词搜索，必传 query，topic / kind 可选', en: 'keyword search; query required, topic / kind optional' } },
  { action: 'read_book', usage: { zh: '读一份资料，必传 book，offset 可选', en: 'read a source; book required, offset optional' } },
  {
    action: 'read_page',
    usage: {
      zh: '读一张页面，必传 page，kind / module 可选（传 module 读这个模块的源码）',
      en: 'read a page; page required, kind / module optional (module reads that module\'s source)',
    },
  },
  { action: 'module_guide', usage: { zh: '模块写作规范，不用别的参数', en: 'module writing guide, no other parameters' } },
];

/** 每个 action 认哪些参数，其余传了就忽略并注明（camelCase 是模型偶尔抄错的写法，照收） */
const ACTION_ARGS: Record<string, readonly string[]> = {
  overview: ['status'],
  topic: ['topic'],
  search: ['query', 'topic', 'kind'],
  read_book: ['book', 'offset', 'max_chars', 'maxChars'],
  read_page: ['page', 'kind', 'module', 'offset', 'max_chars', 'maxChars'],
  module_guide: [],
};

/** 每个 action 的必传参数缺了怎么说 */
function missingArg(action: string, name: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `action=${action} 要传 ${name}。`,
    en: `action=${action} needs ${name}.`,
  }));
}

/**
 * 主题 tab 的六个 action：总览 → 主题详情 → 搜索 → 读资料 / 读页面（含读模块源码）→ 模块写作规范。
 * action 必传、不猜；用不上的参数传了就忽略并注明。
 */
export async function browseTopics(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const action = readActionArg('browse_topics', args, ACTIONS, lang);
  const note = ignoredArgsText(action, unusedArgs(args, ACTION_ARGS[action]), lang);
  const need = (name: string) => {
    const value = asString(args[name]).trim();
    if (!value) throw missingArg(action, name, lang);
    return value;
  };

  switch (action) {
    case 'module_guide':
      return withIgnored(Promise.resolve({ module: 'guide', guide: moduleGuide(lang) }), note);
    case 'read_page': {
      const page = need('page');
      const module = asString(args.module).trim();
      if (!module) return withIgnored(readPage(page, args, deps, lang), note);
      if (module.toLowerCase() === 'guide') {
        throw new McpToolError(pick(lang, {
          zh: '模块写作规范是单独的 action：传 action="module_guide"（不用别的参数）。'
            + 'read_page 的 module 只填占位里的模块 id（如 m1）。',
          en: 'The module writing guide is its own action: pass action="module_guide" (no other parameters). '
            + 'In read_page, module only takes a placeholder id such as m1.',
        }));
      }
      return withIgnored(readModule(page, module, args, deps, lang), note);
    }
    case 'read_book':
      return withIgnored(readBook(need('book'), args, deps, lang), note);
    case 'search':
      return withIgnored(search(need('query'), args, deps, lang), note);
    case 'topic':
      return withIgnored(topicDetail(need('topic'), args, deps, lang), note);
    default:
      return withIgnored(overview(args, deps, lang), note);
  }
}

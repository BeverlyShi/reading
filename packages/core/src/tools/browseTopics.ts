/**
 * tools/browseTopics.ts — browse_topics 的工具语义层：主题 tab 的唯一读入口。
 *
 * 四档一件，靠传哪个参数区分：不传参 = 主题总览、传 topic = 主题详情、传 query = 关键词搜索、
 * 传 book / page = 读正文。参数之间不重叠，同时传了就按**更具体的那一档**执行并在返回里说清
 * 忽略了谁——模型偶尔会把上一轮的参数原样带上，静默忽略它只会让它以为答的是另一个问题。
 *
 * 取数分两侧：**主题的真源是 wiki 里的主题文件**（questions/ 下的 question 页），一个主题名下的
 * 资料 = 主题页头 book_ids 并上正文 `[[book:…]]` 引用（app 侧算好的 materialBookIds），
 * 因此一份资料可以同时属于多个主题；原文来自 books 表（两个宿主都读得到）。
 * wiki 页面来自 McpToolDeps 里带 `?` 的 listWikiPages / readWikiPage，那是 **app 独有的能力**
 * （wiki 业务代码全在前端）。字段缺席 = app 没开，四档各自降级并在返回里注明，不当故障报：
 * 降级时主题只能按合并前的旧分组表（topics + books.topic_id）列，用户后来新建的主题不在里面，
 * 所以返回里必须说清「可能与 app 里的主题不一致」。
 *
 * 纯函数，取数一律走 deps。
 */

import { asString, isoTime } from './args.js';
import { formatArg } from './format.js';
import { matchByName, unmatchedMessage } from './fuzzy.js';
import { toPlainText } from './plainText.js';
import { paginateText, truncateList } from './truncate.js';
import {
  McpToolError,
  type McpBook,
  type McpTopic,
  type McpToolDeps,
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

/** 页头的三态 → 对外文案（同 app 的 wikiVisuals.STATUS_LABEL，工具面统一说界面那套话） */
const STATUS_LABEL: Record<string, string> = {
  '未解答': '待研究',
  '部分回答': '研究中',
  '已回答': '阶段完成',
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
  output: '主题页',
};

/** 搜索的 kind 枚举 → 页面类型；「主题」搜主题名、「原文」搜资料正文，都不在这张表里 */
const KIND_TYPES: Record<string, McpWikiPageType> = {
  '总结页': 'source',
  '摘录': 'excerpt',
  '概念': 'concept',
  '实体': 'entity',
  '主题页': 'output',
};

const SEARCH_KINDS = ['主题', '原文', ...Object.keys(KIND_TYPES)];

/** 挂在原文上的四类页面，不传 kind 时全搜 */
const SOURCE_PAGE_TYPES: McpWikiPageType[] = ['source', 'concept', 'entity', 'excerpt'];

/** 资料格式 → 对外说法；表外的格式原样透出（core 不枚举 books.format） */
const BOOK_TYPE_LABEL: Record<string, string> = {
  article: '网页',
  transcript: '音视频',
  epub: 'EPUB',
  pdf: 'PDF',
};

// ── 小零件 ──────────────────────────────────────────────────────────────────

/** 资料短 ID：模型抄一遍不容易抄错，前缀唯一就够定位（同 check_feeds 的条目短 ID 的思路） */
export function bookShortId(id: string): string {
  return `b_${id.slice(0, 6)}`;
}

const bookTypeLabel = (book: McpBook) => BOOK_TYPE_LABEL[book.format] ?? book.format;

/** 转写类的书没落转写句 = 还在转写，读不到正文（同书架卡片「待解析」的口径） */
const isTranscribing = (book: McpBook) => book.format === 'transcript' && !book.transcriptReady;

/** 页头值 → 对外文案（manage_topics 的出参也用它，三态只翻译一遍） */
export const topicStatusLabel = (raw?: string) => STATUS_LABEL[raw ?? ''] ?? STATUS_LABEL['未解答'];

/** status 入参 → 页头值；界面文案与页头值都收（模型会照返回里的文案原样传回来） */
export function topicStatusValue(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  const found = Object.entries(STATUS_LABEL)
    .find(([value, label]) => label === text || value === text);
  if (found) return found[0];
  throw new McpToolError(
    `status「${raw}」认不出来。接受的写法：${Object.values(STATUS_LABEL).join(' / ')}。`,
  );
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

/** 正文首段的一句摘要（详细档每张页加一句），已去掉标题行与 wiki 链接语法 */
function firstParagraph(body: string): string {
  const para = stripBlockIds(body)
    .split(/\n{2,}/)
    .map(block => block.trim())
    .find(block => block && !block.startsWith('#')) ?? '';
  const text = para.replace(/\[\[([^\]|]+)(\|[^\]]+)?\]\]/g, '$1').replace(/\s+/g, ' ').trim();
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

const APP_OFF_NOTE = 'Reading app 未在运行，wiki 页面读不到，下面只有资料库那一侧的信息。';
/** 降级那一侧的主题是合并前的旧分组，用户后来新建的主题根本不在表里，别让模型当成全部 */
const LEGACY_NOTE = '主题按旧的分组表列出，可能与用户在 app 里看到的主题不一致。';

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

/** 一份资料属于哪些主题：**可以多个**；一个都不属于就是未归类 */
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

/** topic 入参 → 作用域。未归类是字面值，其余按主题名模糊匹配，不命中给候选不乱选 */
function resolveTopic(name: string, world: TopicWorld): TopicScope {
  if (name.trim() === UNCATEGORIZED) {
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
    if (!match.hit) throw new McpToolError(unmatchedMessage('主题', name, match, page => page.title));
    return scopeOfQuestion(match.hit, world);
  }
  const match = matchByName(name, world.topics, item => item.name);
  if (!match.hit) throw new McpToolError(unmatchedMessage('主题', name, match, item => item.name));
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

async function overview(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const wanted = topicStatusValue(asString(args.status));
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
        status: STATUS_LABEL[status],
        count: rows.filter(row => row.status === status).length,
        topics: rows.filter(row => row.status === status).map(row => row.view),
      }))
    : [{ status: '状态不可用', count: rows.length, topics: rows.map(row => row.view) }];

  return {
    ...(wanted && pages ? { filter: { status: STATUS_LABEL[wanted] } } : {}),
    groups,
    uncategorized: uncategorizedBooks(world).length,
    total_topics: rows.length,
    total_books: books.length,
    ...(pages
      ? {}
      : { data_note: `${APP_OFF_NOTE}${LEGACY_NOTE}主题状态、页面数与按状态筛选这一次都不可用。` }),
    note: '要看某个主题里有什么，把主题名传给 topic；不知道东西在哪就传 query 搜。'
      + '只想看某一组主题就传 status（待研究 / 研究中 / 阶段完成）。',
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
): Promise<Record<string, unknown>> {
  const head = {
    title: book.title,
    book_id: bookShortId(book.id),
    type: bookTypeLabel(book),
    ...(isTranscribing(book) ? { status: '转写中' } : {}),
  };
  if (!pages) return head;

  const mine = (type: McpWikiPageType) =>
    pages.filter(page => page.type === type && pageBookIds(page).includes(book.id));
  const summaries = mine('source');
  const concepts = mine('concept');
  const entities = mine('entity');
  const excerpts = mine('excerpt');

  if (summaries.length === 0 && concepts.length === 0 && entities.length === 0 && excerpts.length === 0) {
    return { ...head, pages: '尚无页面' };
  }

  /** 这张页面还来自哪几份原文（PRD：标「也见于《B》」） */
  const alsoFrom = (page: McpWikiPage) => {
    const others = pageBookIds(page)
      .filter(id => id !== book.id)
      .map(titleOf)
      .filter((title): title is string => Boolean(title));
    return others.length ? `也见于${others.map(title => `《${title}》`).join('、')}` : undefined;
  };
  const withAlso = async (list: readonly McpWikiPage[]) => {
    const views: PageView[] = [];
    for (const page of list) views.push(await pageView(page, deps, detailed, alsoFrom(page)));
    return views;
  };

  return {
    ...head,
    pages: `总结页 ${summaries.length > 0 ? '✓' : '✗'} · 概念页 ${concepts.length}`
      + ` · 实体页 ${entities.length} · 摘录 ${excerpts.length}`,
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
): Promise<unknown> {
  const world = await loadWorld(deps);
  const { books, pages } = world;
  const scope = resolveTopic(name, world);
  const detailed = formatArg(args) === 'detailed';
  const titleOf = (bookId: string) => books.find(book => book.id === bookId)?.title;

  const sources: Array<Record<string, unknown>> = [];
  for (const book of scope.books) sources.push(await sourceView(book, pages, titleOf, deps, detailed));

  // 未归类没有「以主题为中心」那一层，只有资料清单
  if (scope.uncategorized) {
    return {
      topic: UNCATEGORIZED,
      book_count: scope.books.length,
      sources,
      ...(pages ? {} : { data_note: `${APP_OFF_NOTE}${LEGACY_NOTE}` }),
      note: '这些资料还没归类。要把它们收进主题用 manage_topics 的 move。',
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
    ...(pages ? { status: topicStatusLabel(scope.question?.status) } : {}),
    book_count: scope.books.length,
    ...(isoTime(updated) ? { updated_at: isoTime(updated) } : {}),
    ...(pages
      ? {
        topic_pages: {
          note: '主题自己没有正文，只有挂在它下面的主题页',
          count: outputs.length,
          pages: await pageViews(outputs, deps, detailed),
        },
      }
      : {}),
    sources,
    ...(pages ? {} : { data_note: `${APP_OFF_NOTE}${LEGACY_NOTE}` }),
    note: '总结页 / 概念页 / 实体页 / 摘录都挂在某一份原文上，主题页挂在主题上。'
      + '要读某份原文把它的 book_id 传给 book，要读某张页面把标题传给 page。',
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

function kindArg(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  if (!SEARCH_KINDS.includes(text)) {
    throw new McpToolError(`kind「${raw}」认不出来。可选：${SEARCH_KINDS.join(' / ')}。`);
  }
  return text;
}

/** 出参里「这份资料在哪个主题下」那一格：属于多个主题就都列出来 */
const bookTopicsText = (book: McpBook, world: TopicWorld) => bookTopics(book, world).join('、');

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

async function search(
  query: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const terms = parseTerms(query);
  if (terms.join('').length < MIN_QUERY_CHARS) {
    throw new McpToolError(
      `query「${query}」太短了（至少 ${MIN_QUERY_CHARS} 个字符）：一个字的子串会把整库都命中。`
      + '换一个更具体的词再搜。',
    );
  }
  const kind = kindArg(asString(args.kind));
  const topicName = asString(args.topic).trim();

  const world = await loadWorld(deps);
  const { books, pages } = world;
  const scope = topicName ? resolveTopic(topicName, world) : null;
  const hits: Hit[] = [];

  // 主题：搜主题名（主题没有正文），回答「有没有讲投资的主题」
  if (!kind || kind === '主题') {
    for (const item of topicHaystacks(world, scope)) {
      const matched = matchText(item.text, terms);
      if (matched) {
        hits.push({
          kind: '主题',
          title: item.name,
          location: '主题',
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
          location: bookTopicsText(book, world),
          id: bookShortId(book.id),
          hits: matched.count,
          snippets: matched.snippets,
        });
      }
    }
  }

  // wiki 页面：去页头、去块 id 之后再匹配，否则会命中页头里的字段名与一串 ^xxxx
  const wantedTypes = kind
    ? (KIND_TYPES[kind] ? [KIND_TYPES[kind]] : [])
    : [...SOURCE_PAGE_TYPES, 'output' as McpWikiPageType];
  if (pages && deps.readWikiPage && wantedTypes.length > 0) {
    const inScope = scope ? pagesOfTopic(scope, pages) : pages;
    for (const page of inScope.filter(item => wantedTypes.includes(item.type))) {
      const body = stripBlockIds(wikiBody(await deps.readWikiPage(page.rel).catch(() => '')));
      const matched = matchText(`${page.title}\n${body}`, terms);
      if (!matched) continue;
      const owners = pageBookIds(page)
        .map(id => books.find(book => book.id === id)?.title)
        .filter((title): title is string => Boolean(title));
      hits.push({
        kind: PAGE_TYPE_LABEL[page.type],
        title: page.title,
        location: page.type === 'output'
          ? ((page.topicNames ?? []).join('、') || '未归属主题')
          : (owners.length ? owners.map(title => `《${title}》`).join('、') : '未关联原文'),
        hits: matched.count,
        snippets: matched.snippets,
      });
    }
  }

  const filter = {
    query,
    ...(terms.length > 1 ? { terms } : {}),
    ...(kind ? { kind } : {}),
    ...(scope ? { topic: scope.name } : {}),
  };
  const missingWiki = !pages && (!kind || kind !== '主题');

  if (hits.length === 0) {
    return {
      ...filter,
      count: 0,
      hits: [],
      ...(missingWiki ? { data_note: `${APP_OFF_NOTE}${LEGACY_NOTE}这一次只搜了资料原文与主题。` } : {}),
      note: `没找到「${query}」。换个说法（同义词、更短的词）再搜一次，`
        + '或者去掉 kind / topic 限定放宽范围，不要直接回用户「没有」。',
    };
  }

  const page = truncateList(
    hits.sort((a, b) => b.hits - a.hits),
    SEARCH_LIMIT,
    '加 kind 或 topic 缩小范围',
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
    ...(missingWiki ? { data_note: `${APP_OFF_NOTE}${LEGACY_NOTE}这一次只搜了资料原文与主题。` } : {}),
    note: '原文的片段带 offset，接着读那一段就把它填进 offset 传给 book，不用从头读。'
      + '页面用 page 读全文。',
  };
}

// ── 第 4 档：读正文 ─────────────────────────────────────────────────────────

/** book 入参 → 那份资料：先按短 ID / 完整 id 的前缀认，认不出再按标题模糊匹配 */
function pickBook(ref: string, books: readonly McpBook[]): McpBook {
  const needle = ref.trim().replace(/^b_/i, '').toLowerCase();
  if (/^[a-z0-9-]{4,}$/i.test(needle)) {
    const byId = books.filter(book => book.id.toLowerCase().startsWith(needle));
    if (byId.length === 1) return byId[0];
    if (byId.length > 1) {
      throw new McpToolError(
        `短 ID「${ref}」匹配到多份资料：${byId.map(book => `${bookShortId(book.id)}（${book.title}）`).join('、')}。`
        + '照清单里的完整短 ID 再传一次。',
      );
    }
  }
  const match = matchByName(ref, books, book => book.title);
  if (match.hit) return match.hit;
  throw new McpToolError(unmatchedMessage(
    '资料', ref, match, book => book.title, book => `${book.title}（${bookShortId(book.id)}）`,
  ));
}

/**
 * page 入参 → 那张页面：先按页面路径（rel）精确认，再按标题模糊匹配。
 * 标题全库不保证唯一（原文与总结页、两张总结页都可能同名），所以候选标题后面带类型；
 * 候选里还有同名的就再带归属与路径——路径原样传回来就能定位，不必再猜。
 */
function pickPage(ref: string, world: TopicWorld): McpWikiPage {
  const pages = world.pages ?? [];
  const byRel = pages.find(page => page.rel === ref.trim());
  if (byRel) return byRel;
  const match = matchByName(ref, pages, page => page.title);
  if (match.hit) return match.hit;

  const sameTitle = (a: McpWikiPage, b: McpWikiPage) =>
    a !== b && a.title.trim().toLowerCase() === b.title.trim().toLowerCase();
  const ownerOf = (page: McpWikiPage) => {
    const bookTitles = pageBookIds(page)
      .map(id => world.books.find(book => book.id === id)?.title)
      .filter((title): title is string => Boolean(title));
    if (bookTitles.length) return `原文「${bookTitles.join('」「')}」`;
    if (page.topicNames?.length) return `主题「${page.topicNames.join('」「')}」`;
    return '';
  };
  const label = (page: McpWikiPage) => {
    const twins = match.candidates.filter(other => sameTitle(page, other));
    if (twins.length === 0) return `${page.title}（${PAGE_TYPE_LABEL[page.type]}）`;
    const owner = twins.some(other => other.type === page.type) ? ownerOf(page) : '';
    return `${page.title}（${[PAGE_TYPE_LABEL[page.type], owner, `路径 ${page.rel}`].filter(Boolean).join('，')}）`;
  };
  const hasTwins = match.candidates.some(page => match.candidates.some(other => sameTitle(page, other)));
  throw new McpToolError(
    unmatchedMessage('页面', ref, match, page => page.title, label)
    + (hasTwins ? '。同名的页面把括号里的路径原样传给 page 就能定位' : ''),
  );
}

async function readBook(
  ref: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const world = await loadWorld(deps);
  const book = pickBook(ref, world.books);
  const head = {
    title: book.title,
    book_id: bookShortId(book.id),
    type: bookTypeLabel(book),
    topic: bookTopicsText(book, world),
    ...(book.author ? { author: book.author } : {}),
    ...(book.sourceUrl ? { source_url: book.sourceUrl } : {}),
  };

  if (isTranscribing(book)) {
    return {
      ...head,
      status: '转写中',
      note: '这份还在转写中，现在读不到正文。如实告诉用户等转写完成后再试，不要编内容。',
    };
  }

  const text = toPlainText(await deps.getBookRawText(book.id));
  if (!text) {
    return {
      ...head,
      status: '无可读原文',
      note: '这份没有存成可直接读取的纯文本（EPUB 这类要在 app 内阅读），本工具读不到它的正文。',
    };
  }

  return {
    ...head,
    ...paginateText(
      text,
      { offset: args.offset, max_chars: args.max_chars ?? args.maxChars },
      { maxChars: RAW_DEFAULT_CHARS, cap: RAW_MAX_CHARS },
    ),
  };
}

async function readPage(
  ref: string,
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  if (!deps.listWikiPages || !deps.readWikiPage) {
    throw new McpToolError(
      'Reading app 未在运行，读 wiki 页面需要 app 在跑（页面在磁盘上，读取走 app 内的 wiki 服务）。'
      + '请用户打开 Reading 后再试；资料原文（book）不受影响，照常读得到。',
    );
  }
  const world = await loadWorld(deps);
  const page = pickPage(ref, world);
  if (page.type === 'question') {
    throw new McpToolError(
      `「${page.title}」是一个主题，主题没有正文（它只是个容器）。`
      + `改用 topic="${page.title}" 看它的详情：里面有哪些资料、哪些页面。`,
    );
  }

  const detailed = formatArg(args) === 'detailed';
  const raw = await deps.readWikiPage(page.rel);
  const body = wikiBody(raw);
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
    ...(topicNames.length ? { topic: topicNames.join('、') } : {}),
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
    ),
    note: detailed
      ? '正文里段尾的 ^xxxx 是块 id，引用某一段时原样带上它。'
      : '精简档已去掉段尾的块 id；要引用某一段就用 format="detailed" 再读一次。'
        + '改这一页用 edit_page，精确替换要原样抄上面的正文片段。',
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 被更具体的那一档挤掉的参数：静默忽略会让模型以为答的是它问的那一问 */
function ignoredNote(kept: string, dropped: Array<[string, string]>): string | undefined {
  const names = dropped.filter(([, value]) => value).map(([name]) => name);
  if (names.length === 0) return undefined;
  return `一次只走一档：本次按 ${kept} 执行，已忽略 ${names.join(' / ')}。`
    + '要看那一档的结果，单独再调一次。';
}

const withNote = async (result: Promise<unknown>, note?: string): Promise<unknown> => {
  const value = await result;
  if (!note || !value || typeof value !== 'object') return value;
  return { ...(value as Record<string, unknown>), ignored: note };
};

/**
 * 主题 tab 的四档：总览 → 主题详情 → 搜索 → 读正文。
 * 定档顺序按「更具体」排：book / page（读一个东西）> query（搜）> topic（逛一个主题）> 不传参。
 */
export async function browseTopics(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const book = asString(args.book).trim();
  const page = asString(args.page).trim();
  const query = asString(args.query).trim();
  const topic = asString(args.topic).trim();

  if (book) {
    return withNote(
      readBook(book, args, deps),
      ignoredNote('book', [['page', page], ['query', query], ['topic', topic]]),
    );
  }
  if (page) {
    return withNote(
      readPage(page, args, deps),
      ignoredNote('page', [['query', query], ['topic', topic]]),
    );
  }
  // 搜索档里 topic / kind 是限定条件，不算被挤掉的参数
  if (query) return search(query, args, deps);
  if (topic) return topicDetail(topic, args, deps);
  return overview(args, deps);
}

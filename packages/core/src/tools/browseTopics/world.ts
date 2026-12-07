/** browse_topics · 主题世界：取数（loadWorld）、主题的作用域与归属、主题简介，以及认路径要用的数据。 */

import { matchByName } from '../fuzzy.js';
import { pick } from '../lang.js';
import { INBOX_DIR, topicOfRel, TOPIC_FILE, resolveEntry, type EntrySources } from '../resolveEntry.js';
import { unmatchedText, ownedByTopic } from '../pickNamed.js';
import { withTranscribeStates } from '../transcript.js';
import {
  McpToolError, type McpBook, type McpWikiPage, type McpTopic, type McpToolDeps, type McpUiLanguage, type McpAlias,
} from '../types.js';
import { UNCATEGORIZED, isUncategorized, pageBookIds, topicLabel, listSep } from './shared.js';

/**
 * 一次调用要用的全套取数。**pages 在场 = app 在跑**：主题一律取 question 页（真源），
 * 归属读主题文件算出来的 materialBookIds；pages 缺席才回落到 topics 表 + books.topic_id。
 */
export interface TopicWorld {
  books: McpBook[];
  /** 全库 wiki 页面；null = app 没开 */
  pages: McpWikiPage[] | null;
  /** 主题 = question 页；app 没开时是空的 */
  questions: McpWikiPage[];
  /** 旧分组表，只有 app 没开时才当主题用 */
  topics: McpTopic[];
}

export async function loadWorld(deps: McpToolDeps): Promise<TopicWorld> {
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
export function bookTopics(book: McpBook, world: TopicWorld): string[] {
  if (world.pages) {
    const names = world.questions
      .filter(page => (page.materialBookIds ?? []).includes(book.id))
      .map(page => page.title);
    return names.length > 0 ? names : [UNCATEGORIZED];
  }
  return [world.topics.find(topic => topic.id === book.topicId)?.name ?? UNCATEGORIZED];
}

/** 不属于任何主题的资料 */
export function uncategorizedBooks(world: TopicWorld): McpBook[] {
  if (!world.pages) return world.books.filter(book => !book.topicId);
  const owned = new Set(world.questions.flatMap(page => page.materialBookIds ?? []));
  return world.books.filter(book => !owned.has(book.id));
}

/** 一个主题的取值域：主题本身 + 它名下的资料；未归类没有主题 */
export interface TopicScope {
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
export function allScopes(world: TopicWorld): TopicScope[] {
  return world.pages
    ? world.questions.map(question => scopeOfQuestion(question, world))
    : world.topics.map(legacy => scopeOfLegacy(legacy, world));
}

/** topic 入参 → 作用域。未归类是字面值（英文说法也认），其余按主题名模糊匹配，不命中给候选不乱选 */
export function resolveTopic(name: string, world: TopicWorld, lang: McpUiLanguage): TopicScope {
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

/** 一个主题下的 wiki 页面：挂在它名下资料上的摘录 / 遗留 source 页 + 属于它的页面（output） */
export function pagesOfTopic(scope: TopicScope, pages: readonly McpWikiPage[]): McpWikiPage[] {
  const bookIds = new Set(scope.books.map(book => book.id));
  return pages.filter(page => {
    if (page.type === 'question') return false;
    if (ownedByTopic(page)) return (page.topicNames ?? []).includes(scope.name);
    return pageBookIds(page).some(id => bookIds.has(id));
  });
}

// ── 归属与简介 ──────────────────────────────────────────────────────────────

/**
 * 一张页面在哪个主题下：页面（output）读它自己的归属（topicNames），摘录跟着资料走
 * （可能不止一个），主题就是它自己。一个都没有就是未归类。
 */
export function pageTopics(page: McpWikiPage, world: TopicWorld): string[] {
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

export const pageTopicsText = (page: McpWikiPage, world: TopicWorld, lang: McpUiLanguage) =>
  pageTopics(page, world).map(name => topicLabel(name, lang)).join(listSep(lang));

/**
 * 「主题介绍.md」里一个主题一行：`- [[主题名]]（研究中）：简介`（同 app 的 topicIntro）。括号里是研究状态，
 * 老格式没有；简介不带它（状态以主题页页头为准，见 STATUS_LABEL）。
 */
const INTRO_LINE = /^[ \t]*[-*+][ \t]+\[\[([^[\]\n|#]+)(?:[|#][^[\]\n]*)?\]\](?:[ \t]*[（(](?:待研究|研究中|阶段完成|未解答|部分回答|已回答|To research|In progress|Done for now)[）)])?[ \t]*[：:]?[ \t]*(.*)$/i;
const INTRO_FENCE = /^[ \t]*(`{3,}|~{3,})/;

/** 主题名 → 简介；读不到「主题介绍.md」就是空表 */
export async function topicIntros(deps: McpToolDeps): Promise<Map<string, string>> {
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
export function introOf(scope: TopicScope, intros: ReadonlyMap<string, string>, world: TopicWorld): string | undefined {
  return intros.get(scope.name)
    || scope.legacy?.summary
    || world.topics.find(topic => topic.name === scope.name)?.summary
    || undefined;
}

/** 主题与它名下页面里最新的那个修改时间 */
export function scopeUpdatedAt(scope: TopicScope, pages: readonly McpWikiPage[] | null): number {
  return Math.max(
    scope.question?.updatedAt ?? 0,
    ...(pages ? pagesOfTopic(scope, pages).map(page => page.updatedAt ?? 0) : []),
    0,
  );
}

/** 位置的显示：路径第一段是「待整理」时按界面语言换说法（路径本身照原样） */
export const placeLabel = (topic: string, lang: McpUiLanguage) => topicLabel(topic === INBOX_DIR ? UNCATEGORIZED : topic, lang);

/** 一份资料存放在哪个主题：relPath 的第一段；没落盘的退回归属算法 */
export function storedTopic(book: McpBook, world: TopicWorld, lang: McpUiLanguage): string {
  const topic = topicOfRel(book.relPath);
  return topic ? placeLabel(topic, lang) : bookTopicsText(book, world, lang);
}

/** 认路径要用的全套数据：书、页面、替身、主题名与列目录 */
export async function pathSources(world: TopicWorld, deps: McpToolDeps): Promise<EntrySources> {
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
export async function resolveFolder(ref: string, sources: EntrySources, lang: McpUiLanguage): Promise<string> {
  const found = await resolveEntry(ref, sources, { lang, param: 'path', fuzzy: ['folder'] });
  if (found.entry === 'folder') return found.rel;
  const call = JSON.stringify({ action: 'read', path: found.rel || ref });
  throw new McpToolError(pick(lang, {
    zh: `「${ref}」是一个文件，不是文件夹。看它是什么样用 ${call}。`,
    en: `"${ref}" is a file, not a folder. To see what it is like, use ${call}.`,
  }));
}

/** 出参里「这份资料在哪个主题下」那一格（容错：万一有存量多归属就都列出来） */
export const bookTopicsText = (book: McpBook, world: TopicWorld, lang: McpUiLanguage) =>
  bookTopics(book, world).map(name => topicLabel(name, lang)).join(listSep(lang));

/** browse_topics · list：主题清单、一个主题的全貌、按类型列、按路径列。 */

import { asString, isoTime, spanArg, boolArg } from '../args.js';
import { formatArg } from '../format.js';
import { pick } from '../lang.js';
import { baseName, TOPIC_FILE } from '../resolveEntry.js';
import { ownedByTopic } from '../pickNamed.js';
import { listTier } from '../truncate.js';
import { transcriptStatus, TRANSCRIPT_STATUS_LABEL } from '../transcript.js';
import {
  McpToolError, type McpToolDeps, type McpUiLanguage, type McpWikiPage, type McpBook, type McpWikiPageType,
  type McpWikiEntry,
} from '../types.js';
import {
  topicStatusValue, STATUS_ORDER, topicStatusLabel, appOffNote, firstParagraph, wikiBody, PAGE_TYPE_LABEL, BOOK_KIND,
  bookShortId, bookTypeLabel, pageBookIds, bookLinkIds, topicLabel, UNCATEGORIZED, KIND_TYPES, typeArg, formatZh,
  folderSize, humanSize, localDay, FOLDER_KIND, BOOK_TYPE_LABEL, kindArg, canonicalKind,
} from './shared.js';
import {
  type TopicWorld, topicIntros, allScopes, pagesOfTopic, scopeUpdatedAt, introOf, uncategorizedBooks, type TopicScope,
  bookTopics, pageTopics, bookTopicsText, pageTopicsText, pathSources, resolveFolder, storedTopic, loadWorld,
  resolveTopic,
} from './world.js';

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
 * 主题下的页面：归属于它的 output 页，外加挂在它名下资料上的遗留 source 页。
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

// ── list 的分派 ─────────────────────────────────────────────────────────────

export async function list(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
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

/** list 认哪些参数：status 只对主题清单有用，看一个主题的全貌时传了就忽略；offset 只对按类型列有用 */
export function listArgs(args: Record<string, unknown>): readonly string[] {
  if (asString(args.path).trim()) return ['path', 'type', 'recursive', 'offset'];
  const kind = canonicalKind(asString(args.kind).trim());
  const topicList = (!kind || kind === '主题') && !asString(args.topic).trim();
  if (topicList) return ['kind', 'status'];
  // offset 只对按类型列（listByKind）有用
  return kind && kind !== '主题' ? ['kind', 'topic', 'offset'] : ['kind', 'topic'];
}

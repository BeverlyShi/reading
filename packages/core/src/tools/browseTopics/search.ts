/** browse_topics · search：按关键词在主题、资料与页面里找，片段带偏移（PDF 带页码）。 */

import { asString } from '../args.js';
import { collapseModules } from '../moduleFold.js';
import { pick, type Bilingual } from '../lang.js';
import { TOPIC_FILE, baseName } from '../resolveEntry.js';
import { truncateList } from '../truncate.js';
import { McpToolError, type McpToolDeps, type McpUiLanguage } from '../types.js';
import {
  type Snippet, parseTerms, MIN_QUERY_CHARS, kindArg, typeArg, matchText, BOOK_KIND, formatZh, transcriptPending,
  NO_TEXT_FORMATS, searchablePdf, bookPlainText, pageAt, bookShortId, bookTypeLabel, KIND_TYPES, ALL_PAGE_TYPES,
  stripBlockIds, wikiBody, PAGE_TYPE_LABEL, topicLabel, appOffNote, SEARCH_LIMIT,
} from './shared.js';
import {
  type TopicWorld, type TopicScope, loadWorld, resolveTopic, resolveFolder, pathSources, topicIntros, bookTopicsText,
  pagesOfTopic, pageTopicsText,
} from './world.js';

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

export async function search(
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

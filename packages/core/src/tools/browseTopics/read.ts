/** browse_topics · read：资料与页面同一入口（按标题 / 短 ID / 路径认），读资料、页面、模块与文件卡片。 */

import { asString, isoTime } from '../args.js';
import { formatArg } from '../format.js';
import { matchByName } from '../fuzzy.js';
import { collapseModules, moduleId, moduleListText } from '../moduleFold.js';
import { pick, type Bilingual } from '../lang.js';
import { parentDir, topicOfRel, resolveEntry, entryTypeLabel, baseName, type ResolvedEntry } from '../resolveEntry.js';
import { topicOwnerText, pickNamed, wikiPageFacts, type CandidateFacts } from '../pickNamed.js';
import { paginateText } from '../truncate.js';
import { transcriptStatus, TRANSCRIPT_STATUS_LABEL, transcriptPendingNote, transcriptDurationMs, formatClock } from '../transcript.js';
import { parseIndentedModuleFence } from '../../wikiModuleFence.js';
import {
  McpToolError, type McpBook, type McpToolDeps, type McpUiLanguage, type McpWikiEntry, type McpAlias, type McpWikiPage,
} from '../types.js';
import {
  folderSize, humanSize, BOOK_KIND, bookTypeLabel, localDay, PAGE_TYPE_LABEL, bookById, UNCATEGORIZED, bookShortId,
  wikiBody, NO_TEXT_FORMATS, bookPlainText, NO_RAW_TEXT, RAW_DEFAULT_CHARS, RAW_MAX_CHARS, pageBookIds, topicLabel,
  listSep, stripBlockIds, kindArg,
} from './shared.js';
import {
  placeLabel, type TopicScope, type TopicWorld, pagesOfTopic, bookTopics, bookTopicsText, pageTopics, loadWorld,
  pathSources, resolveTopic,
} from './world.js';
import { readImageBook, readPhotosBook, readPdf, fileCard } from './readMedia.js';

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
export async function readByPath(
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

export async function readOne(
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

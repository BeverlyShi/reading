/**
 * tools/manageFiles.ts — manage_files 的工具语义层：主题里的**文件和文件夹**（助手工具改版批 3，方案第七节）。
 *
 * 七个动作显式传 action：import（从外部导入资料）、mkdir（建文件夹）、move（挪库里的东西，可用 from 整个位置一次挪）、
 * rename（页面与文件夹改名）、delete（删文件或文件夹）、add_alias / remove_alias（替身的增删）。
 * 主题本身（建、改名、改状态、删）归 manage_topics，页面正文与链接归 edit_page，看东西归 browse_topics。
 *
 * 找东西用路径：items / path / from 先按路径，再按短 ID，最后按标题模糊匹配（resolveEntry）；to 是主题或主题里的
 * 文件夹路径，也可以是「待整理」。to 的主题不存在时不自动建（防手误建出近似主题），带 new_topic + intro 才建；
 * to 是主题里不存在的子文件夹时拒绝，让模型先 mkdir。
 *
 * 逐项执行，一项失败不拖累其他项；回执超过 30 行只列前 30 行与全部失败行，带成功 / 失败计数。
 * 删资料不可恢复：只认完整标题、短 ID、路径或链接，标题只是相近的不删、给候选（同改版前 manage_topics 删原文的口径）。
 *
 * 这一件**只在 app 侧跑**（无头侧由 appBridge 整件转发）：落盘全走 app 的 topicFileOps 与导入链路，
 * 所以写入依赖缺席就是接线出错，如实报出来，不按「app 没开」降级。纯函数，取数与写入一律走 deps。
 */

import { asString, asStringArray, boolArg, ignoredArgsText, missingArgError, readActionArg, unusedArgs, withIgnored, type ReadAction } from './args.js';
import { BOOK_KIND, PAGE_TYPE_LABEL, bookShortId } from './browseTopics.js';
import { isDigestDate } from './digest.js';
import { matchByName } from './fuzzy.js';
import { pick } from './lang.js';
import { unmatchedText } from './pickNamed.js';
import {
  INBOX_DIR,
  TOPIC_FILE,
  baseName,
  normalizePath,
  parentDir,
  resolveEntry,
  topicOfRel,
  type EntrySources,
  type ResolvedEntry,
} from './resolveEntry.js';
import {
  McpToolError,
  type McpAlias,
  type McpBook,
  type McpFileEntry,
  type McpImportSource,
  type McpPlacedImport,
  type McpToolDeps,
  type McpUiLanguage,
  type McpWikiEntry,
  type McpWikiPage,
} from './types.js';

const ACTIONS: readonly ReadAction[] = [
  {
    action: 'import',
    usage: { zh: '从外部导入资料，必传 items（网址、本机文件或文件夹路径、订阅条目短 ID）和 to', en: 'import Sources from outside; items (links, local file or folder paths, feed item short IDs) and to required' },
  },
  { action: 'mkdir', usage: { zh: '新建文件夹，必传 path', en: 'create a folder; path required' } },
  {
    action: 'move',
    usage: { zh: '把库里的文件或文件夹挪到 to，必传 items 或 from，加 to', en: 'move files or folders in the library to to; items or from required, plus to' },
  },
  { action: 'rename', usage: { zh: '改页面或文件夹的名字，必传 path 和 new_name', en: 'rename a page or folder; path and new_name required' } },
  { action: 'delete', usage: { zh: '删除文件或文件夹，必传 items', en: 'delete files or folders; items required' } },
  { action: 'add_alias', usage: { zh: '在 to 放资料的替身，必传 items 和 to', en: 'add Aliases of Sources at to; items and to required' } },
  { action: 'remove_alias', usage: { zh: '删除替身（资料本身不动），必传 items', en: 'remove Aliases (the Source itself stays); items required' } },
];

/** 每个动作用得上的参数：别的参数传了照常忽略，回执里说一句 */
const USED_ARGS: Record<string, readonly string[]> = {
  import: ['items', 'to', 'new_topic', 'intro', 'digest'],
  mkdir: ['path'],
  move: ['items', 'from', 'to', 'new_topic', 'intro'],
  rename: ['path', 'new_name'],
  delete: ['items', 'with_contents'],
  add_alias: ['items', 'to'],
  remove_alias: ['items'],
};

/** 模型偶尔抄成 camelCase 的参数名 → 正名 */
const CAMEL_ARGS: Record<string, string> = { newName: 'new_name', newTopic: 'new_topic', withContents: 'with_contents' };

/** 回执最多逐行列几条：多了只列前这么多条与全部失败的，计数照算全部 */
const RESULTS_SHOWN = 30;

/** 新主题的默认状态（页头值，对外说「待研究」） */
const DEFAULT_STATUS = '未解答';

/** 主题名、文件夹名就是文件名，非法字符照 app 的 createTopic 拒 */
const ILLEGAL_NAME_CHARS = /[/\\:*?"<>|]/;

/** app 独有的能力缺席 = 无头侧误接了这件工具（写工具本该整件转发给 app） */
function requireApp<T>(capability: T | undefined, action: string, lang: McpUiLanguage): T {
  if (!capability) {
    throw new McpToolError(pick(lang, {
      zh: `manage_files 的 ${action} 要由 Reading app 执行（文件、索引与导入链路都在 app 内）。请让用户打开 Reading app 后重试。`,
      en: `manage_files ${action} has to run in the Reading app (files, the index and the import pipeline all live in the app). `
        + 'Ask the user to open the Reading app and try again.',
    }));
  }
  return capability;
}

const nothingChanged = (lang: McpUiLanguage) => pick(lang, { zh: '本次没有动任何东西。', en: 'Nothing was changed.' });

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ── 结果行 ──────────────────────────────────────────────────────────────────

type RowStatus =
  | 'imported' | 'skipped' | 'aliased' | 'transcribing' | 'background'
  | 'moved' | 'unchanged' | 'alias_removed'
  | 'deleted' | 'handed_over' | 'not_empty'
  | 'created' | 'exists' | 'removed'
  | 'failed';

const STATUS_LABEL: Record<RowStatus, { zh: string; en: string }> = {
  imported: { zh: '已导入', en: 'imported' },
  skipped: { zh: '已跳过（同主题已有）', en: 'skipped (already in this Topic)' },
  aliased: { zh: '已放替身（别的主题已有）', en: 'alias added (already in another Topic)' },
  transcribing: { zh: '转写中', en: 'transcribing' },
  background: { zh: '后台处理中', en: 'processing in background' },
  moved: { zh: '已移动', en: 'moved' },
  unchanged: { zh: '原地未动', en: 'unchanged' },
  alias_removed: { zh: '已删替身', en: 'alias removed' },
  deleted: { zh: '已删除', en: 'deleted' },
  handed_over: { zh: '已交给别的主题', en: 'handed over' },
  not_empty: { zh: '不空，没删', en: 'not empty, not deleted' },
  created: { zh: '已放替身', en: 'alias added' },
  exists: { zh: '已有替身', en: 'alias already there' },
  removed: { zh: '已删除', en: 'removed' },
  failed: { zh: '失败', en: 'failed' },
};

interface Row {
  input: string;
  status: RowStatus;
  [field: string]: unknown;
}

const isFailure = (row: Row) => row.status === 'failed' || row.status === 'not_empty';

/** 逐行结果 → 回执：行太多只列前 30 行与全部失败行，计数照算全部 */
function receipt(action: string, rows: readonly Row[], lang: McpUiLanguage, head: Record<string, unknown>, notes: string[]): Record<string, unknown> {
  const failed = rows.filter(isFailure).length;
  const ok = rows.length - failed;
  const many = rows.length > RESULTS_SHOWN;
  const shown = many ? rows.filter((row, i) => i < RESULTS_SHOWN || isFailure(row)) : rows;
  const hasFailure = failed > 0;
  return {
    action,
    ...head,
    results: shown.map(row => ({ ...row, status: pick(lang, STATUS_LABEL[row.status]) })),
    ...(many
      ? {
        results_note: pick(lang, {
          zh: `共 ${rows.length} 项，只逐行列出前 ${RESULTS_SHOWN} 项与全部失败的（${shown.length} 行），计数见 summary。`,
          en: `${rows.length} rows in all; only the first ${RESULTS_SHOWN} plus every failed one are listed (${shown.length} rows); see summary for the counts.`,
        }),
      }
      : {}),
    summary: pick(lang, {
      zh: `${rows.length} 项里成功 ${ok} 项、失败 ${failed} 项。`,
      en: `Of ${rows.length}: ${ok} succeeded, ${failed} failed.`,
    }),
    note: [
      ...notes,
      hasFailure ? pick(lang, {
        zh: '标失败的照 reason 处理（不命中时 reason 里有相近的，照着问用户），别的不用重做。',
        en: 'Handle rows marked failed according to their reason (for unmatched names it lists close ones — ask the user); the others need no retry.',
      }) : '',
    ].filter(Boolean).join(' '),
  };
}

// ── 库的现状 ────────────────────────────────────────────────────────────────

interface FileWorld {
  lang: McpUiLanguage;
  books: McpBook[];
  pages: McpWikiPage[];
  aliases: McpAlias[];
  /** 主题文件夹名（新布局 `<题>/主题.md` 的 `<题>`） */
  topics: string[];
  sources: EntrySources;
}

/** 主题页 → 主题文件夹名：新布局是所在文件夹，老布局退回标题 */
function topicFolderOf(page: McpWikiPage): string {
  const segs = page.rel.split('/');
  return segs.length === 2 && segs[1] === TOPIC_FILE ? segs[0] : page.title;
}

async function loadWorld(deps: McpToolDeps, action: string, lang: McpUiLanguage): Promise<FileWorld> {
  const listPages = requireApp(deps.listWikiPages, action, lang);
  const [books, pages, aliases] = await Promise.all([
    deps.listBooks(),
    listPages(),
    deps.listAliases ? deps.listAliases() : Promise.resolve([] as McpAlias[]),
  ]);
  const topics = pages.filter(page => page.type === 'question').map(topicFolderOf);
  const listEntries = deps.listWikiEntries;
  return {
    lang,
    books,
    pages,
    aliases,
    topics,
    sources: {
      books,
      pages,
      aliases,
      topics,
      ...(listEntries ? { listDir: (dir: string) => listEntries(dir, false) } : {}),
    },
  };
}

/** 一项对外的类型说法 */
function typeLabel(kind: ResolvedEntry['entry'] | McpFileEntry['kind'], lang: McpUiLanguage, page?: McpWikiPage): string {
  if (kind === 'page' && page) {
    const label = PAGE_TYPE_LABEL[page.type];
    return lang === 'en' ? (label === '摘录' ? 'Excerpt' : 'Page') : label;
  }
  const labels: Record<string, { zh: string; en: string }> = {
    book: { zh: BOOK_KIND, en: 'Source' },
    page: { zh: '页面', en: 'Page' },
    folder: { zh: '文件夹', en: 'Folder' },
    alias: { zh: '替身', en: 'Alias' },
    file: { zh: '文件', en: 'File' },
  };
  return pick(lang, labels[kind]);
}

/** items 入参：数组，或模型偶尔给的单个字符串；去空去重保持先后 */
function itemsArg(args: Record<string, unknown>): string[] {
  const raw = typeof args.items === 'string' ? [args.items] : asStringArray(args.items);
  return [...new Set(raw.map(item => item.trim()).filter(Boolean))];
}

function requireItems(args: Record<string, unknown>, action: string, example: string, lang: McpUiLanguage): string[] {
  const items = itemsArg(args);
  if (!items.length) throw missingArgError(action, 'items', example, lang);
  return items;
}

// ── 位置（to / from / path 的上一级）──────────────────────────────────────────

/** 一个能放东西的位置：主题、主题里的文件夹，或待整理 */
interface Place {
  /** 相对 wiki 根 */
  rel: string;
  /** 所在主题；待整理为 null */
  topic: string | null;
  /** 这次顺手新建了主题 */
  created?: boolean;
}

interface PlaceOptions {
  param: string;
  allowInbox: boolean;
  /** to 的主题不存在时新建（new_topic + intro） */
  create?: { intro: string };
}

/** 主题里的子文件夹在不在：列它的上一级找；找到时按盘上的写法返回（大小写以盘上为准） */
async function existingDir(rel: string, deps: McpToolDeps, lang: McpUiLanguage): Promise<string | null> {
  const list = requireApp(deps.listWikiEntries, 'list', lang);
  const listed = await list(parentDir(rel), false).catch(() => [] as McpWikiEntry[]);
  const hit = listed.find(entry => entry.isDir && entry.rel === rel)
    ?? listed.find(entry => entry.isDir && entry.rel.toLowerCase() === rel.toLowerCase());
  return hit?.rel ?? null;
}

function checkNewTopicName(name: string, world: FileWorld): void {
  const lang = world.lang;
  if (!name || ILLEGAL_NAME_CHARS.test(name) || name.startsWith('.') || name === INBOX_DIR) {
    throw new McpToolError(pick(lang, {
      zh: `主题名「${name}」不合法：不能包含 / \\ : * ? " < > | ，不能以 . 开头，也不能叫「${INBOX_DIR}」。换一个名字再试。${nothingChanged(lang)}`,
      en: `Invalid topic name "${name}": it cannot contain / \\ : * ? " < > |, start with ., or be "${INBOX_DIR}". Try another name. ${nothingChanged(lang)}`,
    }));
  }
}

/** 比主题名用：去掉空白和标点、转小写 */
function topicKey(name: string): string {
  return name.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * 新建主题前查名字几乎一样的已有主题：去掉空白标点后相同，或只有一个和它互相包含（至少两个字）。
 * 比 matchByName 更松一点（它不去空白），只用来拦「建出近似主题」。
 */
function nearTopicName(name: string, topics: readonly string[]): string | null {
  const key = topicKey(name);
  if (!key) return null;
  const same = topics.find(topic => topicKey(topic) === key);
  if (same) return same;
  const contains = topics.filter(topic => {
    const other = topicKey(topic);
    const [short, long] = other.length < key.length ? [other, key] : [key, other];
    return Array.from(short).length >= 2 && long.includes(short);
  });
  return contains.length === 1 ? contains[0] : null;
}

/** to / from 入参 → 位置。主题不存在：没让建就给候选；子文件夹不存在：让先 mkdir */
async function resolvePlace(raw: string, world: FileWorld, deps: McpToolDeps, opts: PlaceOptions): Promise<Place> {
  const lang = world.lang;
  const rel = normalizePath(raw);
  if (!rel) throw missingArgError('', opts.param, '', lang);
  const segs = rel.split('/');

  if (segs[0] === INBOX_DIR) {
    if (!opts.allowInbox) {
      throw new McpToolError(pick(lang, {
        zh: `${opts.param} 不能是「${INBOX_DIR}」：替身只放在主题里。${nothingChanged(lang)}`,
        en: `${opts.param} cannot be To sort: aliases only go into Topics. ${nothingChanged(lang)}`,
      }));
    }
    if (segs.length === 1) return { rel: INBOX_DIR, topic: null };
    const dir = await existingDir(rel, deps, lang);
    if (!dir) throw missingFolder(rel, opts.param, lang);
    return { rel: dir, topic: null };
  }

  const exact = world.topics.find(name => name.toLowerCase() === segs[0].toLowerCase());
  let topic = exact ?? null;
  // app 的主题清单可能落后于盘面（助手 / 访达刚建、刚改名的文件夹，app 还没跟上）：wiki 根下真有这个文件夹就用它
  if (!topic) {
    const onDisk = deps.listWikiEntries ? await existingDir(segs[0], deps, lang).catch(() => null) : null;
    if (onDisk) {
      topic = onDisk;
      world.topics.push(onDisk);
    }
  }
  if (!topic && !opts.create) {
    const found = matchByName(segs[0], world.topics, name => name);
    // 只认去掉空白大小写后同名的；「我的测试」包含「测试」这种只当候选，不替用户换成另一个主题（2026-11-22 测评里
    // 导进「我的测试」的网页落到了「测试」）
    const sameName = found.hit !== null && topicKey(found.hit) === topicKey(segs[0]);
    const match = sameName || !found.hit ? found : { hit: null, candidates: [found.hit] };
    if (sameName) topic = found.hit;
    if (!topic) {
      throw new McpToolError(`${unmatchedText(lang, pick(lang, { zh: '主题', en: 'topic' }), segs[0], match, name => name)}${pick(lang, {
        zh: `。${opts.param} 的主题不存在：先问用户是不是其中之一；确认要新建这个主题，带 new_topic: true 和 intro（新主题的简介）再调一次。${nothingChanged(lang)}`,
        en: `. The Topic in ${opts.param} does not exist: ask the user whether they mean one of these; if they confirm a new Topic, call again with new_topic: true and intro (a short description of it). ${nothingChanged(lang)}`,
      })}`);
    }
  }

  if (!topic) {
    // new_topic：只建主题本身，子文件夹不顺手建（同「子文件夹不存在先 mkdir」）
    const name = segs[0].trim();
    if (segs.length > 1) {
      throw new McpToolError(pick(lang, {
        zh: `新建主题时 ${opts.param} 只能是主题名（「${name}」），不能带子文件夹：先建主题，再用 mkdir 建文件夹。${nothingChanged(lang)}`,
        en: `When creating a Topic, ${opts.param} can only be the Topic name ("${name}"), not a subfolder: create the Topic first, then the folder with mkdir. ${nothingChanged(lang)}`,
      }));
    }
    checkNewTopicName(name, world);
    // 要新建，但已有名字几乎一样（去空白大小写后相同，或唯一一个互相包含）的主题：不建，免得建出近似主题
    const near = { hit: nearTopicName(name, world.topics) };
    if (near.hit) {
      throw new McpToolError(pick(lang, {
        zh: `已有名字相近的主题「${near.hit}」，这次没有新建。要放进它，把 ${opts.param} 写成「${near.hit}」、去掉 new_topic；确实要另建一个，换一个和它不相近的名字。${nothingChanged(lang)}`,
        en: `A Topic with a similar name already exists: "${near.hit}", so nothing was created. To use it, set ${opts.param} to "${near.hit}" and drop new_topic; to really create another one, pick a name that isn't close to it. ${nothingChanged(lang)}`,
      }));
    }
    const add = requireApp(deps.createTopic, 'new_topic', lang);
    const created = await add(name, DEFAULT_STATUS, opts.create!.intro);
    const dir = parentDir(created.rel) || name;
    world.topics.push(dir);
    return { rel: dir, topic: dir, created: true };
  }

  if (segs.length === 1) return { rel: topic, topic };
  const full = [topic, ...segs.slice(1)].join('/');
  const dir = await existingDir(full, deps, lang);
  if (!dir) throw missingFolder(full, opts.param, lang);
  return { rel: dir, topic };
}

function missingFolder(rel: string, param: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `文件夹「${rel}」不存在。要放进新的文件夹，先用 action="mkdir"（path="${rel}"）建好，再把它填进 ${param}。${nothingChanged(lang)}`,
    en: `The folder "${rel}" does not exist. To use a new folder, first create it with action="mkdir" (path="${rel}"), then pass it as ${param}. ${nothingChanged(lang)}`,
  }));
}

/** new_topic 入参：要建就必须带简介 */
function createSpec(args: Record<string, unknown>, action: string, lang: McpUiLanguage): { intro: string } | undefined {
  if (!boolArg(args.new_topic)) return undefined;
  const intro = asString(args.intro).replace(/\s+/g, ' ').trim();
  if (!intro) {
    throw new McpToolError(pick(lang, {
      zh: `${action} 带 new_topic 新建主题要传 intro：一到三句话写这个主题研究什么问题、关注什么，会记进「主题介绍」文档。${nothingChanged(lang)}`,
      en: `Creating a Topic with ${action} and new_topic requires intro: one to three sentences on what question the Topic explores and what it covers; it is recorded in the topic intro file. ${nothingChanged(lang)}`,
    }));
  }
  return { intro };
}

/** 新建了主题时回执里那句 */
const createdNote = (place: Place, lang: McpUiLanguage) => (place.created
  ? pick(lang, {
    zh: `新建了主题「${place.rel}」：主题页和 wiki 根目录「主题介绍.md」里它那一行（连同简介）都已写好，不用再改。`,
    en: `Created the Topic "${place.rel}": its topic page and its line in 主题介绍.md at the wiki root (with the intro) are already written; nothing more to do there.`,
  })
  : '');

// ── 库里的一项 ──────────────────────────────────────────────────────────────

/** 资料没落在任何文件夹里（老布局）：文件操作动不了它 */
function bookEntry(book: McpBook, lang: McpUiLanguage): McpFileEntry {
  if (!book.relPath) {
    throw new McpToolError(pick(lang, {
      zh: `「${book.title}」（${bookShortId(book.id)}）没有落在任何文件夹里，本工具动不了它。`,
      en: `"${book.title}" (${bookShortId(book.id)}) is not stored in any folder, so this tool cannot handle it.`,
    }));
  }
  return { kind: 'book', rel: book.relPath, bookId: book.id };
}

/** 盘上有、库里没登记的文件：多半刚放进去，app 还没认出来 */
function unregisteredFile(rel: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `「${rel}」在文件夹里，但资料库里还没有登记（多半刚放进去，app 还没认出来），本工具动不了它。`,
    en: `"${rel}" is in the folder but not registered in the library yet (probably just added and not picked up by the app), so this tool cannot handle it.`,
  }));
}

/** 主题本身或待整理：文件操作不碰它们 */
function wholeTopicError(rel: string, action: string, lang: McpUiLanguage): McpToolError {
  if (rel === INBOX_DIR) {
    return new McpToolError(pick(lang, {
      zh: `「${INBOX_DIR}」不是文件夹，不能${action === 'move' ? '整个挪' : '改动'}；要把里面的东西挪走用 move 传 from="${INBOX_DIR}"。`,
      en: `To sort is not a folder and cannot be ${action === 'move' ? 'moved as a whole' : 'changed'}; to move what is in it, use move with from="${INBOX_DIR}".`,
    }));
  }
  if (action === 'move') {
    return new McpToolError(pick(lang, {
      zh: `「${rel}」是整个主题，不能当一项挪；要把它里面的全部文件挪走，用 from="${rel}"。`,
      en: `"${rel}" is a whole Topic and cannot be moved as one item; to move everything in it, use from="${rel}".`,
    }));
  }
  return new McpToolError(pick(lang, {
    zh: `「${rel}」是主题；主题的改名、删除用 manage_topics。`,
    en: `"${rel}" is a Topic; renaming or deleting Topics belongs to manage_topics.`,
  }));
}

/** 一条 items 输入 → 库里的那一项（路径 → 短 ID → 标题） */
function resolveItem(input: string, world: FileWorld, param = 'items'): Promise<ResolvedEntry> {
  return resolveEntry(input, world.sources, { lang: world.lang, param });
}

/** 认好的一项 → 文件操作那一项（主题本身、待整理、没登记的文件都拒） */
function fileEntryOf(found: ResolvedEntry, action: string, lang: McpUiLanguage): McpFileEntry {
  switch (found.entry) {
    case 'folder':
      if (!found.rel.includes('/')) throw wholeTopicError(found.rel, action, lang);
      return { kind: 'folder', rel: found.rel };
    case 'book':
      return bookEntry(found.book!, lang);
    case 'alias':
      return { kind: 'alias', rel: found.rel, bookId: found.bookId };
    case 'page':
      return { kind: 'page', rel: found.rel };
    default:
      throw unregisteredFile(found.rel, lang);
  }
}

/** 一行结果的「是什么」：类型、路径，资料另带标题与短 ID */
function describe(found: ResolvedEntry, lang: McpUiLanguage): Record<string, unknown> {
  return {
    type: typeLabel(found.entry, lang, found.page),
    path: found.rel,
    ...(found.book ? { title: found.book.title, book_id: bookShortId(found.book.id) } : {}),
  };
}

// ── import ──────────────────────────────────────────────────────────────────

const isRssHub = (text: string) => /^rsshub:\/\//i.test(text);
const isLink = (text: string) => /^https?:\/\//i.test(text);
/** 本机文件路径：绝对路径、家目录、相对路径与 Windows 盘符（core 碰不到磁盘，只看形状） */
const isLocalPath = (text: string) => /^([/~]|\.{1,2}\/|[A-Za-z]:[\\/])/.test(text);
/** 订阅条目短 ID 的形状：一串十六进制，短到几个字符也要能前缀命中 */
const isFeedShortId = (text: string) => /^[a-z0-9-]{4,}$/i.test(text);

/** 一条 import 输入 → 外部来源；已经在库里的、认不出的抛出来，翻成失败行 */
async function importSourceOf(input: string, world: FileWorld, deps: McpToolDeps): Promise<McpImportSource> {
  const lang = world.lang;
  if (isRssHub(input)) {
    throw new McpToolError(pick(lang, {
      zh: 'rsshub:// 是订阅源的路由，不是一篇内容；要关注这个源用 manage_feeds 的 follow',
      en: 'rsshub:// is a feed route, not a piece of content; to follow this feed use manage_feeds follow',
    }));
  }
  if (isLink(input)) return { kind: 'url', value: input };
  if (isLocalPath(input)) return { kind: 'file', value: input };

  if (isFeedShortId(input)) {
    const matched = await deps.findFeedItemsByIdPrefix(input.toLowerCase());
    if (matched.length === 1) return { kind: 'feed', value: matched[0].id };
    if (matched.length > 1) {
      throw new McpToolError(pick(lang, {
        zh: `短 ID「${input}」匹配到多条订阅条目：${matched.map(item => item.title).join('、')}。照 check_feeds 清单里的完整短 ID 再传一次。`,
        en: `Short ID "${input}" matches several feed items: ${matched.map(item => item.title).join(', ')}. Pass the full short ID from the check_feeds list again.`,
      }));
    }
  }

  // 不是外部来源：在库里认得出就指去 move / add_alias，认不出就说清能传什么
  let found: ResolvedEntry | null = null;
  try {
    found = await resolveItem(input, world);
  } catch {
    found = null;
  }
  if (found && (found.entry === 'book' || found.entry === 'alias')) {
    const where = found.book?.relPath ?? found.rel;
    throw new McpToolError(pick(lang, {
      zh: `「${input}」已经在库里（${where}），不用导入：要挪过来用 move，要在这里放替身用 add_alias。`,
      en: `"${input}" is already in the library (${where}); no import needed: use move to bring it here, or add_alias to place an alias here.`,
    }));
  }
  if (found && found.entry !== 'file') {
    throw new McpToolError(pick(lang, {
      zh: `「${input}」是库里的${typeLabel(found.entry, lang, found.page)}（${found.rel}），import 只收外部来源；要挪它用 move。`,
      en: `"${input}" is a ${typeLabel(found.entry, lang, found.page)} in the library (${found.rel}); import only takes outside sources; to move it use move.`,
    }));
  }
  throw new McpToolError(pick(lang, {
    zh: `不认识的输入「${input}」。import 的 items 可以是网址、本机文件或文件夹的完整路径、订阅条目短 ID（抄自 check_feeds）`,
    en: `Unrecognized input "${input}". import items can be links, full paths of local files or folders, or feed item short IDs (copied from check_feeds)`,
  }));
}

/** 导入一项的结局 → 一行 */
function importRow(input: string, outcome: McpPlacedImport, place: Place, lang: McpUiLanguage): Row {
  const head = {
    input: outcome.file ?? input,
    title: outcome.title,
    ...(outcome.rel ? { path: outcome.rel } : {}),
    ...(outcome.bookId ? { book_id: bookShortId(outcome.bookId) } : {}),
  };
  const topic = outcome.existingTopic ?? '';
  switch (outcome.status) {
    case 'imported':
      return {
        ...head,
        status: 'imported',
        ...(outcome.movedFromInbox
          ? { reason: pick(lang, { zh: `库里已有，原在「${INBOX_DIR}」，这次挪了过来`, en: 'Already in the library, in To sort; moved here this time' }) }
          : {}),
      };
    case 'skipped':
      return {
        ...head,
        status: 'skipped',
        reason: pick(lang, {
          zh: `这个主题里已经有了${topic ? `（存放在「${topic}」）` : ''}，没有重复导入`,
          en: `Already in this Topic${topic ? ` (stored in "${topic}")` : ''}; not imported again`,
        }),
      };
    case 'aliased':
      return {
        ...head,
        status: 'aliased',
        reason: pick(lang, {
          zh: `库里已有，存放在「${topic}」；在这里放了一个替身，没有复制`,
          en: `Already in the library, stored in "${topic}"; an alias was placed here instead of a copy`,
        }),
      };
    case 'transcribing':
      return {
        ...head,
        status: 'transcribing',
        reason: pick(lang, {
          zh: '已入库、正在转写，转写完成前读不到正文；告诉用户过一会儿再看，别原地等',
          en: 'Added and being transcribed; the text is not readable until that finishes. Tell the user to check back in a while instead of waiting',
        }),
      };
    case 'background':
      return {
        ...head,
        status: 'background',
        reason: pick(lang, {
          zh: `内容较大，没能在等待窗口内导完，已转后台继续；导完会落在「${place.rel}」，过一会儿再去那里看`,
          en: `Too large to finish within the wait window; the import continues in the background and will land in "${place.rel}". Check there in a while`,
        }),
      };
    default:
      return { ...head, status: 'failed', reason: outcome.reason ?? pick(lang, { zh: '未知原因', en: 'unknown reason' }) };
  }
}

/**
 * 一天的速递 → 主题里的一页：页头去掉，正文原样（角标、页面链接都不动），开头一行注明出处。
 * 只能进主题（页面都建在主题里）；失败记成一行失败，不影响同一次的其他导入。
 */
async function importDigest(raw: string, place: Place, deps: McpToolDeps, lang: McpUiLanguage): Promise<Row> {
  const input = pick(lang, { zh: `速递 ${raw}`, en: `briefing ${raw}` });
  try {
    if (!place.topic) {
      throw new McpToolError(pick(lang, {
        zh: `速递要存进主题，不能放「${INBOX_DIR}」：to 写一个主题（新主题带 new_topic 和 intro）。`,
        en: 'A briefing must be saved into a Topic, not To sort: set to to a Topic (with new_topic and intro for a new one).',
      }));
    }
    let date = raw.toLowerCase() === 'latest' ? '' : raw;
    if (!date) date = (await deps.listDigests()).map(entry => entry.date).sort().pop() ?? '';
    if (!isDigestDate(date)) {
      throw new McpToolError(pick(lang, {
        zh: date ? `digest 要写成 YYYY-MM-DD 或 latest，收到的是「${raw}」。` : '还没有任何一天的速递。',
        en: date ? `digest must be YYYY-MM-DD or latest, got "${raw}".` : 'There are no briefings yet.',
      }));
    }
    const text = await deps.readDigest(date);
    if (text === null) {
      throw new McpToolError(pick(lang, { zh: `${date} 没有速递。`, en: `There is no briefing for ${date}.` }));
    }
    const body = text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
    const add = requireApp(deps.createWikiPage, 'import', lang);
    const created = await add({
      kind: 'output',
      title: pick(lang, { zh: `${date} 速递`, en: `${date} briefing` }),
      topic: place.topic,
      ...(place.rel !== place.topic ? { dir: place.rel } : {}),
      body: `${pick(lang, { zh: `> 存自 ${date} 的订阅速递。`, en: `> Saved from the feed briefing of ${date}.` })}\n\n${body}\n`,
    });
    // created_page：界面据此在回复下面出这一页的卡片（见 agent 包 pageChangesOf）
    return { input, status: 'imported', title: created.title, path: created.rel, created_page: true };
  } catch (e) {
    return { input, status: 'failed', reason: errorText(e) };
  }
}

async function importAction(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const digest = asString(args.digest).trim();
  const items = digest ? itemsArg(args) : requireItems(args, 'import', '{"action":"import","items":["https://…"],"to":"大模型评测/论文"}', lang);
  const to = asString(args.to).trim();
  if (!to) throw missingArgError('import', 'to', '{"action":"import","items":["https://…"],"to":"待整理"}', lang);
  const run = requireApp(deps.importInto, 'import', lang);
  const create = createSpec(args, 'import', lang);
  const world = await loadWorld(deps, 'import', lang);
  const place = await resolvePlace(to, world, deps, { param: 'to', allowInbox: true, create });
  // 速递：原文连同 [[feed:…]] 角标逐字存成这个位置里的一页，不经模型重打
  const digestRows = digest ? [await importDigest(digest, place, deps, lang)] : [];

  const rows: Array<Row | null> = items.map(() => null);
  const planned: Array<{ index: number; input: string; source: McpImportSource }> = [];
  for (const [index, input] of items.entries()) {
    try {
      const source = await importSourceOf(input, world, deps);
      if (planned.some(item => item.source.kind === source.kind && item.source.value === source.value)) continue;
      planned.push({ index, input, source });
    } catch (e) {
      rows[index] = { input, status: 'failed', reason: errorText(e) };
    }
  }

  const byInput = new Map<number, Row[]>();
  if (planned.length > 0) {
    let outcomes: McpPlacedImport[] = [];
    let crashed = '';
    try {
      outcomes = await run(planned.map(item => item.source), place.rel);
    } catch (e) {
      crashed = errorText(e);
    }
    for (const item of planned) {
      const mine = outcomes.filter(outcome => outcome.source === item.source.value);
      byInput.set(item.index, mine.length > 0
        ? mine.map(outcome => importRow(item.input, outcome, place, lang))
        : [{
          input: item.input,
          status: 'failed',
          reason: crashed || pick(lang, {
            zh: '导入没有返回结果，这一条是否入库未知；先到目标位置看一眼它在不在，再向用户交代',
            en: 'The import returned no result, so it is unknown whether this item made it into the library; check the target location before reporting to the user',
          }),
        }]);
    }
  }
  const all = [...digestRows, ...items.flatMap((_, index) => byInput.get(index) ?? (rows[index] ? [rows[index]!] : []))];

  return receipt('import', all, lang, { to: place.rel, ...(place.created ? { created_topic: true } : {}) }, [
    createdNote(place, lang),
    pick(lang, {
      zh: '同一主题里已有的跳过，还在待整理的挪过来，别的主题里已有的在这里放替身（不复制）；本机文件夹保留原来的结构。'
        + '视频、播客返回「转写中」时告诉用户稍后用 browse_topics 看结果，不要原地等。',
      en: 'Items already in this Topic are skipped, items in To sort are moved here, and items stored in another Topic get an alias here (no copy); '
        + 'local folders keep their structure. When a video or podcast comes back as transcribing, tell the user to check later with browse_topics; don\'t wait in place.',
    }),
  ]);
}

// ── mkdir ───────────────────────────────────────────────────────────────────

async function mkdirAction(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const raw = asString(args.path).trim();
  if (!raw) throw missingArgError('mkdir', 'path', '{"action":"mkdir","path":"大模型评测/论文"}', lang);
  const make = requireApp(deps.makeWikiFolder, 'mkdir', lang);
  const rel = normalizePath(raw);
  if (!rel.includes('/')) {
    throw new McpToolError(rel === INBOX_DIR
      ? pick(lang, { zh: `「${INBOX_DIR}」本来就在，不用建。`, en: 'To sort always exists; nothing to create.' })
      : pick(lang, {
        zh: `「${rel}」只有一层，是主题名：建主题用 manage_topics 的 create；要在主题里建文件夹，path 写成「主题/文件夹」。${nothingChanged(lang)}`,
        en: `"${rel}" has a single level, which is a Topic name: create Topics with manage_topics create; for a folder inside a Topic, write path as "Topic/folder". ${nothingChanged(lang)}`,
      }));
  }
  const world = await loadWorld(deps, 'mkdir', lang);
  const parent = await resolvePlace(parentDir(rel), world, deps, { param: 'path', allowInbox: true });
  const name = baseName(rel).trim();
  if (!name || ILLEGAL_NAME_CHARS.test(name) || name.startsWith('.')) {
    throw new McpToolError(pick(lang, {
      zh: `文件夹名「${name}」不合法：不能包含 / \\ : * ? " < > | ，也不能以 . 开头。${nothingChanged(lang)}`,
      en: `Invalid folder name "${name}": it cannot contain / \\ : * ? " < > | or start with .. ${nothingChanged(lang)}`,
    }));
  }
  const created = await make(parent.rel, name);
  return {
    action: 'mkdir',
    path: created,
    note: pick(lang, {
      zh: `已新建文件夹「${created}」。往里放资料用 import 或 move（to="${created}"），在里面建页面用 edit_page 的 create（folder 传主题里的那段路径）。`,
      en: `Created the folder "${created}". To put Sources in it use import or move (to="${created}"); to create a page in it use edit_page create (folder is the path inside the Topic).`,
    }),
  };
}

// ── move ────────────────────────────────────────────────────────────────────

/** 一项待挪的东西：模型给的输入与认好的那一项 */
interface PlannedEntry {
  input: string;
  entry: McpFileEntry;
  head: Record<string, unknown>;
}

/** from 那个位置里直接的子项 → 待挪的项（主题文件跳过；跟着资料走的摘录不单列；没登记的文件记失败） */
async function entriesUnder(
  place: Place,
  target: Place,
  world: FileWorld,
  deps: McpToolDeps,
): Promise<{ planned: PlannedEntry[]; failed: Row[] }> {
  const lang = world.lang;
  const list = requireApp(deps.listWikiEntries, 'move', lang);
  const listed = await list(place.rel, false);
  const planned: PlannedEntry[] = [];
  const failed: Row[] = [];
  const bookIdsHere = new Set(world.books.filter(book => book.relPath && parentDir(book.relPath) === place.rel).map(book => book.id));
  for (const item of listed) {
    if (baseName(item.rel) === TOPIC_FILE) continue;
    // 目标就在这里面：它自己不挪
    if (target.rel === item.rel || target.rel.startsWith(`${item.rel}/`)) continue;
    const book = world.books.find(each => each.relPath === item.rel);
    if (book) {
      planned.push({ input: item.rel, entry: { kind: 'book', rel: item.rel, bookId: book.id }, head: { type: typeLabel('book', lang), path: item.rel, title: book.title, book_id: bookShortId(book.id) } });
      continue;
    }
    const alias = world.aliases.find(each => each.rel === item.rel);
    if (alias) {
      planned.push({ input: item.rel, entry: { kind: 'alias', rel: item.rel, bookId: alias.bookId }, head: { type: typeLabel('alias', lang), path: item.rel } });
      continue;
    }
    const page = world.pages.find(each => each.rel === item.rel);
    if (page) {
      if (page.type === 'excerpt' && page.bookId && bookIdsHere.has(page.bookId)) continue;
      planned.push({ input: item.rel, entry: { kind: 'page', rel: item.rel }, head: { type: typeLabel('page', lang, page), path: item.rel } });
      continue;
    }
    if (item.isDir) {
      planned.push({ input: item.rel, entry: { kind: 'folder', rel: item.rel }, head: { type: typeLabel('folder', lang), path: item.rel } });
      continue;
    }
    failed.push({ input: item.rel, status: 'failed', reason: errorText(unregisteredFile(item.rel, lang)) });
  }
  return { planned, failed };
}

/** 页面一定在主题里：不能进待整理（同界面） */
function pageToInboxError(rel: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `「${rel}」是页面，页面一定在某个主题里，不能放进「${INBOX_DIR}」；不要了用 delete 删掉。`,
    en: `"${rel}" is a page; pages always live in a Topic and cannot go to To sort. To get rid of it use delete.`,
  }));
}

async function moveAction(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const items = itemsArg(args);
  const fromRaw = asString(args.from).trim();
  if (!items.length && !fromRaw) {
    throw new McpToolError(pick(lang, {
      zh: 'move 要传 items（要挪的文件或文件夹：路径、短 ID 或标题）或 from（把这个位置里的全部文件挪走），再加 to。'
        + '例如 {"action":"move","items":["大模型评测/论文/Attention.pdf"],"to":"Transformer"}。',
      en: 'move needs items (files or folders to move: paths, short IDs or titles) or from (move everything in that location), plus to. '
        + 'For example {"action":"move","items":["大模型评测/论文/Attention.pdf"],"to":"Transformer"}.',
    }));
  }
  const to = asString(args.to).trim();
  if (!to) throw missingArgError('move', 'to', '{"action":"move","from":"待整理","to":"大模型评测"}', lang);
  const run = requireApp(deps.moveWikiEntries, 'move', lang);
  const create = createSpec(args, 'move', lang);
  const world = await loadWorld(deps, 'move', lang);

  // from 先认清再动手（也在建新主题之前）：不命中、与 to 是同一个都整批拒
  let from: Place | null = null;
  const samePlace = (rel: string) => new McpToolError(pick(lang, {
    zh: `from 和 to 是同一个位置（「${rel}」），没有东西可挪。${nothingChanged(lang)}`,
    en: `from and to are the same location ("${rel}"), so there is nothing to move. ${nothingChanged(lang)}`,
  }));
  if (fromRaw) {
    from = await resolvePlace(fromRaw, world, deps, { param: 'from', allowInbox: true });
    if (normalizePath(to).toLowerCase() === from.rel.toLowerCase()) throw samePlace(from.rel);
  }
  const target = await resolvePlace(to, world, deps, { param: 'to', allowInbox: true, create });
  if (from && from.rel === target.rel) throw samePlace(from.rel);
  const toInbox = target.topic === null;

  const rows: Row[] = [];
  const planned: PlannedEntry[] = [];
  const add = (item: PlannedEntry) => {
    if (planned.some(each => each.entry.rel === item.entry.rel)) return;
    if (item.entry.kind === 'page' && toInbox) {
      rows.push({ input: item.input, status: 'failed', ...item.head, reason: errorText(pageToInboxError(item.entry.rel, lang)) });
      return;
    }
    planned.push(item);
  };

  if (from) {
    const under = await entriesUnder(from, target, world, deps);
    rows.push(...under.failed);
    under.planned.forEach(add);
  }
  for (const input of items) {
    try {
      const found = await resolveItem(input, world);
      add({ input, entry: fileEntryOf(found, 'move', lang), head: describe(found, lang) });
    } catch (e) {
      rows.push({ input, status: 'failed', reason: errorText(e) });
    }
  }

  if (planned.length > 0) {
    let outcomes: Awaited<ReturnType<typeof run>> = [];
    let crashed = '';
    try {
      outcomes = await run(planned.map(item => item.entry), target.rel);
    } catch (e) {
      crashed = errorText(e);
    }
    planned.forEach((item, i) => {
      const outcome = outcomes[i];
      if (!outcome || outcome.status === 'failed') {
        rows.push({ input: item.input, status: 'failed', ...item.head, reason: outcome?.reason ?? (crashed || pick(lang, { zh: '没有返回结果', en: 'no result came back' })) });
        return;
      }
      rows.push({
        input: item.input,
        status: outcome.status,
        ...item.head,
        ...(outcome.to ? { to: outcome.to } : {}),
        ...(outcome.status === 'alias_removed'
          ? { reason: pick(lang, { zh: '资料本身就存放在这个主题里，替身不再需要，删掉了', en: 'The Source itself is stored in this Topic, so the alias was removed' }) }
          : {}),
      });
    });
  }

  const notes = [createdNote(target, lang), pick(lang, {
    zh: '挂在资料上的摘录跟着资料走；资料挪进有它替身的主题时，那个替身删掉。',
    en: 'Excerpts attached to a Source move with it; when a Source moves into a Topic that had its alias, that alias is removed.',
  })];
  const head: Record<string, unknown> = { to: target.rel, ...(target.created ? { created_topic: true } : {}) };
  if (from) {
    const left = (await requireApp(deps.listWikiEntries, 'move', lang)(from.rel, false).catch(() => [] as McpWikiEntry[]))
      .filter(entry => baseName(entry.rel) !== TOPIC_FILE);
    head.from = from.rel;
    head.from_empty = left.length === 0;
    const isTopic = from.topic !== null && !from.rel.includes('/');
    notes.push(left.length === 0
      ? pick(lang, {
        zh: `「${from.rel}」现在空了${isTopic ? '，主题本身没有删；要删用 manage_topics 的 delete' : ''}。`,
        en: `"${from.rel}" is now empty${isTopic ? '; the Topic itself was not deleted. To delete it use manage_topics delete' : ''}.`,
      })
      : pick(lang, {
        zh: `「${from.rel}」还剩 ${left.length} 项：${left.slice(0, 5).map(entry => baseName(entry.rel)).join('、')}${left.length > 5 ? ' 等' : ''}。`,
        en: `"${from.rel}" still has ${left.length} item(s): ${left.slice(0, 5).map(entry => baseName(entry.rel)).join(', ')}${left.length > 5 ? ' and more' : ''}.`,
      }));
  }
  return receipt('move', rows, lang, head, notes);
}

// ── rename ──────────────────────────────────────────────────────────────────

async function renameAction(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const path = asString(args.path).trim();
  if (!path) throw missingArgError('rename', 'path', '{"action":"rename","path":"大模型评测/评测方法对比","new_name":"评测方法总览"}', lang);
  const newName = asString(args.new_name).trim().replace(/\.md$/i, '').trim();
  if (!newName) throw missingArgError('rename', 'new_name', '{"action":"rename","path":"大模型评测/论文","new_name":"参考论文"}', lang);
  const run = requireApp(deps.renameWikiEntry, 'rename', lang);
  const world = await loadWorld(deps, 'rename', lang);
  const found = await resolveItem(path, world, 'path');

  if (found.entry === 'book' || found.entry === 'alias') {
    throw new McpToolError(pick(lang, {
      zh: `「${found.book?.title ?? found.rel}」是资料${found.entry === 'alias' ? '的替身' : ''}，资料暂不支持改名。`,
      en: `"${found.book?.title ?? found.rel}" is a Source${found.entry === 'alias' ? ' alias' : ''}; renaming Sources is not supported yet.`,
    }));
  }
  if (found.entry === 'page' && found.page?.type === 'excerpt') {
    throw new McpToolError(pick(lang, {
      zh: `「${found.rel}」是摘录，跟着资料走，不能单独改名。`,
      en: `"${found.rel}" is an excerpt; it goes with its Source and cannot be renamed on its own.`,
    }));
  }
  const entry = fileEntryOf(found, 'rename', lang);
  const result = await run(entry, newName);
  const isPage = entry.kind === 'page';
  return {
    action: 'rename',
    type: typeLabel(entry.kind, lang, found.page),
    path: result.rel,
    renamed_from: entry.rel,
    ...(isPage ? { linked_pages_updated: result.linkedPages } : {}),
    note: isPage
      ? pick(lang, {
        zh: `已把页面「${baseName(entry.rel).replace(/\.md$/i, '')}」改名为「${newName}」，${result.linkedPages} 个页面里指向它的链接跟着改了，已提交。`,
        en: `Renamed the page "${baseName(entry.rel).replace(/\.md$/i, '')}" to "${newName}"; links to it in ${result.linkedPages} page(s) were updated too. Committed.`,
      })
      : pick(lang, {
        zh: `已把文件夹「${entry.rel}」改名为「${result.rel}」，里面的东西跟着走，已提交。`,
        en: `Renamed the folder "${entry.rel}" to "${result.rel}"; its contents moved with it. Committed.`,
      }),
  };
}

// ── delete ──────────────────────────────────────────────────────────────────

/** 删资料只认一字不差的：短 ID、路径或完整标题（不分大小写） */
function exactBookRef(input: string, book: McpBook): boolean {
  const text = input.trim();
  if (/^b_/i.test(text)) return true;
  const rel = normalizePath(text).toLowerCase();
  if (book.relPath && rel === book.relPath.toLowerCase()) return true;
  return book.title.trim().toLowerCase() === text.toLowerCase();
}

/** 一条 delete 输入 → 要删的那一项。资料只是标题相近的不删，抛出来给候选 */
async function resolveDelete(input: string, world: FileWorld, deps: McpToolDeps): Promise<ResolvedEntry> {
  const lang = world.lang;
  if (isLink(input)) {
    const book = await deps.findBookBySourceUrl(input);
    if (!book) throw new McpToolError(pick(lang, { zh: '库里没有这个链接的资料', en: 'No Source in the library has this link' }));
    const known = world.books.find(each => each.id === book.id) ?? book;
    return { entry: 'book', rel: known.relPath ?? '', bookId: known.id, book: known };
  }
  const found = await resolveItem(input, world);
  if (found.entry === 'book' && found.book && !exactBookRef(input, found.book)) {
    const book = found.book;
    const handle = book.relPath || bookShortId(book.id);
    throw new McpToolError(pick(lang, {
      zh: `没有标题正好是「${input}」的资料，相近的有：${book.title}（${handle}）。`
        + '资料删了不可恢复，不按相近的删：跟用户确认是哪份，再传完整标题、短 ID 或路径',
      en: `No Source is titled exactly "${input}". Close one: ${book.title} (${handle}). `
        + 'Deleted Sources cannot be restored, so nothing close is deleted: confirm with the user which one, then pass its exact title, short ID or path',
    }));
  }
  if (found.entry === 'alias') {
    throw new McpToolError(pick(lang, {
      zh: `「${found.rel}」是替身，delete 不删替身；删替身用 remove_alias（资料本身不动）。`,
      en: `"${found.rel}" is an alias; delete does not remove aliases. Use remove_alias for that (the Source itself stays).`,
    }));
  }
  return found;
}

async function deleteAction(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const items = requireItems(args, 'delete', '{"action":"delete","items":["大模型评测/评测方法对比"]}', lang);
  const withContents = boolArg(args.with_contents);
  const run = requireApp(deps.deleteWikiEntries, 'delete', lang);
  const world = await loadWorld(deps, 'delete', lang);

  const rows: Row[] = [];
  const planned: Array<PlannedEntry & { found: ResolvedEntry }> = [];
  for (const input of items) {
    try {
      const found = await resolveDelete(input, world, deps);
      const entry = fileEntryOf(found, 'delete', lang);
      if (!planned.some(item => item.entry.rel === entry.rel)) planned.push({ input, entry, found, head: describe(found, lang) });
    } catch (e) {
      rows.push({ input, status: 'failed', reason: errorText(e) });
    }
  }

  const titleOf = (rel: string) => world.pages.find(page => page.rel === rel)?.title ?? baseName(rel).replace(/\.md$/i, '');
  if (planned.length > 0) {
    let outcomes: Awaited<ReturnType<typeof run>> = [];
    let crashed = '';
    try {
      outcomes = await run(planned.map(item => item.entry), { withContents });
    } catch (e) {
      crashed = errorText(e);
    }
    const deletedRels = new Set(outcomes.filter(outcome => outcome.status === 'deleted').map(outcome => outcome.rel));
    for (const outcome of outcomes) {
      const mine = planned.find(item => item.entry.rel === outcome.rel);
      const head = mine?.head ?? { type: typeLabel(outcome.kind, lang, world.pages.find(page => page.rel === outcome.rel)), path: outcome.rel };
      const input = mine?.input ?? outcome.rel;
      if (outcome.status === 'deleted') {
        const linked = (outcome.danglingFrom ?? []).filter(rel => !deletedRels.has(rel)).map(titleOf);
        rows.push({ input, status: 'deleted', ...head, ...(linked.length ? { linked_from: linked } : {}) });
      } else if (outcome.status === 'handed_over') {
        rows.push({
          input,
          status: 'handed_over',
          ...head,
          ...(outcome.movedTo ? { moved_to: outcome.movedTo } : {}),
          reason: pick(lang, {
            zh: `别的主题有它的替身，资料没有删，挪到了第一个替身的位置${outcome.movedTo ? `（${outcome.movedTo}）` : ''}`,
            en: `Another Topic has an alias of it, so the Source was not deleted but moved to the first alias's place${outcome.movedTo ? ` (${outcome.movedTo})` : ''}`,
          }),
        });
      } else if (outcome.status === 'not_empty') {
        rows.push({
          input,
          status: 'not_empty',
          ...head,
          contents: (outcome.contents ?? []).map(child => pick(lang, {
            zh: `${child.name}（${typeLabel(child.kind, lang)}）`,
            en: `${child.name} (${typeLabel(child.kind, lang)})`,
          })),
          reason: pick(lang, {
            zh: '文件夹不空，没有删。先把里面有什么告诉用户，问要不要连里面的东西一起删；用户确认后带 with_contents: true 再调一次',
            en: 'The folder is not empty and was not deleted. Tell the user what is inside and ask whether to delete it with its contents; once they confirm, call again with with_contents: true',
          }),
        });
      } else {
        rows.push({ input, status: 'failed', ...head, reason: outcome.reason ?? pick(lang, { zh: '没删成', en: 'not deleted' }) });
      }
    }
    for (const item of planned) {
      if (outcomes.some(outcome => outcome.rel === item.entry.rel)) continue;
      rows.push({ input: item.input, status: 'failed', ...item.head, reason: crashed || pick(lang, { zh: '没有返回结果', en: 'no result came back' }) });
    }
  }

  const deletedBooks = rows.some(row => row.status === 'deleted' && row.book_id);
  const linked = rows.some(row => Array.isArray(row.linked_from) && row.linked_from.length > 0);
  return receipt('delete', rows, lang, {}, [
    pick(lang, {
      zh: '页面删了能从提交记录找回；资料删了不可恢复。别的主题有替身的资料不删，交给第一个替身的位置。',
      en: 'Deleted pages can be recovered from the commit history; deleted Sources cannot. A Source with an alias in another Topic is not deleted but handed over to the first alias\'s place.',
    }),
    linked ? pick(lang, {
      zh: 'linked_from 里的页面正文链到了被删的页面，这些链接现在悬空了，回复时告诉用户；要清理就用 edit_page 逐页改掉。',
      en: 'Pages in linked_from link to a deleted page; those links are now dangling — tell the user. To clean up, fix them page by page with edit_page.',
    }) : '',
    deletedBooks ? pick(lang, { zh: '回复用户时逐个说清删了哪份资料、原来在哪。', en: 'Tell the user which Sources were deleted and where they were.' }) : '',
  ]);
}

// ── 替身 ────────────────────────────────────────────────────────────────────

async function addAliasAction(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const items = requireItems(args, 'add_alias', '{"action":"add_alias","items":["b_9c1d"],"to":"旅行/2026"}', lang);
  const to = asString(args.to).trim();
  if (!to) throw missingArgError('add_alias', 'to', '{"action":"add_alias","items":["b_9c1d"],"to":"旅行/2026"}', lang);
  const run = requireApp(deps.addAliases, 'add_alias', lang);
  const world = await loadWorld(deps, 'add_alias', lang);
  const target = await resolvePlace(to, world, deps, { param: 'to', allowInbox: false });

  const rows: Row[] = [];
  const planned: Array<{ input: string; book: McpBook }> = [];
  for (const input of items) {
    try {
      const found = await resolveItem(input, world);
      if ((found.entry !== 'book' && found.entry !== 'alias') || !found.book) {
        throw new McpToolError(pick(lang, {
          zh: `「${input}」是${typeLabel(found.entry, lang, found.page)}，只有资料能放替身；要在页面正文里链接它用 edit_page。`,
          en: `"${input}" is a ${typeLabel(found.entry, lang, found.page)}; only Sources can have aliases. To link it in a page body use edit_page.`,
        }));
      }
      const book = found.book;
      if (book.relPath && topicOfRel(book.relPath) === target.topic) {
        throw new McpToolError(pick(lang, {
          zh: `「${book.title}」本身就存放在「${target.topic}」里，不用放替身。`,
          en: `"${book.title}" is itself stored in "${target.topic}"; no alias needed.`,
        }));
      }
      if (!planned.some(item => item.book.id === book.id)) planned.push({ input, book });
    } catch (e) {
      rows.push({ input, status: 'failed', reason: errorText(e) });
    }
  }

  if (planned.length > 0) {
    let outcomes: Awaited<ReturnType<typeof run>> = [];
    let crashed = '';
    try {
      outcomes = await run(planned.map(item => item.book.id), target.rel);
    } catch (e) {
      crashed = errorText(e);
    }
    planned.forEach(({ input, book }, i) => {
      const outcome = outcomes[i];
      const head = { title: book.title, book_id: bookShortId(book.id), stored_in: book.relPath ?? '' };
      if (!outcome || outcome.status === 'failed') {
        rows.push({ input, status: 'failed', ...head, reason: outcome?.reason ?? (crashed || pick(lang, { zh: '没有返回结果', en: 'no result came back' })) });
        return;
      }
      rows.push({ input, status: outcome.status === 'exists' ? 'exists' : 'created', ...head, ...(outcome.rel ? { path: outcome.rel } : {}) });
    });
  }
  return receipt('add_alias', rows, lang, { to: target.rel }, [pick(lang, {
    zh: '替身只是指向资料的一行，不是副本；资料本身还在原来的主题。本工具不改页面正文，页面里的链接用 edit_page。',
    en: 'An alias is just a pointer to the Source, not a copy; the Source stays in its own Topic. This tool does not change page bodies; links inside pages belong to edit_page.',
  })]);
}

async function removeAliasAction(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const items = requireItems(args, 'remove_alias', '{"action":"remove_alias","items":["旅行/2026/旅行照片 引用.md"]}', lang);
  const run = requireApp(deps.removeAliases, 'remove_alias', lang);
  const world = await loadWorld(deps, 'remove_alias', lang);

  const rows: Row[] = [];
  const planned: Array<{ input: string; rel: string; book?: McpBook }> = [];
  for (const input of items) {
    try {
      const found = await resolveItem(input, world);
      let rel: string;
      if (found.entry === 'alias') {
        rel = found.rel;
      } else if (found.entry === 'book' && found.book) {
        // 给的是资料本身：它只有一个替身就删那一个，几个就列出来让用户挑
        const book = found.book;
        const mine = world.aliases.filter(alias => alias.bookId === book.id).map(alias => alias.rel);
        if (mine.length === 0) {
          throw new McpToolError(pick(lang, {
            zh: `「${book.title}」没有替身。删资料本身用 delete。`,
            en: `"${book.title}" has no aliases. To delete the Source itself use delete.`,
          }));
        }
        if (mine.length > 1) {
          throw new McpToolError(pick(lang, {
            zh: `「${book.title}」有 ${mine.length} 个替身：${mine.join('、')}。跟用户确认删哪个，再传那个路径。`,
            en: `"${book.title}" has ${mine.length} aliases: ${mine.join(', ')}. Confirm with the user which one, then pass its path.`,
          }));
        }
        rel = mine[0];
      } else {
        throw new McpToolError(pick(lang, {
          zh: `「${input}」是${typeLabel(found.entry, lang, found.page)}，不是替身；remove_alias 只删替身。`,
          en: `"${input}" is a ${typeLabel(found.entry, lang, found.page)}, not an alias; remove_alias only removes aliases.`,
        }));
      }
      const book = found.book ?? world.books.find(each => each.id === found.bookId);
      if (!planned.some(item => item.rel === rel)) planned.push({ input, rel, ...(book ? { book } : {}) });
    } catch (e) {
      rows.push({ input, status: 'failed', reason: errorText(e) });
    }
  }

  if (planned.length > 0) {
    let outcomes: Awaited<ReturnType<typeof run>> = [];
    let crashed = '';
    try {
      outcomes = await run(planned.map(item => item.rel));
    } catch (e) {
      crashed = errorText(e);
    }
    planned.forEach(({ input, rel, book }, i) => {
      const outcome = outcomes[i];
      const head = { path: rel, ...(book ? { title: book.title, book_id: bookShortId(book.id) } : {}) };
      if (!outcome || outcome.status === 'failed') {
        rows.push({ input, status: 'failed', ...head, reason: outcome?.reason ?? (crashed || pick(lang, { zh: '没有返回结果', en: 'no result came back' })) });
        return;
      }
      rows.push({ input, status: 'removed', ...head });
    });
  }
  return receipt('remove_alias', rows, lang, {}, [pick(lang, {
    zh: '只删了替身，资料本身没动。',
    en: 'Only the aliases were removed; the Sources themselves were not touched.',
  })]);
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** camelCase 抄写 → 正名，同名两样都给时正名优先 */
function normalizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const [camel, snake] of Object.entries(CAMEL_ARGS)) {
    if (camel in out) {
      if (out[snake] === undefined) out[snake] = out[camel];
      delete out[camel];
    }
  }
  return out;
}

export async function manageFiles(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const input = normalizeArgs(args);
  const action = readActionArg('manage_files', input, ACTIONS, lang);
  const ignored = ignoredArgsText(action, unusedArgs(input, USED_ARGS[action] ?? []), lang);
  const run = (() => {
    switch (action) {
      case 'import': return importAction(input, deps, lang);
      case 'mkdir': return mkdirAction(input, deps, lang);
      case 'move': return moveAction(input, deps, lang);
      case 'rename': return renameAction(input, deps, lang);
      case 'delete': return deleteAction(input, deps, lang);
      case 'add_alias': return addAliasAction(input, deps, lang);
      default: return removeAliasAction(input, deps, lang);
    }
  })();
  return withIgnored(run, ignored);
}

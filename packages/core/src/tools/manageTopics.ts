/**
 * tools/manageTopics.ts — manage_topics 的工具语义层：主题这个**容器**。
 *
 * 五个动作显式传 action：create（新建，可顺手收一批东西进去）、rename（改名，级联改反链）、
 * set_status（三态）、delete（删主题，原文回未归类不删）、move（把东西收进主题，**唯一的收录入口**）。
 *
 * **单一归属**：原文与主题总结都只属于一个主题，move 一律是「挪」（从原主题摘掉再放进），一次只认一个
 * 目标主题；原文可以挪回未归类，主题总结一定有主题、不能挪到未归类。正文里的引用不算归属。
 * 页面正文归 edit_page，看主题归 browse_topics。
 *
 * 这一件**只在 app 侧跑**（无头侧由 appBridge 整件转发）：主题文件、索引、导入链路全在前端，
 * 所以那几个 `?:` 依赖缺席就是接线出错，如实报出来，不按「app 没开」降级。
 *
 * **主题的真源是 questions/ 下那个文件**（主题书架合并之后就这一份），归属写在它页头的
 * `book_ids` 上；topics 表那一行只是合并前的旧分组，按**名字**对齐后顺手同步写一份
 * books.topic_id，没有同名行也照做不误——读的时候一律不看表。
 *
 * 纯函数，取数与写入一律走 deps。
 */

import { asString, asStringArray, boolArg, requiredArg } from './args.js';
import { bookShortId, pageBookIds, topicStatusLabel, topicStatusValue } from './browseTopics.js';
import { matchByName, unmatchedMessage } from './fuzzy.js';
import {
  McpToolError,
  type McpBook,
  type McpImportSource,
  type McpToolDeps,
  type McpTopic,
  type McpTopicRef,
  type McpWikiPage,
  type McpWikiPageType,
} from './types.js';

const ACTIONS = ['create', 'rename', 'set_status', 'delete', 'move'];

/** 未归类是字面值，不是主题：挪出主题就传它（同 browse_topics 第 2 档的口径） */
const UNCATEGORIZED = '未归类';

/** 新主题的默认状态（页头值，对外说「待研究」） */
const DEFAULT_STATUS = '未解答';

/** 主题名就是文件名，非法字符照 app 的 services/topics/createTopic.ts 拒 */
const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;
const TITLE_RULE_MESSAGE = '主题名不能包含 / \\ : * ? " < > | ，也不能以 . 开头';

/** 挂在原文上的四类页面：挪原文时它们跟着走，不动任何文件 */
const SOURCE_PAGE_TYPES: McpWikiPageType[] = ['source', 'concept', 'entity', 'excerpt'];

/** app 独有的能力缺席 = 无头侧误接了这件工具（写工具本该整件转发给 app） */
function requireApp<T>(capability: T | undefined, action: string): T {
  if (!capability) {
    throw new McpToolError(
      `manage_topics 的 ${action} 要由 Reading app 执行（主题文件、索引与导入链路都在 app 内）。`
      + '请让用户打开 Reading app 后重试。',
    );
  }
  return capability;
}

// ── 主题的两侧身份 ──────────────────────────────────────────────────────────

/**
 * 一个主题：questions/ 下那个文件（真源）与旧分组表里的同名行（可能没有）。
 * 未归类是个伪目标，rel / page 都为 null。
 */
interface TopicRef {
  name: string;
  topicId: string | null;
  rel: string | null;
  page: McpWikiPage | null;
}

/** 落在文件上的主题：resolveTopic 只认这种，改名 / 改状态 / 删除都要它 */
type FiledTopic = TopicRef & { rel: string; page: McpWikiPage };

interface TopicWorld {
  books: McpBook[];
  topics: McpTopic[];
  pages: McpWikiPage[];
  refs: FiledTopic[];
}

/** 主题清单 = 全部 question 页；表里有行、盘上没文件的旧分组不是主题，不进候选 */
function topicRefs(topics: readonly McpTopic[], pages: readonly McpWikiPage[]): FiledTopic[] {
  return pages
    .filter(page => page.type === 'question')
    .map(page => ({
      name: page.title,
      topicId: topics.find(topic => topic.name === page.title)?.id ?? null,
      rel: page.rel,
      page,
    }));
}

async function loadWorld(deps: McpToolDeps, action: string): Promise<TopicWorld> {
  const listPages = requireApp(deps.listWikiPages, action);
  const [books, topics, pages] = await Promise.all([deps.listBooks(), deps.listTopics(), listPages()]);
  return { books, topics, pages, refs: topicRefs(topics, pages) };
}

/** topic 入参 → 那个主题，模糊匹配，不命中给候选不乱选 */
function resolveTopic(name: string, world: TopicWorld): FiledTopic {
  const match = matchByName(name, world.refs, ref => ref.name);
  if (!match.hit) throw new McpToolError(unmatchedMessage('主题', name, match, ref => ref.name));
  return match.hit;
}

/** 写入那几件依赖认的主题身份：文件 + 表里同名行（表里没有就只改文件） */
const fileOf = (ref: FiledTopic): McpTopicRef => ({ topicId: ref.topicId, rel: ref.rel });

/** 一个主题名下的资料：主题文件的归属口径（页头 book_ids，app 侧算好的） */
function topicBookIds(ref: TopicRef, world: TopicWorld): Set<string> {
  const page = ref.rel ? world.pages.find(item => item.rel === ref.rel) : undefined;
  return new Set(page?.materialBookIds ?? []);
}

/** 删掉主题后回到未归类的资料：单一归属下就是它名下的全部（按「只属于它」算，存量脏数据也不误报） */
function exclusiveBookIds(ref: FiledTopic, world: TopicWorld): string[] {
  const questions = world.pages.filter(page => page.type === 'question');
  return [...topicBookIds(ref, world)].filter(id =>
    questions.filter(page => (page.materialBookIds ?? []).includes(id)).length <= 1);
}

/** 新主题名的硬校验：非法字符、与已有主题重名 */
function checkNewName(name: string, world: TopicWorld, exclude?: TopicRef): void {
  if (!name || ILLEGAL_TITLE_CHARS.test(name) || name.startsWith('.')) {
    throw new McpToolError(`主题名「${name}」不合法：${TITLE_RULE_MESSAGE}。换一个名字再试。`);
  }
  const taken = world.refs.some(ref => ref !== exclude && ref.name.toLowerCase() === name.toLowerCase());
  if (taken) {
    throw new McpToolError(`已有主题叫「${name}」，换一个名字，或者直接把东西 move 进已有的那个。`);
  }
}

/**
 * 新主题的简介（必传，与 app 新建弹窗同一口径）：写进 wiki 根「主题介绍.md」的一行，
 * 所以压成一行——换行与连续空白并成一个空格。
 */
function introArg(args: Record<string, unknown>, action: string): string {
  const intro = asString(args.intro).replace(/\s+/g, ' ').trim();
  if (!intro) {
    throw new McpToolError(
      `${action} 新建主题要传 intro：一到三句话写这个主题研究什么问题、关注什么、不关注什么，`
      + '会记进「主题介绍」文档，以后对照订阅新内容时用。本次没有动任何东西。',
    );
  }
  return intro;
}

// ── create ──────────────────────────────────────────────────────────────────

async function create(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const name = requiredArg(args, 'name', 'name');
  const add = requireApp(deps.createTopic, 'create');
  const intro = introArg(args, 'create');
  const world = await loadWorld(deps, 'create');
  checkNewName(name, world);

  const status = topicStatusValue(asString(args.status)) || DEFAULT_STATUS;
  const created = await add(name, status, intro);
  const target: TopicRef = { name, topicId: created.topicId, rel: created.rel, page: null };

  const items = asStringArray(args.items);
  const moved = items.length > 0 ? await moveItems(items, target, world, deps) : null;

  return {
    action: 'create',
    topic: name,
    status: topicStatusLabel(status),
    ...(moved ?? {}),
    note: moved
      ? `已新建主题「${name}」并处理了 ${items.length} 条收录。`
      : `已新建主题「${name}」。要往里放东西用 move，要在里面写页面用 edit_page。`,
  };
}

// ── rename ──────────────────────────────────────────────────────────────────

async function rename(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const name = requiredArg(args, 'topic', 'topic');
  const newName = requiredArg(args, 'new_name', 'newName');
  const run = requireApp(deps.renameTopic, 'rename');
  const world = await loadWorld(deps, 'rename');
  const ref = resolveTopic(name, world);
  checkNewName(newName, world, ref);

  const result = await run(fileOf(ref), newName);
  return {
    action: 'rename',
    topic: newName,
    renamed_from: ref.name,
    backlinks_updated: result.backlinks,
    note: `已把「${ref.name}」改成「${newName}」，`
      + `顺带改掉了 ${result.backlinks} 处指向它的链接与归属，一次提交，级联改动不进审查。`,
  };
}

// ── set_status ──────────────────────────────────────────────────────────────

async function setStatus(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const name = requiredArg(args, 'topic', 'topic');
  const status = topicStatusValue(requiredArg(args, 'status', 'status'));
  const run = requireApp(deps.setTopicStatus, 'set_status');
  const world = await loadWorld(deps, 'set_status');
  const ref = resolveTopic(name, world);

  await run(ref.rel, status);
  return {
    action: 'set_status',
    topic: ref.name,
    status: topicStatusLabel(status),
    note: `「${ref.name}」已改为${topicStatusLabel(status)}，app 主题首页的分组会跟着变。`,
  };
}

// ── delete ──────────────────────────────────────────────────────────────────

async function remove(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const name = requiredArg(args, 'topic', 'topic');
  const run = requireApp(deps.deleteTopic, 'delete');
  const world = await loadWorld(deps, 'delete');
  const ref = resolveTopic(name, world);
  // 回未归类的就是它名下的资料（单一归属）
  const books = exclusiveBookIds(ref, world).length;

  const result = await run(fileOf(ref));
  return {
    action: 'delete',
    topic: ref.name,
    removed_topic_pages: result.removedPages,
    books_to_uncategorized: books,
    note: `已删除主题「${ref.name}」：连带删掉只属于它的 ${result.removedPages} 篇主题总结；`
      + `里面的 ${books} 份原文没有删，回到了未归类。挂在原文上的总结页 / 概念页 / 实体页 / 摘录也都还在。`,
  };
}

// ── move ────────────────────────────────────────────────────────────────────

/** 一条输入的结局，沿用导入那五种状态 */
type MoveStatus = '已导入' | '已存在' | '转写中' | '后台处理中' | '失败';

interface MoveRow {
  input: string;
  status: MoveStatus;
  title?: string;
  book_id?: string;
  topic?: string;
  /** 挪原文时跟着走的原文页面数（不动任何文件，只是说清影响面） */
  pages?: string;
  reason?: string;
}

const isRssHub = (text: string) => /^rsshub:\/\//i.test(text);
const isLink = (text: string) => /^https?:\/\//i.test(text);
/** 本机文件路径：绝对路径、家目录、相对路径与 Windows 盘符（core 碰不到磁盘，只看形状） */
const isFilePath = (text: string) => /^([/~]|\.{1,2}\/|[A-Za-z]:[\\/])/.test(text);
/** 短 ID 的形状：条目短 ID 是一串十六进制，短到几个字符也要能前缀命中 */
const isShortId = (text: string) => /^[a-z0-9-]{4,}$/i.test(text);

/** 挪一份原文会跟着走的原文页面数 */
function bookPageCount(bookId: string, pages: readonly McpWikiPage[]): number {
  return pages.filter(
    page => SOURCE_PAGE_TYPES.includes(page.type) && pageBookIds(page).includes(bookId),
  ).length;
}

/** b_ 开头的原文短 ID → 那份资料；多份命中让模型照清单重传 */
function findBookByShortId(ref: string, books: readonly McpBook[]): McpBook | null {
  if (!/^b_/i.test(ref)) return null;
  const needle = ref.slice(2).toLowerCase();
  const matched = books.filter(book => book.id.toLowerCase().startsWith(needle));
  if (matched.length === 1) return matched[0];
  if (matched.length === 0) {
    throw new McpToolError(
      `没有短 ID 为「${ref}」的资料。用 browse_topics 重新列一次，照清单里的 book_id 再传。`,
    );
  }
  throw new McpToolError(
    `短 ID「${ref}」匹配到多份资料：${matched.map(book => `${bookShortId(book.id)}（${book.title}）`).join('、')}。`
    + '照清单里的完整短 ID 再传一次。',
  );
}

/**
 * 归属落盘：**主写主题文件的 book_ids**，books.topic_id 只是顺手同步一份（旧分组表，没人读）。
 * move 的语义是「挪」（单一归属），所以还要把它从原来的主题页头里摘掉；正文里的 `[[book:…]]`
 * 只是引用、不算归属，不动。
 */
async function attachBook(
  bookId: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<void> {
  const move = requireApp(deps.moveBooksToTopic, 'move');
  const removeRels = world.pages
    .filter(page => page.type === 'question'
      && page.rel !== target.rel
      && (page.materialBookIds ?? []).includes(bookId))
    .map(page => page.rel);
  await move({ bookIds: [bookId], topicId: target.topicId, addRel: target.rel, removeRels });
}

/** 已经在库的一份资料：只改归属，附带说清跟着走了几张原文页面 */
async function moveExistingBook(
  book: McpBook,
  input: string,
  status: MoveStatus,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow> {
  await attachBook(book.id, target, world, deps);
  const pages = bookPageCount(book.id, world.pages);
  return {
    input,
    status,
    title: book.title,
    book_id: bookShortId(book.id),
    topic: target.name,
    ...(pages > 0 ? { pages: `连同 ${pages} 张原文页面` } : {}),
  };
}

/** 导入一条链接 / 一个本机文件，再把它放进主题 */
async function importOne(
  source: McpImportSource,
  input: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow> {
  const run = requireApp(deps.importToBookshelf, 'move');

  // 链接先查重（同插件导入的口径）：已经导过的认旧账，只改归属，不再解析一遍
  if (source.kind === 'url') {
    const existing = await deps.findBookBySourceUrl(source.value);
    if (existing) {
      const row = await moveExistingBook(existing, input, '已存在', target, world, deps);
      return { ...row, reason: '这个链接已经在库里了，本次只改了归属' };
    }
  }

  const [outcome] = await run([source]);
  if (!outcome) {
    return {
      input,
      status: '失败',
      reason: '导入没有返回结果，这一条是否入库未知；用 browse_topics 查证后再向用户交代',
    };
  }
  const head = { input, title: outcome.title, ...(outcome.bookId ? { book_id: bookShortId(outcome.bookId) } : {}) };

  switch (outcome.status) {
    case 'imported':
    case 'duplicate': {
      if (!outcome.bookId) {
        return { ...head, status: '失败', reason: '导入回来没有资料 id，改不了归属；用 browse_topics 查证' };
      }
      await attachBook(outcome.bookId, target, world, deps);
      return {
        ...head,
        status: outcome.status === 'imported' ? '已导入' : '已存在',
        topic: target.name,
        ...(outcome.importedAgo ? { reason: `${outcome.importedAgo}，本次只改了归属` } : {}),
      };
    }
    case 'transcribing': {
      if (outcome.bookId) await attachBook(outcome.bookId, target, world, deps);
      return {
        ...head,
        status: '转写中',
        ...(outcome.bookId ? { topic: target.name } : {}),
        reason: '已入库、正在转写，转写完成前读不到正文；过一会儿用 browse_topics 看结果，别原地等',
      };
    }
    case 'background':
      return {
        ...head,
        status: '后台处理中',
        reason: '内容较大，没能在等待窗口内导完，已转后台继续；导完还落在未归类，'
          + '过一会儿用 browse_topics 查到它再 move 一次',
      };
    default:
      return {
        ...head,
        status: '失败',
        reason: outcome.reason ?? '未知原因',
      };
  }
}

/** 订阅条目短 ID → 收录成资料再放进主题 */
async function saveFeedItem(
  input: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow | null> {
  if (!isShortId(input)) return null;
  const matched = await deps.findFeedItemsByIdPrefix(input.toLowerCase());
  if (matched.length === 0) return null;
  if (matched.length > 1) {
    throw new McpToolError(
      `短 ID「${input}」匹配到多条订阅条目：${matched.map(item => item.title).join('、')}。`
      + '照 check_feeds 清单里的完整短 ID 再传一次。',
    );
  }
  const item = matched[0];
  const save = requireApp(deps.saveFeedItemAsBook, 'move');
  const saved = await save(item.id);
  await attachBook(saved.bookId, target, world, deps);
  return {
    input,
    status: saved.created ? '已导入' : '已存在',
    title: item.title,
    book_id: bookShortId(saved.bookId),
    topic: target.name,
    ...(saved.created ? {} : { reason: '这一条早先已经收录过，本次只改了归属' }),
  };
}

/** 主题页标题 → 只改它页头的 relations.parent，正文不动 */
async function moveOutputPage(
  input: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow | null> {
  const outputs = world.pages.filter(page => page.type === 'output');
  const match = matchByName(input, outputs, page => page.title);
  if (!match.hit) {
    if (match.candidates.length === 0) return null;
    throw new McpToolError(unmatchedMessage('主题总结', input, match, page => page.title));
  }
  const page = match.hit;
  if (!target.rel) {
    throw new McpToolError(
      `「${page.title}」是主题总结，一定属于某个主题，不能挪到${UNCATEGORIZED}：`
      + '要换主题就把 topic 传成目标主题名；不要这篇了用 edit_page 的 delete 删掉。',
    );
  }
  const setParent = requireApp(deps.setOutputParent, 'move');
  await setParent(page.rel, [target.name]);
  return {
    input,
    status: '已存在',
    title: page.title,
    topic: target.name,
    reason: '主题总结，只改了归属（从原主题挪了过来）',
  };
}

/**
 * 一条输入 → 一行结果。形状分辨顺序：链接 → 本机文件 → 原文短 ID → 订阅条目短 ID → 主题页标题。
 * 逐条执行、允许部分失败：这一条抛出来的话翻成「失败 + 原因」，后面的照常跑。
 */
async function runItem(
  raw: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow> {
  const input = raw.trim();
  try {
    if (isRssHub(input)) {
      throw new McpToolError('rsshub:// 是订阅源的路由，不是一篇内容；要关注这个源用 manage_feeds 的 follow');
    }
    if (isLink(input)) return await importOne({ kind: 'url', value: input }, input, target, world, deps);
    if (isFilePath(input)) return await importOne({ kind: 'file', value: input }, input, target, world, deps);

    const book = findBookByShortId(input, world.books);
    if (book) return await moveExistingBook(book, input, '已存在', target, world, deps);

    const item = await saveFeedItem(input, target, world, deps);
    if (item) return item;

    const page = await moveOutputPage(input, target, world, deps);
    if (page) return page;

    throw new McpToolError(
      `不认识的输入：「${input}」。可以是订阅条目短 ID（抄自 check_feeds）、链接、`
      + '本机文件路径、原文短 ID（b_ 开头）或主题总结标题',
    );
  } catch (e) {
    return { input, status: '失败', reason: e instanceof Error ? e.message : String(e) };
  }
}

/** 逐条跑完 items，再算出「这个主题现在有几份原文」 */
async function moveItems(
  items: readonly string[],
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<Record<string, unknown>> {
  const results: MoveRow[] = [];
  for (const item of items) results.push(await runItem(item, target, world, deps));

  const failed = results.filter(row => row.status === '失败').length;
  // books 那一侧的快照是动手之前取的，本次挪进来的并上去才是现在的份数（两边都按短 ID 比）
  const ids = new Set(
    [...(target.rel ? topicBookIds(target, world) : [])].map(bookShortId),
  );
  for (const row of results) if (row.book_id && row.status !== '失败') ids.add(row.book_id);

  return {
    results,
    ...(target.rel ? { topic_books: ids.size } : {}),
    summary: `${results.length} 条里成功 ${results.length - failed} 条、失败 ${failed} 条`
      + (target.rel ? `；「${target.name}」现在有 ${ids.size} 份原文。` : `；这些已挪到${UNCATEGORIZED}。`),
  };
}

/** move 的目标主题：单一归属，只认一个；模型偶尔把它写成数组，单元素照收，多个直接拒 */
function singleTopicArg(args: Record<string, unknown>): string {
  const raw = args.topic;
  if (Array.isArray(raw)) {
    const names = [...new Set(asStringArray(raw))];
    if (names.length > 1) {
      throw new McpToolError(
        `topic 只能给一个主题，收到了 ${names.length} 个（${names.join('、')}）：原文和主题总结都只属于一个主题，`
        + '要放进哪个就只传那一个主题名。本次没有动任何东西。',
      );
    }
    if (names.length === 1) return names[0];
  }
  return requiredArg(args, 'topic', 'topic');
}

async function move(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const items = asStringArray(args.items);
  if (items.length === 0) {
    throw new McpToolError(
      '缺少 items 参数：要收进主题的东西至少给一条，可以是订阅条目短 ID、链接、本机文件路径、'
      + '原文短 ID 或主题总结标题。用户没指明收哪几篇时，先用 check_feeds 或 browse_topics 列候选给他确认。',
    );
  }
  const name = singleTopicArg(args);
  const world = await loadWorld(deps, 'move');

  // 未归类不是主题，是「没有主题」：挪出主题就传它
  if (name.trim() === UNCATEGORIZED) {
    const target: TopicRef = { name: UNCATEGORIZED, topicId: null, rel: null, page: null };
    return {
      action: 'move',
      topic: UNCATEGORIZED,
      ...(await moveItems(items, target, world, deps)),
      note: '这些已经挪出主题，落在未归类。要再归类就把 topic 传成主题名。',
    };
  }

  const match = matchByName(name, world.refs, ref => ref.name);
  let target: TopicRef | null = match.hit;
  let created = false;
  if (!target) {
    // 目标主题不存在时**不自动建**：防手误建出一堆近似主题（PRD 决策 8）
    if (!boolArg(args.new_topic ?? args.newTopic)) {
      throw new McpToolError(
        `${unmatchedMessage('主题', name, match, ref => ref.name)}。`
        + '先问用户是不是其中之一；确认要新建这个主题，再带 new_topic=true 与 intro（新主题的简介）重调一次，本次没有动任何东西。',
      );
    }
    checkNewName(name.trim(), world);
    const intro = introArg(args, 'move');
    const add = requireApp(deps.createTopic, 'move');
    const status = topicStatusValue(asString(args.status)) || DEFAULT_STATUS;
    const fresh = await add(name.trim(), status, intro);
    target = { name: name.trim(), topicId: fresh.topicId, rel: fresh.rel, page: null };
    created = true;
  }

  return {
    action: 'move',
    topic: target.name,
    ...(created ? { created_topic: true } : {}),
    ...(await moveItems(items, target, world, deps)),
    note: '挂在原文上的总结页 / 概念页 / 实体页 / 摘录跟着原文走，没有动任何文件。'
      + '要看这个主题现在长什么样，用 browse_topics 传 topic。',
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

export async function manageTopics(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const action = asString(args.action).trim().toLowerCase();
  switch (action) {
    case 'create': return create(args, deps);
    case 'rename': return rename(args, deps);
    case 'set_status': return setStatus(args, deps);
    case 'delete': return remove(args, deps);
    case 'move': return move(args, deps);
    default:
      throw new McpToolError(
        action
          ? `action「${action}」认不出来，可用的是：${ACTIONS.join(' / ')}。`
          : `缺少 action 参数，可用的是：${ACTIONS.join(' / ')}。`,
      );
  }
}

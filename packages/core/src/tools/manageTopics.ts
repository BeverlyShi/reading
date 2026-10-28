/**
 * tools/manageTopics.ts — manage_topics 的工具语义层：主题这个**容器**。
 *
 * 五个动作显式传 action：create（新建，可顺手收一批东西进去；new_topics 一次建几个）、rename（改名，级联改反链，一次一个）、
 * set_status（三态，topics 一次改几个）、delete（删主题，原文回未归类不删，topics 一次删几个；items 删原文，不可恢复）、
 * move（把东西收进主题，**唯一的收录入口**）。一次几个时逐个给结果，一个失败不拖累其他的。
 *
 * **单一归属**：原文、总结、概念、实体都只属于一个主题，move 一律是「挪」（从原主题摘掉再放进），一次只认一个
 * 目标主题；原文可以挪回未归类，总结 / 概念 / 实体一定有主题、不能挪到未归类。正文里的引用不算归属。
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
import { matchByName } from './fuzzy.js';
import { pick } from './lang.js';
import { unmatchedText } from './pickNamed.js';
import {
  McpToolError,
  type McpBook,
  type McpImportSource,
  type McpToolDeps,
  type McpTopic,
  type McpTopicRef,
  type McpUiLanguage,
  type McpWikiPage,
  type McpWikiPageType,
} from './types.js';

const ACTIONS = ['create', 'rename', 'set_status', 'delete', 'move'];

/** 未归类是字面值，不是主题：挪出主题就传它（同 browse_topics 第 2 档的口径）。这是入参的取值，不随语言变 */
const UNCATEGORIZED = '未归类';

/** topic 入参里也认作未归类的英文写法（英文界面下回执里显示的是 Unsorted，模型会照抄回来），比较时小写 */
const UNCATEGORIZED_ALIASES = ['unsorted', 'uncategorized'];

const isUncategorized = (name: string) =>
  name.trim() === UNCATEGORIZED || UNCATEGORIZED_ALIASES.includes(name.trim().toLowerCase());

/** 未归类对外的显示名（中文就是那个字面值） */
const uncategorizedLabel = (lang: McpUiLanguage) => pick(lang, { zh: UNCATEGORIZED, en: 'Unsorted' });

/** 新主题的默认状态（页头值，对外说「待研究」）：写进文件的数据，不随语言变 */
const DEFAULT_STATUS = '未解答';

/** 主题状态的英文显示名（术语表）：键是对外的中文状态名（topicStatusLabel 的输出）。英文名也收作 status 入参（topicStatusValue 认） */
const STATUS_EN: Record<string, string> = {
  '待研究': 'To research',
  '研究中': 'In progress',
  '阶段完成': 'Done for now',
};

/** status 入参 → 页头值（未解答 / 部分回答 / 已回答，写进文件的数据）；空串 = 没传。中英状态名与页头值都收 */
const statusArg = (raw: string, lang: McpUiLanguage) => topicStatusValue(raw, lang);

/** 页头值 → 对外的状态名（英文界面给英文名，它也能原样传回 status） */
function statusLabel(value: string, lang: McpUiLanguage): string {
  const label = topicStatusLabel(value);
  return lang === 'en' ? STATUS_EN[label] ?? label : label;
}

/** 主题名就是文件名，非法字符照 app 的 services/topics/createTopic.ts 拒 */
const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;
const TITLE_RULE_MESSAGE = {
  zh: '主题名不能包含 / \\ : * ? " < > | ，也不能以 . 开头',
  en: 'a topic name cannot contain / \\ : * ? " < > | or start with .',
};

/** 挂在原文上的页面（总结页、摘录）：挪原文时它们跟着走，不动任何文件。概念 / 实体属于主题，不跟着书走 */
const SOURCE_PAGE_TYPES: McpWikiPageType[] = ['source', 'excerpt'];

/** 只属于一个主题、归属写在自己页头 relations.parent 的三类页面：move 按标题认它们 */
const TOPIC_PAGE_TYPES: McpWikiPageType[] = ['output', 'concept', 'entity'];

const TOPIC_PAGE_LABEL: Record<McpUiLanguage, Partial<Record<McpWikiPageType, string>>> = {
  zh: { output: '总结', concept: '概念页', entity: '实体页' },
  en: { output: 'summary', concept: 'concept page', entity: 'entity page' },
};

/** app 独有的能力缺席 = 无头侧误接了这件工具（写工具本该整件转发给 app） */
function requireApp<T>(capability: T | undefined, action: string, lang: McpUiLanguage): T {
  if (!capability) {
    throw new McpToolError(pick(lang, {
      zh: `manage_topics 的 ${action} 要由 Reading app 执行（主题文件、索引与导入链路都在 app 内）。`
        + '请让用户打开 Reading app 后重试。',
      en: `manage_topics ${action} has to run in the Reading app (topic files, the index and the import pipeline all live in the app). `
        + 'Ask the user to open the Reading app and try again.',
    }));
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
  /** 回给模型的话用哪种语言（入口取一次，跟着 world 往下传） */
  lang: McpUiLanguage;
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

async function loadWorld(deps: McpToolDeps, action: string, lang: McpUiLanguage): Promise<TopicWorld> {
  const listPages = requireApp(deps.listWikiPages, action, lang);
  const [books, topics, pages] = await Promise.all([deps.listBooks(), deps.listTopics(), listPages()]);
  return { books, topics, pages, refs: topicRefs(topics, pages), lang };
}

const topicNoun = (lang: McpUiLanguage) => pick(lang, { zh: '主题', en: 'topic' });

/** topic 入参 → 那个主题，模糊匹配，不命中给候选不乱选 */
function resolveTopic(name: string, world: TopicWorld): FiledTopic {
  const match = matchByName(name, world.refs, ref => ref.name);
  if (!match.hit) throw new McpToolError(unmatchedText(world.lang, topicNoun(world.lang), name, match, ref => ref.name));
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

/** 固定主题「待整理」：没主题的资料都收在这里（app 自动兜底），不能删、不能改名。名字是落盘身份，不随语言变 */
const TRIAGE_TOPIC = '待整理';

function assertNotTriage(ref: FiledTopic, action: 'rename' | 'delete', lang: McpUiLanguage): void {
  if (ref.name !== TRIAGE_TOPIC) return;
  throw new McpToolError(pick(lang, {
    zh: action === 'rename'
      ? `「${TRIAGE_TOPIC}」是固定主题，不能改名。要整理里面的资料，就把它们 move 到具体主题。`
      : `「${TRIAGE_TOPIC}」是固定主题，不能删。要清空它，就把里面的资料 move 到具体主题，或者用 items 删掉不要的原文。`,
    en: action === 'rename'
      ? `"${TRIAGE_TOPIC}" (To sort) is a fixed topic and can't be renamed. To sort its sources, move them into real topics.`
      : `"${TRIAGE_TOPIC}" (To sort) is a fixed topic and can't be deleted. To empty it, move its sources into real topics or delete unwanted sources with items.`,
  }));
}

/** 新主题名的硬校验：非法字符、与已有主题重名 */
function checkNewName(name: string, world: TopicWorld, exclude?: TopicRef): void {
  if (!name || ILLEGAL_TITLE_CHARS.test(name) || name.startsWith('.')) {
    throw new McpToolError(pick(world.lang, {
      zh: `主题名「${name}」不合法：${TITLE_RULE_MESSAGE.zh}。换一个名字再试。`,
      en: `Invalid topic name "${name}": ${TITLE_RULE_MESSAGE.en}. Try another name.`,
    }));
  }
  const taken = world.refs.some(ref => ref !== exclude && ref.name.toLowerCase() === name.toLowerCase());
  if (taken) {
    throw new McpToolError(pick(world.lang, {
      zh: `已有主题叫「${name}」，换一个名字，或者直接把东西 move 进已有的那个。`,
      en: `A topic named "${name}" already exists. Pick another name, or move the items into the existing one.`,
    }));
  }
}

/**
 * 新主题的简介（必传，与 app 新建弹窗同一口径）：写进 wiki 根「主题介绍.md」的一行，
 * 所以压成一行——换行与连续空白并成一个空格。
 */
function introArg(args: Record<string, unknown>, action: string, lang: McpUiLanguage): string {
  const intro = asString(args.intro).replace(/\s+/g, ' ').trim();
  if (!intro) {
    throw new McpToolError(pick(lang, {
      zh: `${action} 新建主题要传 intro：一到三句话写这个主题研究什么问题、关注什么、不关注什么，`
        + '会记进「主题介绍」文档，以后对照订阅新内容时用。本次没有动任何东西。',
      en: `Creating a topic with ${action} requires intro: one to three sentences on what question this topic explores, what it covers and what it does not. `
        + 'It is recorded in the topic intro file (主题介绍.md) and used later to match new feed items. Nothing was changed.',
    }));
  }
  return intro;
}

// ── 一次几个 ────────────────────────────────────────────────────────────────

/** topic（一个）与 topics（几个）合成一张名单，大小写不同算同一个，保持先后 */
function topicNamesArg(args: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  return [...asStringArray(args.topics), asString(args.topic).trim()].filter(name => {
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 一次几个的回执：逐个结果 + 一句汇总 + 失败的怎么办 */
function batchResult(
  action: string,
  rows: Array<Record<string, unknown> & { status: string }>,
  done: string,
  lang: McpUiLanguage,
  extra: string = '',
): Record<string, unknown> {
  const ok = rows.filter(row => row.status !== 'failed').length;
  const failed = rows.length - ok;
  return {
    action,
    results: rows,
    summary: pick(lang, {
      zh: `${rows.length} 个里${done} ${ok} 个、失败 ${failed} 个。`,
      en: `Of ${rows.length}: ${ok} ${done}, ${failed} failed.`,
    }),
    note: [
      extra,
      failed ? pick(lang, {
        zh: '标 failed 的照 reason 处理（名字不命中时 reason 里有相近的，照着问用户），别的不用重做。',
        en: 'Handle rows marked failed according to their reason (for unmatched names it lists close ones — ask the user); the others need no retry.',
      }) : '',
    ].filter(Boolean).join(' '),
  };
}

// ── create ──────────────────────────────────────────────────────────────────

/** new_topics 里的一项：{ name, intro, status? } */
interface NewTopicSpec { name: string; intro: string; status: string }

function newTopicsArg(args: Record<string, unknown>): NewTopicSpec[] {
  const raw = Array.isArray(args.new_topics) ? args.new_topics : [];
  return raw.map(item => {
    const spec = (item && typeof item === 'object' ? item : { name: item }) as Record<string, unknown>;
    return {
      name: asString(spec.name).trim(),
      intro: asString(spec.intro).replace(/\s+/g, ' ').trim(),
      status: asString(spec.status).trim(),
    };
  }).filter(spec => spec.name || spec.intro);
}

/** 一次建几个：每个各带简介；顺手收东西（items）只在建一个时用，免得分不清哪条进哪个 */
async function createMany(specs: NewTopicSpec[], args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  if (asStringArray(args.items).length) {
    throw new McpToolError(pick(lang, {
      zh: 'new_topics 一次建几个主题时不收 items：先建好，再用 move 分别把东西放进各个主题。本次没有动任何东西。',
      en: 'items is not accepted when creating several topics with new_topics: create them first, then use move for each topic. Nothing was changed.',
    }));
  }
  const add = requireApp(deps.createTopic, 'create', lang);
  const world = await loadWorld(deps, 'create', lang);
  const rows: Array<Record<string, unknown> & { status: string }> = [];
  for (const spec of specs) {
    try {
      if (!spec.intro) introArg({}, 'create', lang);
      checkNewName(spec.name, world);
      const status = statusArg(spec.status, lang) || DEFAULT_STATUS;
      const created = await add(spec.name, status, spec.intro);
      // 后面的名字要和这一批里先建的比重名
      world.refs.push({ name: spec.name, topicId: created.topicId, rel: created.rel, page: null } as unknown as FiledTopic);
      rows.push({ topic: spec.name, status: 'created', topic_status: statusLabel(status, lang), path: created.rel });
    } catch (e) {
      rows.push({ topic: spec.name, status: 'failed', reason: errorText(e) });
    }
  }
  return batchResult('create', rows, pick(lang, { zh: '新建了', en: 'created' }), lang, pick(lang, {
    zh: '要往里放东西用 move，要在里面写页面用 edit_page。',
    en: 'To add items use move; to write pages in them use edit_page.',
  }));
}

async function create(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const specs = newTopicsArg(args);
  if (specs.length > 1 || (specs.length === 1 && !asString(args.name).trim())) {
    if (specs.length > 1) return createMany(specs, args, deps, lang);
    // new_topics 只给了一个：照单个建的口径走
    args = { ...args, name: specs[0].name, intro: specs[0].intro, ...(specs[0].status ? { status: specs[0].status } : {}) };
  }
  const name = requiredArg(args, 'name', 'name', lang);
  const add = requireApp(deps.createTopic, 'create', lang);
  const intro = introArg(args, 'create', lang);
  const world = await loadWorld(deps, 'create', lang);
  checkNewName(name, world);

  const status = statusArg(asString(args.status), lang) || DEFAULT_STATUS;
  const created = await add(name, status, intro);
  const target: TopicRef = { name, topicId: created.topicId, rel: created.rel, page: null };

  const items = asStringArray(args.items);
  const moved = items.length > 0 ? await moveItems(items, target, world, deps) : null;

  return {
    action: 'create',
    topic: name,
    status: statusLabel(status, lang),
    path: created.rel,
    ...(moved ?? {}),
    note: moved
      ? pick(lang, {
        zh: `已新建主题「${name}」并处理了 ${items.length} 条收录。`,
        en: `Created topic "${name}" and processed ${items.length} item(s) to add to it.`,
      })
      : pick(lang, {
        zh: `已新建主题「${name}」。要往里放东西用 move，要在里面写页面用 edit_page。`,
        en: `Created topic "${name}". To add items use move; to write pages in it use edit_page.`,
      }),
  };
}

// ── rename ──────────────────────────────────────────────────────────────────

async function rename(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const name = requiredArg(args, 'topic', 'topic', lang);
  const newName = requiredArg(args, 'new_name', 'newName', lang);
  const run = requireApp(deps.renameTopic, 'rename', lang);
  const world = await loadWorld(deps, 'rename', lang);
  const ref = resolveTopic(name, world);
  assertNotTriage(ref, 'rename', lang);
  checkNewName(newName, world, ref);

  const result = await run(fileOf(ref), newName);
  return {
    action: 'rename',
    topic: newName,
    renamed_from: ref.name,
    backlinks_updated: result.backlinks,
    note: pick(lang, {
      zh: `已把「${ref.name}」改成「${newName}」，`
        + `顺带改掉了 ${result.backlinks} 处指向它的链接与归属，一次提交，级联改动不进审查。`,
      en: `Renamed "${ref.name}" to "${newName}" and updated ${result.backlinks} link(s) and topic assignment(s) pointing to it, `
        + 'all in one commit; the cascaded changes do not go into review.',
    }),
  };
}

// ── set_status ──────────────────────────────────────────────────────────────

async function setStatus(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const names = topicNamesArg(args);
  if (!names.length) requiredArg(args, 'topic', 'topic', lang);
  const status = statusArg(requiredArg(args, 'status', 'status', lang), lang);
  const run = requireApp(deps.setTopicStatus, 'set_status', lang);
  const world = await loadWorld(deps, 'set_status', lang);

  if (names.length > 1) {
    const rows: Array<Record<string, unknown> & { status: string }> = [];
    const done = new Set<string>();
    for (const each of names) {
      try {
        const ref = resolveTopic(each, world);
        if (done.has(ref.rel)) continue;
        done.add(ref.rel);
        await run(ref.rel, status);
        rows.push({ topic: ref.name, status: 'updated', topic_status: statusLabel(status, lang) });
      } catch (e) {
        rows.push({ topic: each, status: 'failed', reason: errorText(e) });
      }
    }
    return batchResult('set_status', rows, pick(lang, { zh: `改为${topicStatusLabel(status)}`, en: `set to ${statusLabel(status, lang)}` }), lang,
      pick(lang, { zh: 'app 主题首页的分组会跟着变。', en: 'The grouping on the app\'s topic home page follows.' }));
  }

  const ref = resolveTopic(names[0], world);

  await run(ref.rel, status);
  return {
    action: 'set_status',
    topic: ref.name,
    status: statusLabel(status, lang),
    note: pick(lang, {
      zh: `「${ref.name}」已改为${topicStatusLabel(status)}，app 主题首页的分组会跟着变。`,
      en: `"${ref.name}" is now ${statusLabel(status, lang)}; the grouping on the app's topic home page follows.`,
    }),
  };
}

// ── delete ──────────────────────────────────────────────────────────────────

async function removeTopics(names: string[], deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const run = requireApp(deps.deleteTopic, 'delete', lang);
  const world = await loadWorld(deps, 'delete', lang);

  if (names.length > 1) {
    // 先把名字全认一遍，再删：删前算好每个连带回未归类的原文数（删掉一个之后页面清单就旧了）
    const rows: Array<Record<string, unknown> & { status: string }> = [];
    const plan: Array<{ ref: FiledTopic; books: number }> = [];
    for (const each of names) {
      try {
        const ref = resolveTopic(each, world);
        assertNotTriage(ref, 'delete', lang);
        if (!plan.some(item => item.ref.rel === ref.rel)) plan.push({ ref, books: exclusiveBookIds(ref, world).length });
      } catch (e) {
        rows.push({ topic: each, status: 'failed', reason: errorText(e) });
      }
    }
    for (const { ref, books } of plan) {
      try {
        const result = await run(fileOf(ref));
        rows.push({ topic: ref.name, status: 'deleted', removed_topic_pages: result.removedPages, books_to_uncategorized: books });
      } catch (e) {
        rows.push({ topic: ref.name, status: 'failed', reason: errorText(e) });
      }
    }
    return batchResult('delete', rows, pick(lang, { zh: '删除了', en: 'deleted' }), lang, pick(lang, {
      zh: '每个主题连带删掉属于它的总结 / 概念 / 实体（removed_topic_pages）；原文没有删，移到了「待整理」（books_to_uncategorized）。'
        + '回复用户时逐个说清删了什么。',
      en: 'Each topic took the summary / concept / entity pages that belonged to it (removed_topic_pages); its sources were not deleted '
        + 'and moved to "待整理" (To sort) (books_to_uncategorized). Tell the user what each deletion removed.',
    }));
  }

  const ref = resolveTopic(names[0], world);
  assertNotTriage(ref, 'delete', lang);
  // 移到「待整理」的就是它名下的资料（单一归属）
  const books = exclusiveBookIds(ref, world).length;

  const result = await run(fileOf(ref));
  return {
    action: 'delete',
    topic: ref.name,
    removed_topic_pages: result.removedPages,
    books_to_uncategorized: books,
    note: pick(lang, {
      zh: `已删除主题「${ref.name}」：连带删掉属于它的 ${result.removedPages} 篇总结 / 概念 / 实体；`
        + `里面的 ${books} 份原文没有删，移到了「待整理」。挂在原文上的总结页 / 摘录也都还在。`,
      en: `Deleted topic "${ref.name}", along with the ${result.removedPages} summary / concept / entity page(s) that belonged to it. `
        + `Its ${books} source(s) were not deleted; they moved to "待整理" (To sort). Summaries and excerpts attached to those sources are all still there.`,
    }),
  };
}

/** 一条 items 输入 → 要删的那份原文。认法：短 ID → 链接 → 一字不差的标题；只是相近的不删，抛出来给候选 */
async function resolveSourceToDelete(input: string, world: TopicWorld, deps: McpToolDeps): Promise<McpBook> {
  const lang = world.lang;
  const withId = (book: McpBook) => pick(lang, {
    zh: `${book.title}（${bookShortId(book.id)}）`,
    en: `${book.title} (${bookShortId(book.id)})`,
  });

  const byId = findBookByShortId(input, world.books, lang);
  if (byId) return byId;

  if (isLink(input)) {
    const book = await deps.findBookBySourceUrl(input);
    if (book) return book;
    throw new McpToolError(pick(lang, { zh: '库里没有这个链接的原文', en: 'No source in the library has this link' }));
  }

  const needle = input.toLowerCase();
  const exact = world.books.filter(book => book.title.trim().toLowerCase() === needle);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new McpToolError(pick(lang, {
      zh: `有 ${exact.length} 份原文都叫「${input}」：${exact.map(withId).join('、')}。跟用户确认是哪份，再按短 ID 传。`,
      en: `${exact.length} sources are titled "${input}": ${exact.map(withId).join(', ')}. Confirm with the user which one, then pass its short ID.`,
    }));
  }

  // 总结 / 概念 / 实体不是原文：标题对上了就指去 edit_page
  const owned = world.pages.filter(page => TOPIC_PAGE_TYPES.includes(page.type));
  const pageMatch = matchByName(input, owned, page => page.title);
  const notSource = (page: McpWikiPage) => {
    const label = TOPIC_PAGE_LABEL[lang][page.type] ?? '';
    return new McpToolError(pick(lang, {
      zh: `「${page.title}」是${label}，不是原文；要删这一页用 edit_page 的 delete`,
      en: `"${page.title}" is a ${label}, not a source; to delete that page use edit_page delete`,
    }));
  };
  const exactPage = owned.find(page => page.title.trim().toLowerCase() === needle);
  if (exactPage) throw notSource(exactPage);

  const byTitle = matchByName(input, world.books, book => book.title);
  const near = byTitle.hit ? [byTitle.hit] : byTitle.candidates;
  if (near.length > 0) {
    throw new McpToolError(pick(lang, {
      zh: `没有标题正好是「${input}」的原文，相近的有：${near.map(withId).join('、')}。`
        + '删除不可恢复，不按相近的删：跟用户确认是哪份，再传完整标题或短 ID',
      en: `No source is titled exactly "${input}". Close ones: ${near.map(withId).join(', ')}. `
        + 'Deletion cannot be undone, so nothing close is deleted: confirm with the user which one, then pass its exact title or short ID',
    }));
  }
  if (pageMatch.hit) throw notSource(pageMatch.hit);

  throw new McpToolError(pick(lang, {
    zh: `没有叫「${input}」的原文。可以传原文的完整标题、短 ID（b_ 开头）或链接`,
    en: `No source named "${input}". Pass a source's exact title, short ID (starting with b_) or link`,
  }));
}

/** 一份原文眼下所在的主题（主题文件的归属口径）；不在哪个主题里就是未归类 */
function bookTopicName(bookId: string, world: TopicWorld): string {
  const names = world.refs
    .filter(ref => (ref.page.materialBookIds ?? []).includes(bookId))
    .map(ref => ref.name);
  return names.length ? names.join(pick(world.lang, { zh: '、', en: ', ' })) : uncategorizedLabel(world.lang);
}

/** items 里的原文逐份删：先全部认一遍（同一份只删一次），再逐个删，一份失败不拖累其他的 */
async function removeSources(items: string[], deps: McpToolDeps, lang: McpUiLanguage): Promise<Record<string, unknown>> {
  const run = requireApp(deps.deleteBook, 'delete', lang);
  const world = await loadWorld(deps, 'delete', lang);
  const rows: Array<Record<string, unknown> & { status: string }> = [];
  const plan: Array<{ input: string; book: McpBook }> = [];
  for (const input of items) {
    try {
      const book = await resolveSourceToDelete(input, world, deps);
      if (!plan.some(item => item.book.id === book.id)) plan.push({ input, book });
    } catch (e) {
      rows.push({ input, status: 'failed', reason: errorText(e) });
    }
  }
  for (const { input, book } of plan) {
    const head = {
      input,
      title: book.title,
      book_id: bookShortId(book.id),
      topic: bookTopicName(book.id, world),
      kept_pages: bookPageCount(book.id, world.pages),
    };
    try {
      await run(book.id);
      rows.push({ ...head, status: 'deleted' });
    } catch (e) {
      rows.push({ ...head, status: 'failed', reason: errorText(e) });
    }
  }
  return batchResult('delete', rows, pick(lang, { zh: '删除了', en: 'deleted' }), lang, pick(lang, {
    zh: '原文删了就不可恢复（不像页面有提交记录），它也从所在主题（topic）里摘掉了；'
      + '挂在它上面的总结页 / 摘录没有删，还在 wiki 里（kept_pages）。回复用户时逐个说清删了哪份、原来在哪个主题。',
    en: 'Deleted sources cannot be restored (unlike pages, they have no commit history), and each was removed from its topic (topic); '
      + 'the summaries / excerpts attached to it were not deleted and are still in the wiki (kept_pages). '
      + 'Tell the user which source each deletion removed and which topic it was in.',
  }));
}

/** delete：topic / topics 删主题，items 删原文，两样可以一次都传 */
async function remove(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const names = topicNamesArg(args);
  const items = [...new Set(asStringArray(args.items).map(item => item.trim()).filter(Boolean))];
  if (!names.length && !items.length) {
    throw new McpToolError(pick(lang, {
      zh: '缺少 topic / topics 或 items 参数：删主题传 topic / topics，删原文传 items（原文标题、短 ID 或链接）。',
      en: 'Missing the topic / topics or items argument: pass topic / topics to delete topics, items to delete sources (source titles, short IDs or links).',
    }));
  }
  if (!items.length) return removeTopics(names, deps, lang);
  // 先删原文再删主题：主题回执里回未归类的原文数按删完之后的算
  const sources = await removeSources(items, deps, lang);
  if (!names.length) return sources;
  let topics: unknown;
  try {
    topics = await removeTopics(names, deps, lang);
  } catch (e) {
    topics = { action: 'delete', status: 'failed', reason: errorText(e) };
  }
  return { action: 'delete', topics, sources };
}

// ── move ────────────────────────────────────────────────────────────────────

/** 一条输入的结局，沿用导入那五种状态（内部一律用中文值判定，出参时按语言换显示名，见 MOVE_STATUS_EN） */
type MoveStatus = '已导入' | '已存在' | '转写中' | '后台处理中' | '失败';

const MOVE_STATUS_EN: Record<MoveStatus, string> = {
  '已导入': 'imported',
  '已存在': 'already in library',
  '转写中': 'transcribing',
  '后台处理中': 'processing in background',
  '失败': 'failed',
};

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
function findBookByShortId(ref: string, books: readonly McpBook[], lang: McpUiLanguage): McpBook | null {
  if (!/^b_/i.test(ref)) return null;
  const needle = ref.slice(2).toLowerCase();
  const matched = books.filter(book => book.id.toLowerCase().startsWith(needle));
  if (matched.length === 1) return matched[0];
  if (matched.length === 0) {
    throw new McpToolError(pick(lang, {
      zh: `没有短 ID 为「${ref}」的资料。用 browse_topics 重新列一次，照清单里的 book_id 再传。`,
      en: `No source with short ID "${ref}". List again with browse_topics and pass the book_id from that list.`,
    }));
  }
  throw new McpToolError(pick(lang, {
    zh: `短 ID「${ref}」匹配到多份资料：${matched.map(book => `${bookShortId(book.id)}（${book.title}）`).join('、')}。`
      + '照清单里的完整短 ID 再传一次。',
    en: `Short ID "${ref}" matches several sources: ${matched.map(book => `${bookShortId(book.id)} (${book.title})`).join(', ')}. `
      + 'Pass the full short ID from the list again.',
  }));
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
  const move = requireApp(deps.moveBooksToTopic, 'move', world.lang);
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
    ...(pages > 0
      ? { pages: pick(world.lang, { zh: `连同 ${pages} 张原文页面`, en: `with ${pages} page(s) attached to the source` }) }
      : {}),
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
  const lang = world.lang;
  const run = requireApp(deps.importToBookshelf, 'move', lang);

  // 链接先查重（同插件导入的口径）：已经导过的认旧账，只改归属，不再解析一遍
  if (source.kind === 'url') {
    const existing = await deps.findBookBySourceUrl(source.value);
    if (existing) {
      const row = await moveExistingBook(existing, input, '已存在', target, world, deps);
      return { ...row, reason: pick(lang, {
        zh: '这个链接已经在库里了，本次只改了归属',
        en: 'This link is already in the library; only its topic was changed',
      }) };
    }
  }

  const [outcome] = await run([source]);
  if (!outcome) {
    return {
      input,
      status: '失败',
      reason: pick(lang, {
        zh: '导入没有返回结果，这一条是否入库未知；用 browse_topics 查证后再向用户交代',
        en: 'The import returned no result, so it is unknown whether this item made it into the library; check with browse_topics before reporting to the user',
      }),
    };
  }
  const head = { input, title: outcome.title, ...(outcome.bookId ? { book_id: bookShortId(outcome.bookId) } : {}) };

  switch (outcome.status) {
    case 'imported':
    case 'duplicate': {
      if (!outcome.bookId) {
        return { ...head, status: '失败', reason: pick(lang, {
          zh: '导入回来没有资料 id，改不了归属；用 browse_topics 查证',
          en: 'The import came back without a source id, so its topic could not be set; check with browse_topics',
        }) };
      }
      await attachBook(outcome.bookId, target, world, deps);
      return {
        ...head,
        status: outcome.status === 'imported' ? '已导入' : '已存在',
        topic: target.name,
        // importedAgo 是导入链路给的现成短语，原样带出
        ...(outcome.importedAgo
          ? { reason: pick(lang, {
            zh: `${outcome.importedAgo}，本次只改了归属`,
            en: `${outcome.importedAgo}; only its topic was changed`,
          }) }
          : {}),
      };
    }
    case 'transcribing': {
      if (outcome.bookId) await attachBook(outcome.bookId, target, world, deps);
      return {
        ...head,
        status: '转写中',
        ...(outcome.bookId ? { topic: target.name } : {}),
        reason: pick(lang, {
          zh: '已入库、正在转写，转写完成前读不到正文；过一会儿用 browse_topics 看结果，别原地等',
          en: 'Added to the library and being transcribed; the text is not readable until that finishes. Check with browse_topics in a while instead of waiting',
        }),
      };
    }
    case 'background':
      return {
        ...head,
        status: '后台处理中',
        reason: pick(lang, {
          zh: '内容较大，没能在等待窗口内导完，已转后台继续；导完先落在「待整理」，'
            + '过一会儿用 browse_topics 查到它再 move 一次',
          en: 'Too large to finish within the wait window; the import continues in the background and will land in "待整理" (To sort). '
            + 'In a while, find it with browse_topics and move it again',
        }),
      };
    default:
      return {
        ...head,
        status: '失败',
        // reason 是导入链路给的原话，原样带出
        reason: outcome.reason ?? pick(lang, { zh: '未知原因', en: 'unknown reason' }),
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
    throw new McpToolError(pick(world.lang, {
      zh: `短 ID「${input}」匹配到多条订阅条目：${matched.map(item => item.title).join('、')}。`
        + '照 check_feeds 清单里的完整短 ID 再传一次。',
      en: `Short ID "${input}" matches several feed items: ${matched.map(item => item.title).join(', ')}. `
        + 'Pass the full short ID from the check_feeds list again.',
    }));
  }
  const item = matched[0];
  const save = requireApp(deps.saveFeedItemAsBook, 'move', world.lang);
  const saved = await save(item.id);
  await attachBook(saved.bookId, target, world, deps);
  return {
    input,
    status: saved.created ? '已导入' : '已存在',
    title: item.title,
    book_id: bookShortId(saved.bookId),
    topic: target.name,
    ...(saved.created ? {} : { reason: pick(world.lang, {
      zh: '这一条早先已经收录过，本次只改了归属',
      en: 'This item was saved earlier; only its topic was changed',
    }) }),
  };
}

/** 总结 / 概念页 / 实体页标题 → 只改它页头的 topic，正文不动 */
async function moveTopicPage(
  input: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow | null> {
  const lang = world.lang;
  const owned = world.pages.filter(page => TOPIC_PAGE_TYPES.includes(page.type));
  const labelOf = (page: McpWikiPage) => TOPIC_PAGE_LABEL[lang][page.type] ?? '';
  const match = matchByName(input, owned, page => page.title);
  if (!match.hit) {
    if (match.candidates.length === 0) return null;
    throw new McpToolError(unmatchedText(
      lang,
      pick(lang, { zh: '总结 / 概念 / 实体', en: 'summary / concept / entity page' }),
      input,
      match,
      page => page.title,
      page => pick(lang, { zh: `${page.title}（${labelOf(page)}）`, en: `${page.title} (${labelOf(page)})` }),
    ));
  }
  return setPageOwner(match.hit, input, target, world, deps);
}

/** 一篇总结 / 概念 / 实体换主题：只改它页头的 topic；它一定有主题，挪到未归类就拒 */
async function setPageOwner(
  page: McpWikiPage,
  input: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow> {
  const lang = world.lang;
  const label = TOPIC_PAGE_LABEL[lang][page.type] ?? '';
  if (!target.rel) {
    throw new McpToolError(pick(lang, {
      zh: `「${page.title}」是${label}，一定属于某个主题，不能挪到${UNCATEGORIZED}：`
        + '要换主题就把 topic 传成目标主题名；不要这篇了用 edit_page 的 delete 删掉。',
      en: `"${page.title}" is a ${label}; it always belongs to a topic and cannot be moved to Unsorted: `
        + 'to switch topics pass the target topic name as topic; to get rid of it use edit_page delete.',
    }));
  }
  const setTopic = requireApp(deps.setPageTopic, 'move', lang);
  await setTopic(page.rel, target.name);
  return {
    input,
    status: '已存在',
    title: page.title,
    topic: target.name,
    reason: pick(lang, {
      zh: `${label}，只改了归属（从原主题挪了过来）`,
      en: `${label.charAt(0).toUpperCase()}${label.slice(1)}; only its topic was changed (moved over from its previous topic)`,
    }),
  };
}

/**
 * 一条输入 → 一行结果。形状分辨顺序：链接 → 本机文件 → 原文短 ID → 订阅条目短 ID → 原文标题（一字不差）
 * → 总结 / 概念 / 实体标题 → 原文标题（模糊匹配）。原文认标题（工具面 V3 批 4）：模型直接填用户说的名字，不用先 search 拿短 ID。
 * 逐条执行、允许部分失败：这一条抛出来的话翻成「失败 + 原因」，后面的照常跑。
 */
async function runItem(
  raw: string,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow> {
  const input = raw.trim();
  const lang = world.lang;
  try {
    if (isRssHub(input)) {
      throw new McpToolError(pick(lang, {
        zh: 'rsshub:// 是订阅源的路由，不是一篇内容；要关注这个源用 manage_feeds 的 follow',
        en: 'rsshub:// is a feed route, not a piece of content; to follow this feed use manage_feeds follow',
      }));
    }
    if (isLink(input)) return await importOne({ kind: 'url', value: input }, input, target, world, deps);
    if (isFilePath(input)) return await importOne({ kind: 'file', value: input }, input, target, world, deps);

    const book = findBookByShortId(input, world.books, lang);
    if (book) return await moveExistingBook(book, input, '已存在', target, world, deps);

    const item = await saveFeedItem(input, target, world, deps);
    if (item) return item;

    const byTitle = matchByName(input, world.books, book => book.title);
    const exact = byTitle.hit && byTitle.hit.title.trim().toLowerCase() === input.toLowerCase();
    if (byTitle.hit && exact) return await moveExistingBook(byTitle.hit, input, '已存在', target, world, deps);

    const page = await moveTopicPage(input, target, world, deps);
    if (page) return page;

    if (byTitle.hit) return await moveExistingBook(byTitle.hit, input, '已存在', target, world, deps);
    if (byTitle.candidates.length > 0) {
      throw new McpToolError(unmatchedText(lang, pick(lang, { zh: '原文', en: 'source' }), input, byTitle, book => book.title));
    }

    throw new McpToolError(pick(lang, {
      zh: `不认识的输入：「${input}」。可以是订阅条目短 ID（抄自 check_feeds）、链接、`
        + '本机文件路径、原文标题或短 ID（b_ 开头），或总结 / 概念 / 实体标题',
      en: `Unrecognized input "${input}". It can be a feed item short ID (copied from check_feeds), a link, `
        + 'a local file path, a source title or short ID (starting with b_), or a summary / concept / entity page title',
    }));
  } catch (e) {
    return { input, status: '失败', reason: e instanceof Error ? e.message : String(e) };
  }
}

/** move 的一条输入：模型给的字符串，或 from_topic 展开出来、已经认好的原文 / 页面 */
type MoveInput = string | { book: McpBook } | { page: McpWikiPage };

/** 已经认好的那一条：原文只改归属，页面只改页头；抛出来的同样翻成「失败 + 原因」 */
async function runResolved(
  input: Exclude<MoveInput, string>,
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow> {
  const label = 'book' in input ? bookShortId(input.book.id) : input.page.title;
  try {
    if ('book' in input) return await moveExistingBook(input.book, label, '已存在', target, world, deps);
    return await setPageOwner(input.page, label, target, world, deps);
  } catch (e) {
    return { input: label, status: '失败', reason: e instanceof Error ? e.message : String(e) };
  }
}

/** 逐条跑完，结果与输入一一对应（同一下标） */
async function runAll(
  inputs: readonly MoveInput[],
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<MoveRow[]> {
  const results: MoveRow[] = [];
  for (const input of inputs) {
    results.push(typeof input === 'string'
      ? await runItem(input, target, world, deps)
      : await runResolved(input, target, world, deps));
  }
  return results;
}

/** 回执里最多逐行列几条：多了只列失败的与前这么多条，计数照算全部 */
const RESULTS_SHOWN = 30;

/** 结果行 → 回执：算出「这个主题现在有几份原文」，行太多只列失败行与前 30 行 */
function moveReceipt(
  results: readonly MoveRow[],
  target: TopicRef,
  world: TopicWorld,
): Record<string, unknown> {
  const failed = results.filter(row => row.status === '失败').length;
  // books 那一侧的快照是动手之前取的，本次挪进来的并上去才是现在的份数（两边都按短 ID 比）
  const ids = new Set(
    [...(target.rel ? topicBookIds(target, world) : [])].map(bookShortId),
  );
  for (const row of results) if (row.book_id && row.status !== '失败') ids.add(row.book_id);

  const lang = world.lang;
  const many = results.length > RESULTS_SHOWN;
  const shown = many ? results.filter((row, i) => i < RESULTS_SHOWN || row.status === '失败') : results;
  return {
    results: lang === 'en' ? shown.map(row => ({ ...row, status: MOVE_STATUS_EN[row.status] })) : shown,
    ...(many
      ? {
        results_note: pick(lang, {
          zh: `共 ${results.length} 条，只逐行列出前 ${RESULTS_SHOWN} 条与全部失败的（${shown.length} 行），成功 / 失败计数见 summary。`,
          en: `${results.length} rows in all; only the first ${RESULTS_SHOWN} plus every failed one are listed (${shown.length} rows); see summary for the counts.`,
        }),
      }
      : {}),
    ...(target.rel ? { topic_books: ids.size } : {}),
    summary: lang === 'en'
      ? `${results.length - failed} of ${results.length} succeeded, ${failed} failed`
        + (target.rel ? `; "${target.name}" now has ${ids.size} source(s).` : '; these are now in Unsorted.')
      : `${results.length} 条里成功 ${results.length - failed} 条、失败 ${failed} 条`
        + (target.rel ? `；「${target.name}」现在有 ${ids.size} 份原文。` : `；这些已挪到${UNCATEGORIZED}。`),
  };
}

/** 逐条跑完 items，再出回执 */
async function moveItems(
  items: readonly MoveInput[],
  target: TopicRef,
  world: TopicWorld,
  deps: McpToolDeps,
): Promise<Record<string, unknown>> {
  return moveReceipt(await runAll(items, target, world, deps), target, world);
}

// ── move 的 from_topic：整个主题一次搬 ──────────────────────────────────────

/** from_topic 展开的结果：它名下的原文（单一归属的那些）与页面（with_pages 时） */
interface FromPlan {
  /** 对外显示名（未归类按语言换说法） */
  name: string;
  /** 主题文件；未归类为 null */
  ref: FiledTopic | null;
  books: McpBook[];
  pages: McpWikiPage[];
  /** 它名下的总结 / 概念 / 实体总数（没带 with_pages 也算，搬完要告诉模型还剩几篇） */
  ownedPages: number;
}

/**
 * from_topic → 要搬的东西。不命中、与目标是同一个、带 with_pages 却挪到未归类，一律整批拒绝、不动任何东西。
 * 原文按「只属于它」算（同 delete 回未归类的口径）；未归类 = 不属于任何主题的原文与没有主题的页面。
 */
function planFromTopic(
  fromName: string,
  targetName: string,
  withPages: boolean,
  world: TopicWorld,
): FromPlan {
  const lang = world.lang;
  const nothing = pick(lang, { zh: '本次没有动任何东西。', en: 'Nothing was changed.' });
  const toUncategorized = isUncategorized(targetName);
  if (withPages && toUncategorized) {
    throw new McpToolError(pick(lang, {
      zh: `with_pages 要把总结 / 概念 / 实体一起挪，但它们一定属于某个主题，不能挪到${UNCATEGORIZED}。`
        + `只挪原文就去掉 with_pages；要合并主题就把 topic 传成目标主题名。${nothing}`,
      en: `with_pages moves summaries / concepts / entities too, but they always belong to a topic and cannot go to Unsorted. `
        + `To move only the sources drop with_pages; to merge topics pass the target topic name as topic. ${nothing}`,
    }));
  }

  let ref: FiledTopic | null = null;
  if (!isUncategorized(fromName)) {
    const match = matchByName(fromName, world.refs, item => item.name);
    if (!match.hit) {
      throw new McpToolError(`${unmatchedText(lang, topicNoun(lang), fromName, match, item => item.name)}${pick(lang, {
        zh: `。from_topic 没认出来，${nothing}`,
        en: `. from_topic was not recognized. ${nothing}`,
      })}`);
    }
    ref = match.hit;
  }

  const sameAsTarget = ref
    ? !toUncategorized && matchByName(targetName, world.refs, item => item.name).hit?.rel === ref.rel
    : toUncategorized;
  if (sameAsTarget) {
    const label = ref ? ref.name : uncategorizedLabel(lang);
    throw new McpToolError(pick(lang, {
      zh: `from_topic 与 topic 是同一个（「${label}」），没有东西可挪。${nothing}`,
      en: `from_topic and topic are the same ("${label}"), so there is nothing to move. ${nothing}`,
    }));
  }

  const ownedBy = (page: McpWikiPage) => {
    if (!TOPIC_PAGE_TYPES.includes(page.type)) return false;
    const names = page.topicNames ?? [];
    return ref ? names.includes(ref.name) : names.length === 0;
  };
  const owned = world.pages.filter(ownedBy);
  let bookIds: Set<string>;
  if (ref) {
    bookIds = new Set(exclusiveBookIds(ref, world));
  } else {
    const filed = new Set(world.pages.filter(page => page.type === 'question').flatMap(page => page.materialBookIds ?? []));
    bookIds = new Set(world.books.filter(book => !filed.has(book.id)).map(book => book.id));
  }
  return {
    name: ref ? ref.name : uncategorizedLabel(lang),
    ref,
    books: world.books.filter(book => bookIds.has(book.id)),
    pages: withPages ? owned : [],
    ownedPages: owned.length,
  };
}

/** 搬完 from_topic 的那句话：它本身不删，空了（或还剩几篇）告诉模型，要删用 delete */
function fromNote(plan: FromPlan, rows: readonly MoveRow[], lang: McpUiLanguage): string {
  const failedBooks = rows.slice(0, plan.books.length).filter(row => row.status === '失败').length;
  const movedPages = rows.slice(plan.books.length).filter(row => row.status !== '失败').length;
  const leftPages = plan.ownedPages - movedPages;
  if (!plan.ref) {
    return failedBooks
      ? pick(lang, {
        zh: `${UNCATEGORIZED}里还有 ${failedBooks} 份没挪成，见失败行。`,
        en: `${failedBooks} source(s) in Unsorted could not be moved; see the failed rows.`,
      })
      : '';
  }
  if (!failedBooks && !leftPages) {
    return pick(lang, {
      zh: `「${plan.name}」现在空了，主题本身没有删；要删用 delete。`,
      en: `"${plan.name}" is now empty; the topic itself was not deleted. To delete it, use delete.`,
    });
  }
  return pick(lang, {
    zh: `「${plan.name}」还剩 ${failedBooks} 份原文、${leftPages} 篇总结 / 概念 / 实体，主题本身没有删；`
      + '要删用 delete（会连带删掉剩下的总结 / 概念 / 实体），要把页面也挪走就带 with_pages=true 再搬一次。',
    en: `"${plan.name}" still has ${failedBooks} source(s) and ${leftPages} summary / concept / entity page(s); the topic itself was not deleted. `
      + 'To delete it use delete (which also deletes the remaining pages); to move the pages too, run it again with with_pages=true.',
  });
}

/** move 的目标主题：单一归属，只认一个；模型偶尔把它写成数组，单元素照收，多个直接拒 */
function singleTopicArg(args: Record<string, unknown>, lang: McpUiLanguage): string {
  const raw = args.topic;
  if (Array.isArray(raw)) {
    const names = [...new Set(asStringArray(raw))];
    if (names.length > 1) {
      throw new McpToolError(pick(lang, {
        zh: `topic 只能给一个主题，收到了 ${names.length} 个（${names.join('、')}）：原文、总结、概念、实体都只属于一个主题，`
          + '要放进哪个就只传那一个主题名。本次没有动任何东西。',
        en: `topic takes exactly one topic, got ${names.length} (${names.join(', ')}): sources, summaries, concepts and entities belong to a single topic, `
          + 'so pass only the name of the one to put them in. Nothing was changed.',
      }));
    }
    if (names.length === 1) return names[0];
  }
  return requiredArg(args, 'topic', 'topic', lang);
}

async function move(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const items = asStringArray(args.items);
  const fromName = asString(args.from_topic ?? args.fromTopic).trim();
  const withPages = boolArg(args.with_pages ?? args.withPages);
  if (items.length === 0 && !fromName) {
    throw new McpToolError(pick(lang, {
      zh: '缺少 items 参数：要收进主题的东西至少给一条，可以是订阅条目短 ID、链接、本机文件路径、'
        + '原文短 ID 或总结 / 概念 / 实体标题；要把一个主题（或未归类）里的原文整个挪过来就传 from_topic。'
        + '用户没指明收哪几篇时，先用 check_feeds 或 browse_topics 列候选给他确认。',
      en: 'Missing items parameter: give at least one thing to put in the topic — a feed item short ID, a link, a local file path, '
        + 'a source short ID or a summary / concept / entity page title; to move every source of a topic (or Unsorted) at once, pass from_topic. '
        + 'If the user has not said which ones, list candidates with check_feeds or browse_topics and confirm with them first.',
    }));
  }
  const name = singleTopicArg(args, lang);
  const world = await loadWorld(deps, 'move', lang);
  // from_topic 先认清再动手：不命中 / 同一个 / with_pages 到未归类都在这里整批拒
  const plan = fromName ? planFromTopic(fromName, name, withPages, world) : null;
  const inputs: MoveInput[] = [
    ...(plan ? [...plan.books.map(book => ({ book })), ...plan.pages.map(page => ({ page }))] : []),
    ...items,
  ];
  const run = async (target: TopicRef) => {
    const rows = await runAll(inputs, target, world, deps);
    return { receipt: moveReceipt(rows, target, world), extra: plan ? fromNote(plan, rows, lang) : '' };
  };
  const fromHead = plan ? { from_topic: plan.name } : {};

  // 未归类不是主题，是「没有主题」：挪出主题就传它（英文写法 Unsorted 也认）
  if (isUncategorized(name)) {
    const label = uncategorizedLabel(lang);
    const target: TopicRef = { name: label, topicId: null, rel: null, page: null };
    const { receipt, extra } = await run(target);
    return {
      action: 'move',
      topic: label,
      ...fromHead,
      ...receipt,
      note: [pick(lang, {
        zh: '这些已经挪出主题，放进了「待整理」。要再归类就把 topic 传成主题名。',
        en: 'These are now out of their topic, parked in "待整理" (To sort). To file them again, pass a topic name as topic.',
      }), extra].filter(Boolean).join(' '),
    };
  }

  const match = matchByName(name, world.refs, ref => ref.name);
  let target: TopicRef | null = match.hit;
  let created = false;
  if (!target) {
    // 目标主题不存在时**不自动建**：防手误建出一堆近似主题（PRD 决策 8）
    if (!boolArg(args.new_topic ?? args.newTopic)) {
      throw new McpToolError(pick(lang, {
        zh: `${unmatchedText(lang, topicNoun(lang), name, match, ref => ref.name)}。`
          + '先问用户是不是其中之一；确认要新建这个主题，再带 new_topic=true 与 intro（新主题的简介）重调一次，本次没有动任何东西。',
        en: `${unmatchedText(lang, topicNoun(lang), name, match, ref => ref.name)}. `
          + 'Ask the user whether they mean one of these; if they confirm a new topic, call again with new_topic=true and intro (a short description of the new topic). Nothing was changed.',
      }));
    }
    checkNewName(name.trim(), world);
    const intro = introArg(args, 'move', lang);
    const add = requireApp(deps.createTopic, 'move', lang);
    const status = statusArg(asString(args.status), lang) || DEFAULT_STATUS;
    const fresh = await add(name.trim(), status, intro);
    target = { name: name.trim(), topicId: fresh.topicId, rel: fresh.rel, page: null };
    created = true;
  }

  const { receipt, extra } = await run(target);
  return {
    action: 'move',
    topic: target.name,
    ...(created ? { created_topic: true } : {}),
    ...fromHead,
    ...receipt,
    note: [pick(lang, {
      zh: '挂在原文上的概念页 / 实体页 / 摘录跟着原文走，没有动任何文件。'
        + '要看这个主题现在长什么样，用 browse_topics（action=list）只传 topic。',
      en: 'Concepts, entities and excerpts attached to a source move with it; no files were touched. '
        + 'To see what the topic looks like now, call browse_topics with action=list and only topic.',
    }), extra].filter(Boolean).join(' '),
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

export async function manageTopics(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const action = asString(args.action).trim().toLowerCase();
  const lang = await deps.uiLanguage();
  switch (action) {
    case 'create': return create(args, deps, lang);
    case 'rename': return rename(args, deps, lang);
    case 'set_status': return setStatus(args, deps, lang);
    case 'delete': return remove(args, deps, lang);
    case 'move': return move(args, deps, lang);
    default:
      throw new McpToolError(
        action
          ? pick(lang, {
            zh: `action「${action}」认不出来，可用的是：${ACTIONS.join(' / ')}。`,
            en: `Unrecognized action "${action}". Available: ${ACTIONS.join(' / ')}.`,
          })
          : pick(lang, {
            zh: `缺少 action 参数，可用的是：${ACTIONS.join(' / ')}。`,
            en: `Missing action parameter. Available: ${ACTIONS.join(' / ')}.`,
          }),
      );
  }
}

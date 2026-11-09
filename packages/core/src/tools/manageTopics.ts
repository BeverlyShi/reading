/**
 * tools/manageTopics.ts — manage_topics 的工具语义层：只管**主题本身**（助手工具改版批 3：挪动、导入、删资料都挪到 manage_files）。
 *
 * 四个动作显式传 action：create（新建；new_topics 一次建几个）、rename（改名，级联改反链，一次一个）、
 * set_status（三态，topics 一次改几个）、delete（删主题，topics 一次删几个）。一次几个时逐个给结果，一个失败不拖累其他的。
 * 删主题：里面的页面删掉；存放在里面的资料回到待整理，别的主题有它替身的交给第一个替身的位置（同界面）。
 * 主题里的文件和文件夹归 manage_files，页面正文归 edit_page，看主题归 browse_topics。
 *
 * 这一件**只在 app 侧跑**（无头侧由 appBridge 整件转发）：主题文件与索引全在前端，
 * 所以那几个 `?:` 依赖缺席就是接线出错，如实报出来，不按「app 没开」降级。
 *
 * **主题的真源是主题文件**（新布局 `<题>/主题.md`，老布局 questions/ 下）；topics 表那一行只是合并前的旧分组，
 * 按**名字**对齐后顺手同步写一份，读的时候一律不看表。
 *
 * 纯函数，取数与写入一律走 deps。
 */

import { asString, asStringArray, requiredArg } from './args.js';
import { topicStatusLabel, topicStatusValue } from './browseTopics.js';
import { matchByName } from './fuzzy.js';
import { pick } from './lang.js';
import { unmatchedText } from './pickNamed.js';
import {
  McpToolError,
  type McpToolDeps,
  type McpTopic,
  type McpTopicRef,
  type McpUiLanguage,
  type McpWikiPage,
} from './types.js';

const ACTIONS = ['create', 'rename', 'set_status', 'delete'];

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

/** app 独有的能力缺席 = 无头侧误接了这件工具（写工具本该整件转发给 app） */
function requireApp<T>(capability: T | undefined, action: string, lang: McpUiLanguage): T {
  if (!capability) {
    throw new McpToolError(pick(lang, {
      zh: `manage_topics 的 ${action} 要由 Reading app 执行（主题文件与索引都在 app 内）。`
        + '请让用户打开 Reading app 后重试。',
      en: `manage_topics ${action} has to run in the Reading app (topic files and the index live in the app). `
        + 'Ask the user to open the Reading app and try again.',
    }));
  }
  return capability;
}

// ── 主题的两侧身份 ──────────────────────────────────────────────────────────

/** 一个主题：主题文件（真源，新布局在主题文件夹里，老布局在 questions/ 下）与旧分组表里的同名行（可能没有） */
interface TopicRef {
  name: string;
  topicId: string | null;
  rel: string | null;
  page: McpWikiPage | null;
}

/** 落在文件上的主题：resolveTopic 只认这种，改名 / 改状态 / 删除都要它 */
type FiledTopic = TopicRef & { rel: string; page: McpWikiPage };

interface TopicWorld {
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
  const [topics, pages] = await Promise.all([deps.listTopics(), listPages()]);
  return { topics, pages, refs: topicRefs(topics, pages), lang };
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
      zh: `已有主题叫「${name}」，换一个名字，或者直接用已有的那个。`,
      en: `A topic named "${name}" already exists. Pick another name, or use the existing one.`,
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

/** 往主题里放东西那句：create 不再收 items，传了就说清它没生效、该用什么 */
function fillHint(args: Record<string, unknown>, lang: McpUiLanguage): string {
  return asStringArray(args.items).length
    ? pick(lang, {
      zh: 'create 不再收 items，这次传的没有放进去：从外部导入用 manage_files 的 import，挪库里的东西用 manage_files 的 move（to 填主题名）。',
      en: 'create no longer takes items, so the ones passed were not added: import outside sources with manage_files import, and move things already in the library with manage_files move (to = the Topic name).',
    })
    : pick(lang, {
      zh: '要往里放东西用 manage_files（import 导入、move 挪），要在里面写页面用 edit_page。',
      en: 'To add things use manage_files (import or move); to write pages in it use edit_page.',
    });
}

/** 一次建几个：每个各带简介 */
async function createMany(specs: NewTopicSpec[], args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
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
  return batchResult('create', rows, pick(lang, { zh: '新建了', en: 'created' }), lang, fillHint(args, lang));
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
  return {
    action: 'create',
    topic: name,
    status: statusLabel(status, lang),
    path: created.rel,
    note: pick(lang, { zh: `已新建主题「${name}」。`, en: `Created topic "${name}". ` }) + fillHint(args, lang),
  };
}

// ── rename ──────────────────────────────────────────────────────────────────

async function rename(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const name = requiredArg(args, 'topic', 'topic', lang);
  const newName = requiredArg(args, 'new_name', 'newName', lang);
  const run = requireApp(deps.renameTopic, 'rename', lang);
  const world = await loadWorld(deps, 'rename', lang);
  const ref = resolveTopic(name, world);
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

/** 删一个主题的回执字段：删了几篇页面、几份资料回到待整理、几份交给了别的主题（app 侧删之前数好） */
function deletedCounts(result: { removedPages: number; booksToInbox: number; booksHandedOver: number }) {
  return {
    removed_pages: result.removedPages,
    books_to_inbox: result.booksToInbox,
    books_handed_over: result.booksHandedOver,
  };
}

async function removeTopics(names: string[], deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const run = requireApp(deps.deleteTopic, 'delete', lang);
  const world = await loadWorld(deps, 'delete', lang);

  if (names.length > 1) {
    // 先把名字全认一遍，再删
    const rows: Array<Record<string, unknown> & { status: string }> = [];
    const plan: FiledTopic[] = [];
    for (const each of names) {
      try {
        const ref = resolveTopic(each, world);
        if (!plan.some(item => item.rel === ref.rel)) plan.push(ref);
      } catch (e) {
        rows.push({ topic: each, status: 'failed', reason: errorText(e) });
      }
    }
    for (const ref of plan) {
      try {
        rows.push({ topic: ref.name, status: 'deleted', ...deletedCounts(await run(fileOf(ref))) });
      } catch (e) {
        rows.push({ topic: ref.name, status: 'failed', reason: errorText(e) });
      }
    }
    return batchResult('delete', rows, pick(lang, { zh: '删除了', en: 'deleted' }), lang, pick(lang, {
      zh: '每个主题连带删掉里面的页面（removed_pages）；里面存放的资料没有删，回到了「待整理」（books_to_inbox），'
        + '别的主题有它替身的交给了第一个替身的位置（books_handed_over）。回复用户时逐个说清删了什么。',
      en: 'Each topic took its pages with it (removed_pages); the sources stored in it were not deleted: they are back in To sort (books_to_inbox), '
        + 'and those with an alias in another topic went to the first alias\'s place (books_handed_over). Tell the user what each deletion removed.',
    }));
  }

  const ref = resolveTopic(names[0], world);
  const result = await run(fileOf(ref));
  return {
    action: 'delete',
    topic: ref.name,
    ...deletedCounts(result),
    note: pick(lang, {
      zh: `已删除主题「${ref.name}」：连带删掉里面的 ${result.removedPages} 篇页面；`
        + `里面存放的资料没有删，${result.booksToInbox} 份回到了「待整理」，`
        + `${result.booksHandedOver} 份别的主题有替身，交给了第一个替身的位置。挂在资料上的摘录跟着资料走。`,
      en: `Deleted topic "${ref.name}", along with the ${result.removedPages} page(s) in it. `
        + `The sources stored in it were not deleted: ${result.booksToInbox} are back in To sort, `
        + `and ${result.booksHandedOver} with an alias in another topic went to the first alias's place. Excerpts move with their sources.`,
    }),
  };
}

/** delete：topic / topics 删主题；删文件（资料、页面）已挪到 manage_files */
async function remove(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const names = topicNamesArg(args);
  if (!names.length) {
    throw new McpToolError(asStringArray(args.items).length
      ? pick(lang, {
        zh: 'manage_topics 的 delete 只删主题（传 topic / topics）。删资料、页面、文件夹用 manage_files 的 delete（传 items）。本次没有动任何东西。',
        en: 'manage_topics delete only deletes topics (pass topic / topics). To delete sources, pages or folders use manage_files delete (pass items). Nothing was changed.',
      })
      : pick(lang, {
        zh: '缺少 topic / topics 参数：要删的主题名。',
        en: 'Missing the topic / topics argument: the names of the topics to delete.',
      }));
  }
  return removeTopics(names, deps, lang);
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
    case 'move':
      throw new McpToolError(pick(lang, {
        zh: 'manage_topics 不再挪东西：导入外部来源用 manage_files 的 import，挪库里的资料、页面、文件夹用 manage_files 的 move（传 items 或 from，加 to）。本次没有动任何东西。',
        en: 'manage_topics no longer moves things: import outside sources with manage_files import, and move sources, pages or folders with manage_files move (items or from, plus to). Nothing was changed.',
      }));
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

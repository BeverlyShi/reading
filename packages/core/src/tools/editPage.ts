/**
 * tools/editPage.ts — edit_page 的工具语义层：页面的**正文与页头**。
 *
 * 六个动作显式传 action：create（建页）、edit（精确替换，默认选择）、append（页尾追加）、
 * replace（整页重写）、set_meta（只改页头）、delete（删这一张）。
 * 主题这个容器归 manage_topics，读页面归 browse_topics。
 *
 * 能写四种：主题总结 / 总结页 / 概念页 / 实体页。**摘录只读**（阅读器生成、每段带块 id 与位置角标，
 * 改坏了跨页引用就断），**主题文件没有正文**（状态与改名走 manage_topics）。
 *
 * **校验全在这里**（纯函数、可单测），拒绝就不落盘：正文里不许有 `---` 页头块、`[[链接]]` 必须
 * 指向存在的页、行尾块 id 一个都不能少、精确替换必须唯一命中、标题全库唯一。app 那侧只负责落盘
 * （复用既有的建页与写盘链路），两边的分工同 manage_topics。
 * 一级标题归页面名（页头显示的就是它）：正文开头写了 `# ` 不拒绝，落盘前自动修正——同名删掉、
 * 不同降成二级——并在回执的 note 里说一句（见 fixLeadingTitle）。
 *
 * 这一件**只在 app 侧跑**（无头侧由 appBridge 整件转发），所以 `?:` 依赖缺席就是接线出错，
 * 如实报出来，不按「app 没开」降级。
 */

import { normalizeLeadingTitle } from '../wikiMarkup.js';
import { asString, asStringArray, requiredArg } from './args.js';
import { bookShortId } from './browseTopics.js';
import { matchByName, unmatchedMessage } from './fuzzy.js';
import { pickNamed, stripCode, wikiLinks, wikiPageFacts, type PickSpec } from './pickNamed.js';
import {
  McpToolError,
  type McpBook,
  type McpToolDeps,
  type McpWikiPage,
  type McpWikiPageType,
  type McpWikiRelations,
} from './types.js';

export { wikiLinks };

const ACTIONS = ['create', 'edit', 'append', 'replace', 'set_meta', 'delete'];

/** 能写的四种页面类型 */
type WritableType = 'output' | 'source' | 'concept' | 'entity';

/** kind 入参 → 页面类型：对外说法与磁盘上的类型 id 都收（模型两种都可能抄） */
const KIND_TYPES: Record<string, WritableType> = {
  '主题总结': 'output',
  // 改名前的老说法照认
  '主题页': 'output',
  '文档': 'output',
  '总结页': 'source',
  '概念页': 'concept',
  '实体页': 'entity',
  output: 'output',
  source: 'source',
  concept: 'concept',
  entity: 'entity',
};

/** 页面类型 → 对外说法（同 browse_topics 那张表，全工具按它说话） */
const PAGE_LABEL: Record<McpWikiPageType, string> = {
  question: '主题',
  source: '总结页',
  excerpt: '摘录',
  concept: '概念页',
  entity: '实体页',
  output: '主题总结',
};

/** 能写的四种，报错里列出来给模型挑 */
const WRITABLE_LABELS = ['主题总结', '总结页', '概念页', '实体页'];

/** 标题就是文件名，非法字符照 app 的 createKnowledge / createTopic 拒 */
const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;
const TITLE_RULE_MESSAGE = '标题不能包含 / \\ : * ? " < > | ，也不能以 . 开头';
/** 名字最长多少字（同 createKnowledge.NAME_MAX） */
const TITLE_MAX = 80;
/** 留给 wiki 根规范文件的名字 */
const RESERVED_TITLE = 'claude';

/** 行尾块 id（同前端 blockIds.BLOCK_ID_TAIL） */
const BLOCK_ID_TAIL = /[ \t]\^([a-z0-9]{4,12})[ \t]*$/gm;

/** 页头块：文件开头的 `---` 到下一条闭合围栏（同 browseTopics.wikiBody 的口径） */
const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** 一次最多报几条 warning：自查提示多了反而没人看 */
const WARNING_MAX = 5;

/** app 独有的能力缺席 = 无头侧误接了这件工具（写工具本该整件转发给 app） */
function requireApp<T>(capability: T | undefined, action: string): T {
  if (!capability) {
    throw new McpToolError(
      `edit_page 的 ${action} 要由 Reading app 执行（wiki 页面在磁盘上，落盘、索引与 git 提交都在 app 内）。`
      + '请让用户打开 Reading app 后重试。',
    );
  }
  return capability;
}

// ── 页面与正文的零件 ────────────────────────────────────────────────────────

interface PageWorld {
  books: McpBook[];
  pages: McpWikiPage[];
}

async function loadWorld(deps: McpToolDeps, action: string): Promise<PageWorld> {
  const listPages = requireApp(deps.listWikiPages, action);
  const [books, pages] = await Promise.all([deps.listBooks(), listPages()]);
  return { books, pages };
}

/**
 * 整份文件 → 页头（含闭合围栏）+ 正文。与 browseTopics.wikiBody 同一条口径，
 * 只是写回要原样留住页头与末尾空白，所以不共用那个（它会 trim）。
 */
export function splitPage(raw: string): { head: string; body: string } {
  const matched = FRONTMATTER.exec(raw);
  if (!matched) return { head: '', body: raw };
  return { head: raw.slice(0, matched[0].length), body: raw.slice(matched[0].length) };
}

/** 正文里出现的行尾块 id */
export function blockIdsOf(body: string): string[] {
  return [...body.matchAll(BLOCK_ID_TAIL)].map(match => match[1]);
}

/**
 * 正文开头是不是一段 `---` 页头块：首行 `---`、后面有闭合围栏、中间至少一行是 `键: 值`。
 * 判得这么细是为了不误伤分割线——分割线是允许的 markdown，页头才是要拒的。
 */
export function hasFrontmatterBlock(body: string): boolean {
  const lines = body.replace(/^\s*\n/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return false;
  const end = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(line.trim()));
  if (end === -1) return false;
  return lines.slice(1, end).some(line => /^[ \t]*[A-Za-z_][A-Za-z0-9_-]*[ \t]*:/.test(line));
}

/** 子串出现几次（不重叠）：精确替换的唯一命中靠它 */
export function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    count += 1;
  }
  return count;
}

/**
 * 正文开头的一级标题按页面名修正（同 app 打开页面时的口径，见 wikiMarkup.normalizeLeadingTitle），
 * 动了就给回执补一句说明，没动 note 是空串。
 */
export function fixLeadingTitle(body: string, title: string): { body: string; note: string } {
  const { body: next, change } = normalizeLeadingTitle(body, title);
  if (change === 'removed') {
    return { body: next, note: '正文开头的一级标题已去掉（与页面名重复）：标题由页面名决定，正文从二级标题开始。' };
  }
  if (change === 'demoted') {
    return { body: next, note: '正文开头的一级标题已降成二级标题：标题由页面名决定，正文从二级标题开始。' };
  }
  return { body, note: '' };
}

// ── 硬校验 ──────────────────────────────────────────────────────────────────

/** 正文里不许出现页头块：页头字段一律走参数，由本地序列化 */
function checkNoFrontmatter(body: string): void {
  if (!hasFrontmatterBlock(body)) return;
  throw new McpToolError(
    '正文里不能写 `---` 页头块：页头字段（归属主题、关联资料、关系数组）一律走参数，由本地序列化。'
    + '把那几行删掉，正文从第一段开始写；要改页头用 action="set_meta"。',
  );
}

/** `[[链接]]` 必须指向存在的页，不存在就拒绝并给最接近的候选 */
function checkLinks(body: string, pages: readonly McpWikiPage[], selfTitle?: string): void {
  const titles = new Set(pages.map(page => page.title.toLowerCase()));
  if (selfTitle) titles.add(selfTitle.toLowerCase());
  for (const target of wikiLinks(body)) {
    if (titles.has(target.toLowerCase())) continue;
    const match = matchByName(target, pages, page => page.title);
    // 唯一命中在这里也只是候选：链接写错一个字就落到它，不能替用户改链接
    const candidates = match.hit ? [match.hit, ...match.candidates] : match.candidates;
    const hint = candidates.length > 0
      ? `相近的有：${candidates.map(page => page.title).join('、')}`
      : '库里也没有相近的名字';
    throw new McpToolError(
      `正文里链到了不存在的页面「${target}」，${hint}。`
      + '把链接改成已有的页面标题，或者先用 create 把那一页建出来，再写这个链接；不确定就先用 browse_topics 搜一下。',
    );
  }
}

/** 行尾块 id 一个都不能少：跨页引用与出处角标全靠它 */
function checkBlockIds(before: string, after: string): void {
  const kept = new Set(blockIdsOf(after));
  const lost = blockIdsOf(before).filter(id => !kept.has(id));
  if (lost.length === 0) return;
  throw new McpToolError(
    `改完之后少了 ${lost.length} 个行尾块 id：${lost.map(id => `^${id}`).join('、')}。`
    + '这些 id 是别的页面引用这一段的凭据，删掉跨页引用就断了。把它们原样接在对应段落的末尾再试一次。',
  );
}

/**
 * 名字相近的同类页（同 app 里 similarKnowledge 的口径：互相包含、不分大小写、去掉完全同名）。
 * 不用 matchByName：它唯一命中时不给候选，而「工具描述」与「工具描述即提示词」正是那种情况。
 */
function similarTitles(title: string, type: WritableType, pages: readonly McpWikiPage[]): string[] {
  const low = title.trim().toLowerCase();
  if (!low) return [];
  return pages
    .filter(page => page.type === type)
    .map(page => page.title)
    .filter(name => {
      const other = name.toLowerCase();
      return other !== low && (other.includes(low) || low.includes(other));
    })
    .slice(0, 4);
}

/** 新标题的硬校验：非法字符、保留名、长度、全库唯一（跨类型也查） */
function checkNewTitle(title: string, world: PageWorld): void {
  if (!title || ILLEGAL_TITLE_CHARS.test(title) || title.startsWith('.')) {
    throw new McpToolError(`标题「${title}」不合法：${TITLE_RULE_MESSAGE}。换一个再试。`);
  }
  if ([...title].length > TITLE_MAX) {
    throw new McpToolError(`标题最多 ${TITLE_MAX} 个字，「${title}」太长了，换一个短的。`);
  }
  if (title.toLowerCase() === RESERVED_TITLE) {
    throw new McpToolError('「CLAUDE」这个名字留给 wiki 根的规范文件了，换一个。');
  }
  const taken = world.pages.find(page => page.title.toLowerCase() === title.toLowerCase());
  if (taken) {
    throw new McpToolError(
      `已经有一张叫「${taken.title}」的${PAGE_LABEL[taken.type]}了，页面标题全库唯一。`
      + '换个名字，或者用 action="edit" 往已有的那一页里补充。',
    );
  }
}

// ── warnings（不阻断的自查）─────────────────────────────────────────────────

/**
 * 写完回给模型的自查提示：提到了已有的概念 / 实体页却没加 `[[ ]]`、
 * 总结页没链到任何概念 / 实体页。都不阻断，照着补一次 edit 就行。
 */
function bodyWarnings(type: WritableType, body: string, world: PageWorld, selfTitle: string): string[] {
  const warnings: string[] = [];
  const text = stripCode(body);
  const linked = new Set(wikiLinks(body).map(name => name.toLowerCase()));
  const knowledge = world.pages.filter(page =>
    (page.type === 'concept' || page.type === 'entity')
    && page.title.toLowerCase() !== selfTitle.toLowerCase()
    && [...page.title].length >= 2);

  const missed = knowledge
    .filter(page => text.includes(page.title) && !linked.has(page.title.toLowerCase()))
    .slice(0, WARNING_MAX);
  if (missed.length > 0) {
    warnings.push(
      `正文提到了已有的页面却没加链接：${missed.map(page => page.title).join('、')}。`
      + '想把它们连起来就再调一次 edit，把那几处写成 [[标题]]。',
    );
  }

  if (type === 'source' && !knowledge.some(page => linked.has(page.title.toLowerCase()))) {
    warnings.push(
      '这张总结页没有链到任何概念页 / 实体页。这份原文里值得单独成页的概念、人物、产品，'
      + '可以建成概念页 / 实体页再从这里 [[链接]] 过去。',
    );
  }
  return warnings;
}

// ── 解析入参 ────────────────────────────────────────────────────────────────

/** kind 入参 → 能写的四种之一；摘录与主题各有各的拒绝话术 */
function writableKind(raw: string): WritableType {
  const text = raw.trim();
  const type = KIND_TYPES[text] ?? KIND_TYPES[text.toLowerCase()];
  if (type) return type;
  if (/摘录|excerpt/i.test(text)) {
    throw new McpToolError(
      '摘录页只读：它是用户在阅读器里摘的，每段带块 id 与位置角标，工具改了跨页引用就断。'
      + '如实告诉用户摘录只能在 app 的阅读器里改。',
    );
  }
  if (/主题|question|topic/i.test(text)) {
    throw new McpToolError(
      '主题没有正文（它只是个容器），建主题用 manage_topics 的 create。'
      + '要在某个主题下写一篇页面，kind 传「主题总结」并带上 topic。',
    );
  }
  throw new McpToolError(
    `kind「${raw}」认不出来，可写的是：${WRITABLE_LABELS.join(' / ')}。`,
  );
}

/**
 * 页面定位的共用规则（pickNamed，同 browse_topics / get_relation_map）：先认路径，再按标题模糊匹配；
 * 重名时类型不同让模型传 kind，同类型列所属与关联、带路径让它原样填回 param。
 */
function pageSpec(
  world: PageWorld,
  deps: McpToolDeps,
  param: string,
  noun = '页面',
  kind?: PickSpec<McpWikiPage>['kind'],
): PickSpec<McpWikiPage> {
  const read = deps.readWikiPage;
  return {
    noun,
    param,
    kind,
    title: page => page.title,
    typeLabel: page => PAGE_LABEL[page.type],
    handle: page => page.rel,
    handleName: () => '路径',
    facts: page => wikiPageFacts(
      page, world.pages, world.books,
      read ? async target => splitPage(await read(target.rel)).body : undefined,
    ),
  };
}

/**
 * 非 create 动作里的 kind：在同名页面里限定目标类型（create 时它是新页类型，见 writableKind）。
 * 只认能写的四种——摘录与主题本来就改不了，限定到它们没有意义。
 */
function targetKind(raw: string): PickSpec<McpWikiPage>['kind'] {
  const text = raw.trim();
  if (!text) return undefined;
  const type = KIND_TYPES[text] ?? KIND_TYPES[text.toLowerCase()];
  if (!type) {
    throw new McpToolError(
      `kind「${raw}」认不出来。改已有页面时 kind 用来在同名页面里限定类型，可选：${WRITABLE_LABELS.join(' / ')}。`,
    );
  }
  return { value: PAGE_LABEL[type], matches: page => page.type === type };
}

/** page 入参 → 那一页；不命中给候选不乱选，摘录与主题各自拒绝 */
async function resolvePage(
  args: Record<string, unknown>,
  world: PageWorld,
  deps: McpToolDeps,
): Promise<McpWikiPage> {
  const name = requiredArg(args, 'page', 'page');
  const page = await pickNamed(
    name, world.pages, pageSpec(world, deps, 'page', '页面', targetKind(asString(args.kind))),
  );
  if (page.type === 'question') {
    throw new McpToolError(
      `「${page.title}」是一个主题，主题文件没有正文（它只是个容器）：状态和改名走 manage_topics。`
      + `要在这个主题下写一篇，用 action="create"、kind="主题总结"、topic="${page.title}"。`,
    );
  }
  if (page.type === 'excerpt') {
    throw new McpToolError(
      `「${page.title}」是摘录页，只读：它是用户在阅读器里摘的，每段带块 id 与位置角标，`
      + '工具改了跨页引用就断。如实告诉用户摘录只能在 app 的阅读器里改。',
    );
  }
  return page;
}

/** book 入参 → 那份资料：`b_` 开头按短 ID 前缀，其余按标题模糊匹配（同 manage_topics 的口径） */
function resolveBook(ref: string, books: readonly McpBook[]): McpBook {
  if (/^b_/i.test(ref)) {
    const needle = ref.slice(2).toLowerCase();
    const matched = books.filter(book => book.id.toLowerCase().startsWith(needle));
    if (matched.length === 1) return matched[0];
    if (matched.length > 1) {
      throw new McpToolError(
        `短 ID「${ref}」匹配到多份资料：${matched.map(book => `${bookShortId(book.id)}（${book.title}）`).join('、')}。`
        + '照清单里的完整短 ID 再传一次。',
      );
    }
    throw new McpToolError(
      `没有短 ID 为「${ref}」的资料。用 browse_topics 重新列一次，照清单里的 book_id 再传。`,
    );
  }
  const match = matchByName(ref, books, book => book.title);
  if (match.hit) return match.hit;
  throw new McpToolError(unmatchedMessage('资料', ref, match, book => book.title));
}

/** topic 入参 → 那个主题（主题就是 question 页），同样认路径 */
function resolveTopic(name: string, world: PageWorld, deps: McpToolDeps): Promise<McpWikiPage> {
  const topics = world.pages.filter(page => page.type === 'question');
  return pickNamed(name, topics, pageSpec(world, deps, 'topic', '主题'));
}

/** 主题总结的 relations.parent 传了多个：单一归属，直接拒 */
const SINGLE_TOPIC_MESSAGE = '一篇文档只能属于一个主题，请只给一个';
/** 主题总结的 relations.parent 传了空数组：文档一定有主题，不能清空 */
const NO_TOPIC_MESSAGE = '一篇文档一定属于某个主题，不能清空归属：要换主题就只给新主题一个名字，'
  + '或用 manage_topics 的 move 把它挪到别的主题；不要这篇了就用 action="delete" 删掉。';

/**
 * relations 入参 → 传了哪几组；名字必须都指向存在的页（不存在给候选，重名按 pickNamed 的规则说清楚）。
 * singleParent = 主题总结：parent 就是它属于哪个主题，只收恰好一个（单一归属），解析名字之前先拦。
 */
async function resolveRelations(
  raw: unknown,
  world: PageWorld,
  deps: McpToolDeps,
  singleParent = false,
): Promise<Partial<McpWikiRelations>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const keys: Array<[keyof McpWikiRelations, string[]]> = [
    ['parent', ['parent']],
    ['children', ['children']],
    ['related', ['related']],
    ['dependsOn', ['depends_on', 'dependsOn']],
    ['conflictsWith', ['conflicts_with', 'conflictsWith']],
  ];
  const out: Partial<McpWikiRelations> = {};
  for (const [field, aliases] of keys) {
    const key = aliases.find(alias => source[alias] !== undefined);
    if (key === undefined) continue;
    if (singleParent && field === 'parent') {
      const names = [...new Set(asStringArray(source[key]))];
      if (names.length > 1) throw new McpToolError(SINGLE_TOPIC_MESSAGE);
      if (names.length === 0) throw new McpToolError(NO_TOPIC_MESSAGE);
    }
    const titles: string[] = [];
    for (const name of asStringArray(source[key])) {
      try {
        titles.push((await pickNamed(name, world.pages, pageSpec(world, deps, `relations.${key}`))).title);
      } catch (error) {
        if (!(error instanceof McpToolError)) throw error;
        throw new McpToolError(
          `relations 里的「${name}」没能定位到已有的唯一一页：${error.message}。`
          + '关系数组里写的是页面标题（重名时填候选给的路径），先用 browse_topics 查准再传。',
        );
      }
    }
    out[field] = titles;
  }
  return out;
}

// ── 出参 ────────────────────────────────────────────────────────────────────

/**
 * 写完回一份带自查的回执：本地生成的页头原样带回去（页头不由模型手写，让它看一眼落成什么样）。
 * 页头是写完之后从盘上读回来的——回的就是磁盘上那一份，不是工具以为的那一份。
 */
async function receipt(
  action: string,
  page: { rel: string; title: string; type: WritableType },
  deps: McpToolDeps,
  world: PageWorld,
  extra: { warnings?: string[]; note: string },
): Promise<unknown> {
  const read = requireApp(deps.readWikiPage, action);
  const raw = await read(page.rel).catch(() => '');
  const { head, body } = splitPage(raw);
  const warnings = [...(extra.warnings ?? []), ...bodyWarnings(page.type, body, world, page.title)];
  return {
    action,
    page: page.title,
    kind: PAGE_LABEL[page.type],
    path: page.rel,
    frontmatter: head,
    committed: true,
    ...(warnings.length > 0 ? { warnings } : {}),
    note: extra.note,
  };
}

// ── create ──────────────────────────────────────────────────────────────────

async function create(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const add = requireApp(deps.createWikiPage, 'create');
  const world = await loadWorld(deps, 'create');
  const type = writableKind(requiredArg(args, 'kind', 'kind'));
  const original = requiredArg(args, 'body', 'body');
  checkNoFrontmatter(original);

  const warnings: string[] = [];
  let input: Parameters<typeof add>[0];
  // 开头一级标题先按预期的页面名修正；app 落盘时撞名会带后缀，下面拿最终的名字再对一次
  let expectedTitle: string;
  let body: string;

  if (type === 'source') {
    const book = resolveBook(requiredArg(args, 'book', 'book'), world.books);
    const existing = world.pages.find(page => page.type === 'source' && page.bookId === book.id);
    if (existing) {
      throw new McpToolError(
        `「${book.title}」已经有总结页「${existing.title}」了（一份原文一张）：`
        + `用 action="edit" 精确替换其中一段，或 action="append" 往后补充。不做隐式合并。`,
      );
    }
    checkLinks(original, world.pages);
    expectedTitle = book.title;
    body = fixLeadingTitle(original, expectedTitle).body;
    input = { kind: 'source', bookId: book.id, body };
  } else if (type === 'output') {
    const title = requiredArg(args, 'title', 'title');
    const topic = await resolveTopic(requiredArg(args, 'topic', 'topic'), world, deps);
    checkNewTitle(title, world);
    checkLinks(original, world.pages, title);
    expectedTitle = title;
    body = fixLeadingTitle(original, expectedTitle).body;
    input = { kind: 'output', title, topic: topic.title, body };
  } else {
    const title = requiredArg(args, 'title', 'title');
    const refs = asStringArray(args.books ?? args.book);
    if (refs.length === 0) {
      throw new McpToolError(
        `${PAGE_LABEL[type]}要挂在原文上：books 至少给一份资料（标题或 b_ 开头的短 ID）。`
        + '用 browse_topics 查一下这个说法出自哪份原文再传。',
      );
    }
    const existing = world.pages.find(page => page.type === type && page.title.toLowerCase() === title.toLowerCase());
    if (existing) {
      throw new McpToolError(
        `已经有${PAGE_LABEL[type]}「${existing.title}」了：用 action="edit" 或 "append" 往里补充；`
        + '要给它多挂一份原文用 action="set_meta" 传 books。不做隐式合并。',
      );
    }
    checkNewTitle(title, world);
    checkLinks(original, world.pages, title);
    expectedTitle = title;
    body = fixLeadingTitle(original, expectedTitle).body;
    // 近似标题不阻断，只提醒：真是同一个概念就该并成一页，不是就照写
    const similar = similarTitles(title, type, world.pages);
    if (similar.length > 0) {
      warnings.push(
        `库里已有名字相近的${PAGE_LABEL[type]}：${similar.join('、')}。`
        + '如果说的是同一件事，先跟用户确认要不要并到已有那一页去，别留两张。',
      );
    }
    input = { kind: type, title, bookIds: refs.map(ref => resolveBook(ref, world.books).id), body };
  }

  const created = await add(input);
  const fixed = fixLeadingTitle(original, created.title);
  if (created.title !== expectedTitle && fixed.body !== body) {
    // 落盘的名字与预期不同（撞名带了后缀、非法字符被清掉）：以最终的名字为准重写一次正文，页头原样
    const { head } = splitPage(await requireApp(deps.readWikiPage, 'create')(created.rel));
    await requireApp(deps.writeWikiPage, 'create')(created.rel, `${head}\n${fixed.body.trim()}\n`);
  }
  return receipt('create', { ...created, type }, deps, world, {
    warnings,
    note: `已新建${PAGE_LABEL[type]}「${created.title}」并写进正文，已提交。`
      + '页头是本地生成的，别在正文里重写一遍；后续补充用 edit 或 append。'
      + fixed.note,
  });
}

// ── edit / append / replace ─────────────────────────────────────────────────

/** 读一页的现状：页头、正文原样（不 trim，写回要拼得回去） */
async function loadPage(page: McpWikiPage, deps: McpToolDeps, action: string) {
  const read = requireApp(deps.readWikiPage, action);
  return splitPage(await read(page.rel));
}

async function edit(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const write = requireApp(deps.writeWikiPage, 'edit');
  const world = await loadWorld(deps, 'edit');
  const page = await resolvePage(args, world, deps);
  const { head, body } = await loadPage(page, deps, 'edit');

  const oldText = requiredArg(args, 'old_text', 'oldText');
  const newText = asString(args.new_text ?? args.newText);
  const count = countOccurrences(body, oldText);
  if (count !== 1) {
    throw new McpToolError(
      count === 0
        ? `old_text 在「${page.title}」里一次都没命中。多半是凭印象写的：先用 browse_topics(page="${page.title}") `
          + '把这一页读一遍，原样抄一段正文（含标点与换行）再试。'
        : `old_text 在「${page.title}」里命中了 ${count} 次，精确替换要求唯一命中。`
          + `先用 browse_topics(page="${page.title}") 读全文，把前后文一起抄进 old_text 让它唯一。`,
    );
  }

  const at = body.indexOf(oldText);
  const fixed = fixLeadingTitle(body.slice(0, at) + newText + body.slice(at + oldText.length), page.title);
  const next = fixed.body;
  checkNoFrontmatter(next);
  checkLinks(next, world.pages, page.title);
  checkBlockIds(body, next);

  await write(page.rel, head + next);
  return receipt('edit', { rel: page.rel, title: page.title, type: page.type as WritableType }, deps, world, {
    note: `已替换「${page.title}」里的那一段，已提交。改别处再调一次 edit，别整页重写。${fixed.note}`,
  });
}

async function append(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const write = requireApp(deps.writeWikiPage, 'append');
  const world = await loadWorld(deps, 'append');
  const page = await resolvePage(args, world, deps);
  const body = requiredArg(args, 'body', 'body');
  checkNoFrontmatter(body);
  checkLinks(body, world.pages, page.title);

  const current = await loadPage(page, deps, 'append');
  const kept = current.body.replace(/\s+$/, '');
  const fixed = fixLeadingTitle(kept === '' ? `\n${body.trim()}\n` : `${kept}\n\n${body.trim()}\n`, page.title);

  await write(page.rel, current.head + fixed.body);
  return receipt('append', { rel: page.rel, title: page.title, type: page.type as WritableType }, deps, world, {
    note: `已在「${page.title}」末尾追加一段，已提交。`
      + (fixed.note || '原有正文一个字没动。'),
  });
}

async function replace(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const write = requireApp(deps.writeWikiPage, 'replace');
  const world = await loadWorld(deps, 'replace');
  const page = await resolvePage(args, world, deps);
  const body = requiredArg(args, 'body', 'body');
  checkNoFrontmatter(body);
  checkLinks(body, world.pages, page.title);

  const current = await loadPage(page, deps, 'replace');
  const fixed = fixLeadingTitle(`\n${body.trim()}\n`, page.title);
  const next = fixed.body;
  // 整页重写也不许丢块 id：别的页面正拿它们引用这一页的段落
  checkBlockIds(current.body, next);

  await write(page.rel, current.head + next);
  return receipt('replace', { rel: page.rel, title: page.title, type: page.type as WritableType }, deps, world, {
    note: `已整页重写「${page.title}」，已提交。这一版覆盖了之前的全部正文，`
      + '如果用户没要求整体重写，下次改一句就用 edit。'
      + fixed.note,
  });
}

// ── set_meta ────────────────────────────────────────────────────────────────

async function setMeta(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const world = await loadWorld(deps, 'set_meta');
  const page = await resolvePage(args, world, deps);
  const type = page.type as WritableType;
  const topic = asString(args.topic).trim();
  // 传了 topic 时 relations.parent 不生效（下面以 topic 为准），不必再按单一归属拦一遍
  const relations = await resolveRelations(args.relations, world, deps, type === 'output' && !topic);
  const bookRefs = asStringArray(args.books);

  if (Object.keys(relations).length === 0 && bookRefs.length === 0 && !topic) {
    throw new McpToolError(
      'set_meta 至少要改一样：relations（关系数组）、books（挂在哪几份原文上）、'
      + 'topic（主题总结归属哪个主题）。只改正文用 edit / append / replace。',
    );
  }

  const changed: string[] = [];

  // 主题总结的归属就是页头的 relations.parent（单一归属，恰好一个），走定点改写那一条（只动 parent 那几行）
  const parents = topic
    ? [(await resolveTopic(topic, world, deps)).title]
    : (type === 'output' ? relations.parent : undefined);
  if (parents) {
    if (type !== 'output') {
      throw new McpToolError(
        `${PAGE_LABEL[type]}挂在原文上，归属跟着原文走：要把那份原文挪进别的主题，用 manage_topics 的 move。`,
      );
    }
    await requireApp(deps.setOutputParent, 'set_meta')(page.rel, parents);
    changed.push(`归属主题改成「${parents[0]}」`);
  }

  if (bookRefs.length > 0) {
    if (type !== 'concept' && type !== 'entity') {
      throw new McpToolError(
        type === 'source'
          ? '总结页挂在哪份原文上是建页时定的，不能改：一份原文一张总结页。'
          : '主题总结不挂原文（它挂在主题下）：要改它归属哪个主题，传 topic。',
      );
    }
    const bookIds = bookRefs.map(ref => resolveBook(ref, world.books).id);
    await requireApp(deps.writeWikiMeta, 'set_meta')(page.rel, { bookIds });
    changed.push(`挂在 ${bookIds.length} 份原文上`);
  }

  // parent 已经由上面那条路写过了，剩下的四组走整段页头改写
  const rest: Partial<McpWikiRelations> = { ...relations };
  if (type === 'output') delete rest.parent;
  if (Object.keys(rest).length > 0) {
    await requireApp(deps.writeWikiMeta, 'set_meta')(page.rel, { relations: rest });
    changed.push(`改了 ${Object.keys(rest).length} 组关系`);
  }

  return receipt('set_meta', { rel: page.rel, title: page.title, type }, deps, world, {
    note: `「${page.title}」的页头已更新（${changed.join('、')}），正文一个字没动，已提交。`,
  });
}

// ── delete ──────────────────────────────────────────────────────────────────

async function remove(args: Record<string, unknown>, deps: McpToolDeps): Promise<unknown> {
  const run = requireApp(deps.deleteWikiPage, 'delete');
  const world = await loadWorld(deps, 'delete');
  const page = await resolvePage(args, world, deps);
  const type = page.type as WritableType;

  const { affected } = await run(page.rel);
  return {
    action: 'delete',
    page: page.title,
    kind: PAGE_LABEL[type],
    path: page.rel,
    committed: true,
    affected_pages: affected,
    note: `已删除${PAGE_LABEL[type]}「${page.title}」。只删了这一张，没有级联；`
      + (affected.length > 0
        ? `${affected.length} 张页面里指向它的链接变成了悬空：${affected.join('、')}。`
          + '要清理就逐张 edit 把那些 [[链接]] 改掉。'
        : '没有别的页面链到它。')
      + '删错了可以让用户在 app 的 git 历史里找回。',
  };
}

// ── 入口 ────────────────────────────────────────────────────────────────────

export async function editPage(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const action = asString(args.action).trim().toLowerCase();
  switch (action) {
    case 'create': return create(args, deps);
    case 'edit': return edit(args, deps);
    case 'append': return append(args, deps);
    case 'replace': return replace(args, deps);
    case 'set_meta': return setMeta(args, deps);
    case 'delete': return remove(args, deps);
    default:
      throw new McpToolError(
        action
          ? `action「${action}」认不出来，可用的是：${ACTIONS.join(' / ')}。`
          : `缺少 action 参数，可用的是：${ACTIONS.join(' / ')}。改一句正文就用 edit。`,
      );
  }
}

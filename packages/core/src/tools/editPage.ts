/**
 * tools/editPage.ts — edit_page 的工具语义层：页面的**正文与页头**。
 *
 * 三个动作显式传 action（工具面 V3 批 4）：create（建页）、edit（改已有页面）、delete（删这一张）。
 * edit 用参数分四种用法，每次只用一种：精确替换（old_text + new_text，默认）、页尾追加（position="end"）、
 * 整页重写（rewrite=true）、改已有模块（module）。目标页面的参数叫 title（同 browse_topics），模块标题叫 module_title。
 * 改名前的老动作（append / replace / edit_module）与老参数（page）照收、在回执里说一句；set_meta 已下架
 * （页头只剩所属主题，换主题走 manage_topics 的 move，页面关系写正文链接）。
 * 主题这个容器归 manage_topics，读页面归 browse_topics。
 *
 * 能写三种：总结 / 概念页 / 实体页（内容总结退役后「总结页」并入总结，遗留的 sources/ 页照样能改）。**摘录只读**（阅读器生成、每段带块 id 与位置角标，
 * 改坏了跨页引用就断），**主题文件没有正文**（状态与改名走 manage_topics）。
 * 第五种是**速递**（工具面 V3 起由原 write_feed_digest 并入）：只支持 create，整篇交给 writeFeedDigest
 * 校验落盘（digests/ 是不进索引的独立分区）；对速递调别的动作一律拒绝。速递这一档两个宿主都能跑
 * （无头侧直写文件，见 packages/mcp 的 dispatch），其余动作只在 app 侧跑。
 *
 * **校验全在这里**（纯函数、可单测），拒绝就不落盘：正文里不许有 `---` 页头块、`[[链接]]` 必须
 * 指向存在的页、行尾块 id 一个都不能少、精确替换必须唯一命中、标题全库唯一。app 那侧只负责落盘
 * （复用既有的建页与写盘链路），两边的分工同 manage_topics。
 * 自定义模块读出来是一行占位（见 moduleFold）：edit / replace 在折叠后的正文上改，写盘前按占位还原原段，
 * 删掉占位 = 删掉模块（只有 edit 能删，replace 丢了占位就拒绝）；新写的模块代码块要结构完好、过了编译检查
 * （moduleCheck）才落盘。
 * 页面名在页头当大标题显示，正文可以用一到三级标题；只有开头那行 `# ` 与页面名同名时落盘前删掉，
 * 并在回执的 note 里说一句（见 fixLeadingTitle）。
 *
 * 这一件**只在 app 侧跑**（无头侧由 appBridge 整件转发），所以 `?:` 依赖缺席就是接线出错，
 * 如实报出来，不按「app 没开」降级。
 */

import { normalizeLeadingTitle } from '../wikiMarkup.js';
import { countModuleFenceOpens, findModuleFences, parseIndentedModuleFence, serializeModuleFence, type ModuleFenceAttrs } from '../wikiModuleFence.js';
import {
  MODULE_ATTR_KEYS,
  MODULE_SOURCE_LIMIT,
  MODULE_STATE_LIMIT,
  MODULE_TEXTS_LIMIT,
  MODULE_TITLE_MAX,
  MODULE_WIDTH_MAX,
  MODULE_WIDTH_MIN,
  moduleAttrIssue,
  unknownModuleAttrKeys,
  type ModuleAttrField,
} from '../wikiModuleSpec.js';
import { asString, asStringArray, readActionArg, requiredArg, type ReadAction } from './args.js';
import { bookLinkIds, bookShortId } from './browseTopics.js';
import { matchByName } from './fuzzy.js';
import { pick } from './lang.js';
import { checkModuleSource, formatModuleIssues } from './moduleCheck.js';
import { checkModuleStyle, type ModuleStyleKind } from './moduleStyle.js';
import { collapseModules, expandModules, moduleId, moduleListText, placeholderIds, type FoldedModule } from './moduleFold.js';
import { pickNamed, stripCode, unmatchedText, wikiLinks, wikiPageFacts, type PickSpec } from './pickNamed.js';
import { writeFeedDigest } from './writeFeedDigest.js';
import {
  McpToolError,
  type McpBook,
  type McpToolDeps,
  type McpUiLanguage,
  type McpWikiPage,
  type McpWikiPageType,
} from './types.js';

export { wikiLinks };

/** 三个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  { action: 'create', usage: { zh: '新建页面，必传 kind 和 body', en: 'create a page; kind and body required' } },
  {
    action: 'edit',
    usage: {
      zh: '改已有页面，必传 title；old_text + new_text / position="end" / rewrite=true / module 四选一',
      en: 'change a page; title required; one of old_text + new_text / position="end" / rewrite=true / module',
    },
  },
  {
    action: 'delete',
    usage: { zh: '删页，必传 title（或 titles 一次删几篇）', en: 'delete pages; title required (or titles for several at once)' },
  },
];

/** 改名前的老动作 → 现在的 edit 用法（中转缓存着旧工具清单，老对话还会这么调） */
const LEGACY_ACTIONS: Record<string, 'append' | 'replace' | 'edit_module'> = {
  append: 'append',
  replace: 'replace',
  edit_module: 'edit_module',
};

/** 能写的四种页面类型 */
type WritableType = 'output' | 'source' | 'concept' | 'entity';

/**
 * kind 入参 → 页面类型：对外说法与磁盘上的类型 id 都收（模型两种都可能抄）；
 * 英文说法也收（英文界面下回执里的 kind 是英文，模型会照抄回来），英文键一律小写。
 */
const KIND_TYPES: Record<string, WritableType> = {
  '总结': 'output',
  // 改名前的老说法照认
  '主题总结': 'output',
  '主题页': 'output',
  '文档': 'output',
  // 内容总结（sources/）已退役：create 时并入总结（见 create），改已有页时与总结同一类
  '总结页': 'source',
  '概念': 'concept',
  '实体': 'entity',
  // 改名前的叫法照认
  '概念页': 'concept',
  '实体页': 'entity',
  output: 'output',
  source: 'source',
  concept: 'concept',
  entity: 'entity',
  summary: 'output',
  'topic summary': 'output',
  doc: 'output',
  'summary page': 'source',
  'source summary page': 'source',
  'concept page': 'concept',
  'entity page': 'entity',
};

/** 总结的两种磁盘类型：output 与遗留的 source，对外都叫「总结」 */
const isSummaryType = (type: McpWikiPageType) => type === 'output' || type === 'source';

/** 页面类型 → 对外说法（同 browse_topics 那张表，全工具按它说话） */
const PAGE_LABEL: Record<McpUiLanguage, Record<McpWikiPageType, string>> = {
  zh: {
    question: '主题',
    source: '总结',
    excerpt: '摘录',
    concept: '概念',
    entity: '实体',
    output: '总结',
  },
  en: {
    question: 'Topic',
    source: 'Summary',
    excerpt: 'Excerpt',
    concept: 'Concept',
    entity: 'Entity',
    output: 'Summary',
  },
};

/** 能建的三种，报错里列出来给模型挑 */
const writableLabels = (lang: McpUiLanguage) =>
  (['output', 'concept', 'entity'] as const).map(type => PAGE_LABEL[lang][type]);

/** 标题就是文件名，非法字符照 app 的 createKnowledge / createTopic 拒 */
const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;
const TITLE_RULE_MESSAGE = {
  zh: '标题不能包含 / \\ : * ? " < > | ，也不能以 . 开头',
  en: 'a title cannot contain / \\ : * ? " < > | or start with .',
};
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
function requireApp<T>(capability: T | undefined, action: string, lang: McpUiLanguage): T {
  if (!capability) {
    throw new McpToolError(pick(lang, {
      zh: `edit_page 的 ${action} 要由 Reading app 执行（wiki 页面在磁盘上，落盘、索引与 git 提交都在 app 内）。`
        + '请让用户打开 Reading app 后重试。',
      en: `edit_page ${action} has to run in the Reading app (wiki pages live on disk; writing, indexing and git commits all happen in the app). `
        + 'Ask the user to open the Reading app and try again.',
    }));
  }
  return capability;
}

// ── 页面与正文的零件 ────────────────────────────────────────────────────────

interface PageWorld {
  books: McpBook[];
  pages: McpWikiPage[];
}

async function loadWorld(deps: McpToolDeps, action: string, lang: McpUiLanguage): Promise<PageWorld> {
  const listPages = requireApp(deps.listWikiPages, action, lang);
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
 * 正文开头与页面名同名的一级标题删掉（同 app 打开页面时的口径，见 wikiMarkup.normalizeLeadingTitle），
 * 动了就给回执补一句说明，没动 note 是空串。
 */
export function fixLeadingTitle(
  body: string,
  title: string,
  lang: McpUiLanguage = 'zh',
): { body: string; note: string } {
  const { body: next, change } = normalizeLeadingTitle(body, title);
  if (change === 'removed') {
    return { body: next, note: pick(lang, {
      zh: '正文开头的一级标题已去掉：它和页面名重复，页面名已经在页头显示。',
      en: 'Removed the level-1 heading at the top of the body: it repeated the page name, which is already shown as the page title. ',
    }) };
  }
  return { body, note: '' };
}

// ── 硬校验 ──────────────────────────────────────────────────────────────────

/** 正文里不许出现页头块：页头字段一律走参数，由本地序列化 */
function checkNoFrontmatter(body: string, lang: McpUiLanguage): void {
  if (!hasFrontmatterBlock(body)) return;
  throw new McpToolError(pick(lang, {
    zh: '正文里不能写 `---` 页头块：页头只记所属主题，由工具生成。'
      + '把那几行删掉，正文从第一段开始写；换主题用 manage_topics 的 move。',
    en: 'The body cannot contain a `---` frontmatter block: the frontmatter only records the Topic and is generated by the tool. '
      + 'Delete those lines and start the body at the first paragraph; to change the Topic use manage_topics move.',
  }));
}

/** `[[链接]]` 必须指向存在的页，不存在就拒绝并给最接近的候选 */
function checkLinks(body: string, pages: readonly McpWikiPage[], lang: McpUiLanguage, selfTitle?: string): void {
  const titles = new Set(pages.map(page => page.title.toLowerCase()));
  if (selfTitle) titles.add(selfTitle.toLowerCase());
  for (const target of wikiLinks(body)) {
    if (titles.has(target.toLowerCase())) continue;
    const match = matchByName(target, pages, page => page.title);
    // 唯一命中在这里也只是候选：链接写错一个字就落到它，不能替用户改链接
    const candidates = match.hit ? [match.hit, ...match.candidates] : match.candidates;
    if (lang === 'en') {
      const hint = candidates.length > 0
        ? `similar titles: ${candidates.map(page => page.title).join(', ')}`
        : 'and nothing with a similar name in the library';
      throw new McpToolError(
        `The body links to a page that does not exist, "${target}"; ${hint}. `
        + 'Change the link to an existing page title, or create that page first and then add the link; if unsure, search with browse_topics.',
      );
    }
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
function checkBlockIds(before: string, after: string, lang: McpUiLanguage): void {
  const kept = new Set(blockIdsOf(after));
  const lost = blockIdsOf(before).filter(id => !kept.has(id));
  if (lost.length === 0) return;
  throw new McpToolError(pick(lang, {
    zh: `改完之后少了 ${lost.length} 个行尾块 id：${lost.map(id => `^${id}`).join('、')}。`
      + '这些 id 是别的页面引用这一段的凭据，删掉跨页引用就断了。把它们原样接在对应段落的末尾再试一次。',
    en: `The edit drops ${lost.length} end-of-line block id(s): ${lost.map(id => `^${id}`).join(', ')}. `
      + 'Other pages cite these paragraphs through those ids; removing them breaks the references. Put them back unchanged at the end of the matching paragraphs and try again.',
  }));
}

/** 新建模块的格式提示：报错时附上，照着改就能过 */
const MODULE_FORMAT_HINT = {
  zh: '模块代码块的写法：开围栏一行是 ```reading-module + 一个空格 + 单行 JSON 对象（version / title / format / layout / width，'
    + '里面不能有反引号），下面是源码原样，最后一行是不短于开围栏的反引号。完整写法与范例见「交互模块写作规范」skill。',
  en: 'A module code block: the opening line is ```reading-module + one space + a single-line JSON object (version / title / format / layout / width, '
    + 'no backticks inside), then the source code as-is, and a closing line of at least as many backticks as the opening fence. '
    + 'See the "interactive-modules" skill for the full rules and examples.',
};

/** 模块在报错里的叫法：「标题」，没标题就不带 */
function moduleTitleLabel(title: unknown, lang: McpUiLanguage): string {
  if (typeof title !== 'string' || !title) return '';
  return pick(lang, { zh: `「${title}」`, en: `"${title}"` });
}

/** 一个模块的当前源码过编译检查，不过就拒绝写入 */
async function checkModuleCode(format: unknown, source: unknown, label: string, lang: McpUiLanguage): Promise<void> {
  const fmt = format === 'react' ? 'react' : 'html';
  const issues = await checkModuleSource(fmt, typeof source === 'string' ? source : '');
  if (issues.length > 0) throw new McpToolError(formatModuleIssues(label, issues, lang));
}

/** 属性不合法时说清是哪个字段、该怎么填 */
const ATTR_RULES: Record<ModuleAttrField, { zh: string; en: string }> = {
  version: { zh: 'version 只能是 1', en: 'version must be 1' },
  format: { zh: 'format 只能是 react 或 html', en: 'format must be react or html' },
  code: { zh: `源码（code）要是字符串，最多 ${MODULE_SOURCE_LIMIT / 1024}KB`, en: `the source (code) must be a string of at most ${MODULE_SOURCE_LIMIT / 1024}KB` },
  html: { zh: `HTML 源码要是字符串，最多 ${MODULE_SOURCE_LIMIT / 1024}KB`, en: `the HTML source must be a string of at most ${MODULE_SOURCE_LIMIT / 1024}KB` },
  title: { zh: `title 要是文字，最多 ${MODULE_TITLE_MAX} 个字`, en: `title must be text of at most ${MODULE_TITLE_MAX} characters` },
  state: { zh: `state 要是 JSON 对象（不能有函数、undefined、非有限数字），序列化后最多 ${MODULE_STATE_LIMIT / 1024}KB；通常不用写`, en: `state must be a JSON object (no functions, undefined or non-finite numbers) of at most ${MODULE_STATE_LIMIT / 1024}KB; usually leave it out` },
  texts: { zh: `texts 要是值全为字符串的 JSON 对象，最多 ${MODULE_TEXTS_LIMIT / 1024}KB；通常不用写`, en: `texts must be a JSON object of strings, at most ${MODULE_TEXTS_LIMIT / 1024}KB; usually leave it out` },
  layout: { zh: 'layout 只能是 block / left / right', en: 'layout must be block / left / right' },
  width: { zh: `width 是宽度百分比，要是 ${MODULE_WIDTH_MIN}–${MODULE_WIDTH_MAX} 之间的数字`, en: `width is a percentage and must be a number from ${MODULE_WIDTH_MIN} to ${MODULE_WIDTH_MAX}` },
  component: { zh: 'component 是组件库来源，形如 {"id":"timeline","version":1}（id 只能用字母数字、_ 和 -，version 是正整数），通常不用写', en: 'component is the component-library source, like {"id":"timeline","version":1} (id uses only letters, digits, _ and -; version is a positive integer); usually leave it out' },
};

/** 模块属性的取值校验（规则在 wikiModuleSpec，与 app 同一套）：多出的键、不合法的字段都拒绝 */
function checkModuleAttrs(attrs: Record<string, unknown>, label: string, lang: McpUiLanguage): void {
  const unknown = unknownModuleAttrKeys(attrs);
  if (unknown.length > 0) {
    throw new McpToolError(pick(lang, {
      zh: `模块${label}的信息串里有认不得的字段：${unknown.join('、')}。只能用 ${MODULE_ATTR_KEYS.join(' / ')}，`
        + '当前格式的源码写在代码块里、不进 JSON。',
      en: `The info string of module${label ? ` ${label}` : ''} has unknown fields: ${unknown.join(', ')}. Only ${MODULE_ATTR_KEYS.join(' / ')} are allowed, `
        + 'and the source for the current format goes in the code block, not the JSON.',
    }));
  }
  const field = moduleAttrIssue(attrs);
  if (!field) return;
  throw new McpToolError(pick(lang, {
    zh: `模块${label}的 ${field} 不合法：${ATTR_RULES[field].zh}。没有写入。`,
    en: `Module${label ? ` ${label}` : ''} has an invalid ${field}: ${ATTR_RULES[field].en}. Nothing was written.`,
  }));
}

/**
 * 这次新写进去的模块代码块必须结构完好：JSON 解析得了、闭围栏对得上。坏块写进去 app 里只能原样保管，
 * 用户看到的是一坨代码，所以直接拒。结构对了再查属性取值（同 app 的 validateModuleAttrs）、
 * 过编译检查（语法、import 白名单、导出组件）。
 * 只查模型写的那段文字，页面里已有的模块（含占位还原的）不查。
 */
/** React 模块没用 EditableText：页面上「改文字」改不了任何字。不阻断，回执里提醒模型补上 */
function editableTextWarning(attrs: ModuleFenceAttrs, label: string, lang: McpUiLanguage): string | null {
  if (attrs.format !== 'react' || /\bEditableText\b/.test(String(attrs.code ?? ''))) return null;
  return pick(lang, {
    zh: `模块${label}没有用 EditableText，用户在页面上点「改文字」改不了任何字。除非用户明确说不需要，`
      + '请用 edit（传 module）把给读者看的文字（标题、正文、日期、标签、展开后的说明等）都包上 EditableText，'
      + '写法见「交互模块写作规范」skill。',
    en: `Module${label ? ` ${label}` : ''} doesn't use EditableText, so the user can't edit any of its text on the page. Unless the user explicitly doesn't want that, `
      + 'use edit (with module) to wrap the reader-facing text (titles, body, dates, labels, expandable details, etc.) in EditableText; '
      + 'see the "interactive-modules" skill.',
  });
}

/** 样式自查各类问题的说法：问题 → 应该怎么写 */
const STYLE_ADVICE: Record<ModuleStyleKind, { zh: [string, string]; en: [string, string] }> = {
  'palette-color': {
    zh: ['用了色板类名', '改用语义色：text-foreground、text-muted-foreground、bg-muted、border、bg-primary；状态用 text-success / text-warning / text-danger（浅底 bg-success/10）；图表颜色写在 ChartConfig 里用 var(--chart-1)…var(--chart-5)'],
    en: ['uses palette color classes', 'switch to semantic colors: text-foreground, text-muted-foreground, bg-muted, border, bg-primary; for status use text-success / text-warning / text-danger (tinted background bg-success/10); put chart colors in ChartConfig as var(--chart-1)…var(--chart-5)'],
  },
  'raw-color': {
    zh: ['写死了色值', '改用语义色：text-foreground、text-muted-foreground、bg-muted、border、bg-primary；状态用 text-success / text-warning / text-danger（浅底 bg-success/10）；图表颜色写在 ChartConfig 里用 var(--chart-1)…var(--chart-5)'],
    en: ['hard-codes color values', 'switch to semantic colors: text-foreground, text-muted-foreground, bg-muted, border, bg-primary; for status use text-success / text-warning / text-danger (tinted background bg-success/10); put chart colors in ChartConfig as var(--chart-1)…var(--chart-5)'],
  },
  'dark-variant': {
    zh: ['用了 dark: 前缀', '去掉，语义色会跟主题走'],
    en: ['uses the dark: prefix', 'remove it; semantic colors follow the theme'],
  },
  'space-utility': {
    zh: ['用了 space-x / space-y', '改用 flex / grid 配 gap-*'],
    en: ['uses space-x / space-y', 'use flex / grid with gap-* instead'],
  },
  'font-weight': {
    zh: ['用了规范外的字重', '只用 font-normal、font-semibold'],
    en: ['uses font weights outside the spec', 'only use font-normal and font-semibold'],
  },
  'font-size': {
    zh: ['用了规范外的字号', '标题 text-sm、正文 text-[13px]、界面文字 text-xs、辅助 text-[11px]，最大 text-base'],
    en: ['uses font sizes outside the spec', 'titles text-sm, body text-[13px], UI text text-xs, secondary text-[11px], at most text-base'],
  },
};

/** React 模块的样式明显违反写作规范（色板色、写死色值、dark:、space-x/y、字重字号）：不阻断，回执里逐类提醒 */
function styleWarning(attrs: ModuleFenceAttrs, label: string, lang: McpUiLanguage): string | null {
  if (attrs.format !== 'react') return null;
  const issues = checkModuleStyle(String(attrs.code ?? ''));
  if (issues.length === 0) return null;
  return pick(lang, {
    zh: `模块${label}的样式不合写作规范：`
      + issues.map(({ kind, samples }) => {
        const [problem, fix] = STYLE_ADVICE[kind].zh;
        return `${problem}（${samples.join('、')}）→ ${fix}。`;
      }).join('')
      + '请用 edit（传 module）改掉，规则见「交互模块写作规范」skill 第三部分「风格」。',
    en: `Module${label ? ` ${label}` : ''} has styles that break the writing spec: `
      + issues.map(({ kind, samples }) => {
        const [problem, fix] = STYLE_ADVICE[kind].en;
        return `${problem} (${samples.join(', ')}) → ${fix}. `;
      }).join('')
      + 'Use edit (with module) to fix them; see the "Style" section of the "interactive-modules" skill.',
  });
}

/** 新写的模块逐个校验（不过就抛错拒写）；返回不阻断的提醒 */
async function checkNewModules(text: string, lang: McpUiLanguage): Promise<string[]> {
  const fences = findModuleFences(text);
  const parsed = fences.map(fence => ({ fence, attrs: parseIndentedModuleFence(fence.raw)?.attrs }));
  const bad = parsed.find(item => !item.attrs)?.fence;
  // 开围栏比认得出的整块多：没闭合，或写在了引用块里（引用块里的模块读写都不折叠，别往那儿新写）
  const opens = countModuleFenceOpens(text);
  if (bad || opens > fences.length) {
    throw new McpToolError(pick(lang, {
      zh: (bad
        ? `新写的模块代码块格式不对：「${bad.raw.split('\n')[0].trim().slice(0, 120)}」。`
        : '新写的模块代码块没有闭合，或者写在了引用块里（模块只能放在正文或列表项里）。')
        + MODULE_FORMAT_HINT.zh,
      en: (bad
        ? `A new module code block is malformed: "${bad.raw.split('\n')[0].trim().slice(0, 120)}". `
        : 'A new module code block is not closed, or is inside a quote (modules can only sit in the body or in list items). ')
        + MODULE_FORMAT_HINT.en,
    }));
  }
  for (const { attrs } of parsed) {
    const label = moduleTitleLabel(attrs!.title, lang);
    checkModuleAttrs(attrs!, label, lang);
    const format = attrs!.format === 'react' ? 'react' : 'html';
    await checkModuleCode(format, format === 'react' ? attrs!.code : attrs!.html, label, lang);
  }
  return parsed.flatMap(({ attrs }) => {
    const label = moduleTitleLabel(attrs!.title, lang);
    return [editableTextWarning(attrs!, label, lang), styleWarning(attrs!, label, lang)].filter((w): w is string => w !== null);
  });
}

/** append / create 里不许有占位：占位只指向这一页现有的模块 */
function rejectPlaceholders(text: string, action: string, lang: McpUiLanguage): void {
  const ids = placeholderIds(text);
  if (ids.length === 0) return;
  throw new McpToolError(pick(lang, {
    zh: `${action} 的正文里不能有模块占位（${ids.join('、')}）：占位只代表这一页已有的模块，只能在 edit / replace 里原样保留。`
      + '要新建模块就写完整的 reading-module 代码块。',
    en: `The body of ${action} cannot contain module placeholders (${ids.join(', ')}): a placeholder stands only for a module already on this page and can only be kept as-is in edit / replace. `
      + 'To add a new module, write a complete reading-module code block.',
  }));
}

/** 模块的说法：「标题」，没标题用 id */
function moduleLabel(id: string, module: FoldedModule, lang: McpUiLanguage): string {
  if (!module.title) return id;
  return pick(lang, { zh: `「${module.title}」`, en: `"${module.title}"` });
}

/**
 * 兜底：写完后模块开围栏不能比原来少（除了这次用 edit 明确删掉的）。引用块里的模块不折叠，
 * 整段重写或替换时可能被连带丢掉，这里数一遍拦住。
 */
function checkModulesKept(before: string, after: string, removed: number, lang: McpUiLanguage): void {
  const lost = countModuleFenceOpens(before) - removed - countModuleFenceOpens(after);
  if (lost <= 0) return;
  throw new McpToolError(pick(lang, {
    zh: `改完之后少了 ${lost} 个自定义模块（多半在引用块里，读出来是原样代码）。模块不能这样被连带删掉：`
      + '把那段模块代码原样留着再试；确实要删，先跟用户确认，再用 edit 精确删掉那一段。',
    en: `The change drops ${lost} custom module(s) (most likely inside a quote, where they are read as raw code). Modules cannot be removed as a side effect: `
      + 'keep that module code as it is and try again; if it really should go, confirm with the user and then remove exactly that block with edit.',
  }));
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
function checkNewTitle(title: string, world: PageWorld, lang: McpUiLanguage): void {
  if (!title || ILLEGAL_TITLE_CHARS.test(title) || title.startsWith('.')) {
    throw new McpToolError(pick(lang, {
      zh: `标题「${title}」不合法：${TITLE_RULE_MESSAGE.zh}。换一个再试。`,
      en: `Invalid title "${title}": ${TITLE_RULE_MESSAGE.en}. Pick another one.`,
    }));
  }
  if ([...title].length > TITLE_MAX) {
    throw new McpToolError(pick(lang, {
      zh: `标题最多 ${TITLE_MAX} 个字，「${title}」太长了，换一个短的。`,
      en: `Titles are at most ${TITLE_MAX} characters; "${title}" is too long. Use a shorter one.`,
    }));
  }
  if (title.toLowerCase() === RESERVED_TITLE) {
    throw new McpToolError(pick(lang, {
      zh: '「CLAUDE」这个名字留给 wiki 根的规范文件了，换一个。',
      en: 'The name "CLAUDE" is reserved for the rules file at the wiki root. Pick another one.',
    }));
  }
  const taken = world.pages.find(page => page.title.toLowerCase() === title.toLowerCase());
  if (taken) {
    throw new McpToolError(pick(lang, {
      zh: `已经有一张叫「${taken.title}」的${PAGE_LABEL.zh[taken.type]}了，页面标题全库唯一。`
        + '换个名字，或者用 action="edit" 往已有的那一页里补充。',
      en: `There is already a ${PAGE_LABEL.en[taken.type]} page named "${taken.title}"; page titles are unique across the wiki. `
        + 'Use another name, or add to the existing page with action="edit".',
    }));
  }
}

// ── warnings（不阻断的自查）─────────────────────────────────────────────────

/**
 * 写完回给模型的自查提示：提到了已有的概念 / 实体页却没加 `[[ ]]`、
 * 总结没链到任何概念 / 实体页。都不阻断，照着补一次 edit 就行。
 */
function bodyWarnings(
  type: WritableType,
  body: string,
  world: PageWorld,
  selfTitle: string,
  lang: McpUiLanguage,
): string[] {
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
    warnings.push(pick(lang, {
      zh: `正文提到了已有的页面却没加链接：${missed.map(page => page.title).join('、')}。`
        + '想把它们连起来就再调一次 edit，把那几处写成 [[标题]]。',
      en: `The body mentions existing pages without linking them: ${missed.map(page => page.title).join(', ')}. `
        + 'To connect them, call edit again and write those mentions as [[Title]].',
    }));
  }

  if (type === 'source' && !knowledge.some(page => linked.has(page.title.toLowerCase()))) {
    warnings.push(pick(lang, {
      zh: '这篇总结没有链到任何概念页 / 实体页。这份原文里值得单独成页的概念、人物、产品，'
        + '可以建成概念页 / 实体页再从这里 [[链接]] 过去。',
      en: 'This summary does not link to any concept or entity page. Concepts, people or products in this source '
        + 'that deserve their own page can be created as concept / entity pages and [[linked]] from here.',
    }));
  }
  return warnings;
}

// ── 解析入参 ────────────────────────────────────────────────────────────────

/** kind 入参 → 能写的四种之一；摘录与主题各有各的拒绝话术 */
/** 摘录只读的那句话（create 的 kind 与改已有页面两处共用后半句） */
const EXCERPT_READONLY = {
  zh: '每段带块 id 与位置角标，工具改了跨页引用就断。如实告诉用户摘录只能在 app 的阅读器里改。',
  en: 'every paragraph carries a block id and a position citation, so editing it with a tool breaks cross-page references. '
    + 'Tell the user plainly that excerpts can only be edited in the app\'s reader.',
};

function writableKind(raw: string, lang: McpUiLanguage): WritableType {
  const text = raw.trim();
  const type = KIND_TYPES[text] ?? KIND_TYPES[text.toLowerCase()];
  if (type) return type;
  if (/摘录|excerpt/i.test(text)) {
    throw new McpToolError(pick(lang, {
      zh: `摘录页只读：它是用户在阅读器里摘的，${EXCERPT_READONLY.zh}`,
      en: `Excerpts are read-only: the user made them in the reader; ${EXCERPT_READONLY.en}`,
    }));
  }
  if (/主题|question|topic/i.test(text)) {
    throw new McpToolError(pick(lang, {
      zh: '主题没有正文（它只是个容器），建主题用 manage_topics 的 create。'
        + '要在某个主题下写一篇页面，kind 传「总结」并带上 topic 与 title。',
      en: 'A topic has no body (it is only a container); create topics with manage_topics create. '
        + 'To write a page under a topic, pass kind="总结" together with topic and title.',
    }));
  }
  throw new McpToolError(pick(lang, {
    zh: `kind「${raw}」认不出来，可写的是：${writableLabels('zh').join(' / ')} / 速递。`,
    en: `Unrecognized kind "${raw}". Writable kinds: ${writableLabels('en').join(' / ')} / "速递" (briefing).`,
  }));
}

/** kind 是不是速递：对外传中文值「速递」，英文说法与旧工具名里的 digest 也认 */
export function isDigestKind(raw: unknown): boolean {
  return /速递|digest|briefing/i.test(asString(raw));
}

/** 速递只支持整篇 create：别的动作、或者 page 指着 digests/ 下的文件，一律这句 */
function digestCreateOnly(lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: '速递整篇生成、整篇校验，改好后再 create 一次（action="create"、kind="速递"、body 传整篇）；'
      + '用户改过的那天不覆盖。',
    en: 'A briefing is generated and checked as a whole: fix it and create it again (action="create", kind="速递", '
      + 'body = the whole briefing); a day the user has edited is never overwritten.',
  }));
}

/**
 * 页面定位的共用规则（pickNamed，同 browse_topics read / map）：先认路径，再按标题模糊匹配；
 * 重名时类型不同让模型传 kind，同类型列所属与关联、带路径让它原样填回 param。
 */
function pageSpec(
  world: PageWorld,
  deps: McpToolDeps,
  param: string,
  lang: McpUiLanguage,
  noun = pick(lang, { zh: '页面', en: 'page' }),
  kind?: PickSpec<McpWikiPage>['kind'],
): PickSpec<McpWikiPage> {
  const read = deps.readWikiPage;
  return {
    noun,
    param,
    kind,
    lang,
    title: page => page.title,
    typeLabel: page => PAGE_LABEL[lang][page.type],
    handle: page => page.rel,
    handleName: () => pick(lang, { zh: '路径', en: 'path' }),
    facts: page => wikiPageFacts(
      page, world.pages, world.books,
      read ? async target => collapseModules(splitPage(await read(target.rel)).body).text : undefined,
      lang,
    ),
  };
}

/**
 * 非 create 动作里的 kind：在同名页面里限定目标类型（create 时它是新页类型，见 writableKind）。
 * 只认能写的四种——摘录与主题本来就改不了，限定到它们没有意义。
 */
function targetKind(raw: string, lang: McpUiLanguage): PickSpec<McpWikiPage>['kind'] {
  const text = raw.trim();
  if (!text) return undefined;
  const type = KIND_TYPES[text] ?? KIND_TYPES[text.toLowerCase()];
  if (!type) {
    throw new McpToolError(pick(lang, {
      zh: `kind「${raw}」认不出来。改已有页面时 kind 用来在同名页面里限定类型，可选：${writableLabels('zh').join(' / ')}。`,
      en: `Unrecognized kind "${raw}". When editing an existing page, kind narrows same-named pages by type; options: ${writableLabels('en').join(' / ')}.`,
    }));
  }
  return {
    value: PAGE_LABEL[lang][type],
    matches: page => page.type === type || (isSummaryType(type) && isSummaryType(page.type)),
  };
}

/** title 入参 → 那一页；不命中给候选不乱选，摘录与主题各自拒绝 */
async function resolvePage(
  args: Record<string, unknown>,
  world: PageWorld,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<McpWikiPage> {
  const name = requiredArg(args, 'title', 'title', lang);
  const page = await pickNamed(
    name, world.pages, pageSpec(world, deps, 'title', lang, undefined, targetKind(asString(args.kind), lang)),
  );
  if (page.type === 'question') {
    throw new McpToolError(pick(lang, {
      zh: `「${page.title}」是一个主题，主题文件没有正文（它只是个容器）：状态和改名走 manage_topics。`
        + `要在这个主题下写一篇，用 action="create"、kind="总结"、topic="${page.title}"。`,
      en: `"${page.title}" is a topic; topic files have no body (a topic is only a container): status and renaming go through manage_topics. `
        + `To write a page under this topic, use action="create", kind="总结", topic="${page.title}".`,
    }));
  }
  if (page.type === 'excerpt') {
    throw new McpToolError(pick(lang, {
      zh: `「${page.title}」是摘录页，只读：它是用户在阅读器里摘的，${EXCERPT_READONLY.zh}`,
      en: `"${page.title}" is an excerpt and read-only: the user made it in the reader; ${EXCERPT_READONLY.en}`,
    }));
  }
  return page;
}

/** book 入参 → 那份资料：`b_` 开头按短 ID 前缀，其余按标题模糊匹配（同 manage_topics 的口径） */
function resolveBook(ref: string, books: readonly McpBook[], lang: McpUiLanguage): McpBook {
  if (/^b_/i.test(ref)) {
    const needle = ref.slice(2).toLowerCase();
    const matched = books.filter(book => book.id.toLowerCase().startsWith(needle));
    if (matched.length === 1) return matched[0];
    if (matched.length > 1) {
      throw new McpToolError(pick(lang, {
        zh: `短 ID「${ref}」匹配到多份资料：${matched.map(book => `${bookShortId(book.id)}（${book.title}）`).join('、')}。`
          + '照清单里的完整短 ID 再传一次。',
        en: `Short ID "${ref}" matches several sources: ${matched.map(book => `${bookShortId(book.id)} (${book.title})`).join(', ')}. `
          + 'Pass the full short ID from the list again.',
      }));
    }
    throw new McpToolError(pick(lang, {
      zh: `没有短 ID 为「${ref}」的资料。用 browse_topics 重新列一次，照清单里的 book_id 再传。`,
      en: `No source with short ID "${ref}". List again with browse_topics and pass the book_id from that list.`,
    }));
  }
  const match = matchByName(ref, books, book => book.title);
  if (match.hit) return match.hit;
  throw new McpToolError(unmatchedText(lang, pick(lang, { zh: '资料', en: 'source' }), ref, match, book => book.title));
}

/** 正文里引原文的两种写法：书链接 `[[book:<id>…]]` 与引用块出处 `src=book:<id>`；id 截到 `?` `|` `#` `]` `}` 或空白为止 */
const BOOK_REF = /(\[\[\s*book:|\bsrc=book:)([^\s?|#\]}]+)/gi;

/**
 * 正文里的原文引用 → 完整书籍 ID。模型手上只有短 ID（`b_xxxxxx`，browse_topics 给的），app 只认完整 ID：
 * 写盘前把短 ID 展开（规则同 book 入参，多份命中 / 没命中照样报错、什么都不落盘）；已是完整 ID 的原样留着；
 * 既不是短 ID 也不是哪份资料的完整 ID 的直接拒——落下去就是一条连不上书的死链接；
 * 只有页面现有正文里本来就有的（书后来删了，模型原样抄回）放过，不因改别处被拦。
 */
function expandBookRefs(text: string, books: readonly McpBook[], lang: McpUiLanguage, current = ''): string {
  const ids = new Set(books.map(book => book.id));
  for (const match of current.matchAll(BOOK_REF)) ids.add(match[2]);
  return text.replace(BOOK_REF, (whole, prefix: string, ref: string) => {
    if (ids.has(ref)) return whole;
    if (/^b_/i.test(ref)) return prefix + resolveBook(ref, books, lang).id;
    throw new McpToolError(pick(lang, {
      zh: `正文里引的原文「book:${ref}」不是任何一份资料的 ID。写成 browse_topics 给的短 ID，例如 \`[[book:b_xxxxxx]]\`。`,
      en: `The body cites "book:${ref}", which is not the ID of any source. Use the short ID browse_topics gives, e.g. \`[[book:b_xxxxxx]]\`.`,
    }));
  });
}

/** topic 入参 → 那个主题（主题就是 question 页），同样认路径 */
function resolveTopic(name: string, world: PageWorld, deps: McpToolDeps, lang: McpUiLanguage): Promise<McpWikiPage> {
  const topics = world.pages.filter(page => page.type === 'question');
  return pickNamed(name, topics, pageSpec(world, deps, 'topic', lang, pick(lang, { zh: '主题', en: 'topic' })));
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
  lang: McpUiLanguage,
  extra: { warnings?: string[]; note: string },
): Promise<unknown> {
  const read = requireApp(deps.readWikiPage, action, lang);
  const raw = await read(page.rel).catch(() => '');
  const { head, body } = splitPage(raw);
  const warnings = [...(extra.warnings ?? []), ...bodyWarnings(page.type, collapseModules(body).text, world, page.title, lang)];
  return {
    action,
    page: page.title,
    kind: PAGE_LABEL[lang][page.type],
    path: page.rel,
    frontmatter: head,
    committed: true,
    ...(warnings.length > 0 ? { warnings } : {}),
    note: extra.note,
  };
}

/**
 * 总结正文开头补一行原文链接 `[[book:<id>]]`：正文里已经链到的不重复补（同 app 迁移 migrateSourcePages 的口径）。
 */
function withBookLinks(body: string, bookIds: readonly string[]): string {
  const present = new Set(bookLinkIds(body));
  const missing = [...new Set(bookIds)].filter(id => !present.has(id));
  if (missing.length === 0) return body;
  const rest = body.trim();
  return `${missing.map(id => `[[book:${id}]]`).join(' ')}\n${rest ? `\n${rest}` : ''}`;
}

// ── create ──────────────────────────────────────────────────────────────────

async function create(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const add = requireApp(deps.createWikiPage, 'create', lang);
  const world = await loadWorld(deps, 'create', lang);
  const type = writableKind(requiredArg(args, 'kind', 'kind', lang), lang);
  const original = expandBookRefs(requiredArg(args, 'body', 'body', lang), world.books, lang);
  checkNoFrontmatter(original, lang);
  rejectPlaceholders(original, 'create', lang);
  const moduleWarnings = await checkNewModules(original, lang);

  const warnings: string[] = [...moduleWarnings];
  let input: Parameters<typeof add>[0];
  // 开头同名一级标题先按预期的页面名去掉；app 落盘时撞名会带后缀，下面拿最终的名字再对一次
  let expectedTitle: string;
  let body: string;

  // 总结挂在主题下，和原文的关系靠正文开头的 [[book:…]] 链接（同 app 迁移的口径）
  let bookLinks: string[] = [];
  let mergedNote = '';
  if (type === 'output' || type === 'source') {
    let title: string;
    let topicName: string;
    if (type === 'source') {
      // 内容总结已退役：老调法「总结页 + book」落成一篇总结——主题取这份原文所在的主题，标题默认用原文标题
      const book = resolveBook(requiredArg(args, 'book', 'book', lang), world.books, lang);
      const owner = asString(args.topic).trim()
        || world.pages.find(page => page.type === 'question' && (page.materialBookIds ?? []).includes(book.id))?.title;
      if (!owner) {
        throw new McpToolError(pick(lang, {
          zh: `「${book.title}」还没归类，总结要挂在某个主题下：传 topic，或先用 manage_topics 的 move 把这份原文收进主题。`
            + '（总结页已并入总结。）',
          en: `"${book.title}" is not in any topic yet, and a summary must sit under a topic: pass topic, `
            + 'or first move this source into a topic with manage_topics move. (Summary pages have been merged into summaries.)',
        }));
      }
      title = asString(args.title).trim() || book.title;
      topicName = owner;
      bookLinks = [book.id];
      mergedNote = pick(lang, {
        zh: '总结页已并入总结：这次按总结建在原文所在的主题下，正文开头链着这份原文。',
        en: 'Summary pages have been merged into summaries: this was created as a summary under the source\'s topic, linking the source at the top of the body. ',
      });
    } else {
      title = requiredArg(args, 'title', 'title', lang);
      topicName = requiredArg(args, 'topic', 'topic', lang);
      bookLinks = asStringArray(args.books ?? args.book).map(ref => resolveBook(ref, world.books, lang).id);
    }
    const topic = await resolveTopic(topicName, world, deps, lang);
    checkNewTitle(title, world, lang);
    checkLinks(original, world.pages, lang, title);
    expectedTitle = title;
    body = withBookLinks(fixLeadingTitle(original, expectedTitle).body, bookLinks);
    input = { kind: 'output', title, topic: topic.title, body };
  } else {
    const title = requiredArg(args, 'title', 'title', lang);
    // 概念 / 实体与主题总结同口径：只属于一个主题；books 可选，只是正文开头那一行书引用
    const topic = await resolveTopic(requiredArg(args, 'topic', 'topic', lang), world, deps, lang);
    const refs = asStringArray(args.books ?? args.book);
    const existing = world.pages.find(page => page.type === type && page.title.toLowerCase() === title.toLowerCase());
    if (existing) {
      throw new McpToolError(pick(lang, {
        zh: `已经有${PAGE_LABEL.zh[type]}「${existing.title}」了：用 action="edit" 往里补充（页尾追加传 position="end"）。不做隐式合并。`,
        en: `There is already a ${PAGE_LABEL.en[type]} page "${existing.title}": add to it with action="edit" (position="end" to append). No implicit merging.`,
      }));
    }
    checkNewTitle(title, world, lang);
    checkLinks(original, world.pages, lang, title);
    expectedTitle = title;
    body = fixLeadingTitle(original, expectedTitle).body;
    // 近似标题不阻断，只提醒：真是同一个概念就该并成一页，不是就照写
    const similar = similarTitles(title, type, world.pages);
    if (similar.length > 0) {
      warnings.push(pick(lang, {
        zh: `库里已有名字相近的${PAGE_LABEL.zh[type]}：${similar.join('、')}。`
          + '如果说的是同一件事，先跟用户确认要不要并到已有那一页去，别留两张。',
        en: `The wiki already has ${PAGE_LABEL.en[type]} pages with similar names: ${similar.join(', ')}. `
          + 'If they are about the same thing, check with the user whether to merge into the existing page instead of keeping two.',
      }));
    }
    input = { kind: type, title, topic: topic.title, bookIds: refs.map(ref => resolveBook(ref, world.books, lang).id), body };
  }

  const created = await add(input);
  const fixed = fixLeadingTitle(original, created.title, lang);
  if (created.title !== expectedTitle && withBookLinks(fixed.body, bookLinks) !== body) {
    // 落盘的名字与预期不同（撞名带了后缀、非法字符被清掉）：以最终的名字为准重写一次正文，页头原样
    const { head } = splitPage(await requireApp(deps.readWikiPage, 'create', lang)(created.rel));
    await requireApp(deps.writeWikiPage, 'create', lang)(created.rel, `${head}\n${withBookLinks(fixed.body, bookLinks).trim()}\n`);
  }
  const createdType: WritableType = type === 'source' ? 'output' : type;
  return receipt('create', { ...created, type: createdType }, deps, world, lang, {
    warnings,
    note: pick(lang, {
      zh: `${mergedNote}已新建${PAGE_LABEL.zh[createdType]}「${created.title}」并写进正文，已提交。`
        + '页头是本地生成的，别在正文里重写一遍；后续补充用 edit。',
      en: `${mergedNote}Created ${PAGE_LABEL.en[createdType]} page "${created.title}" with the body and committed it. `
        + 'The frontmatter is generated locally; do not rewrite it in the body. Use edit for later additions. ',
    }) + fixed.note,
  });
}

// ── edit / append / replace ─────────────────────────────────────────────────

/** 读一页的现状：页头、正文原样（不 trim，写回要拼得回去） */
async function loadPage(page: McpWikiPage, deps: McpToolDeps, action: string, lang: McpUiLanguage) {
  const read = requireApp(deps.readWikiPage, action, lang);
  return splitPage(await read(page.rel));
}

async function edit(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const write = requireApp(deps.writeWikiPage, 'edit', lang);
  const world = await loadWorld(deps, 'edit', lang);
  const page = await resolvePage(args, world, deps, lang);
  const { head, body } = await loadPage(page, deps, 'edit', lang);
  // 在折叠后的正文上找与换：模型读到的就是这一版，old_text / new_text 里可以带模块占位
  const folded = collapseModules(body);

  const oldText = requiredArg(args, 'old_text', 'oldText', lang);
  const newText = expandBookRefs(asString(args.new_text ?? args.newText), world.books, lang, body);
  const count = countOccurrences(folded.text, oldText);
  if (count !== 1) {
    throw new McpToolError(
      count === 0
        ? pick(lang, {
          zh: `old_text 在「${page.title}」里一次都没命中。多半是凭印象写的：先用 browse_topics(action="read", title="${page.title}") `
            + '把这一页读一遍，原样抄一段正文（含标点与换行）再试。',
          en: `old_text was not found in "${page.title}". It was probably written from memory: read the page first with browse_topics(action="read", title="${page.title}"), `
            + 'then copy a passage verbatim (including punctuation and line breaks) and try again.',
        })
        : pick(lang, {
          zh: `old_text 在「${page.title}」里命中了 ${count} 次，精确替换要求唯一命中。`
            + `先用 browse_topics(action="read", title="${page.title}") 读全文，把前后文一起抄进 old_text 让它唯一。`,
          en: `old_text matches ${count} times in "${page.title}"; an exact replacement needs exactly one match. `
            + `Read the full page with browse_topics(action="read", title="${page.title}") and include surrounding text in old_text to make it unique.`,
        }),
    );
  }

  const moduleWarnings = await checkNewModules(newText, lang);
  const at = folded.text.indexOf(oldText);
  const replaced = folded.text.slice(0, at) + newText + folded.text.slice(at + oldText.length);
  // 占位不见了 = 这次删掉了那个模块
  const kept = new Set(placeholderIds(replaced));
  const removed = [...folded.modules].filter(([id]) => !kept.has(id));
  const fixed = fixLeadingTitle(expandModules(replaced, folded.modules, lang), page.title, lang);
  const next = fixed.body;
  checkNoFrontmatter(next, lang);
  checkLinks(next, world.pages, lang, page.title);
  checkBlockIds(body, next, lang);
  checkModulesKept(body, next, removed.length, lang);

  await write(page.rel, head + next);
  const removedNote = removed.length === 0 ? '' : pick(lang, {
    zh: `删掉了 ${removed.length} 个自定义模块：${removed.map(([id, module]) => moduleLabel(id, module, lang)).join('、')}。`,
    en: `Deleted ${removed.length} custom module(s): ${removed.map(([id, module]) => moduleLabel(id, module, lang)).join(', ')}. `,
  });
  return receipt('edit', { rel: page.rel, title: page.title, type: page.type as WritableType }, deps, world, lang, {
    warnings: moduleWarnings,
    note: pick(lang, {
      zh: `已替换「${page.title}」里的那一段，已提交。改别处再调一次 edit，别整页重写。`,
      en: `Replaced that passage in "${page.title}" and committed it. To change something else, call edit again; do not rewrite the whole page. `,
    }) + removedNote + fixed.note,
  });
}

async function append(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const write = requireApp(deps.writeWikiPage, 'edit', lang);
  const world = await loadWorld(deps, 'edit', lang);
  const page = await resolvePage(args, world, deps, lang);
  const body = expandBookRefs(requiredArg(args, 'new_text', 'newText', lang), world.books, lang);
  checkNoFrontmatter(body, lang);
  rejectPlaceholders(body, 'append', lang);
  const moduleWarnings = await checkNewModules(body, lang);
  checkLinks(body, world.pages, lang, page.title);

  const current = await loadPage(page, deps, 'edit', lang);
  const kept = current.body.replace(/\s+$/, '');
  const fixed = fixLeadingTitle(kept === '' ? `\n${body.trim()}\n` : `${kept}\n\n${body.trim()}\n`, page.title, lang);
  checkModulesKept(current.body, fixed.body, 0, lang);

  await write(page.rel, current.head + fixed.body);
  return receipt('edit', { rel: page.rel, title: page.title, type: page.type as WritableType }, deps, world, lang, {
    warnings: moduleWarnings,
    note: pick(lang, {
      zh: `已在「${page.title}」末尾追加一段，已提交。`,
      en: `Appended a passage to the end of "${page.title}" and committed it. `,
    }) + (fixed.note || pick(lang, { zh: '原有正文一个字没动。', en: 'The existing body was left untouched.' })),
  });
}

async function replace(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const write = requireApp(deps.writeWikiPage, 'edit', lang);
  const world = await loadWorld(deps, 'edit', lang);
  const page = await resolvePage(args, world, deps, lang);
  const current = await loadPage(page, deps, 'edit', lang);
  const body = expandBookRefs(requiredArg(args, 'new_text', 'newText', lang), world.books, lang, current.body);
  checkNoFrontmatter(body, lang);
  const moduleWarnings = await checkNewModules(body, lang);

  // 新正文里的占位指向现有正文的模块；整页重写不许顺手丢模块，删模块只走 edit
  const folded = collapseModules(current.body);
  const kept = new Set(placeholderIds(body));
  const lost = [...folded.modules].filter(([id]) => !kept.has(id));
  if (lost.length > 0) {
    throw new McpToolError(pick(lang, {
      zh: `新正文里少了 ${lost.length} 个自定义模块的占位：${lost.map(([id, module]) => `${moduleLabel(id, module, lang)}（${id}）`).join('、')}。`
        + '要保留就把占位行原样放回；要删除请用精确替换去掉那一行占位。',
      en: `The new body is missing the placeholder(s) of ${lost.length} custom module(s): ${lost.map(([id, module]) => `${moduleLabel(id, module, lang)} (${id})`).join(', ')}. `
        + 'To keep a module, put its placeholder line back unchanged; to delete it, remove that placeholder line with an exact replacement.',
    }));
  }
  const expanded = expandModules(body, folded.modules, lang);
  checkLinks(expanded, world.pages, lang, page.title);
  const fixed = fixLeadingTitle(`\n${expanded.trim()}\n`, page.title, lang);
  const next = fixed.body;
  // 整页重写也不许丢块 id：别的页面正拿它们引用这一页的段落
  checkBlockIds(current.body, next, lang);
  checkModulesKept(current.body, next, 0, lang);

  await write(page.rel, current.head + next);
  return receipt('edit', { rel: page.rel, title: page.title, type: page.type as WritableType }, deps, world, lang, {
    warnings: moduleWarnings,
    note: pick(lang, {
      zh: `已整页重写「${page.title}」，已提交。这一版覆盖了之前的全部正文，`
        + '如果用户没要求整体重写，下次改一句就用精确替换（old_text + new_text）。',
      en: `Rewrote the whole of "${page.title}" and committed it. This version replaced the entire previous body; `
        + 'unless the user asked for a full rewrite, use an exact replacement (old_text + new_text) to change a sentence next time. ',
    }) + fixed.note,
  });
}

// ── delete ──────────────────────────────────────────────────────────────────

async function remove(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const names = deleteTitlesArg(args);
  if (names.length > 1) return removeMany(names, args, deps, lang);
  const run = requireApp(deps.deleteWikiPage, 'delete', lang);
  const world = await loadWorld(deps, 'delete', lang);
  const page = await resolvePage(names.length ? { ...args, title: names[0] } : args, world, deps, lang);
  const type = page.type as WritableType;

  const { affected } = await run(page.rel);
  return {
    action: 'delete',
    page: page.title,
    kind: PAGE_LABEL[lang][type],
    path: page.rel,
    committed: true,
    affected_pages: affected,
    note: lang === 'en'
      ? `Deleted ${PAGE_LABEL.en[type]} page "${page.title}". Only this page was deleted, nothing cascaded; `
        + (affected.length > 0
          ? `links to it in ${affected.length} page(s) are now dangling: ${affected.join(', ')}. `
            + 'To clean up, edit each of them and change those [[links]]. '
          : 'no other page links to it. ')
        + 'If this was a mistake, the user can recover it from the app\'s git history.'
      : `已删除${PAGE_LABEL.zh[type]}「${page.title}」。只删了这一张，没有级联；`
        + (affected.length > 0
          ? `${affected.length} 张页面里指向它的链接变成了悬空：${affected.join('、')}。`
            + '要清理就逐张 edit 把那些 [[链接]] 改掉。'
          : '没有别的页面链到它。')
        + '删错了可以让用户在 app 的 git 历史里找回。',
  };
}

/** delete 的 title（一个）与 titles（几个）合成一张名单，去重保持先后 */
function deleteTitlesArg(args: Record<string, unknown>): string[] {
  const seen = new Set<string>();
  return [asString(args.title).trim(), ...asStringArray(args.titles)].filter(name => {
    if (!name || seen.has(name)) return false;
    seen.add(name);
    return true;
  });
}

/**
 * 一次删几篇：每篇各自定位（模糊匹配与重名规则同单篇），一篇不命中 / 重名 / 类型不许删只记这一行失败，
 * 不拖累其他的；悬空链接的页面合并去重，本批已删掉的不算。
 */
async function removeMany(
  names: readonly string[],
  args: Record<string, unknown>,
  deps: McpToolDeps,
  lang: McpUiLanguage,
): Promise<unknown> {
  const run = requireApp(deps.deleteWikiPage, 'delete', lang);
  const world = await loadWorld(deps, 'delete', lang);
  const rows: Array<Record<string, unknown> & { status: string }> = [];
  const deletedRels = new Set<string>();
  const deletedTitles = new Set<string>();
  const affected: string[] = [];
  for (const name of names) {
    try {
      if (/^[./]*digests\//i.test(name)) throw digestCreateOnly(lang);
      const page = await resolvePage({ ...args, title: name }, world, deps, lang);
      if (deletedRels.has(page.rel)) continue;
      const result = await run(page.rel);
      deletedRels.add(page.rel);
      deletedTitles.add(page.title);
      for (const title of result.affected) if (!affected.includes(title)) affected.push(title);
      rows.push({
        title: page.title,
        kind: PAGE_LABEL[lang][page.type],
        status: 'deleted',
        ...(result.affected.length ? { affected_pages: result.affected } : {}),
      });
    } catch (e) {
      rows.push({ title: name, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
    }
  }
  const dangling = affected.filter(title => !deletedTitles.has(title));
  const ok = rows.filter(row => row.status === 'deleted').length;
  const failed = rows.length - ok;
  return {
    action: 'delete',
    results: rows,
    summary: pick(lang, {
      zh: `${rows.length} 篇里删除了 ${ok} 篇、失败 ${failed} 篇。`,
      en: `Of ${rows.length}: ${ok} deleted, ${failed} failed.`,
    }),
    committed: ok > 0,
    affected_pages: dangling,
    note: [
      pick(lang, {
        zh: '每篇只删它自己，没有级联。'
          + (dangling.length > 0
            ? `${dangling.length} 张页面里指向它们的链接变成了悬空：${dangling.join('、')}。要清理就逐张 edit 把那些 [[链接]] 改掉。`
            : '没有留下的页面链到它们。')
          + '删错了可以让用户在 app 的 git 历史里找回。',
        en: 'Each deletion removed only that page, nothing cascaded. '
          + (dangling.length > 0
            ? `Links to them in ${dangling.length} page(s) are now dangling: ${dangling.join(', ')}. To clean up, edit each of them and change those [[links]]. `
            : 'No remaining page links to them. ')
          + 'If this was a mistake, the user can recover them from the app\'s git history.',
      }),
      failed ? pick(lang, {
        zh: '标 failed 的照 reason 处理（不命中时 reason 里有相近的，重名时照 reason 带 kind 或路径再删），别的不用重做。',
        en: 'Handle rows marked failed according to their reason (unmatched names list close ones; for duplicates pass kind or the path), the others need no retry.',
      }) : '',
    ].filter(Boolean).join(' '),
  };
}

// ── edit_module ─────────────────────────────────────────────────────────────

/** 布尔入参：true / "true" 都认 */
const flag = (value: unknown) => value === true || value === 'true';

/**
 * 只改一个模块：按 id 找到那一段围栏，合并属性后重新序列化，列表里的保留原缩进，页面其余字节不变。
 * state / texts 默认保留；合并后的属性要合法，code 或 module_format 变了要过编译检查。
 */
async function editModule(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const write = requireApp(deps.writeWikiPage, 'edit', lang);
  const world = await loadWorld(deps, 'edit', lang);
  const page = await resolvePage(args, world, deps, lang);
  const rawId = requiredArg(args, 'module', 'module', lang);
  const { head, body } = await loadPage(page, deps, 'edit', lang);

  // id 与 browse_topics 读出来的占位同一套编号（collapseModules 也是按 findModuleFences 的顺序）
  const fences = findModuleFences(body);
  const folded = collapseModules(body).modules;
  const id = moduleId(rawId);
  const index = id ? Number(id.slice(1)) - 1 : -1;
  const fence = fences[index];
  if (!fence) {
    throw new McpToolError(pick(lang, {
      zh: `「${page.title}」里没有模块「${rawId}」。`,
      en: `"${page.title}" has no module "${rawId}". `,
    }) + moduleListText(folded, lang) + pick(lang, {
      zh: 'module 填占位里的 id（如 m1），先用 browse_topics(action="read", title) 读一遍这一页。',
      en: 'Pass the id from the placeholder (e.g. m1) as module; read the page with browse_topics(action="read", title) first.',
    }));
  }
  const attrs = parseIndentedModuleFence(fence.raw)?.attrs;
  if (!attrs) {
    throw new McpToolError(pick(lang, {
      zh: `模块 ${id} 的代码块格式坏了，没法单独改。可以用 edit 删掉它的占位行，再写一个完整的新模块。`,
      en: `The code block of module ${id} is malformed and cannot be edited on its own. Delete its placeholder line with edit and write a complete new module instead.`,
    }));
  }

  const code = args.code;
  const format = asString(args.module_format ?? args.moduleFormat).trim().toLowerCase();
  const title = args.module_title ?? args.moduleTitle;
  const layout = asString(args.layout).trim().toLowerCase();
  const width = args.width;
  const resetState = flag(args.reset_state ?? args.resetState);
  const resetTexts = flag(args.reset_texts ?? args.resetTexts);
  if (code === undefined && !format && title === undefined && !layout && width === undefined && !resetState && !resetTexts) {
    throw new McpToolError(pick(lang, {
      zh: '改模块至少要改一样：code（新源码）、module_format、module_title、layout、width、reset_state、reset_texts。',
      en: 'Changing a module needs at least one change: code (new source), module_format, module_title, layout, width, reset_state or reset_texts.',
    }));
  }

  // 先合并，取值统一交给 checkModuleAttrs（与 app 同一套规则），报错说清是哪个字段
  const next: Record<string, unknown> = { ...attrs };
  const changed: string[] = [];
  if (format) {
    if (format !== attrs.format) changed.push(pick(lang, { zh: `格式改成 ${format}`, en: `format set to ${format}` }));
    next.format = format;
  }
  if (code !== undefined) {
    next[next.format === 'react' ? 'code' : 'html'] = code;
    changed.push(pick(lang, { zh: '源码', en: 'code' }));
  }
  if (title !== undefined) {
    next.title = typeof title === 'string' ? title.trim() : title;
    changed.push(pick(lang, { zh: `标题改成「${String(next.title)}」`, en: `title set to "${String(next.title)}"` }));
  }
  if (layout) {
    next.layout = layout;
    changed.push(pick(lang, { zh: `排版改成 ${layout}`, en: `layout set to ${layout}` }));
  }
  if (width !== undefined) {
    next.width = typeof width === 'string' && width.trim() ? Number(width) : width;
    changed.push(pick(lang, { zh: `宽度改成 ${String(next.width)}%`, en: `width set to ${String(next.width)}%` }));
  }
  if (resetState) {
    next.state = {};
    changed.push(pick(lang, { zh: '清空了 state', en: 'state cleared' }));
  }
  if (resetTexts) {
    next.texts = {};
    changed.push(pick(lang, { zh: '清空了 texts', en: 'texts cleared' }));
  }

  if (changed.length === 0) changed.push(pick(lang, { zh: '属性没有变化', en: 'no attribute changed' }));
  const label = moduleTitleLabel(next.title, lang);
  checkModuleAttrs(next, label, lang);
  if (code !== undefined || format) {
    await checkModuleCode(next.format, next.format === 'react' ? next.code : next.html, label, lang);
  }

  const indent = /^ */.exec(fence.raw)![0];
  const raw = serializeModuleFence(next).split('\n').map(line => (line ? indent + line : line)).join('\n');
  await write(page.rel, head + body.slice(0, fence.start) + raw + body.slice(fence.end));

  const resetHint = code !== undefined && !(resetState && resetTexts)
    ? pick(lang, {
      zh: '用户改过的文字（texts）和交互状态（state）原样保留；如果这次改了 EditableText 的 id 或状态结构，'
        + '旧值会对不上，考虑再调一次并传 reset_texts / reset_state。',
      en: 'The user\'s edited text (texts) and interaction state (state) were kept; if this change renamed EditableText ids or changed the state shape, '
        + 'the old values may no longer fit — consider calling again with reset_texts / reset_state. ',
    })
    : '';
  const moduleWarnings = [editableTextWarning(next, label, lang), styleWarning(next, label, lang)].filter((w): w is string => w !== null);
  return receipt('edit', { rel: page.rel, title: page.title, type: page.type as WritableType }, deps, world, lang, {
    ...(moduleWarnings.length ? { warnings: moduleWarnings } : {}),
    note: pick(lang, {
      zh: `已改「${page.title}」里的模块 ${id}${label}（${changed.join('、')}），页面其余部分一个字没动，已提交。`,
      en: `Changed module ${id}${label ? ` ${label}` : ''} in "${page.title}" (${changed.join('; ')}); the rest of the page was left untouched. Committed. `,
    }) + resetHint,
  });
}

// ── 入口 ────────────────────────────────────────────────────────────────────

/** set_meta 下架那句话：页头只剩所属主题，换主题走 move，关系写正文 */
function setMetaRetired(lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: 'set_meta 已下架：页头只记所属主题，由工具生成。换主题用 manage_topics 的 move；'
      + '和别的页面、原文关联就在正文里写 [[链接]]（用 edit 写进去）。',
    en: 'set_meta has been retired: the frontmatter only records the Topic and is generated by the tool. To change the Topic use manage_topics move; '
      + 'to connect to other pages or Sources, write [[links]] in the body (with edit).',
  }));
}

/**
 * 老动作与老参数 → 现在的写法：page → title；append = edit + position="end"、replace = edit + rewrite=true（body → new_text）；
 * edit_module = edit + module（那时的 title 是模块标题 → module_title，page 才是页面）。
 */
function normalizeArgs(raw: string, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  if (raw === 'edit_module') {
    if (args.title !== undefined && args.module_title === undefined) out.module_title = args.title;
    out.title = args.page;
  } else if (raw !== 'create' && (out.title === undefined || out.title === '') && args.page !== undefined) {
    out.title = args.page;
  }
  delete out.page;
  if (raw === 'append') {
    out.position = 'end';
    out.new_text = args.new_text ?? args.body;
  }
  if (raw === 'replace') {
    out.rewrite = true;
    out.new_text = args.new_text ?? args.body;
  }
  return out;
}

/** edit 的四种用法，每次只用一种：传了几种就拒，免得模型以为两件事都做了 */
async function editDispatch(args: Record<string, unknown>, deps: McpToolDeps, lang: McpUiLanguage): Promise<unknown> {
  const position = asString(args.position).trim().toLowerCase();
  if (position && position !== 'end') {
    throw new McpToolError(pick(lang, {
      zh: `position「${position}」认不出来，只能是 "end"（接在页尾）。要在指定位置插入用精确替换。`,
      en: `Unrecognized position "${position}"; it can only be "end" (append at the end). To insert at a position, use an exact replacement.`,
    }));
  }
  const modes = [
    asString(args.module).trim() ? 'module' : '',
    flag(args.rewrite) ? 'rewrite' : '',
    position === 'end' ? 'position' : '',
    args.old_text !== undefined || args.oldText !== undefined ? 'old_text' : '',
  ].filter(Boolean);
  if (modes.length > 1) {
    throw new McpToolError(pick(lang, {
      zh: `edit 每次只用一种用法，这次同时传了 ${modes.join(' / ')}：精确替换（old_text + new_text）、页尾追加（position="end"）、`
        + '整页重写（rewrite=true）、改已有模块（module）四选一。本次没有改任何东西。',
      en: `edit takes one usage at a time, but got ${modes.join(' / ')}: pick one of exact replacement (old_text + new_text), append (position="end"), `
        + 'whole-page rewrite (rewrite=true), or changing a module (module). Nothing was changed.',
    }));
  }
  switch (modes[0]) {
    case 'module': return editModule(args, deps, lang);
    case 'rewrite': return replace(args, deps, lang);
    case 'position': return append(args, deps, lang);
    default: return edit(args, deps, lang);
  }
}

export async function editPage(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const raw = asString(args.action).trim().toLowerCase();
  if (raw === 'set_meta') throw setMetaRetired(lang);
  const legacy = LEGACY_ACTIONS[raw];
  const action = legacy ? 'edit' : readActionArg('edit_page', args, ACTIONS, lang);
  const input = normalizeArgs(raw, args);

  if (isDigestKind(input.kind)) {
    if (action !== 'create') throw digestCreateOnly(lang);
    return writeFeedDigest({ markdown: input.body, date: input.date, generator: args.generator }, deps);
  }
  if (action !== 'create' && /^[./]*digests\//i.test(asString(input.title).trim())) throw digestCreateOnly(lang);

  const run = action === 'create' ? create(input, deps, lang)
    : action === 'delete' ? remove(input, deps, lang)
      : editDispatch(input, deps, lang);
  const renamed = legacy || (raw !== 'create' && args.page !== undefined && (args.title === undefined || args.title === ''));
  if (!renamed) return run;
  const value = await run;
  return {
    ...(value as Record<string, unknown>),
    renamed: pick(lang, {
      zh: 'append / replace / edit_module 已并进 edit（position="end" / rewrite=true / module），page 参数已改名 title，下次照新写法调。',
      en: 'append / replace / edit_module are now edit (position="end" / rewrite=true / module), and the page parameter is now title; use the new form next time.',
    }),
  };
}

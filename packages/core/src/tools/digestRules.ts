/**
 * tools/digestRules.ts — 写速递（edit_page kind=速递）的正文校验与规范化（开发方案 §2.4）。
 *
 * 模型写的速递 Markdown 落盘前要过这一关：结构（今日总结段 + 分类节 + 值得留意 + 其余）、
 * 出处（每段至少一个 `[[feed:短ID]]`，且指向这次窗口里的条目）、研究主题链接、冲突写法、
 * 值得留意的理由、长度、空窗口。**一次把能发现的问题都列出来**，每条说清在哪一段、哪个角标、
 * 候选是什么——定时任务里没人盯着，来回改一轮就多花一轮额度。
 *
 * 通过后规范化：角标短 ID 补成完整 id、「与《X》说法不同」里的 X 补成 `[[X]]` 链接、研究主题
 * 链接与分类节标题的大小写按主题名、分类名摆正。
 *
 * 长度按界面语言量：中文数可见字数（≤ 500），英文数可见单词数（≤ 300）。没归进分类的源成一组
 * 「未分类」（英文界面下素材里叫 Uncategorized），这一节两种写法都认。
 *
 * 固定文字（两个固定节、理由、冲突写法、空窗口句）中英两套**都认**：界面语言切过之后，旧语言的
 * 速递照样过得了；报错按 ctx.lang 给。规范化时固定节标题摆成认出来的那一套的原文。
 *
 * 纯函数：条目、分类、主题、主题总结由调用方取好放进 DigestCheckContext。
 */

import { UNCATEGORIZED, UNCATEGORIZED_EN, feedItemShortId, isUncategorized } from './checkFeeds.js';
import { DIGEST_MAX_CHARS, DIGEST_MAX_WORDS, DIGEST_WORDING, WATCH_MAX, type DigestWindow } from './digest.js';
import { matchByName } from './fuzzy.js';
import { pick } from './lang.js';
import { McpToolError, type McpFeedItem, type McpTopicSummary, type McpUiLanguage } from './types.js';

/** 一次最多列几处问题：再多模型也改不过来，先改这些再说 */
const PROBLEMS_MAX = 12;

const FEED_REF = /\[\[feed:([^\]|]*)(?:\|[^\]]*)?\]\]/gi;
/** 值得留意的理由：中文全角括号一套、英文半角括号一套（与 DIGEST_WORDING 的 watchReasons 对应） */
const REASON =
  /（[ \t]*(?:多个源都在说|与[ \t]*\[\[[^\]]+\]\][ \t]*相邻|知识库里还没有)[ \t]*）|\([ \t]*(?:[Cc]overed by several feeds|[Rr]elated to[ \t]*\[\[[^\]]+\]\]|[Nn]ot in your wiki yet)[ \t]*\)/g;
/** 冲突写法：「与《X》说法不同」/ `differs from "X"`（X 可已是 [[X]]），捕获组 1 是总结名 */
const CONFLICTS: Record<McpUiLanguage, RegExp> = {
  zh: /与《[ \t]*(?:\[\[)?[ \t]*([^》[\]|]+?)[ \t]*(?:\|[^\]》]*)?(?:\]\])?[ \t]*》[ \t]*说法不同/g,
  en: /[Dd]iffers from[ \t]+["“][ \t]*(?:\[\[)?[ \t]*([^"”[\]|]+?)[ \t]*(?:\|[^\]"”]*)?(?:\]\])?[ \t]*["”]/g,
};
const LANGS: McpUiLanguage[] = ['zh', 'en'];
const LIST_MARKER = /^[ \t]*([-*+]|\d+[.)])[ \t]+/;
const THEMATIC_BREAK = /^[ \t]*(-{3,}|\*{3,}|_{3,})[ \t]*$/;

const norm = (text: string) => text.trim().toLowerCase();

export interface DigestCheckContext {
  /** 已有分类名（同名的已去重） */
  categories: string[];
  /** 研究主题名 */
  topics: string[];
  /** 主题总结与它挂在哪些研究主题下 */
  summaries: McpTopicSummary[];
  /** 角标短 ID（已小写）→ 按前缀找到的条目 */
  feedMatches: ReadonlyMap<string, McpFeedItem[]>;
  /** 写入时重新算出的窗口与入选条目 */
  window: DigestWindow;
  windowItemIds: ReadonlySet<string>;
  /** 报错用哪种语言（界面语言）；不传按中文。识别不看它，中英两套都认 */
  lang?: McpUiLanguage;
}

/** 正文里出现的角标短 ID（去重、小写、按出现顺序），调用方据此去库里按前缀找条目 */
export function feedRefsOf(markdown: string): string[] {
  const found: string[] = [];
  for (const match of markdown.matchAll(FEED_REF)) {
    const ref = match[1].trim().toLowerCase();
    if (ref && !found.includes(ref)) found.push(ref);
  }
  return found;
}

/** 去掉角标与标记后的可见文字：链接换成显示文字，空白原样留着 */
function visibleText(markdown: string): string {
  return markdown
    .replace(FEED_REF, '')
    .replace(/\[\[book:[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(new RegExp(LIST_MARKER.source, 'gm'), '')
    .replace(/[*_`~>]/g, '');
}

/** 去掉角标与标记后的可见字数：链接算显示文字，空白不算 */
export function digestVisibleLength(markdown: string): number {
  return [...visibleText(markdown).replace(/\s+/g, '')].length;
}

/** 去掉角标与标记后的可见单词数（英文界面的限长口径）：按空白切分计数 */
export function digestVisibleWords(markdown: string): number {
  return visibleText(markdown).split(/\s+/).filter(Boolean).length;
}

// ── 固定节 ──────────────────────────────────────────────────────────────────

/** 认出的固定节原文（中英哪套都行，英文不分大小写）；不是固定节返回 null */
function fixedHeading(heading: string | null, which: 'watchHeading' | 'restHeading'): string | null {
  if (heading === null) return null;
  const hit = LANGS.map(lang => DIGEST_WORDING[lang][which]).find(name => norm(name) === norm(heading));
  return hit ?? null;
}

const isWatch = (heading: string | null) => fixedHeading(heading, 'watchHeading') !== null;
const isRest = (heading: string | null) => fixedHeading(heading, 'restHeading') !== null;

// ── 结构切分 ────────────────────────────────────────────────────────────────

interface Unit {
  text: string;
  list: boolean;
  /** 起始行号（1 起） */
  line: number;
}

interface Section {
  /** null = 第一个 `## ` 之前的今日总结 */
  heading: string | null;
  line: number;
  units: Unit[];
}

/** 一段的开头几个字，报错时让模型认得出是哪一段 */
function snippet(text: string): string {
  const plain = text
    .replace(FEED_REF, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => label ?? target)
    .replace(LIST_MARKER, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...plain];
  return chars.length > 20 ? `${chars.slice(0, 20).join('')}…` : plain;
}

/**
 * 切成节与段：空行分隔段落，列表的每一项单独算一段；一级标题与三级以下标题记成问题，不当节。
 * 代码围栏里的行不当标题看（速递里本不该有代码，有也只当正文）。
 */
function splitSections(markdown: string, problems: string[], lang: McpUiLanguage): Section[] {
  const sections: Section[] = [{ heading: null, line: 1, units: [] }];
  let unit: Unit | null = null;
  let fence: string | null = null;

  markdown.split(/\r?\n/).forEach((line, i) => {
    const lineNo = i + 1;
    const section = sections[sections.length - 1];
    const fenceMark = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fence || fenceMark) {
      if (fence && fenceMark && fenceMark[1][0] === fence) fence = null;
      else if (!fence && fenceMark) fence = fenceMark[1][0];
      if (unit) unit.text += `\n${line}`;
      else section.units.push(unit = { text: line, list: false, line: lineNo });
      return;
    }

    const heading = /^[ \t]{0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/.exec(line);
    if (heading) {
      unit = null;
      const level = heading[1].length;
      const title = heading[2].trim();
      if (level === 2) {
        sections.push({ heading: title, line: lineNo, units: [] });
      } else if (level === 1) {
        problems.push(pick(lang, {
          zh: `第 ${lineNo} 行是一级标题「${title}」：正文不要写一级标题（标题由 app 生成），删掉这一行。`,
          en: `Line ${lineNo} is a level-1 heading "${title}": do not write a level-1 heading (the app generates the title); delete this line.`,
        }));
      } else {
        problems.push(pick(lang, {
          zh: `第 ${lineNo} 行是 ${level} 级标题「${title}」：速递只用二级标题分节，改成正文或二级标题。`,
          en: `Line ${lineNo} is a level-${level} heading "${title}": a briefing only uses level-2 headings for sections; turn it into body text or a level-2 heading.`,
        }));
      }
      return;
    }

    if (!line.trim() || THEMATIC_BREAK.test(line)) {
      unit = null;
      return;
    }
    if (LIST_MARKER.test(line)) {
      section.units.push(unit = { text: line, list: true, line: lineNo });
      return;
    }
    if (unit) unit.text += `\n${line}`;
    else section.units.push(unit = { text: line, list: false, line: lineNo });
  });
  return sections;
}

/** 「今日总结第 2 段」「「AI科技」节第 1 条」 */
function placeOf(section: Section, index: number, unit: Unit, lang: McpUiLanguage): string {
  if (lang === 'en') {
    const nth = `${unit.list ? 'item' : 'paragraph'} ${index + 1}`;
    const where = section.heading === null ? `Summary ${nth}` : `"${section.heading}" ${nth}`;
    return `${where} (line ${unit.line} "${snippet(unit.text)}")`;
  }
  const nth = `第 ${index + 1} ${unit.list ? '条' : '段'}`;
  const where = section.heading === null ? `今日总结${nth}` : `「${section.heading}」节${nth}`;
  return `${where}（第 ${unit.line} 行「${snippet(unit.text)}」）`;
}

/** 文本偏移 → 行号 */
function lineAt(text: string, offset: number): number {
  return text.slice(0, offset).split('\n').length;
}

// ── 逐条规则 ────────────────────────────────────────────────────────────────

/** 规则 1：二级标题只能是已有分类、值得留意、其余，不许重复 */
function checkHeadings(sections: Section[], ctx: DigestCheckContext, problems: string[], lang: McpUiLanguage): void {
  const { watchHeading, restHeading } = DIGEST_WORDING[lang];
  const seen = new Set<string>();
  for (const section of sections) {
    if (section.heading === null) continue;
    const key = norm(section.heading);
    if (seen.has(key)) {
      problems.push(pick(lang, {
        zh: `第 ${section.line} 行的二级标题「${section.heading}」重复了：同一个分类只写一节，把两节并起来。`,
        en: `The level-2 heading "${section.heading}" on line ${section.line} is a duplicate: write one section per category; merge the two.`,
      }));
      continue;
    }
    seen.add(key);
    if (isWatch(section.heading) || isRest(section.heading)) continue;
    if (isUncategorized(section.heading)) continue;
    if (ctx.categories.some(name => norm(name) === key)) continue;
    const match = matchByName(section.heading, ctx.categories, name => name);
    const near = match.hit ? [match.hit] : match.candidates;
    problems.push(pick(lang, {
      zh: `第 ${section.line} 行的二级标题「${section.heading}」不是已有分类`
        + `${near.length ? `，相近的有：${near.join('、')}` : ''}。`
        + `二级标题只能写分类名原文（${ctx.categories.length ? ctx.categories.join('、') : '现在还没有分类'}）`
        + `或固定节「${watchHeading}」「${restHeading}」。`,
      en: `The level-2 heading "${section.heading}" on line ${section.line} is not an existing category`
        + `${near.length ? `; close matches: ${near.join(', ')}` : ''}. `
        + `Level-2 headings may only be exact category names (${ctx.categories.length ? ctx.categories.join(', ') : 'there are no categories yet'})`
        + ` or the fixed sections "${watchHeading}" and "${restHeading}".`,
    }));
  }
}

/** 规则 2、3、7 与「其余」节：每段要有角标、值得留意的条数与理由、其余只写一段话 */
function checkUnits(sections: Section[], problems: string[], lang: McpUiLanguage): void {
  const { watchReasons } = DIGEST_WORDING[lang];
  const intro = sections[0];
  if (intro.units.length === 0) {
    problems.push(pick(lang, {
      zh: '开头缺今日总结：第一个二级标题之前先写一段今日总结（带 [[feed:短ID]] 角标）。',
      en: 'The opening summary is missing: before the first level-2 heading, write one paragraph summarizing the day (with [[feed:shortID]] citations).',
    }));
  }

  for (const section of sections) {
    if (isRest(section.heading)) {
      if (section.units.length !== 1 || section.units[0].list) {
        problems.push(pick(lang, {
          zh: `「${section.heading}」节只写一段话、不用列表（第 ${section.line} 行起），把剩下的条目并成一句带过。`,
          en: `"${section.heading}" must be a single paragraph with no list (from line ${section.line}); fold the remaining items into one passing sentence.`,
        }));
      }
      continue;
    }

    section.units.forEach((unit, i) => {
      if (feedRefsOf(unit.text).length === 0) {
        problems.push(pick(lang, {
          zh: `${placeOf(section, i, unit, lang)}没有出处角标：每段至少带一个 [[feed:短ID]]。`,
          en: `${placeOf(section, i, unit, lang)} has no source citation: every paragraph needs at least one [[feed:shortID]].`,
        }));
      }
    });

    if (!isWatch(section.heading)) continue;
    if (section.units.length > WATCH_MAX) {
      problems.push(pick(lang, {
        zh: `「${section.heading}」写了 ${section.units.length} 条，最多 ${WATCH_MAX} 条，删到 ${WATCH_MAX} 条以内。`,
        en: `"${section.heading}" has ${section.units.length} items; the limit is ${WATCH_MAX}, cut it down to ${WATCH_MAX} or fewer.`,
      }));
    }
    section.units.forEach((unit, i) => {
      const place = placeOf(section, i, unit, lang);
      const reasons = unit.text.match(REASON) ?? [];
      if (reasons.length === 0) {
        problems.push(pick(lang, {
          zh: `${place}缺理由。理由三选一，用全角括号写在句末：${watchReasons.join('、')}。`,
          en: `${place} is missing a reason. Pick one of the three, in parentheses at the end of the sentence: ${watchReasons.join(', ')}.`,
        }));
        return;
      }
      if (reasons.length > 1) {
        problems.push(pick(lang, {
          zh: `${place}写了 ${reasons.length} 个理由，只留一个。`,
          en: `${place} gives ${reasons.length} reasons; keep only one.`,
        }));
        return;
      }
      // 句末：去掉末尾的角标、句号与空白之后，最后一样东西必须是那个理由
      const reason = String(reasons[0]);
      const tail = unit.text.replace(/(?:\s|[。．.!！?？]|\[\[feed:[^\]]*\]\])+$/i, '');
      if (!tail.endsWith(reason)) {
        problems.push(pick(lang, {
          zh: `${place}的理由「${reason}」要放在句末。`,
          en: `In ${place}, the reason "${reason}" must come at the end of the sentence.`,
        }));
      }
    });
  }
}

/** 规则 4：每个角标唯一命中、没被删除、落在写入时的窗口里 */
function checkFeedRefs(
  markdown: string,
  ctx: DigestCheckContext,
  problems: string[],
  lang: McpUiLanguage,
): Map<string, string> {
  const resolved = new Map<string, string>();
  const checked = new Set<string>();
  for (const match of markdown.matchAll(FEED_REF)) {
    const ref = match[1].trim().toLowerCase();
    const line = lineAt(markdown, match.index ?? 0);
    if (!ref) {
      problems.push(pick(lang, {
        zh: `第 ${line} 行有个空角标 [[feed:]]：冒号后面填条目短 ID。`,
        en: `Line ${line} has an empty citation [[feed:]]: put the item's short ID after the colon.`,
      }));
      continue;
    }
    if (checked.has(ref)) continue;
    checked.add(ref);
    const items = ctx.feedMatches.get(ref) ?? [];
    if (items.length === 0) {
      problems.push(pick(lang, {
        zh: `第 ${line} 行的角标 [[feed:${ref}]] 找不到条目：短 ID 照抄 check_feeds(action="list") 给的 item。`,
        en: `The citation [[feed:${ref}]] on line ${line} matches no item: copy the short ID from item in check_feeds(action="list").`,
      }));
    } else if (items.length > 1) {
      problems.push(pick(lang, {
        zh: `第 ${line} 行的角标 [[feed:${ref}]] 匹配到多条：`
          + `${items.map(item => `${feedItemShortId(item.id)}（${item.title}）`).join('、')}，照清单抄完整的短 ID。`,
        en: `The citation [[feed:${ref}]] on line ${line} matches several items: `
          + `${items.map(item => `${feedItemShortId(item.id)} (${item.title})`).join(', ')}; copy the full short ID from the list.`,
      }));
    } else if (items[0].status === 'ignored') {
      problems.push(pick(lang, {
        zh: `第 ${line} 行的角标 [[feed:${ref}]]（${items[0].title}）用户已经删掉了，换一条或删掉这句。`,
        en: `The citation [[feed:${ref}]] (${items[0].title}) on line ${line} was deleted by the user; cite another item or drop the sentence.`,
      }));
    } else if (!ctx.windowItemIds.has(items[0].id)) {
      problems.push(pick(lang, {
        zh: `第 ${line} 行的角标 [[feed:${ref}]]（${items[0].title}）不在这次速递的窗口里：`
          + '只能引用 check_feeds(action="read", digest=…) 给出的素材时间范围内拉到的条目。',
        en: `The citation [[feed:${ref}]] (${items[0].title}) on line ${line} is outside this briefing's window: `
          + 'cite only items fetched within the material time range given by check_feeds(action="read", digest=…).',
      }));
    } else {
      resolved.set(ref, items[0].id);
    }
  }
  return resolved;
}

/** 一处冲突写法：在正文里的范围、用的哪种语言、总结名 */
interface ConflictMatch {
  from: number;
  to: number;
  lang: McpUiLanguage;
  title: string;
}

/** 正文里全部冲突写法（中英两种），按位置排序 */
function conflictsOf(markdown: string): ConflictMatch[] {
  return LANGS
    .flatMap(lang => [...markdown.matchAll(CONFLICTS[lang])].map(match => ({
      from: match.index ?? 0,
      to: (match.index ?? 0) + match[0].length,
      lang,
      title: match[1].trim(),
    })))
    .sort((a, b) => a.from - b.from);
}

/** 规则 5：其余 [[X]] 链接（不是 feed: / book:）都得是研究主题；冲突写法里的 [[X]] 指的是主题总结，跳过 */
function checkTopicLinks(markdown: string, ctx: DigestCheckContext, problems: string[], lang: McpUiLanguage): void {
  const spans = conflictsOf(markdown);
  const reported = new Set<string>();
  for (const match of markdown.matchAll(/\[\[([^[\]]+)\]\]/g)) {
    const at = match.index ?? 0;
    if (spans.some(({ from, to }) => at >= from && at < to)) continue;
    const raw = match[1].trim();
    if (/^(feed|book):/i.test(raw)) continue;
    const target = raw.split('|')[0].split('#')[0].trim();
    if (ctx.topics.some(topic => norm(topic) === norm(target)) || reported.has(norm(target))) continue;
    reported.add(norm(target));
    const candidates = matchByName(target, ctx.topics, topic => topic);
    const near = candidates.hit ? [candidates.hit] : candidates.candidates;
    problems.push(pick(lang, {
      zh: `第 ${lineAt(markdown, at)} 行的链接 [[${raw}]] 不是研究主题`
        + `${near.length ? `，相近的有：${near.join('、')}` : ''}。`
        + '双方括号只用来链研究主题；不是主题就去掉方括号写成普通文字。',
      en: `The link [[${raw}]] on line ${lineAt(markdown, at)} is not a research topic`
        + `${near.length ? `; close matches: ${near.join(', ')}` : ''}. `
        + 'Double brackets are only for research topics; otherwise drop the brackets and write plain text.',
    }));
  }
}

/** 规则 6：冲突写法里的总结名得是某个研究主题下的主题总结；返回小写名 → 总结标题 */
function checkConflicts(markdown: string, ctx: DigestCheckContext, problems: string[], lang: McpUiLanguage): Map<string, string> {
  const usable = ctx.summaries.filter(summary => summary.topics.length > 0);
  const resolved = new Map<string, string>();
  for (const conflict of conflictsOf(markdown)) {
    const { title } = conflict;
    const hit = usable.find(summary => norm(summary.title) === norm(title));
    if (hit) {
      resolved.set(norm(title), hit.title);
      continue;
    }
    const near = matchByName(title, usable, summary => summary.title);
    const nearTitles = (near.hit ? [near.hit] : near.candidates).map(summary => summary.title);
    const phrase = DIGEST_WORDING[conflict.lang].conflict(title);
    const line = lineAt(markdown, conflict.from);
    problems.push(pick(lang, {
      zh: `第 ${line} 行「${phrase}」：《${title}》不是哪个研究主题下的总结`
        + `${nearTitles.length ? `，相近的有：${nearTitles.map(name => `《${name}》`).join('、')}` : ''}。指不到具体一篇就别写这句。`,
      en: `Line ${line} "${phrase}": "${title}" is not a summary under any research topic`
        + `${nearTitles.length ? `; close matches: ${nearTitles.map(name => `"${name}"`).join(', ')}` : ''}. `
        + 'If you cannot point to a specific summary, leave this sentence out.',
    }));
  }
  return resolved;
}

// ── 入口 ────────────────────────────────────────────────────────────────────

function fail(problems: string[], lang: McpUiLanguage): never {
  const shown = problems.slice(0, PROBLEMS_MAX);
  const rest = problems.length - shown.length;
  const list = shown.map((problem, i) => `${i + 1}. ${problem}`).join('\n');
  throw new McpToolError(pick(lang, {
    zh: `速递没有写入，有 ${problems.length} 处要改：\n`
      + `${list}${rest > 0 ? `\n（还有 ${rest} 处，先改上面这些）` : ''}\n`
      + '改完把整篇再传一次。',
    en: `The briefing was not written; ${problems.length} problem(s) to fix:\n`
      + `${list}${rest > 0 ? `\n(${rest} more; fix the ones above first)` : ''}\n`
      + 'Fix them and send the whole briefing again.',
  }));
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 校验并规范化一份速递正文（不含页头）。不通过抛 McpToolError（列出全部问题），通过返回规范化后的正文。
 * 窗口为空（windowItemIds 为空）时只认空窗口那一句（中英任一）。
 */
export function checkDigest(markdown: string, ctx: DigestCheckContext): string {
  const lang = ctx.lang ?? 'zh';
  const text = markdown.replace(/\r\n/g, '\n').trim();

  if (/^---[ \t]*\n[\s\S]*?\n---[ \t]*(\n|$)/.test(text)) {
    fail([pick(lang, {
      zh: '正文开头写了页头（--- 包起来的那一块）：页头由工具生成，只传正文。',
      en: 'The body starts with frontmatter (the block wrapped in ---): the tool generates the frontmatter, send only the body.',
    })], lang);
  }

  if (ctx.windowItemIds.size === 0) {
    const ok = LANGS.some(each =>
      new RegExp(`^${escapeRegExp(DIGEST_WORDING[each].emptyText)}[。.]?$`, each === 'en' ? 'i' : '').test(text));
    if (!ok) {
      const empty = DIGEST_WORDING[lang].emptyText;
      fail([pick(lang, {
        zh: `这次窗口里没有新的条目，正文只能写一句「${empty}」，不要标题和别的内容。`,
        en: `There are no new items in this window: the body must be just the sentence "${empty}", with no headings or anything else.`,
      })], lang);
    }
    return text;
  }

  const problems: string[] = [];
  const sections = splitSections(text, problems, lang);
  checkHeadings(sections, ctx, problems, lang);
  checkUnits(sections, problems, lang);
  const feedIds = checkFeedRefs(text, ctx, problems, lang);
  checkTopicLinks(text, ctx, problems, lang);
  const summaries = checkConflicts(text, ctx, problems, lang);
  if (lang === 'en') {
    const words = digestVisibleWords(text);
    if (words > DIGEST_MAX_WORDS) {
      problems.push(`The visible text is ${words} words, over the ${DIGEST_MAX_WORDS}-word limit `
        + `(citations and markup don't count); cut at least ${words - DIGEST_MAX_WORDS} ${words - DIGEST_MAX_WORDS === 1 ? 'word' : 'words'}.`);
    }
  } else {
    const length = digestVisibleLength(text);
    if (length > DIGEST_MAX_CHARS) {
      problems.push(`可见字数 ${length}，超过 ${DIGEST_MAX_CHARS}（角标和标记不算），删短 ${length - DIGEST_MAX_CHARS} 字以上。`);
    }
  }
  if (problems.length > 0) fail(problems, lang);

  const topicName = new Map(ctx.topics.map(topic => [norm(topic), topic]));
  const spans = conflictsOf(text);
  let body = text.replace(/\[\[([^[\]]+)\]\]/g, (whole, inner: string, offset: number) => {
    if (spans.some(({ from, to }) => offset >= from && offset < to)) return whole;
    const feed = /^feed:([^|]*)/i.exec(inner.trim());
    if (feed) return `[[feed:${feedIds.get(feed[1].trim().toLowerCase())}]]`;
    if (/^book:/i.test(inner.trim())) return whole;
    const [target, ...rest] = inner.split('|');
    const bare = target.split('#')[0].trim();
    const name = topicName.get(norm(bare));
    return name && name !== bare ? `[[${[target.replace(bare, name), ...rest].join('|')}]]` : whole;
  });
  for (const each of LANGS) {
    body = body.replace(CONFLICTS[each], (_whole, title: string) =>
      DIGEST_WORDING[each].conflict(`[[${summaries.get(norm(title.trim()))}]]`));
  }
  return body.replace(/^##[ \t]+(.+?)[ \t#]*$/gm, (whole, heading: string) => {
    const name = ctx.categories.find(category => norm(category) === norm(heading))
      ?? (isUncategorized(heading) ? (heading.trim() === UNCATEGORIZED ? UNCATEGORIZED : UNCATEGORIZED_EN) : undefined)
      ?? fixedHeading(heading, 'watchHeading')
      ?? fixedHeading(heading, 'restHeading');
    return name ? `## ${name}` : whole;
  });
}

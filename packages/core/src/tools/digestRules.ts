/**
 * tools/digestRules.ts — write_feed_digest 的正文校验与规范化（开发方案 §2.4）。
 *
 * 模型写的速递 Markdown 落盘前要过这一关：结构（今日总结段 + 分类节 + 值得留意 + 其余）、
 * 出处（每段至少一个 `[[feed:短ID]]`，且指向这次窗口里的条目）、研究主题链接、冲突写法、
 * 值得留意的理由、长度、空窗口。**一次把能发现的问题都列出来**，每条说清在哪一段、哪个角标、
 * 候选是什么——定时任务里没人盯着，来回改一轮就多花一轮额度。
 *
 * 通过后规范化：角标短 ID 补成完整 id、「与《X》说法不同」里的 X 补成 `[[X]]` 链接、研究主题
 * 链接与分类节标题的大小写按主题名、分类名摆正。
 *
 * 纯函数：条目、分类、主题、主题总结由调用方取好放进 DigestCheckContext。
 */

import { feedItemShortId } from './checkFeeds.js';
import {
  DIGEST_MAX_CHARS,
  EMPTY_DIGEST_TEXT,
  REST_HEADING,
  WATCH_HEADING,
  WATCH_MAX,
  WATCH_REASONS,
  type DigestWindow,
} from './digest.js';
import { matchByName } from './fuzzy.js';
import { McpToolError, type McpFeedItem, type McpTopicSummary } from './types.js';

/** 一次最多列几处问题：再多模型也改不过来，先改这些再说 */
const PROBLEMS_MAX = 12;

const FEED_REF = /\[\[feed:([^\]|]*)(?:\|[^\]]*)?\]\]/gi;
const REASON = /（[ \t]*(?:多个源都在说|与[ \t]*\[\[[^\]]+\]\][ \t]*相邻|知识库里还没有)[ \t]*）/g;
const CONFLICT = /与《[ \t]*(?:\[\[)?[ \t]*([^》[\]|]+?)[ \t]*(?:\|[^\]》]*)?(?:\]\])?[ \t]*》[ \t]*说法不同/g;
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

/** 去掉角标与标记后的可见字数：链接算显示文字，空白不算 */
export function digestVisibleLength(markdown: string): number {
  const text = markdown
    .replace(FEED_REF, '')
    .replace(/\[\[book:[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(new RegExp(LIST_MARKER.source, 'gm'), '')
    .replace(/[*_`~>]/g, '')
    .replace(/\s+/g, '');
  return [...text].length;
}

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
function splitSections(markdown: string, problems: string[]): Section[] {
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
      if (level === 2) {
        sections.push({ heading: heading[2].trim(), line: lineNo, units: [] });
      } else if (level === 1) {
        problems.push(`第 ${lineNo} 行是一级标题「${heading[2].trim()}」：正文不要写一级标题（标题由 app 生成），删掉这一行。`);
      } else {
        problems.push(`第 ${lineNo} 行是 ${level} 级标题「${heading[2].trim()}」：速递只用二级标题分节，改成正文或二级标题。`);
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
function placeOf(section: Section, index: number, unit: Unit): string {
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
function checkHeadings(sections: Section[], ctx: DigestCheckContext, problems: string[]): void {
  const seen = new Set<string>();
  for (const section of sections) {
    if (section.heading === null) continue;
    const key = norm(section.heading);
    if (seen.has(key)) {
      problems.push(`第 ${section.line} 行的二级标题「${section.heading}」重复了：同一个分类只写一节，把两节并起来。`);
      continue;
    }
    seen.add(key);
    if (section.heading === WATCH_HEADING || section.heading === REST_HEADING) continue;
    if (ctx.categories.some(name => norm(name) === key)) continue;
    const match = matchByName(section.heading, ctx.categories, name => name);
    const near = match.hit ? [match.hit] : match.candidates;
    problems.push(
      `第 ${section.line} 行的二级标题「${section.heading}」不是已有分类`
      + `${near.length ? `，相近的有：${near.join('、')}` : ''}。`
      + `二级标题只能写分类名原文（${ctx.categories.length ? ctx.categories.join('、') : '现在还没有分类'}）`
      + `或固定节「${WATCH_HEADING}」「${REST_HEADING}」。`,
    );
  }
}

/** 规则 2、3、7 与「其余」节：每段要有角标、值得留意的条数与理由、其余只写一段话 */
function checkUnits(sections: Section[], problems: string[]): void {
  const intro = sections[0];
  if (intro.units.length === 0) {
    problems.push('开头缺今日总结：第一个二级标题之前先写一段今日总结（带 [[feed:短ID]] 角标）。');
  }

  for (const section of sections) {
    if (section.heading === REST_HEADING) {
      if (section.units.length !== 1 || section.units[0].list) {
        problems.push(`「${REST_HEADING}」节只写一段话、不用列表（第 ${section.line} 行起），把剩下的条目并成一句带过。`);
      }
      continue;
    }

    section.units.forEach((unit, i) => {
      if (feedRefsOf(unit.text).length === 0) {
        problems.push(`${placeOf(section, i, unit)}没有出处角标：每段至少带一个 [[feed:短ID]]。`);
      }
    });

    if (section.heading !== WATCH_HEADING) continue;
    if (section.units.length > WATCH_MAX) {
      problems.push(`「${WATCH_HEADING}」写了 ${section.units.length} 条，最多 ${WATCH_MAX} 条，删到 ${WATCH_MAX} 条以内。`);
    }
    section.units.forEach((unit, i) => {
      const reasons = unit.text.match(REASON) ?? [];
      const reasonForm = `理由三选一，用全角括号写在句末：${WATCH_REASONS.join('、')}`;
      if (reasons.length === 0) {
        problems.push(`${placeOf(section, i, unit)}缺理由。${reasonForm}。`);
        return;
      }
      if (reasons.length > 1) {
        problems.push(`${placeOf(section, i, unit)}写了 ${reasons.length} 个理由，只留一个。`);
        return;
      }
      // 句末：去掉末尾的角标、句号与空白之后，最后一样东西必须是那个理由
      const reason = String(reasons[0]);
      const tail = unit.text.replace(/(?:\s|[。．.!！?？]|\[\[feed:[^\]]*\]\])+$/i, '');
      if (!tail.endsWith(reason)) {
        problems.push(`${placeOf(section, i, unit)}的理由「${reason}」要放在句末。`);
      }
    });
  }
}

/** 规则 4：每个角标唯一命中、没被删除、落在写入时的窗口里 */
function checkFeedRefs(markdown: string, ctx: DigestCheckContext, problems: string[]): Map<string, string> {
  const resolved = new Map<string, string>();
  const checked = new Set<string>();
  for (const match of markdown.matchAll(FEED_REF)) {
    const ref = match[1].trim().toLowerCase();
    const line = lineAt(markdown, match.index ?? 0);
    if (!ref) {
      problems.push(`第 ${line} 行有个空角标 [[feed:]]：冒号后面填条目短 ID。`);
      continue;
    }
    if (checked.has(ref)) continue;
    checked.add(ref);
    const items = ctx.feedMatches.get(ref) ?? [];
    if (items.length === 0) {
      problems.push(`第 ${line} 行的角标 [[feed:${ref}]] 找不到条目：短 ID 照抄 check_feeds(digest: true) 给的 item。`);
    } else if (items.length > 1) {
      problems.push(
        `第 ${line} 行的角标 [[feed:${ref}]] 匹配到多条：`
        + `${items.map(item => `${feedItemShortId(item.id)}（${item.title}）`).join('、')}，照清单抄完整的短 ID。`,
      );
    } else if (items[0].status === 'ignored') {
      problems.push(`第 ${line} 行的角标 [[feed:${ref}]]（${items[0].title}）用户已经删掉了，换一条或删掉这句。`);
    } else if (!ctx.windowItemIds.has(items[0].id)) {
      problems.push(
        `第 ${line} 行的角标 [[feed:${ref}]]（${items[0].title}）不在这次速递的窗口里：`
        + '只能引用 check_feeds(digest: true) 列出的条目。',
      );
    } else {
      resolved.set(ref, items[0].id);
    }
  }
  return resolved;
}

/** 冲突写法的位置：做研究主题链接检查时跳过这些范围（那里面的 [[X]] 指的是主题总结） */
function conflictSpans(markdown: string): Array<[number, number]> {
  return [...markdown.matchAll(CONFLICT)].map(match => [match.index ?? 0, (match.index ?? 0) + match[0].length]);
}

/** 规则 5：其余 [[X]] 链接（不是 feed: / book:）都得是研究主题 */
function checkTopicLinks(markdown: string, ctx: DigestCheckContext, problems: string[]): void {
  const spans = conflictSpans(markdown);
  const reported = new Set<string>();
  for (const match of markdown.matchAll(/\[\[([^[\]]+)\]\]/g)) {
    const at = match.index ?? 0;
    if (spans.some(([from, to]) => at >= from && at < to)) continue;
    const raw = match[1].trim();
    if (/^(feed|book):/i.test(raw)) continue;
    const target = raw.split('|')[0].split('#')[0].trim();
    if (ctx.topics.some(topic => norm(topic) === norm(target)) || reported.has(norm(target))) continue;
    reported.add(norm(target));
    const candidates = matchByName(target, ctx.topics, topic => topic);
    const near = candidates.hit ? [candidates.hit] : candidates.candidates;
    problems.push(
      `第 ${lineAt(markdown, at)} 行的链接 [[${raw}]] 不是研究主题`
      + `${near.length ? `，相近的有：${near.join('、')}` : ''}。`
      + '双方括号只用来链研究主题；不是主题就去掉方括号写成普通文字。',
    );
  }
}

/** 规则 6：「与《X》说法不同」的 X 得是某个研究主题下的主题总结；返回小写名 → 总结标题 */
function checkConflicts(markdown: string, ctx: DigestCheckContext, problems: string[]): Map<string, string> {
  const usable = ctx.summaries.filter(summary => summary.topics.length > 0);
  const resolved = new Map<string, string>();
  for (const match of markdown.matchAll(CONFLICT)) {
    const title = match[1].trim();
    const hit = usable.find(summary => norm(summary.title) === norm(title));
    if (hit) {
      resolved.set(norm(title), hit.title);
      continue;
    }
    const near = matchByName(title, usable, summary => summary.title);
    const names = (near.hit ? [near.hit] : near.candidates).map(summary => `《${summary.title}》`);
    problems.push(
      `第 ${lineAt(markdown, match.index ?? 0)} 行「与《${title}》说法不同」：《${title}》不是哪个研究主题下的主题总结`
      + `${names.length ? `，相近的有：${names.join('、')}` : ''}。指不到具体一篇就别写这句。`,
    );
  }
  return resolved;
}

// ── 入口 ────────────────────────────────────────────────────────────────────

function fail(problems: string[]): never {
  const shown = problems.slice(0, PROBLEMS_MAX);
  const more = problems.length > shown.length ? `\n（还有 ${problems.length - shown.length} 处，先改上面这些）` : '';
  throw new McpToolError(
    `速递没有写入，有 ${problems.length} 处要改：\n`
    + `${shown.map((problem, i) => `${i + 1}. ${problem}`).join('\n')}${more}\n`
    + '改完把整篇再传一次。',
  );
}

/**
 * 校验并规范化一份速递正文（不含页头）。不通过抛 McpToolError（列出全部问题），通过返回规范化后的正文。
 * 窗口为空（windowItemIds 为空）时只认「今天没有新的动态」一句。
 */
export function checkDigest(markdown: string, ctx: DigestCheckContext): string {
  const text = markdown.replace(/\r\n/g, '\n').trim();

  if (/^---[ \t]*\n[\s\S]*?\n---[ \t]*(\n|$)/.test(text)) {
    fail(['正文开头写了页头（--- 包起来的那一块）：页头由工具生成，只传正文。']);
  }

  if (ctx.windowItemIds.size === 0) {
    if (!new RegExp(`^${EMPTY_DIGEST_TEXT}[。.]?$`).test(text)) {
      fail([`这次窗口里没有新的条目，正文只能写一句「${EMPTY_DIGEST_TEXT}」，不要标题和别的内容。`]);
    }
    return text;
  }

  const problems: string[] = [];
  const sections = splitSections(text, problems);
  checkHeadings(sections, ctx, problems);
  checkUnits(sections, problems);
  const feedIds = checkFeedRefs(text, ctx, problems);
  checkTopicLinks(text, ctx, problems);
  const summaries = checkConflicts(text, ctx, problems);
  const length = digestVisibleLength(text);
  if (length > DIGEST_MAX_CHARS) {
    problems.push(`可见字数 ${length}，超过 ${DIGEST_MAX_CHARS}（角标和标记不算），删短 ${length - DIGEST_MAX_CHARS} 字以上。`);
  }
  if (problems.length > 0) fail(problems);

  const topicName = new Map(ctx.topics.map(topic => [norm(topic), topic]));
  const spans = conflictSpans(text);
  return text
    .replace(/\[\[([^[\]]+)\]\]/g, (whole, inner: string, offset: number) => {
      if (spans.some(([from, to]) => offset >= from && offset < to)) return whole;
      const feed = /^feed:([^|]*)/i.exec(inner.trim());
      if (feed) return `[[feed:${feedIds.get(feed[1].trim().toLowerCase())}]]`;
      if (/^book:/i.test(inner.trim())) return whole;
      const [target, ...rest] = inner.split('|');
      const bare = target.split('#')[0].trim();
      const name = topicName.get(norm(bare));
      return name && name !== bare ? `[[${[target.replace(bare, name), ...rest].join('|')}]]` : whole;
    })
    .replace(CONFLICT, (_whole, title: string) => `与《[[${summaries.get(norm(title))}]]》说法不同`)
    .replace(/^##[ \t]+(.+?)[ \t#]*$/gm, (whole, heading: string) => {
      const name = ctx.categories.find(category => norm(category) === norm(heading));
      return name ? `## ${name}` : whole;
    });
}

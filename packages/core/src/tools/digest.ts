/**
 * tools/digest.ts — 信息速递的文件契约与窗口（check_feeds 素材档与 edit_page 的速递 create 共用）。
 *
 * 速递是 wiki 根下 `digests/YYYY-MM-DD.md` 的一份纯 Markdown，一天一份，页头固定七个字段：
 *
 *   ---
 *   kind: digest
 *   date: 2026-10-09
 *   window_start: 2026-10-08T00:02:11.000Z
 *   window_end: 2026-10-09T00:01:57.000Z
 *   generated_at: 2026-10-09T00:03:40.000Z
 *   generator: claude-scheduled
 *   edited_by_user: false
 *   ---
 *   今日总结段……[[feed:完整 id]]
 *
 * `digests/` 不在 wiki 索引的目录表里，地图、搜索、[[ 菜单天然看不到它（见开发方案 §0）。
 * 正文不含 H1，标题由界面生成；edited_by_user 只由 app 在用户改过之后写成 true，MCP 永远写 false。
 *
 * 窗口按**到达时间**切：上一份（日期早于目标日）的 window_end 接着往后，到全部未删除条目里最晚的
 * fetched_at 为止；没有上一份时往前取 24 小时。历史补抓（发布时间早于窗口起点 48 小时）与已删除的不进素材。
 *
 * 全是纯函数，取数在调用方。
 */

import { asString } from './args.js';
import { firstSentence } from './pickNamed.js';
import { pick, type Bilingual } from './lang.js';
import { McpToolError, type McpDigestEntry, type McpDigestMeta, type McpFeedItem, type McpToolDeps, type McpUiLanguage } from './types.js';

/** 速递所在的目录（wiki 根下） */
export const DIGEST_DIR = 'digests';

const HOUR_MS = 60 * 60 * 1000;
/** 没有上一份时窗口往前取多久 */
export const FIRST_WINDOW_MS = 24 * HOUR_MS;
/** 发布时间早于窗口起点这么久的算历史补抓（新关注一个源时首批拉到的旧文章） */
export const BACKFILL_MS = 48 * HOUR_MS;

/** 一天的速递在 wiki 根下的 rel */
export function digestRel(date: string): string {
  return `${DIGEST_DIR}/${date}.md`;
}

/** YYYY-MM-DD 且是日历上真有的一天（2026-02-30 不算） */
export function isDigestDate(text: string): boolean {
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!matched) return false;
  const [, year, month, day] = matched.map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/** 本机时区的自然日 YYYY-MM-DD（速递的日期归属） */
export function localDate(ms: number = Date.now()): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** date 入参 → 速递日期：不传就是本机今天，写坏了说清该怎么写 */
export function digestDateArg(raw: unknown, now: number, lang: McpUiLanguage): string {
  const text = asString(raw).trim();
  if (!text) return localDate(now);
  if (!isDigestDate(text)) {
    throw new McpToolError(pick(lang, {
      zh: `date「${text}」认不出来：写成 YYYY-MM-DD（如 ${localDate(now)}），不传就是今天。`,
      en: `Unrecognized date "${text}": write it as YYYY-MM-DD (e.g. ${localDate(now)}); omit it for today.`,
    }));
  }
  return text;
}

// ── 页头 ────────────────────────────────────────────────────────────────────

const FRONTMATTER = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;

const unquote = (raw: string) => raw.trim().replace(/^(["'])(.*)\1$/, '$2').trim();

function timeOf(raw: string | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * 读一份速递：页头只认顶格的 `键: 值`（契约里就这七个标量），其余原样当正文。
 * 没有页头的（用户手动建的、写坏了的）按「没生成过窗口、没编辑过」处理，日期取文件名。
 */
export function parseDigestFile(text: string, date: string): { meta: McpDigestMeta; body: string } {
  const matched = FRONTMATTER.exec(text);
  const fields = new Map<string, string>();
  if (matched) {
    for (const line of matched[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z_][A-Za-z0-9_]*)[ \t]*:(.*)$/.exec(line);
      if (kv) fields.set(kv[1], unquote(kv[2]));
    }
  }
  return {
    meta: {
      date,
      windowStart: timeOf(fields.get('window_start')),
      windowEnd: timeOf(fields.get('window_end')),
      generatedAt: timeOf(fields.get('generated_at')),
      generator: fields.get('generator') || null,
      editedByUser: fields.get('edited_by_user')?.toLowerCase() === 'true',
    },
    body: matched ? text.slice(matched[0].length) : text,
  };
}

/** 拼一份速递的全文：七个字段的页头 + 正文（MCP 写入一律 edited_by_user: false） */
export function serializeDigest(
  meta: { date: string; windowStart: number; windowEnd: number; generatedAt: number; generator: string },
  body: string,
): string {
  const iso = (ms: number) => new Date(ms).toISOString();
  return [
    '---',
    'kind: digest',
    `date: ${meta.date}`,
    `window_start: ${iso(meta.windowStart)}`,
    `window_end: ${iso(meta.windowEnd)}`,
    `generated_at: ${iso(meta.generatedAt)}`,
    `generator: ${meta.generator}`,
    'edited_by_user: false',
    '---',
    `${body.trim()}\n`,
  ].join('\n');
}

// ── 写作规则（writeFeedDigest 校验它们，check_feeds 素材档把摘要交给模型照着写）──

/** 可见字数上限（中文界面；角标与标记不算） */
export const DIGEST_MAX_CHARS = 500;
/** 可见单词数上限（英文界面；角标与标记不算，按空白切分计数） */
export const DIGEST_MAX_WORDS = 300;
/** 值得留意最多几条 */
export const WATCH_MAX = 3;

/** 速递里由工具规定的固定文字（写速递的语言 = 界面语言；校验时两种都认，见 digestRules） */
export interface DigestWording {
  /** 固定节：值得留意 */
  watchHeading: string;
  /** 固定节：其余 */
  restHeading: string;
  /** 窗口为空时正文只能是这一句 */
  emptyText: string;
  /** 值得留意的三种理由（写给模型看的原样） */
  watchReasons: readonly string[];
  /** 和总结说法相反时的写法，title 原样嵌进去（规范化时 title 换成 `[[总结名]]`） */
  conflict: (title: string) => string;
}

export const DIGEST_WORDING: Bilingual<DigestWording> = {
  zh: {
    watchHeading: '值得留意',
    restHeading: '其余',
    emptyText: '今天没有新的动态',
    watchReasons: ['（多个源都在说）', '（与 [[研究主题]] 相邻）', '（知识库里还没有）'],
    conflict: title => `与《${title}》说法不同`,
  },
  en: {
    watchHeading: 'Worth a look',
    restHeading: 'Everything else',
    emptyText: 'No new updates today',
    watchReasons: ['(covered by several feeds)', '(related to [[research topic]])', '(not in your wiki yet)'],
    conflict: title => `differs from "${title}"`,
  },
};

/** 写作规则摘要：素材档原样交给模型，与 digestRules 的校验一一对应 */
function writingRules(lang: McpUiLanguage): readonly string[] {
  const { watchHeading, restHeading, emptyText, watchReasons, conflict } = DIGEST_WORDING[lang];
  if (lang === 'en') {
    return [
      'Do not write a level-1 heading or frontmatter; the title and frontmatter are generated by the tool and the app.',
      'Open with one paragraph summarizing the day, then one section per category: level-2 headings may only be the '
        + `exact category names (category in groups), plus the two fixed sections "${watchHeading}" and "${restHeading}"; `
        + 'no level-3 headings, and only one section per category.',
      `Every paragraph and every list item in the summary, the category sections and "${watchHeading}" must carry at least `
        + 'one source citation [[feed:shortID]]; copy the short ID from item in groups, and cite only items listed this time.',
      `"${restHeading}" is a single paragraph with no list that mentions the remaining items in passing; citations are optional.`,
      `"${watchHeading}" has at most ${WATCH_MAX} items; end each with exactly one reason in parentheses: ${watchReasons.join(', ')}.`,
      'Write the user\'s research topics as [[topic name]] (spelled exactly as in topic_intro); no other double-bracket links.',
      `When something contradicts one of the user's summaries, write ${conflict('Summary title')}; the summary must `
        + 'actually exist (check with browse_topics), and if you are not sure, leave it out.',
      `Keep the visible text within ${DIGEST_MAX_WORDS} words (citations and Markdown markup don't count).`,
      `If the window has no items, write only the sentence "${emptyText}".`,
      'If the user has edited today\'s briefing, do not write it again.',
    ];
  }
  return [
    '不写一级标题，也不写页头；标题和页头由工具与 app 生成。',
    '开头先写一段今日总结，再按分类分节：二级标题只能写分类名原文（groups 里的 category），'
      + `外加两个固定节「${watchHeading}」「${restHeading}」；不用三级标题，同一分类只写一节。`,
    '今日总结、分类节、值得留意的每一段 / 每一条列表项都至少带一个出处角标 [[feed:短ID]]，'
      + '短 ID 照抄 groups 里的 item，只能引用这次列出的条目。',
    `「${restHeading}」节只写一段话、不用列表，把没展开的条目一句带过，角标可有可无。`,
    `「${watchHeading}」最多 ${WATCH_MAX} 条，每条在句末用全角括号写且只写一个理由：${watchReasons.join('、')}。`,
    '提到用户的研究主题写成 [[主题名]]（主题名照 topic_intro 里的写）；别的双方括号链接一律不要。',
    `和某篇总结说法相反时写「${conflict('总结名')}」，总结名要真有其篇（可用 browse_topics 查），不确定就别写。`,
    `全文可见字数不超过 ${DIGEST_MAX_CHARS}（角标与 Markdown 记号不算）。`,
    `窗口里没有条目时只写一句「${emptyText}」。`,
    '用户编辑过当天的速递就不要再写。',
  ];
}

export const DIGEST_WRITING_RULES: Bilingual<readonly string[]> = {
  zh: writingRules('zh'),
  en: writingRules('en'),
};

// ── 窗口 ────────────────────────────────────────────────────────────────────

/** 一份速递覆盖的到达时间区间：左开右闭 (start, end]；start === end 即空窗口 */
export interface DigestWindow {
  start: number;
  end: number;
}

/**
 * 上一份：日期**早于**目标日的最新一份（同一天重跑不算），且页头里读得出 window_end——
 * 读不出来的（用户写坏了页头）接不上窗口，跳过它找再前面一份。
 */
export function previousDigest(date: string, digests: readonly McpDigestEntry[]): McpDigestEntry | null {
  return digests
    .filter(entry => entry.date < date && entry.meta.windowEnd !== null)
    .sort((a, b) => b.date.localeCompare(a.date))[0] ?? null;
}

/**
 * 窗口：start = 上一份的 window_end，没有上一份时 = end − 24h；
 * end = 全部未删除条目里最晚的到达时间，比 start 还早（或没有条目）时 end = start。
 * 从没生成过、库里也一条条目都没有：两头都取此刻，下一份从此刻接着往后。
 */
export function resolveDigestWindow(
  prev: McpDigestEntry | null,
  latestFetchedAt: number | null,
  now: number,
): DigestWindow {
  if (prev?.meta.windowEnd != null) {
    const start = prev.meta.windowEnd;
    return { start, end: latestFetchedAt !== null && latestFetchedAt > start ? latestFetchedAt : start };
  }
  if (latestFetchedAt === null) return { start: now, end: now };
  return { start: latestFetchedAt - FIRST_WINDOW_MS, end: latestFetchedAt };
}

/** 历史补抓：发布时间存在、且早于窗口起点 48 小时 */
export function isBackfill(item: McpFeedItem, window: DigestWindow): boolean {
  return item.publishedAt != null && item.publishedAt < window.start - BACKFILL_MS;
}

/** 入选条目：start < fetched_at ≤ end、没被删除、不是历史补抓 */
export function windowItems(items: readonly McpFeedItem[], window: DigestWindow): McpFeedItem[] {
  return items.filter(item =>
    item.fetchedAt > window.start
    && item.fetchedAt <= window.end
    && item.status !== 'ignored'
    && !isBackfill(item, window));
}

/**
 * 取一次窗口与入选条目（素材档与写入各取一次：写入时可能又到了新条目，以写入时为准）。
 * 条目按到达时间升序。
 */
export async function loadDigestWindow(
  date: string,
  digests: readonly McpDigestEntry[],
  deps: McpToolDeps,
  now: number,
): Promise<{ prev: McpDigestEntry | null; window: DigestWindow; items: McpFeedItem[] }> {
  const prev = previousDigest(date, digests);
  const window = resolveDigestWindow(prev, await deps.latestFeedItemFetchedAt(), now);
  const items = window.end > window.start
    ? windowItems(await deps.listFeedItemsFetchedBetween(window.start, window.end), window)
    : [];
  return { prev, window, items };
}

// ── 上一份的提要（素材档给模型对照，免得连着两天说同一件事）────────────────

/** 去掉出处角标、把链接换成文字、压成一行 */
export function digestPlainText(markdown: string): string {
  return markdown
    .replace(/\[\[feed:[^\]]*\]\]/gi, '')
    .replace(/\[\[book:[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/^\s*([-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 一份速递的提要：今日总结段（第一个 `## ` 之前的全部）与各节「标题 + 第一句」。
 * 角标全部去掉——上一份引用的条目这次已经不在窗口里，留着只会让模型照抄。
 */
export function digestOutline(body: string): { summary: string; sections: Array<{ heading: string; first: string }> } {
  const lines = body.split(/\r?\n/);
  const intro: string[] = [];
  const sections: Array<{ heading: string; lines: string[] }> = [];
  for (const line of lines) {
    const heading = /^##[ \t]+(.+?)[ \t#]*$/.exec(line);
    if (heading) sections.push({ heading: heading[1].trim(), lines: [] });
    else if (sections.length) sections[sections.length - 1].lines.push(line);
    else intro.push(line);
  }
  return {
    summary: digestPlainText(intro.filter(line => !/^#\s/.test(line)).join('\n')),
    sections: sections.map(section => ({
      heading: section.heading,
      first: firstSentence(section.lines.join('\n').replace(/\[\[feed:[^\]]*\]\]/gi, '')),
    })),
  };
}

// ── 主题总结的归属（无头侧扫 `输出/` 时读页头用）──────────────────────────────

/**
 * 一篇总结属于哪个主题：页头顶格的 `topic:`（需求四之后的写法），去掉 `[[ ]]` 与引号；
 * 迁移前的老页读 `relations:` 下面缩进的 `parent:`，与前端 frontmatter.parseYamlSubset 同一口径；
 * 行内 `[a, b]` 与块状 `- a` 都收。
 */
export function parentTopicsOf(text: string): string[] {
  const matched = FRONTMATTER.exec(text);
  if (!matched) return [];
  const lines = matched[1].split(/\r?\n/);
  const clean = (raw: string) => unquote(raw).replace(/^\[\[(.*)\]\]$/, '$1').split('|')[0].trim();
  // 页头 topic（需求四之后的写法）优先；迁移前的老页读 relations.parent
  const topicLine = lines.map(line => /^topic[ \t]*:(.*)$/.exec(line)).find(Boolean);
  if (topicLine) {
    const name = clean(topicLine[1].trim());
    return name ? [name] : [];
  }
  const relationsAt = lines.findIndex(line => /^relations[ \t]*:[ \t]*$/.test(line));
  if (relationsAt === -1) return [];

  for (let i = relationsAt + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line)) break;
    const parent = /^([ \t]+)parent[ \t]*:(.*)$/.exec(line);
    if (!parent) continue;
    const inline = parent[2].trim();
    if (inline.startsWith('[') && !inline.startsWith('[[')) {
      return inline.slice(1, -1).split(',').map(clean).filter(Boolean);
    }
    if (inline) return [clean(inline)].filter(Boolean);
    const names: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const item = /^[ \t]+-[ \t]*(.*)$/.exec(lines[j]);
      if (!item) break;
      const name = clean(item[1]);
      if (name) names.push(name);
    }
    return names;
  }
  return [];
}

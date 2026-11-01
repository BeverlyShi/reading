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
 * 正文不含 H1，标题由界面生成；edited_by_user 只由 app 在用户改过之后写成 true，MCP 重写时原样保留
 * （用户改过的速递也能重写，app 按审查规则把改动标成批注，工具面 V3 批 4）。
 *
 * 窗口按**到达时间**切、对齐到整分钟、两端都含：上一份（日期早于目标日）的 window_end 接着往后，到全部未删除条目里最晚的
 * fetched_at 为止（补写往期的不超过那一天的 23:59）；没有上一份时往前取 24 小时。
 * 历史补抓（发布时间早于窗口起点 48 小时）与已删除的不进素材。check_feeds 读速递时把窗口写成
 * `YYYY-MM-DD HH:mm..YYYY-MM-DD HH:mm` 交给模型，原样填进 list 的 period 就是同一批条目，写入检查也按同一个窗口核对。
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

/** 拼一份速递的全文：七个字段的页头 + 正文。editedByUser 是重写时把原来的标记带过去（用户改过就一直是 true） */
export function serializeDigest(
  meta: { date: string; windowStart: number; windowEnd: number; generatedAt: number; generator: string; editedByUser?: boolean },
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
    `edited_by_user: ${meta.editedByUser ? 'true' : 'false'}`,
    '---',
    `${body.trim()}\n`,
  ].join('\n');
}

// ── 写作规则（writeFeedDigest 校验它们；写给模型看的那份在「速递写作规范」skill 里，一条对一条）──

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

// ── 窗口 ────────────────────────────────────────────────────────────────────

/** 一份速递覆盖的到达时间区间：两端都含 [start, end]，start 是某分钟的 :00、end 是某分钟的 :59.999；end < start 即空窗口 */
export interface DigestWindow {
  start: number;
  end: number;
}

const MINUTE_MS = 60 * 1000;
/** 这一分钟的开头（本机时区与 UTC 的分钟边界相同，不用管时区） */
const minuteStart = (ms: number) => Math.floor(ms / MINUTE_MS) * MINUTE_MS;
/** 这一分钟的最后一毫秒 */
const minuteEnd = (ms: number) => minuteStart(ms) + MINUTE_MS - 1;

/** 本机时区某一天 YYYY-MM-DD 的最后一毫秒 */
function endOfLocalDay(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day + 1).getTime() - 1;
}

/** 窗口有没有条目可言 */
export const windowIsEmpty = (window: DigestWindow) => window.end < window.start;

/** 窗口 → 给模型的 period 写法 `YYYY-MM-DD HH:mm..YYYY-MM-DD HH:mm`（本机时区），check_feeds list 原样认 */
export function windowPeriod(window: DigestWindow): string {
  const at = (ms: number) => {
    const date = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${localDate(ms)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  return `${at(window.start)}..${at(Math.max(window.start, window.end))}`;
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
 * 窗口（对齐到整分钟，两端都含）：
 * - end = 全部未删除条目里最晚的到达时间所在那一分钟的末尾；补写往期（date 早于今天）时不超过那一天的 23:59；
 * - start = 上一份 window_end 的下一刻所在那一分钟的开头（老速递的 window_end 不在分钟边界上，
 *   宁可和上一份重叠不到一分钟，也不漏）；没有上一份时 = end 往前 24 小时；
 * - end 早于 start（这段时间一条都没到）就是空窗口；从没生成过、库里也一条条目都没有：两头取此刻、记成空窗口。
 */
export function resolveDigestWindow(
  date: string,
  prev: McpDigestEntry | null,
  latestFetchedAt: number | null,
  now: number,
): DigestWindow {
  const cap = date < localDate(now) ? endOfLocalDay(date) : Number.POSITIVE_INFINITY;
  const latest = latestFetchedAt === null ? null : Math.min(latestFetchedAt, cap);
  if (prev?.meta.windowEnd != null) {
    const start = minuteStart(prev.meta.windowEnd + 1);
    return { start, end: latest !== null && latest >= start ? minuteEnd(latest) : start - 1 };
  }
  if (latest === null) return { start: minuteStart(now), end: minuteStart(now) - 1 };
  return { start: minuteStart(latest - FIRST_WINDOW_MS), end: minuteEnd(latest) };
}

/** 历史补抓：发布时间存在、且早于窗口起点 48 小时 */
export function isBackfill(item: McpFeedItem, window: DigestWindow): boolean {
  return item.publishedAt != null && item.publishedAt < window.start - BACKFILL_MS;
}

/** 入选条目：start ≤ fetched_at ≤ end、没被删除、不是历史补抓 */
export function windowItems(items: readonly McpFeedItem[], window: DigestWindow): McpFeedItem[] {
  return items.filter(item =>
    item.fetchedAt >= window.start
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
  const window = resolveDigestWindow(date, prev, await deps.latestFeedItemFetchedAt(), now);
  const items = windowIsEmpty(window)
    ? []
    : windowItems(await deps.listFeedItemsFetchedBetween(window.start, window.end), window);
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
 * 主题即文件夹布局：主题文件夹里一个 `.md` 是不是总结——页头 `type:` 是 source（原文快照）/ excerpt（摘录）/
 * concept / entity 的都不是；没写 type 但有 book_id 且文件名以「 摘录」结尾的也是摘录。归属由所在文件夹推出，不读页头 topic。
 * 口径同 app 的 wikiIndex.folderTypeOf。
 */
export function isFolderSummaryPage(fileName: string, text: string): boolean {
  const matched = FRONTMATTER.exec(text);
  const fields = new Map<string, string>();
  for (const line of matched ? matched[1].split(/\r?\n/) : []) {
    const kv = /^([A-Za-z_][\w-]*)[ \t]*:(.*)$/.exec(line);
    if (kv) fields.set(kv[1], unquote(kv[2]));
  }
  const type = fields.get('type')?.toLowerCase();
  if (type && ['source', 'excerpt', 'concept', 'entity'].includes(type)) return false;
  // i18n-exception: wiki 里的文件名（落盘数据）
  if (fields.get('book_id') && /\s摘录\.md$/i.test(fileName)) return false;
  return true;
}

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

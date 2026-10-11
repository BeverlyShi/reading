/**
 * tools/writeFeedDigest.ts — write_feed_digest 的工具语义层：把一份信息速递写进 wiki 的 digests/。
 *
 * 一件工具吃掉「写速递」这一步：模型照 check_feeds(digest: true) 给的素材与规则写好正文传进来，
 * 这里重新算一遍窗口（期间可能又到了新条目，角标以写入时的窗口为准），过 digestRules 的全部校验，
 * 通过后规范化、拼页头、落盘。不通过就抛 McpToolError、一个字都不写。
 *
 * 两个宿主同一份实现，分发与其它写工具不同（开发方案 §2.4）：app 开着转发给 app（落盘后订阅页立刻
 * 刷新），app 没开由无头进程直接写文件——速递不进 wiki 索引、是独立分区，无头写不会让索引过期，
 * 而定时任务跑的时候 app 大概率没开。
 *
 * 用户在 app 里改过那一天的速递（页头 edited_by_user: true）就拒绝覆盖，这一条最先判。
 */

import { asString } from './args.js';
import { feedItemShortId } from './checkFeeds.js';
import { isDigestDate, loadDigestWindow, localDate, serializeDigest } from './digest.js';
import { checkDigest, feedRefsOf } from './digestRules.js';
import { pick } from './lang.js';
import { McpToolError, type McpFeedItem, type McpToolDeps, type McpUiLanguage } from './types.js';

/** MCP 写入的速递都记成定时任务生成（将来内置 agent 记 builtin） */
const GENERATOR = 'claude-scheduled';

function dateArg(raw: unknown, now: number, lang: McpUiLanguage): string {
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

export async function writeFeedDigest(
  args: Record<string, unknown>,
  deps: McpToolDeps,
  now: number = Date.now(),
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const markdown = asString(args.markdown);
  if (!markdown.trim()) {
    throw new McpToolError(pick(lang, {
      zh: '缺少 markdown 参数：把速递正文（不含标题与页头）整篇传进来。',
      en: 'Missing the markdown parameter: pass the whole briefing body (without the title or frontmatter).',
    }));
  }
  const date = dateArg(args.date, now, lang);

  const digests = await deps.listDigests();
  const existing = digests.find(entry => entry.date === date);
  if (existing?.meta.editedByUser) {
    throw new McpToolError(pick(lang, {
      zh: `用户已编辑过 ${date} 的速递，不覆盖。不要再写，如实告诉用户这一天的速递他已经改过了。`,
      en: `The user has edited the briefing for ${date}, so it will not be overwritten. Do not write it again; `
        + 'tell the user plainly that they have already edited that day\'s briefing.',
    }));
  }

  const { window, items } = await loadDigestWindow(date, digests, deps, now);
  const refs = feedRefsOf(markdown);
  const [folders, topics, summaries, matches] = await Promise.all([
    deps.listFeedFolders(),
    deps.listResearchTopics(),
    deps.listTopicSummaries(),
    Promise.all(refs.map(ref => deps.findFeedItemsByIdPrefix(ref))),
  ]);
  const feedMatches = new Map<string, McpFeedItem[]>(refs.map((ref, i) => [ref, matches[i]]));

  const body = checkDigest(markdown, {
    categories: [...new Set(folders.map(folder => folder.name))],
    topics,
    summaries,
    feedMatches,
    window,
    windowItemIds: new Set(items.map(item => item.id)),
    lang,
  });

  await deps.writeDigest(date, serializeDigest({
    date,
    windowStart: window.start,
    windowEnd: window.end,
    generatedAt: now,
    generator: GENERATOR,
  }, body));

  const cited = [...new Set([...body.matchAll(/\[\[feed:([^\]]+)\]\]/g)].map(match => match[1]))];
  return {
    date,
    window_start: new Date(window.start).toISOString(),
    window_end: new Date(window.end).toISOString(),
    overwritten: Boolean(existing),
    cited_items: cited.map(feedItemShortId),
    window_items: items.length,
    note: pick(lang, {
      zh: `${existing ? '已覆盖这一天原来的速递。' : '已写入。'}打开 Reading 的 订阅 › 动态 就能看到。`,
      en: `${existing ? 'Replaced the existing briefing for that day.' : 'Written.'} Open Feeds › Updates in Reading to see it.`,
    }),
  };
}
